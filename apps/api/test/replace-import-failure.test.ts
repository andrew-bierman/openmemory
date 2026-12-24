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

  const send = (method: string, path: string, body: unknown) =>
    worker.fetch(
      new Request(`http://localhost${path}`, {
        method,
        headers: {
          "content-type": "application/json",
          "x-openmemory-user-id": "tenant-a",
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

/** Snapshots a graph with one enabled plugin, then changes both. */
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
  const snapshotResponse = await h.post("/v1/snapshots", {});
  expect(snapshotResponse.status).toBe(201);
  const snapshot = (await snapshotResponse.json()) as { id: string };
  await h.graph.updatePlugin(created.plugin.id, { enabled: false });
  const later = await h.graph.createMemory({ content: "Later heron note" });
  const restore = () =>
    h.post(`/v1/snapshots/${snapshot.id}/restore`, {
      mode: "replace",
      confirmTenantId: "tenant-a",
    });
  return { ...h, pluginId: created.plugin.id, laterId: later.id, restore };
}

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
