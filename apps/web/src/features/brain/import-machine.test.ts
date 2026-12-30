import type {
  GraphImportPreviewResult,
  GraphImportResult,
} from "@openmemory/client";
import { describe, expect, test } from "vitest";
import { createActor, fromPromise, waitFor } from "xstate";
import {
  buildImportRequest,
  type GraphImportRequest,
  importMachine,
  INITIAL_IMPORT_DRAFT,
  INVALID_JSON_MESSAGE,
} from "./import-machine";

const EXPORT_JSON = JSON.stringify({
  edges: [],
  exportedAt: "2026-07-18T00:00:00.000Z",
  memories: [],
  version: 1,
});

function previewFor(request: GraphImportRequest): GraphImportPreviewResult {
  return {
    mode: request.mode,
    tenantId: request.confirmTenantId,
  } as unknown as GraphImportPreviewResult;
}

function startActor(
  options: {
    preview?: (
      request: GraphImportRequest,
    ) => Promise<GraphImportPreviewResult>;
    runImport?: (request: GraphImportRequest) => Promise<GraphImportResult>;
  } = {},
) {
  const calls = {
    preview: [] as GraphImportRequest[],
    runImport: [] as GraphImportRequest[],
  };
  const machine = importMachine.provide({
    actors: {
      preview: fromPromise(async ({ input }) => {
        calls.preview.push(input);
        return (options.preview ?? (async (r) => previewFor(r)))(input);
      }),
      runImport: fromPromise(async ({ input }) => {
        calls.runImport.push(input);
        return (
          options.runImport ??
          (async () =>
            ({
              activeMemoriesIndexed: 0,
              edgesImported: 0,
              memoriesImported: 0,
            }) as unknown as GraphImportResult)
        )(input);
      }),
    },
  });
  const actor = createActor(machine);
  actor.start();
  return { actor, calls };
}

function fillDraft(actor: ReturnType<typeof startActor>["actor"]) {
  actor.send({
    patch: { confirmTenantId: " tenant-1 ", payload: EXPORT_JSON },
    type: "EDIT",
  });
}

describe("importMachine", () => {
  test("starts idle with the initial draft", () => {
    const { actor } = startActor();
    expect(actor.getSnapshot().value).toBe("idle");
    expect(actor.getSnapshot().context.draft).toEqual(INITIAL_IMPORT_DRAFT);
  });

  test("ignores PREVIEW until tenant and payload are filled", () => {
    const { actor, calls } = startActor();
    actor.send({ type: "PREVIEW" });
    expect(actor.getSnapshot().value).toBe("idle");
    expect(calls.preview).toHaveLength(0);
  });

  test("parses, previews, and becomes ready", async () => {
    const { actor, calls } = startActor();
    fillDraft(actor);
    actor.send({ type: "PREVIEW" });
    expect(actor.getSnapshot().value).toBe("parsing");
    const snapshot = await waitFor(actor, (s) => s.matches("ready"));
    expect(calls.preview).toEqual([
      {
        confirmTenantId: "tenant-1",
        conflictPolicy: "skip",
        export: JSON.parse(EXPORT_JSON),
        mode: "merge",
      },
    ]);
    expect(snapshot.context.preview?.tenantId).toBe("tenant-1");
  });

  test("rejects invalid JSON without calling the server", () => {
    const { actor, calls } = startActor();
    actor.send({
      patch: { confirmTenantId: "tenant-1", payload: "{not json" },
      type: "EDIT",
    });
    actor.send({ type: "PREVIEW" });
    const snapshot = actor.getSnapshot();
    expect(snapshot.value).toBe("error");
    expect(snapshot.context.error).toBe(INVALID_JSON_MESSAGE);
    expect(calls.preview).toHaveLength(0);
  });

  test("imports after a matching preview and lands in done", async () => {
    const imported = {
      activeMemoriesIndexed: 1,
      edgesImported: 2,
      memoriesImported: 3,
    } as unknown as GraphImportResult;
    const { actor, calls } = startActor({ runImport: async () => imported });
    fillDraft(actor);
    actor.send({ type: "PREVIEW" });
    await waitFor(actor, (s) => s.matches("ready"));
    actor.send({ type: "IMPORT" });
    const snapshot = await waitFor(actor, (s) => s.matches("done"));
    expect(calls.runImport).toEqual(calls.preview);
    expect(snapshot.context.result).toBe(imported);
  });

  test("blocks import when the preview tenant does not match", async () => {
    const { actor, calls } = startActor({
      preview: async (request) => ({
        ...previewFor(request),
        tenantId: "someone-else",
      }),
    });
    fillDraft(actor);
    actor.send({ type: "PREVIEW" });
    await waitFor(actor, (s) => s.matches("ready"));
    actor.send({ type: "IMPORT" });
    expect(actor.getSnapshot().value).toBe("ready");
    expect(calls.runImport).toHaveLength(0);
  });

  test("editing the draft drops a stale preview", async () => {
    const { actor } = startActor();
    fillDraft(actor);
    actor.send({ type: "PREVIEW" });
    await waitFor(actor, (s) => s.matches("ready"));
    actor.send({ patch: { mode: "replace" }, type: "EDIT" });
    const snapshot = actor.getSnapshot();
    expect(snapshot.value).toBe("idle");
    expect(snapshot.context.preview).toBeNull();
    expect(snapshot.context.draft.mode).toBe("replace");
  });

  test("server errors land in error and recover on the next preview", async () => {
    let fail = true;
    const { actor } = startActor({
      preview: async (request) => {
        if (fail) {
          throw new Error("Tenant confirmation mismatch");
        }
        return previewFor(request);
      },
    });
    fillDraft(actor);
    actor.send({ type: "PREVIEW" });
    let snapshot = await waitFor(actor, (s) => s.matches("error"));
    expect(snapshot.context.error).toBe("Tenant confirmation mismatch");
    fail = false;
    actor.send({ type: "PREVIEW" });
    snapshot = await waitFor(actor, (s) => s.matches("ready"));
    expect(snapshot.context.error).toBeNull();
  });

  test("buildImportRequest trims the tenant id", () => {
    const built = buildImportRequest({
      ...INITIAL_IMPORT_DRAFT,
      confirmTenantId: "  t  ",
      payload: "{}",
    });
    expect(built).toEqual({
      ok: true,
      request: {
        confirmTenantId: "t",
        conflictPolicy: "skip",
        export: {},
        mode: "merge",
      },
    });
  });
});
