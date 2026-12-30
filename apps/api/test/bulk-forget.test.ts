import { exportJWK, generateKeyPair, SignJWT } from "jose";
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

const TENANT = "tenant-a";
const SNAPSHOT_HEADER = "x-openmemory-safety-snapshot";
const WARNING_HEADER = "x-openmemory-safety-snapshot-warning";

type SafetySnapshot = {
  status: string;
  snapshotId?: string;
  reason?: string;
  warning?: string;
};

type BulkForgetBody = {
  forgotten: string[];
  alreadyForgotten: string[];
  notFound: string[];
  vectorIndex: {
    attempted: number;
    deleted: number;
    vectorizeConfigured: boolean;
  };
  safetySnapshot: SafetySnapshot;
};

type ListedMemory = { id: string; status: string };

/**
 * The real worker over the real MemoryGraph class, with an R2 double that
 * keeps objects and a Vectorize double that keeps vectors, so tests can read
 * back what the route left behind.
 */
async function createHarness() {
  const local = await createLocalMemoryGraph(MemoryGraph);
  const sandbox = await createLocalMemoryGraph(MemoryGraph);
  const objects = new Map<string, string>();
  const vectors = new Map<string, unknown>();
  const env = {
    EMBEDDING_MODEL: "@cf/test/embedding",
    OPENMEMORY_RATE_LIMIT_ENABLED: "false",
    MEMORY_GRAPHS: {
      idFromName: (name: string) => name,
      // Every other tenant ID in these tests is tenant-a's one sandbox.
      get: (name: string) => (name === TENANT ? local.graph : sandbox.graph),
    },
    MEMORY_EXPORTS: {
      async put(key: string, body: string) {
        objects.set(key, body);
      },
      async get(key: string) {
        const body = objects.get(key);
        return body === undefined ? null : { text: async () => body };
      },
      async delete(keys: string | string[]) {
        for (const key of [keys].flat()) objects.delete(key);
      },
    },
    AI: { run: async () => ({ data: [[0.1, 0.2, 0.3]] }) },
    MEMORY_VECTORS: {
      upsert: async (items: Array<{ id: string }>) => {
        for (const item of items) vectors.set(item.id, item);
      },
      query: async () => ({ matches: [] }),
      deleteByIds: async (ids: string[]) => {
        let count = 0;
        for (const id of ids) if (vectors.delete(id)) count += 1;
        return { count };
      },
    },
  } as unknown as Env;

  const send = (
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
    base = "http://localhost",
  ) =>
    worker.fetch(
      new Request(`${base}${path}`, {
        method,
        headers: {
          "content-type": "application/json",
          "x-openmemory-user-id": TENANT,
          ...headers,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
      env,
      { waitUntil() {}, passThroughOnException() {} },
    );

  /** Creates memories through the API, so each one is really indexed. */
  const remember = async (...contents: string[]) => {
    const ids: string[] = [];
    for (const content of contents) {
      const response = await send("POST", "/v1/memories", { content });
      expect(response.status).toBe(201);
      ids.push(((await response.json()) as { id: string }).id);
    }
    return ids;
  };

  const bulkForget = (
    body: unknown,
    headers: Record<string, string> = {},
    base?: string,
  ) => send("POST", "/v1/memories/forget", body, headers, base);

  /** Ids the list route returns as current, optionally inside a sandbox. */
  const activeIds = async (headers: Record<string, string> = {}) => {
    const response = await send("GET", "/v1/memories", undefined, headers);
    expect(response.status).toBe(200);
    return ((await response.json()) as ListedMemory[])
      .filter((memory) => memory.status === "active")
      .map((memory) => memory.id);
  };

  const vectorId = async (memoryId: string) =>
    semanticVectorId(
      TENANT,
      memoryId,
      await local.graph.getIngestionGeneration(),
    );

  const hasVector = async (memoryId: string) =>
    vectors.has(await vectorId(memoryId));

  const bulkForgetSnapshots = async () =>
    (await local.graph.listSnapshots()).filter(
      (row) => row.trigger === "bulk_forget",
    );

  return {
    ...local,
    env,
    sandbox,
    objects,
    vectors,
    send,
    remember,
    bulkForget,
    activeIds,
    hasVector,
    bulkForgetSnapshots,
  };
}

type Harness = Awaited<ReturnType<typeof createHarness>>;

/** Asserts that none of `ids` was touched by a refused or failed request. */
async function expectAllStillActive(h: Harness, ids: string[]) {
  expect(await h.activeIds()).toEqual(expect.arrayContaining(ids));
  for (const id of ids) {
    const memory = await h.graph.getMemory(id);
    expect(memory?.status).toBe("active");
    expect(memory?.forgottenAt).toBeUndefined();
    expect(await h.hasVector(id)).toBe(true);
  }
}

async function quietly<T>(run: () => Promise<T>) {
  const spies = (["error", "info", "warn"] as const).map((level) =>
    vi.spyOn(console, level).mockImplementation(() => {}),
  );
  try {
    return await run();
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
}

describe("POST /v1/memories/forget", () => {
  test("forgets several memories behind one safety snapshot", async () => {
    const h = await createHarness();
    const [a, b, c, keep] = (await h.remember(
      "Alpha heron note",
      "Bravo crane note",
      "Charlie ibis note",
      "Delta stork note",
    )) as [string, string, string, string];
    for (const id of [a, b, c, keep]) expect(await h.hasVector(id)).toBe(true);

    const response = await h.bulkForget({
      ids: [a, b, c],
      reason: "spring cleaning",
    });

    expect(response.status).toBe(200);
    const body = (await response.json()) as BulkForgetBody;
    expect(body.forgotten).toEqual([a, b, c]);
    expect(body.alreadyForgotten).toEqual([]);
    expect(body.notFound).toEqual([]);
    expect(body.vectorIndex).toEqual({
      attempted: 3,
      deleted: 3,
      vectorizeConfigured: true,
    });

    // Exactly one snapshot, tagged with this trigger, stored and named.
    expect(body.safetySnapshot.status).toBe("created");
    const snapshotId = body.safetySnapshot.snapshotId ?? "";
    expect(snapshotId).not.toBe("");
    expect(response.headers.get(SNAPSHOT_HEADER)).toBe(snapshotId);
    expect(response.headers.get(WARNING_HEADER)).toBeNull();
    const snapshots = await h.graph.listSnapshots();
    expect(snapshots).toHaveLength(1);
    expect(snapshots[0]).toMatchObject({
      id: snapshotId,
      reason: "auto",
      trigger: "bulk_forget",
      memoryCount: 4,
    });
    expect(h.objects.has(`${TENANT}/snapshots/${snapshotId}.json`)).toBe(true);

    // The targets are gone from the active list, with the reason recorded.
    expect(await h.activeIds()).toEqual([keep]);
    for (const id of [a, b, c]) {
      const memory = await h.graph.getMemory(id);
      expect(memory).toMatchObject({
        status: "forgotten",
        forgetReason: "spring cleaning",
      });
      expect(memory?.forgottenAt).toBeTruthy();
      expect(await h.hasVector(id)).toBe(false);
      const fetched = await h.send("GET", `/v1/memories/${id}`);
      if (fetched.status === 200) {
        expect(((await fetched.json()) as ListedMemory).status).toBe(
          "forgotten",
        );
      } else {
        expect(fetched.status).toBe(404);
      }
    }

    // The untargeted memory is untouched, vector included.
    const kept = await h.graph.getMemory(keep);
    expect(kept?.status).toBe("active");
    expect(kept?.forgottenAt).toBeUndefined();
    expect(await h.hasVector(keep)).toBe(true);
  });

  test("a forgotten memory no longer comes back from search", async () => {
    const h = await createHarness();
    const [gone, keep] = (await h.remember(
      "Quokka release checklist",
      "Quokka holiday plan",
    )) as [string, string];
    const search = async () => {
      const response = await h.send("POST", "/v1/search", { q: "quokka" });
      expect(response.status).toBe(200);
      return JSON.stringify(await response.json());
    };
    expect(await search()).toContain(gone);

    expect((await h.bulkForget({ ids: [gone] })).status).toBe(200);

    const after = await search();
    expect(after).not.toContain(gone);
    expect(after).toContain(keep);
  });

  test("restoring the named snapshot brings the forgotten memories back", async () => {
    const h = await createHarness();
    const [a, b, keep] = (await h.remember(
      "Alpha heron note",
      "Bravo crane note",
      "Delta stork note",
    )) as [string, string, string];
    const before = await Promise.all([a, b].map((id) => h.graph.getMemory(id)));

    const response = await h.bulkForget({ ids: [a, b] });
    expect(response.status).toBe(200);
    const snapshotId = response.headers.get(SNAPSHOT_HEADER) ?? "";
    expect(snapshotId).not.toBe("");
    expect(await h.activeIds()).toEqual([keep]);

    const restored = await h.send(
      "POST",
      `/v1/snapshots/${snapshotId}/restore`,
      { mode: "replace", confirmTenantId: TENANT },
    );

    expect(restored.status).toBe(201);
    expect((await h.activeIds()).sort()).toEqual([a, b, keep].sort());
    for (const [index, id] of [a, b].entries()) {
      const memory = await h.graph.getMemory(id);
      expect(memory).toMatchObject({
        status: "active",
        content: before[index]?.content,
      });
      expect(memory?.forgottenAt).toBeUndefined();
      expect(memory?.forgetReason).toBeUndefined();
    }
  });

  test("partitions duplicates, unknown ids and already-forgotten ids", async () => {
    const h = await createHarness();
    const [a, b, old, keep] = (await h.remember(
      "Alpha heron note",
      "Bravo crane note",
      "Old egret note",
      "Delta stork note",
    )) as [string, string, string, string];
    const single = await h.send("DELETE", `/v1/memories/${old}`, {
      reason: "first reason",
    });
    expect(single.status).toBeLessThan(300);
    const oldBefore = await h.graph.getMemory(old);
    expect(oldBefore).toMatchObject({
      status: "forgotten",
      forgetReason: "first reason",
    });
    // A rewritten timestamp would otherwise land in the same millisecond.
    await new Promise((resolve) => setTimeout(resolve, 5));

    const response = await h.bulkForget({
      ids: [b, "mem_missing_one", old, b, a, "mem_missing_two", old, a],
      reason: "second reason",
    });

    expect(response.status).toBe(200);
    const body = (await response.json()) as BulkForgetBody;
    expect(body.forgotten).toEqual([b, a]);
    expect(body.alreadyForgotten).toEqual([old]);
    expect(body.notFound).toEqual(["mem_missing_one", "mem_missing_two"]);
    expect(body.vectorIndex).toMatchObject({ attempted: 2, deleted: 2 });

    const oldAfter = await h.graph.getMemory(old);
    expect(oldAfter?.forgottenAt).toBe(oldBefore?.forgottenAt);
    expect(oldAfter?.forgetReason).toBe("first reason");
    expect(oldAfter?.updatedAt).toBe(oldBefore?.updatedAt);
    expect(oldAfter).toEqual(oldBefore);

    expect(await h.activeIds()).toEqual([keep]);
    for (const id of [a, b]) {
      expect(await h.graph.getMemory(id)).toMatchObject({
        status: "forgotten",
        forgetReason: "second reason",
      });
    }
  });

  test("revokes every share grant and audits each one in batch", async () => {
    const h = await createHarness();
    const [a, b] = (await h.remember(
      "Alpha heron note",
      "Bravo crane note",
    )) as [string, string];
    const createdAt = "2026-01-01T00:00:00.000Z";
    h.sql.exec(
      `insert into memory_shares
       (share_id, memory_id, workspace_id, owner_membership_id, generation, request_id, created_at, revoked_at)
       values
       ('share_a_1', ?, 'ws', 'owner', 0, 'req_1', ?, null),
       ('share_a_2', ?, 'ws', 'owner', 0, 'req_2', ?, null),
       ('share_a_old', ?, 'ws', 'owner', 0, 'req_3', ?, '2026-01-02T00:00:00.000Z'),
       ('share_b_1', ?, 'ws', 'owner', 0, 'req_4', ?, null)`,
      a,
      createdAt,
      a,
      createdAt,
      a,
      createdAt,
      b,
      createdAt,
    );

    const response = await h.bulkForget({ ids: [a, b] });

    expect(response.status).toBe(200);
    const revoked = h.sql
      .exec<{ share_id: string; revoked_at: string | null }>(
        `select share_id, revoked_at from memory_shares order by share_id`,
      )
      .toArray();
    expect(revoked.find((row) => row.share_id === "share_a_old")?.revoked_at).toBe(
      "2026-01-02T00:00:00.000Z",
    );
    for (const row of revoked) expect(row.revoked_at).toBeTruthy();
    const audits = h.sql
      .exec<{ share_id: string; memory_id: string; event: string }>(
        `select share_id, memory_id, event from memory_share_audit order by share_id`,
      )
      .toArray();
    expect(audits).toEqual([
      { share_id: "share_a_1", memory_id: a, event: "memory_invalidated" },
      { share_id: "share_a_2", memory_id: a, event: "memory_invalidated" },
      { share_id: "share_b_1", memory_id: b, event: "memory_invalidated" },
    ]);
  });

  test("classifying and forgetting many ids uses a constant number of statements", async () => {
    const h = await createHarness();
    const ids = await h.remember(
      ...Array.from({ length: 60 }, (_, index) => `Heron batch note ${index}`),
    );

    const classifyExec = vi.spyOn(h.sql, "exec");
    const preview = await h.graph.classifyMemoriesForForget(ids);
    expect(preview).toEqual({
      live: ids,
      alreadyForgotten: [],
      notFound: [],
    });
    const classifyQueries = classifyExec.mock.calls.map(([query]) => query);
    expect(
      classifyQueries.filter((query) =>
        query.includes("select id, status from memories"),
      ),
    ).toHaveLength(1);
    expect(classifyExec.mock.calls.length).toBeLessThanOrEqual(2);
    classifyExec.mockRestore();

    const forgetExec = vi.spyOn(h.sql, "exec");
    const result = await h.graph.forgetMemories(ids, { reason: "batch" });
    expect(result).toEqual({
      forgotten: ids,
      alreadyForgotten: [],
      notFound: [],
    });
    const forgetQueries = forgetExec.mock.calls.map(([query]) => query);
    expect(
      forgetQueries.filter((query) =>
        query.includes("select id, rowid, status from memories"),
      ),
    ).toHaveLength(1);
    expect(
      forgetQueries.filter((query) => query.includes("update memories")),
    ).toHaveLength(1);
    expect(
      forgetQueries.filter((query) =>
        query.includes("delete from memories_search"),
      ),
    ).toHaveLength(1);
    expect(
      forgetQueries.filter((query) => query.includes("delete from memories_fts")),
    ).toHaveLength(1);
    expect(forgetExec.mock.calls.length).toBeLessThanOrEqual(8);
    for (const [, ...bindings] of forgetExec.mock.calls) {
      expect(bindings.length).toBeLessThanOrEqual(100);
    }
    forgetExec.mockRestore();
  });

  test("a request that would forget nothing takes no snapshot", async () => {
    const h = await createHarness();
    const [old, ...ids] = (await h.remember(
      "Old egret note",
      "Alpha heron note",
      "Bravo crane note",
    )) as [string, string, string];
    expect((await h.send("DELETE", `/v1/memories/${old}`)).status).toBeLessThan(
      300,
    );
    const oldBefore = await h.graph.getMemory(old);
    await new Promise((resolve) => setTimeout(resolve, 5));

    const response = await h.bulkForget({
      ids: ["mem_nope", old, "mem_nada", old],
      reason: "retry",
    });

    expect(response.status).toBe(200);
    const body = (await response.json()) as BulkForgetBody;
    expect(body.forgotten).toEqual([]);
    expect(body.alreadyForgotten).toEqual([old]);
    expect(body.notFound).toEqual(["mem_nope", "mem_nada"]);
    expect(body.vectorIndex).toEqual({
      attempted: 0,
      deleted: 0,
      vectorizeConfigured: true,
    });
    expect(body.safetySnapshot).toEqual({
      status: "skipped",
      reason: "nothing_to_forget",
    });
    expect(response.headers.get(SNAPSHOT_HEADER)).toBeNull();
    expect(response.headers.get(WARNING_HEADER)).toBeNull();
    expect(await h.graph.listSnapshots()).toEqual([]);
    expect(h.objects.size).toBe(0);
    expect(await h.graph.getMemory(old)).toEqual(oldBefore);
    await expectAllStillActive(h, ids);
  });

  test("a request that would forget nothing succeeds without snapshot storage", async () => {
    const h = await createHarness();
    const ids = await h.remember("Alpha heron note");
    delete (h.env as { MEMORY_EXPORTS?: unknown }).MEMORY_EXPORTS;

    const response = await h.bulkForget({ ids: ["mem_nope"] });

    expect(response.status).toBe(200);
    expect(((await response.json()) as BulkForgetBody).notFound).toEqual([
      "mem_nope",
    ]);
    await expectAllStillActive(h, ids);
  });

  describe("fails closed when the safety snapshot cannot be taken", () => {
    test("with no snapshot storage bound", async () => {
      const h = await createHarness();
      const ids = await h.remember("Alpha heron note", "Bravo crane note");
      delete (h.env as { MEMORY_EXPORTS?: unknown }).MEMORY_EXPORTS;

      const response = await h.bulkForget({ ids });

      expect(response.status).toBe(503);
      expect(response.headers.get(WARNING_HEADER)).toBe(
        "snapshot_storage_unavailable",
      );
      expect(response.headers.get(SNAPSHOT_HEADER)).toBeNull();
      const body = (await response.json()) as {
        error: string;
        message: string;
        safetySnapshot: SafetySnapshot;
      };
      expect(body.error).toBe("snapshot_storage_unavailable");
      expect(body.message).toContain("Nothing was forgotten");
      expect(body.safetySnapshot).toEqual({
        status: "failed",
        warning: "snapshot_storage_unavailable",
      });
      expect(body).not.toHaveProperty("forgotten");
      await expectAllStillActive(h, ids);
      expect(await h.graph.listSnapshots()).toEqual([]);
    });

    test("when writing the snapshot object fails", async () => {
      const h = await createHarness();
      const ids = await h.remember("Alpha heron note", "Bravo crane note");
      h.env.MEMORY_EXPORTS!.put = async () => {
        throw new Error("r2 down");
      };

      const response = await quietly(() => h.bulkForget({ ids }));

      expect(response.status).toBe(503);
      const warning = response.headers.get(WARNING_HEADER);
      expect(warning).toBeTruthy();
      expect(response.headers.get(SNAPSHOT_HEADER)).toBeNull();
      const body = (await response.json()) as {
        error: string;
        message: string;
        safetySnapshot: SafetySnapshot;
      };
      expect(body.error).toBe(warning ?? "");
      expect(body.message).toContain("Nothing was forgotten");
      expect(body.safetySnapshot).toEqual({ status: "failed", warning });
      expect(JSON.stringify(body)).not.toContain("r2 down");
      await expectAllStillActive(h, ids);
      expect(await h.graph.listSnapshots()).toEqual([]);
      expect(h.objects.size).toBe(0);
    });
  });

  describe("a graph whose snapshot could not be restored", () => {
    async function expectRefused(h: Harness, response: Response) {
      expect(response.status).toBe(409);
      const body = (await response.json()) as {
        error: string;
        message: string;
      };
      expect(body.error).toBe("safety_snapshot_unrestorable");
      expect(body.message).toContain("Nothing was changed");
      expect(response.headers.get(SNAPSHOT_HEADER)).toBeNull();
      expect(await h.graph.listSnapshots()).toEqual([]);
      expect(h.objects.size).toBe(0);
      return body;
    }

    test("over the restore cap is left alone", async () => {
      const h = await createHarness();
      const ids = await h.remember("Alpha heron note", "Bravo crane note");
      // Copies one real row 10,000 times: far cheaper than 10,000 creates,
      // and every copy is a row the snapshot export really reads.
      const columns = h.sql
        .exec<{ name: string }>("pragma table_info(memories)")
        .toArray()
        .map((column) => column.name);
      const selected = columns
        .map((name) => (name === "id" ? "'mem_fill_' || n.value" : `m.${name}`))
        .join(", ");
      h.sql.exec(`
        insert into memories (${columns.join(", ")})
        with recursive n(value) as (
          select 1 union all select value + 1 from n where value < 10000
        )
        select ${selected} from n, memories m where m.id = '${ids[0]}'
      `);
      expect(await h.graph.countMemories(true)).toBe(10_002);

      const response = await quietly(() => h.bulkForget({ ids }));

      const body = await expectRefused(h, response);
      expect(body.message).toContain("10002 memories");
      for (const id of ids) {
        const memory = await h.graph.getMemory(id);
        expect(memory?.status).toBe("active");
        expect(memory?.forgottenAt).toBeUndefined();
        expect(await h.hasVector(id)).toBe(true);
      }
      expect(await h.graph.countMemories(false)).toBe(10_002);
    }, 30_000);

    test("with records that fail restore validation is left alone", async () => {
      const h = await createHarness();
      const ids = await h.remember("Alpha heron note", "Bravo crane note");
      h.sql.exec("update memories set confidence = 5");

      const response = await quietly(() => h.bulkForget({ ids }));

      await expectRefused(h, response);
      for (const id of ids) {
        expect((await h.graph.getMemory(id))?.status).toBe("active");
        expect(await h.hasVector(id)).toBe(true);
      }
    });
  });

  test("in a sandbox skips the snapshot and still forgets", async () => {
    const h = await createHarness();
    const [a, keep] = (await h.remember(
      "Alpha heron note",
      "Delta stork note",
    )) as [string, string];
    const created = await h.send("POST", "/v1/sandboxes", {
      name: "experiment",
    });
    expect(created.status).toBe(201);
    const sandbox = (await created.json()) as { id: string };
    const inSandbox = { "x-openmemory-sandbox": sandbox.id };
    // The sandbox starts as a copy of the parent graph.
    expect((await h.activeIds(inSandbox)).sort()).toEqual([a, keep].sort());
    const snapshotsBefore = await h.graph.listSnapshots();
    const sandboxSnapshotsBefore = await h.sandbox.graph.listSnapshots();
    const objectsBefore = [...h.objects.keys()].sort();

    const response = await h.bulkForget({ ids: [a] }, inSandbox);

    expect(response.status).toBe(200);
    const body = (await response.json()) as BulkForgetBody;
    expect(body.forgotten).toEqual([a]);
    expect(body.safetySnapshot).toEqual({
      status: "skipped",
      reason: "sandbox",
    });
    expect(response.headers.get(SNAPSHOT_HEADER)).toBeNull();
    expect(response.headers.get(WARNING_HEADER)).toBeNull();
    expect(await h.graph.listSnapshots()).toEqual(snapshotsBefore);
    expect(await h.sandbox.graph.listSnapshots()).toEqual(
      sandboxSnapshotsBefore,
    );
    expect([...h.objects.keys()].sort()).toEqual(objectsBefore);

    // Forgotten inside the sandbox only; the parent graph is untouched.
    expect(await h.activeIds(inSandbox)).toEqual([keep]);
    expect((await h.sandbox.graph.getMemory(a))?.status).toBe("forgotten");
    expect((await h.graph.getMemory(a))?.status).toBe("active");
    expect((await h.activeIds()).sort()).toEqual([a, keep].sort());
  });

  test("an empty graph reports the ids as not found and takes no snapshot", async () => {
    const h = await createHarness();

    const response = await h.bulkForget({ ids: ["mem_nope"] });

    expect(response.status).toBe(200);
    const body = (await response.json()) as BulkForgetBody;
    expect(body).toMatchObject({
      forgotten: [],
      alreadyForgotten: [],
      notFound: ["mem_nope"],
      safetySnapshot: { status: "skipped" },
    });
    expect(response.headers.get(SNAPSHOT_HEADER)).toBeNull();
    expect(response.headers.get(WARNING_HEADER)).toBeNull();
    expect(await h.graph.listSnapshots()).toEqual([]);
    expect(h.objects.size).toBe(0);
  });

  describe("refuses an invalid body and forgets nothing", () => {
    const tooMany = Array.from({ length: 1_001 }, (_, index) => `mem_${index}`);

    test.each<[string, (ids: string[]) => unknown]>([
      ["no ids", () => ({ ids: [] })],
      ["1001 ids", (ids) => ({ ids: [...ids, ...tooMany].slice(0, 1_001) })],
      ["an empty id", (ids) => ({ ids: [...ids, ""] })],
      [
        "an id over 200 characters",
        (ids) => ({ ids: [...ids, "m".repeat(201)] }),
      ],
      ["a missing ids field", () => ({ reason: "no ids here" })],
      ["ids that are not strings", (ids) => ({ ids: [...ids, 7] })],
      ["an empty reason", (ids) => ({ ids, reason: "" })],
      [
        "a reason over 500 characters",
        (ids) => ({ ids, reason: "r".repeat(501) }),
      ],
    ])("%s", async (_name, build) => {
      const h = await createHarness();
      const ids = await h.remember("Alpha heron note", "Bravo crane note");

      const response = await quietly(() => h.bulkForget(build(ids)));

      // Body validation answers 422 on every route of this API (see
      // api-errors.integration.test.ts), not the ZodError 400 invalid_request.
      expect(response.status).toBe(422);
      expect(await response.json()).toMatchObject({ type: "validation" });
      await expectAllStillActive(h, ids);
      expect(await h.graph.listSnapshots()).toEqual([]);
      expect(h.objects.size).toBe(0);
    });

    test("while 1000 ids and a 200 character id are accepted", async () => {
      const h = await createHarness();
      const [a] = (await h.remember("Alpha heron note")) as [string];
      const filler = Array.from({ length: 998 }, (_, index) => `mem_${index}`);
      const longest = "m".repeat(200);

      const response = await h.bulkForget({ ids: [a, longest, ...filler] });

      expect(response.status).toBe(200);
      const body = (await response.json()) as BulkForgetBody;
      expect(body.forgotten).toEqual([a]);
      expect(body.notFound).toEqual([longest, ...filler]);
    });
  });

  test("takes a fresh snapshot for every request, never a reused one", async () => {
    const h = await createHarness();
    const [a, b, c] = (await h.remember(
      "Alpha heron note",
      "Bravo crane note",
      "Charlie ibis note",
    )) as [string, string, string];
    const versionBefore = await h.graph.getGraphVersion();
    const [rowBefore] = h.sql
      .exec<{ updated_at: string }>(
        `select updated_at from memories where id = '${a}'`,
      )
      .toArray();

    const first = await h.bulkForget({ ids: [a] });
    // Puts the row back exactly as the first snapshot saw it, so the graph
    // version matches again: the case a debounced trigger would answer with
    // the first snapshot instead of taking a new one.
    h.sql.exec(`
      update memories
      set status = 'active', is_latest = 1, forgotten_at = null,
        forget_reason = null, updated_at = '${rowBefore?.updated_at}'
      where id = '${a}'
    `);
    expect(await h.graph.getGraphVersion()).toBe(versionBefore);
    const second = await h.bulkForget({ ids: [a] });
    const third = await h.bulkForget({ ids: [b] });

    const snapshotIds: string[] = [];
    for (const response of [first, second, third]) {
      expect(response.status).toBe(200);
      const body = (await response.json()) as BulkForgetBody;
      expect(body.safetySnapshot.status).toBe("created");
      expect(response.headers.get(SNAPSHOT_HEADER)).toBe(
        body.safetySnapshot.snapshotId ?? null,
      );
      snapshotIds.push(body.safetySnapshot.snapshotId ?? "");
    }
    expect(new Set(snapshotIds).size).toBe(3);
    const recorded = await h.bulkForgetSnapshots();
    expect(recorded.map((row) => row.id).sort()).toEqual(
      [...snapshotIds].sort(),
    );
    expect(await h.graph.listSnapshots()).toHaveLength(3);
    for (const id of snapshotIds) {
      expect(h.objects.has(`${TENANT}/snapshots/${id}.json`)).toBe(true);
    }

    // Each snapshot holds the graph as it stood before its own request.
    const statusIn = (snapshotId: string, memoryId: string) => {
      const stored = JSON.parse(
        h.objects.get(`${TENANT}/snapshots/${snapshotId}.json`) ?? "{}",
      ) as { memories?: ListedMemory[] };
      return stored.memories?.find((memory) => memory.id === memoryId)?.status;
    };
    expect(statusIn(snapshotIds[0] ?? "", a)).toBe("active");
    expect(statusIn(snapshotIds[1] ?? "", a)).toBe("active");
    expect(statusIn(snapshotIds[2] ?? "", a)).toBe("forgotten");
    expect(statusIn(snapshotIds[2] ?? "", b)).toBe("active");
    expect(await h.activeIds()).toEqual([c]);
  });

  test("a failure part way through the batch forgets none of it", async () => {
    const h = await createHarness();
    const [a, b, c] = (await h.remember(
      "Alpha heron note",
      "Bravo crane note",
      "Charlie ibis note",
    )) as [string, string, string];
    // The second of three writes fails inside the graph's own transaction.
    h.sql.exec(`
      create trigger fail_second_forget before update on memories
      when new.id = '${b}' and new.status = 'forgotten'
      begin select raise(abort, 'forced_forget_failure'); end;
    `);

    const response = await quietly(() => h.bulkForget({ ids: [a, b, c] }));

    expect(response.status).toBeGreaterThanOrEqual(500);
    expect(await response.text()).not.toContain("forced_forget_failure");
    await expectAllStillActive(h, [a, b, c]);

    // The graph is still usable, and the same request works once unblocked.
    h.sql.exec("drop trigger fail_second_forget");
    const retried = await h.bulkForget({ ids: [a, b, c] });
    expect(retried.status).toBe(200);
    expect(((await retried.json()) as BulkForgetBody).forgotten).toEqual([
      a,
      b,
      c,
    ]);
    expect(await h.activeIds()).toEqual([]);
  });

  describe("authentication", () => {
    test("a request with no identity is refused", async () => {
      const h = await createHarness();
      const ids = await h.remember("Alpha heron note", "Bravo crane note");

      const response = await h.bulkForget(
        { ids },
        { "x-openmemory-user-id": "" },
      );

      expect(response.status).toBe(401);
      await expectAllStillActive(h, ids);
      expect(await h.graph.listSnapshots()).toEqual([]);
    });

    test("a header tenant is refused away from localhost", async () => {
      const h = await createHarness();
      const ids = await h.remember("Alpha heron note", "Bravo crane note");

      const response = await quietly(() =>
        h.bulkForget({ ids }, {}, "https://openmemory.test"),
      );

      expect(response.status).toBe(401);
      await expectAllStillActive(h, ids);
      expect(await h.graph.listSnapshots()).toEqual([]);
    });

    test("a wrong API token is refused", async () => {
      const h = await createHarness();
      const ids = await h.remember("Alpha heron note", "Bravo crane note");
      (h.env as { OPENMEMORY_API_TOKEN?: string }).OPENMEMORY_API_TOKEN =
        "right-token";

      const response = await quietly(() =>
        h.bulkForget({ ids }, { authorization: "Bearer wrong-token" }),
      );

      expect(response.status).toBe(401);
      delete (h.env as { OPENMEMORY_API_TOKEN?: string }).OPENMEMORY_API_TOKEN;
      await expectAllStillActive(h, ids);
      expect(await h.graph.listSnapshots()).toEqual([]);
    });

    test("an OAuth access token with write scope is refused", async () => {
      const h = await createHarness();
      const ids = await h.remember("Alpha heron note", "Bravo crane note");
      const origin = "https://openmemory.test";
      const issuedAt = Math.floor(Date.now() / 1000) - 10;
      const keys = await generateKeyPair("EdDSA");
      const publicKey = JSON.stringify(await exportJWK(keys.publicKey));
      // Real signature and a real grant for the same tenant the memories
      // belong to; D1 is a local double, as in v1-bearer-auth.test.ts.
      const bearer = await new SignJWT({
        tenantId: TENANT,
        grantId: "grant-A",
        grantVersion: "version-A",
        azp: "client-A",
        scope: "memory:read memory:write",
      })
        .setProtectedHeader({ alg: "EdDSA", kid: "test-key" })
        .setSubject(TENANT)
        .setIssuer(`${origin}/api/auth`)
        .setAudience(`${origin}/mcp`)
        .setIssuedAt(issuedAt)
        .setExpirationTime(issuedAt + 3600)
        .sign(keys.privateKey);
      Object.assign(h.env, {
        BETTER_AUTH_URL: origin,
        OPENMEMORY_AUTH_ALLOWED_EMAILS: "member@example.test",
        AUTH_DB: {
          prepare(sql: string) {
            if (sql.toLowerCase().includes("email_verified")) {
              return {
                bind: () => ({
                  first: async () => ({
                    email: "member@example.test",
                    email_verified: 1,
                  }),
                  raw: async () => [["member@example.test", 1]],
                }),
              };
            }
            if (sql.includes('from "jwks"')) {
              return {
                bind() {
                  return this;
                },
                raw: async () => [["test-key", publicKey]],
              };
            }
            if (sql.includes('from "oauth_consent"')) {
              return {
                bind: () => ({
                  raw: async () => [
                    [
                      "grant-A",
                      "version-A",
                      0,
                      JSON.stringify(["memory:read", "memory:write"]),
                      issuedAt - 1,
                    ],
                  ],
                }),
              };
            }
            return { bind: () => ({ raw: async () => [] }) };
          },
        },
      });
      const asToken = {
        authorization: `Bearer ${bearer}`,
        "x-openmemory-user-id": "",
      };

      // The token is good: the same caller may forget one memory with it.
      const listed = await quietly(() =>
        h.send("GET", "/v1/memories", undefined, asToken, origin),
      );
      expect(listed.status).toBe(200);
      expect(
        ((await listed.json()) as ListedMemory[]).map((memory) => memory.id),
      ).toEqual(expect.arrayContaining(ids));

      const response = await quietly(() =>
        h.bulkForget({ ids }, asToken, origin),
      );

      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({
        error: "session_required",
      });
      const env = h.env as unknown as Record<string, unknown>;
      delete env.AUTH_DB;
      delete env.BETTER_AUTH_URL;
      delete env.OPENMEMORY_AUTH_ALLOWED_EMAILS;
      await expectAllStillActive(h, ids);
      expect(await h.graph.listSnapshots()).toEqual([]);
    });
  });
});
