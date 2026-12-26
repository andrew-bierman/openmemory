import {
  createDreamProposalId,
  createDreamRunId,
  DreamRunSchema,
} from "@openmemory/core";
import { describe, expect, test, vi } from "vitest";
import { summarizeDreamProposals } from "../src/dreaming";
import type { Env } from "../src/env";
import { ownerChargedSandboxGraph } from "../src/snapshots";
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
const { loadActivePlugins } = await import("../src/plugins");

// Dynamic paths keep Worker-only globals out of the Node test TypeScript project.
const workerModulePath = "../src/" + "index";
const { default: worker } = (await import(workerModulePath)) as {
  default: {
    fetch: (request: Request, env: Env, context: unknown) => Promise<Response>;
  };
};

async function createHarness() {
  const local = await createLocalMemoryGraph(MemoryGraph);
  const sandbox = await createLocalMemoryGraph(MemoryGraph);
  const objects = new Map<string, string>();
  const deletedVectorIds: string[] = [];
  const env = {
    EMBEDDING_MODEL: "@cf/test/embedding",
    OPENMEMORY_RATE_LIMIT_ENABLED: "false",
    MEMORY_GRAPHS: {
      idFromName: (name: string) => name,
      // Every other tenant ID in these tests is tenant-a's one sandbox.
      get: (name: string) =>
        name === "tenant-a" ? local.graph : sandbox.graph,
    },
    MEMORY_EXPORTS: {
      async put(key: string, body: string) {
        objects.set(key, body);
      },
      async get(key: string) {
        const body = objects.get(key);
        return body === undefined ? null : { text: async () => body };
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

  const send = (
    method: string,
    path: string,
    body: unknown,
    headers: Record<string, string> = {},
  ) =>
    worker.fetch(
      new Request(`http://localhost${path}`, {
        method,
        headers: {
          "content-type": "application/json",
          "x-openmemory-user-id": "tenant-a",
          ...headers,
        },
        body: JSON.stringify(body),
      }),
      env,
      { waitUntil() {}, passThroughOnException() {} },
    );

  const post = (path: string, body: unknown) => send("POST", path, body);

  const replaceImport = () =>
    post("/v1/imports", {
      mode: "replace",
      confirmTenantId: "tenant-a",
      export: {
        version: 1,
        exportedAt: "2026-01-01T00:00:00.000Z",
        memories: [{ ...original, id: "mem_incoming" }],
        edges: [],
      },
    });

  return {
    ...local,
    env,
    sandbox,
    send,
    post,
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

type FailureBody = {
  error: string;
  safetySnapshot?: { status: string; snapshotId: string };
};

async function expectSafetySnapshot(response: Response, error: string) {
  const body = (await response.json()) as FailureBody;
  expect(body.error).toBe(error);
  const snapshotId = body.safetySnapshot?.snapshotId;
  expect(snapshotId).toBeTruthy();
  expect(response.headers.get("x-openmemory-safety-snapshot")).toBe(
    snapshotId ?? null,
  );
}

const failMemoryInserts = `
  create trigger fail_import before insert on memories
  begin select raise(abort, 'forced_insert_failure'); end;
`;

/** Snapshots a graph with one enabled plugin and one lens, then changes all. */
async function createRestoreHarness() {
  const h = await createHarness();
  const created = await h.graph.createPlugin(
    {
      name: "audit hook",
      runtime: "webhook",
      endpointUrl: "https://example.com/hook",
      hooks: ["on_remember"],
    },
    5,
  );
  if (!created.ok) throw new Error(created.error);
  await h.graph.saveLens("work", { includeTags: ["work"] });
  const snapshotResponse = await h.post("/v1/snapshots", {});
  expect(snapshotResponse.status).toBe(201);
  const snapshot = (await snapshotResponse.json()) as { id: string };
  await h.graph.updatePlugin(created.plugin.id, { enabled: false });
  await h.graph.deleteLens("work");
  const later = await h.graph.createMemory({ content: "Later heron note" });
  const restore = () =>
    h.post(`/v1/snapshots/${snapshot.id}/restore`, {
      mode: "replace",
      confirmTenantId: "tenant-a",
    });
  return { ...h, pluginId: created.plugin.id, laterId: later.id, restore };
}

const failLensInserts = `
  create trigger fail_lenses before insert on memory_lenses
  begin select raise(abort, 'forced_lens_failure'); end;
`;

const failPluginUpdates = `
  create trigger fail_plugins before update on memory_plugins
  begin select raise(abort, 'forced_plugin_failure'); end;
`;

describe("POST /v1/snapshots/:snapshotId/restore", () => {
  test("a failed graph write names the safety snapshot", async () => {
    const h = await createRestoreHarness();
    h.sql.exec(failMemoryInserts);

    const response = await h.restore();

    expect(response.status).toBe(400);
    await expectSafetySnapshot(response, "graph_import_failed");
    expect((await h.graph.getMemory(h.laterId))?.status).toBe("active");
  });

  test("a failed lens restore says the graph changed and leaves plugins alone", async () => {
    const h = await createRestoreHarness();
    h.sql.exec(failLensInserts);

    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await h.restore();
    const log = logged.mock.calls.join(",");
    logged.mockRestore();

    expect(response.status).toBe(500);
    const text = await response.clone().text();
    expect(text).toContain("The memory graph was restored, but its lenses");
    expect(text).not.toContain("forced_lens_failure");
    expect(log).toContain("forced_lens_failure");
    await expectSafetySnapshot(response, "lens_restore_failed");
    expect(await h.graph.getMemory(h.laterId)).toBeUndefined();
    expect(await h.graph.listLenses()).toEqual([]);
    expect((await h.graph.getPlugin(h.pluginId))?.enabled).toBe(false);
  });

  test("a failed plugin restore says the graph changed and names the safety snapshot", async () => {
    const h = await createRestoreHarness();
    h.sql.exec(failPluginUpdates);

    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    const response = await h.restore();

    expect(response.status).toBe(500);
    const text = await response.clone().text();
    expect(text).toContain("can prune it");
    expect(text).not.toContain("forced_plugin_failure");
    expect(logged.mock.calls.join(",")).toContain("forced_plugin_failure");
    logged.mockRestore();
    await expectSafetySnapshot(response, "plugin_restore_failed");
    expect(await h.graph.getMemory(h.laterId)).toBeUndefined();
    expect((await h.graph.getPlugin(h.pluginId))?.enabled).toBe(false);
  });

  test("a failed plugin restore clears the cached plugin list", async () => {
    const h = await createRestoreHarness();
    h.sql.exec(failPluginUpdates);
    const list = vi.spyOn(h.graph, "listActivePluginsForHook");
    const load = () =>
      loadActivePlugins(h.graph, "on_remember", { tenantId: "tenant-a" });
    await load();
    await load();
    expect(list).toHaveBeenCalledTimes(1);

    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await h.restore()).status).toBe(500);
    logged.mockRestore();
    await load();

    expect(list).toHaveBeenCalledTimes(2);
  });

  test("a failed plugin restore does not promise a snapshot that was not taken", async () => {
    const h = await createRestoreHarness();
    h.sql.exec(failPluginUpdates);
    h.env.MEMORY_EXPORTS!.put = async () => {
      throw new Error("r2 down");
    };

    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await h.restore();
    logged.mockRestore();

    const body = (await response.json()) as { message: string };
    expect(body.message).toContain("No safety snapshot");
    expect(body.message).not.toContain("Keep this safety snapshot ID");
  });
});

/** A stored value the restore validation rejects. */
const corruptStoredMemories = `update memories set confidence = 5`;

describe("a graph whose snapshot could not be restored", () => {
  async function expectBlocked(response: Response) {
    expect(response.status).toBe(409);
    const body = (await response.json()) as { error: string; message: string };
    expect(body.error).toBe("safety_snapshot_unrestorable");
    expect(body.message).toContain("Nothing was changed");
  }

  test("replace import changes nothing", async () => {
    const h = await createHarness();
    h.sql.exec(corruptStoredMemories);
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    await expectBlocked(await h.replaceImport());

    logged.mockRestore();
    expect(await h.graph.getMemory(h.originalId)).toBeDefined();
    expect(h.objects.size).toBe(0);
  });

  test("restore changes nothing", async () => {
    const h = await createRestoreHarness();
    h.sql.exec(corruptStoredMemories);
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    await expectBlocked(await h.restore());

    logged.mockRestore();
    expect(await h.graph.getMemory(h.laterId)).toBeDefined();
  });

  test("sandbox promote changes nothing", async () => {
    const h = await createHarness();
    const created = await h.post("/v1/sandboxes", { name: "experiment" });
    const sandbox = (await created.json()) as { id: string; forkedAt: string };
    while (Date.now() <= Date.parse(sandbox.forkedAt)) {
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    const added = await h.sandbox.graph.createMemory({
      content: "Sandbox otter note",
    });
    h.sql.exec(corruptStoredMemories);
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    await expectBlocked(
      await h.post(`/v1/sandboxes/${sandbox.id}/promote`, {}),
    );

    logged.mockRestore();
    expect(await h.graph.getMemory(added.id)).toBeUndefined();
  });

  test("a manual snapshot is refused and not saved", async () => {
    const h = await createHarness();
    h.sql.exec(corruptStoredMemories);

    const response = await h.post("/v1/snapshots", {});

    expect(response.status).toBe(409);
    expect(await response.text()).toContain("snapshot_unrestorable");
    expect(h.objects.size).toBe(0);
    expect(await h.graph.listSnapshots()).toEqual([]);
    expect((await h.graph.getUsageSnapshot()).dailyExports).toBe(0);
  });

  test("purge still deletes the data, with a warning", async () => {
    const h = await createHarness();
    h.sql.exec(corruptStoredMemories);
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    const response = await h.send("DELETE", "/v1/tenant", {
      confirmTenantId: "tenant-a",
    });

    logged.mockRestore();
    expect(response.status).toBe(200);
    expect(response.headers.get("x-openmemory-safety-snapshot-warning")).toBe(
      "snapshot_not_restorable",
    );
    expect(await h.graph.getMemory(h.originalId)).toBeUndefined();
  });
});

describe("edges that point to a missing memory", () => {
  const edge = (sourceId: string, targetId: string) => ({
    sourceId,
    targetId,
    relationship: "relates_to" as const,
    weight: 0.5,
    metadata: {},
  });

  test("cannot be created over HTTP, and cost no daily write", async () => {
    const h = await createHarness();
    const before = (await h.graph.getUsageSnapshot()).dailyWrites;

    for (const body of [
      edge(h.originalId, "mem_missing"),
      edge("mem_missing", h.originalId),
    ]) {
      const response = await h.post("/v1/graph/edges", body);
      expect(response.status).toBe(404);
      expect(await response.text()).toContain("memory_not_found");
    }

    expect((await h.graph.exportGraph()).edges).toEqual([]);
    expect((await h.graph.getUsageSnapshot()).dailyWrites).toBe(before);
  });

  test("leave valid edges costing one daily write each", async () => {
    const h = await createHarness();
    const other = await h.graph.createMemory({ content: "Other crane note" });
    const before = (await h.graph.getUsageSnapshot()).dailyWrites;

    const response = await h.post(
      "/v1/graph/edges",
      edge(h.originalId, other.id),
    );

    expect(response.status).toBe(201);
    expect((await h.graph.getUsageSnapshot()).dailyWrites).toBe(before + 1);
  });

  test("leave the daily write limit in force for valid edges", async () => {
    const h = await createHarness();
    const other = await h.graph.createMemory({ content: "Other crane note" });
    // Spends more than any plan allows in a day.
    await h.graph.consumeWriteQuota({
      maxMemories: Number.MAX_SAFE_INTEGER,
      dailyWrites: Number.MAX_SAFE_INTEGER,
      memoryDelta: 0,
      writeCost: 1_000_000_000,
    });

    const response = await h.post(
      "/v1/graph/edges",
      edge(h.originalId, other.id),
    );

    expect(response.status).toBe(429);
    expect(await response.text()).toContain("daily_write_limit_exceeded");
    expect((await h.graph.exportGraph()).edges).toEqual([]);
  });

  test("cost no daily write when saving the edge fails", async () => {
    const h = await createHarness();
    const other = await h.graph.createMemory({ content: "Other crane note" });
    const before = (await h.graph.getUsageSnapshot()).dailyWrites;
    h.sql.exec(
      "create trigger fail_edge before insert on edges begin select raise(abort, 'forced'); end",
    );
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    const response = await h.post(
      "/v1/graph/edges",
      edge(h.originalId, other.id),
    );
    logged.mockRestore();

    expect(response.status).toBeGreaterThanOrEqual(500);
    expect((await h.graph.getUsageSnapshot()).dailyWrites).toBe(before);
  });

  test("in a sandbox are charged to the owner, and only when saved", async () => {
    const { h, id, one, two } = await createSandboxPair();
    const writes = async () => ({
      owner: (await h.graph.getUsageSnapshot()).dailyWrites,
      sandbox: (await h.sandbox.graph.getUsageSnapshot()).dailyWrites,
    });
    const before = await writes();
    const add = (sourceId: string, targetId: string) =>
      h.send("POST", "/v1/graph/edges", edge(sourceId, targetId), {
        "x-openmemory-sandbox": id,
      });

    expect((await add(one.id, "mem_missing")).status).toBe(404);
    expect(await writes()).toEqual(before);

    expect((await add(one.id, two.id)).status).toBe(201);
    expect(await writes()).toEqual({ ...before, owner: before.owner + 1 });

    await h.graph.consumeWriteQuota({
      maxMemories: Number.MAX_SAFE_INTEGER,
      dailyWrites: Number.MAX_SAFE_INTEGER,
      memoryDelta: 0,
      writeCost: 1_000_000_000,
    });
    const refused = await add(two.id, one.id);
    expect(refused.status).toBe(429);
    expect((await h.sandbox.graph.exportGraph()).edges).toHaveLength(1);
  });

  async function createSandboxPair() {
    const h = await createHarness();
    const created = await h.post("/v1/sandboxes", { name: "experiment" });
    const { id } = (await created.json()) as { id: string };
    const one = await h.sandbox.graph.createMemory({ content: "Sandbox one" });
    const two = await h.sandbox.graph.createMemory({ content: "Sandbox two" });
    return { h, id, one, two };
  }

  test("that fail to save in a sandbox still cost the owner a write", async () => {
    // Deliberate: owner and sandbox are separate objects, charged first.
    const { h, id, one, two } = await createSandboxPair();
    const before = (await h.graph.getUsageSnapshot()).dailyWrites;
    h.sandbox.sql.exec(
      "create trigger fail_edge before insert on edges begin select raise(abort, 'forced'); end",
    );
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    const response = await h.send(
      "POST",
      "/v1/graph/edges",
      edge(one.id, two.id),
      { "x-openmemory-sandbox": id },
    );
    // Restoring the spy clears its calls, so read them first.
    const messages = logged.mock.calls.flat().map(String).join("\n");
    logged.mockRestore();

    expect(response.status).toBe(500);
    expect(messages).toContain("forced");
    expect((await h.sandbox.graph.exportGraph()).edges).toEqual([]);
    expect((await h.graph.getUsageSnapshot()).dailyWrites).toBe(before + 1);
  });

  test("are refused under a malformed quota before anything is charged", async () => {
    const { h, one, two } = await createSandboxPair();
    const proxy = ownerChargedSandboxGraph(
      h.sandbox.graph as never,
      h.graph as never,
    );
    const usage = async () => [
      await h.graph.getUsageSnapshot(),
      await h.sandbox.graph.getUsageSnapshot(),
    ];
    const before = await usage();
    const valid = { maxMemories: 10, dailyWrites: 10 };
    const malformed = [undefined, null, Number.NaN, Infinity, "10"].flatMap(
      (value) => [
        { ...valid, maxMemories: value },
        { ...valid, dailyWrites: value },
      ],
    );

    for (const bad of malformed) {
      const quota = bad as never;
      const calls = [
        () => h.sandbox.graph.consumeWriteQuota(quota),
        () => proxy.consumeWriteQuota(quota),
        () =>
          proxy.consumeWriteQuota({
            ...(bad as object),
            memoryDelta: 0,
          } as never),
        () => proxy.createMemoryWithQuota({ content: "x" }, undefined, quota),
        () => proxy.updateMemoryWithQuota(one.id, {}, undefined, quota),
        () => proxy.reinforceMemoryWithQuota(one.id, {}, quota),
        () => proxy.addEdgeBetweenMemories(edge(one.id, two.id), quota),
      ];
      for (const call of calls) {
        await expect((async () => call())()).rejects.toThrow(
          "A quota needs maxMemories and dailyWrites",
        );
      }
    }
    for (const input of [
      { metric: "recalls" },
      { metric: "recalls", limit: null },
      { metric: "recalls", limit: Infinity },
      { metric: "recalls", limit: 10, amount: Number.NaN },
    ]) {
      await expect(h.graph.consumeDailyQuota(input as never)).rejects.toThrow(
        "A quota needs a finite",
      );
    }
    for (const cost of [{ memoryDelta: Number.NaN }, { writeCost: Infinity }]) {
      for (const graph of [h.graph, proxy]) {
        await expect(
          (async () => graph.consumeWriteQuota({ ...valid, ...cost }))(),
        ).rejects.toThrow("A quota needs a finite");
      }
    }

    expect(await usage()).toEqual(before);
  });

  test("can be saved uncharged through the sandbox proxy", async () => {
    const { h, one, two } = await createSandboxPair();
    const writes = async () => ({
      owner: (await h.graph.getUsageSnapshot()).dailyWrites,
      sandbox: (await h.sandbox.graph.getUsageSnapshot()).dailyWrites,
    });
    const before = await writes();
    const proxy = ownerChargedSandboxGraph(
      h.sandbox.graph as never,
      h.graph as never,
    );

    const added = await proxy.addEdgeBetweenMemories(
      edge(one.id, two.id),
      null,
    );

    expect(added).toMatchObject({ ok: true, edge: { sourceId: one.id } });
    expect((await h.sandbox.graph.exportGraph()).edges).toMatchObject([
      { sourceId: one.id, targetId: two.id },
    ]);
    expect(await writes()).toEqual(before);
    // Only an explicit null skips the charge; a forgotten quota is an error,
    // on the proxy and the class, whether or not both ends exist.
    for (const graph of [proxy, h.sandbox.graph]) {
      for (const end of [one.id, "mem_missing"]) {
        await expect(
          graph.addEdgeBetweenMemories(edge(two.id, end), undefined as never),
        ).rejects.toThrow("A quota or null is required");
      }
    }
    // A quota with a limit left out must not be read as unlimited.
    for (const graph of [proxy, h.sandbox.graph]) {
      for (const quota of [{ maxMemories: 10 }, { dailyWrites: 10 }]) {
        await expect(
          graph.addEdgeBetweenMemories(edge(two.id, one.id), quota as never),
        ).rejects.toThrow("A quota needs maxMemories and dailyWrites");
      }
    }
    expect(await writes()).toEqual(before);
    expect((await h.sandbox.graph.exportGraph()).edges).toHaveLength(1);
  });

  test("do not block an existing graph, and are left out of its snapshot", async () => {
    const h = await createHarness();
    const other = await h.graph.createMemory({ content: "Other crane note" });
    await h.graph.addEdge(edge(h.originalId, other.id));
    // Stored before edge creation checked both ends.
    await h.graph.addEdge(edge(h.originalId, "mem_missing"));

    const imported = await h.replaceImport();

    expect(imported.status).toBe(201);
    const snapshotId =
      imported.headers.get("x-openmemory-safety-snapshot") ?? "";
    const restored = await h.post(`/v1/snapshots/${snapshotId}/restore`, {
      confirmTenantId: "tenant-a",
    });
    expect(restored.status).toBe(201);
    expect((await h.graph.exportGraph()).edges).toEqual([
      expect.objectContaining({ targetId: other.id }),
    ]);
  });

  test("do not block creating a sandbox", async () => {
    const h = await createHarness();
    await h.graph.addEdge(edge(h.originalId, "mem_missing"));

    const response = await h.post("/v1/sandboxes", { name: "experiment" });

    expect(response.status).toBe(201);
  });

  test("are not left behind by reverting a distilled procedure", async () => {
    const h = await createHarness();
    const second = await h.graph.createMemory({ content: "Second ibis note" });
    const runId = createDreamRunId();
    const now = new Date().toISOString();
    const proposals = [
      {
        id: createDreamProposalId(),
        runId,
        kind: "distill_procedure" as const,
        status: "pending" as const,
        origin: "deterministic" as const,
        confidence: 0.9,
        summary: "Distill a procedure.",
        payload: {
          sourceIds: [h.originalId, second.id],
          content: "Procedure: check the zebra before release.",
          tags: [],
          importance: 0.5,
          confidence: 0.9,
          rationale: "Repeated steps.",
        },
        createdAt: now,
      },
    ];
    await h.graph.saveDreamRun(
      DreamRunSchema.parse({
        id: runId,
        status: "pending",
        useAi: false,
        aiUsed: false,
        analyzedMemoryCount: 1,
        proposals,
        summary: summarizeDreamProposals(proposals),
        createdAt: now,
      }),
    );
    const applied = await h.post(`/v1/dream/runs/${runId}/apply`, {});
    expect(applied.status).toBe(200);
    const { createdMemoryIds } = (await applied.json()) as {
      createdMemoryIds: string[];
    };
    const procedureId = createdMemoryIds[0] ?? "";
    const added = await h.post(
      "/v1/graph/edges",
      edge(h.originalId, procedureId),
    );
    expect(added.status).toBe(201);

    const reverted = await h.post(`/v1/dream/runs/${runId}/revert`, {});

    expect(reverted.status).toBe(200);
    // The procedure is kept as forgotten, so its edges still have both ends.
    expect((await h.graph.getMemory(procedureId))?.status).toBe("forgotten");
    expect(await h.graph.listEdges(100, 0, true)).toEqual([]);
    const { edges, memories } = await h.graph.exportGraph();
    expect(edges).toHaveLength(3);
    const known = memories.map((item) => item.id);
    for (const { sourceId, targetId } of edges) {
      expect(known).toEqual(expect.arrayContaining([sourceId, targetId]));
    }
  });
});

describe("POST /v1/sandboxes/:sandboxId/promote", () => {
  test("a failed write names the safety snapshot", async () => {
    const h = await createHarness();
    const created = await h.post("/v1/sandboxes", { name: "experiment" });
    expect(created.status).toBe(201);
    const sandbox = (await created.json()) as { id: string; forkedAt: string };
    // Promote skips rows stamped at or before the fork, to the millisecond.
    while (Date.now() <= Date.parse(sandbox.forkedAt)) {
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    await h.sandbox.graph.createMemory({ content: "Sandbox otter note" });
    h.sql.exec(failMemoryInserts);

    const response = await h.post(`/v1/sandboxes/${sandbox.id}/promote`, {});

    expect(response.status).toBe(400);
    await expectSafetySnapshot(response, "graph_import_failed");
  });
});
