import { describe, expect, test, vi } from "vitest";
import type { Env } from "../src/env";
import { createLocalMemoryGraph } from "./support/local-memory-graph";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class MockDurableObject {
    protected ctx: unknown;
    protected env: unknown;
    constructor(ctx: unknown, env: unknown) {
      this.ctx = ctx;
      this.env = env;
    }
  },
  WorkflowEntrypoint: class MockWorkflowEntrypoint {
    protected ctx: unknown;
    protected env: unknown;
    constructor(ctx: unknown, env: unknown) {
      this.ctx = ctx;
      this.env = env;
    }
  },
  env: {},
}));

// The MCP transport pulls in workerd-only modules; these tests only exercise
// the REST routes through the worker fetch entrypoint.
vi.mock("agents/mcp", () => ({
  createMcpHandler: () => async () => new Response("unused"),
}));

const { MemoryGraph } = await import("../src/memory-graph");
const { semanticVectorId } = await import("../src/semantic-index");

// Dynamic paths keep Worker-only globals out of the Node test TypeScript project.
const workerModulePath = "../src/" + "index";
const { default: worker } = (await import(workerModulePath)) as {
  default: {
    fetch: (request: Request, env: Env, context: unknown) => Promise<Response>;
  };
};

async function createHarness() {
  const local = await createLocalMemoryGraph(MemoryGraph);
  const objects = new Map<string, string>();
  const deletedVectorIds: string[] = [];
  const env = {
    EMBEDDING_MODEL: "@cf/test/embedding",
    OPENMEMORY_RATE_LIMIT_ENABLED: "false",
    MEMORY_GRAPHS: {
      idFromName: (name: string) => name,
      get: () => local.graph,
    },
    MEMORY_EXPORTS: {
      async put(key: string, body: string) {
        objects.set(key, body);
      },
      async delete() {},
    },
    AI: { run: async () => ({ data: [[0.1, 0.2, 0.3]] }) },
    MEMORY_VECTORS: {
      upsert: async () => {},
      query: async () => ({ matches: [] }),
      deleteByIds: async (ids: string[]) => {
        deletedVectorIds.push(...ids);
        return { count: ids.length };
      },
    },
  } as unknown as Env;

  const original = await local.graph.createMemory({
    content: "Original zebra note",
  });
  const generation = await local.graph.getIngestionGeneration();

  const replaceImport = () =>
    worker.fetch(
      new Request("http://localhost/v1/imports", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-openmemory-user-id": "tenant-a",
        },
        body: JSON.stringify({
          mode: "replace",
          confirmTenantId: "tenant-a",
          export: {
            version: 1,
            exportedAt: "2026-01-01T00:00:00.000Z",
            memories: [{ ...original, id: "mem_incoming" }],
            edges: [],
          },
        }),
      }),
      env,
      { waitUntil() {}, passThroughOnException() {} },
    );

  return {
    ...local,
    objects,
    deletedVectorIds,
    originalId: original.id,
    originalVectorId: semanticVectorId("tenant-a", original.id, generation),
    replaceImport,
  };
}

describe("POST /v1/imports in replace mode", () => {
  test("a failed write keeps the old graph and names the safety snapshot", async () => {
    const h = await createHarness();
    h.sql.exec(`
      create trigger fail_import before insert on memories
      begin select raise(abort, 'forced_insert_failure'); end;
    `);

    const response = await h.replaceImport();

    expect(response.status).toBe(400);
    const body = (await response.json()) as {
      error: string;
      safetySnapshot?: { status: string; snapshotId: string };
    };
    expect(body.error).toBe("graph_import_failed");
    expect(body.safetySnapshot?.status).toBe("created");
    const snapshotId = body.safetySnapshot?.snapshotId ?? "";
    expect(response.headers.get("x-openmemory-safety-snapshot")).toBe(
      snapshotId,
    );
    expect(h.objects.has(`tenant-a/snapshots/${snapshotId}.json`)).toBe(true);
    expect((await h.graph.getMemory(h.originalId))?.status).toBe("active");
    expect(h.deletedVectorIds).toEqual([]);
  });

  test("a successful replace removes the old memories' vectors", async () => {
    const h = await createHarness();

    const response = await h.replaceImport();

    expect(response.status).toBe(201);
    expect(h.deletedVectorIds).toContain(h.originalVectorId);
  });
});
