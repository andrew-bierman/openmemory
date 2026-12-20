import {
  type GraphExportPayload,
  PLAN_LIMITS,
  type PlanLimits,
  sandboxTenantId,
} from "@openmemory/core";
import { describe, expect, test, vi } from "vitest";
import type { Env } from "../src/env";
import { PlanQuotaError } from "../src/plans";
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
}));

const { MemoryGraph } = await import("../src/memory-graph");
const {
  AUTO_SNAPSHOT_DEBOUNCE_MS,
  createManualSnapshot,
  createSandbox,
  deleteSandbox,
  deleteSnapshot,
  deleteTenantSnapshotsAndSandboxes,
  promoteSandbox,
  resolveSandboxTarget,
  restoreSnapshot,
  safetySnapshotHeaders,
  shouldSnapshotDreamApply,
  takeSafetySnapshot,
} = await import("../src/snapshots");
const { RouteError } = await import("../src/graph-import");
const { corsHeaders } = await import("../src/cors");

type Graph = InstanceType<typeof MemoryGraph>;

function createFakeR2() {
  const objects = new Map<string, string>();
  return {
    objects,
    bucket: {
      async put(key: string, body: string) {
        objects.set(key, body);
      },
      async get(key: string) {
        const body = objects.get(key);
        return body === undefined ? null : { text: async () => body };
      },
      async delete(keys: string | string[]) {
        for (const key of Array.isArray(keys) ? keys : [keys]) {
          objects.delete(key);
        }
      },
      async list({ prefix }: { prefix: string }) {
        return {
          objects: [...objects.keys()]
            .filter((key) => key.startsWith(prefix))
            .map((key) => ({ key })),
          truncated: false,
        };
      },
    },
  };
}

async function createHarness(
  options: { r2?: boolean; vectors?: boolean } = {},
) {
  const graphs = new Map<string, Graph>();
  const r2 = createFakeR2();
  const upserts: Array<{ id: string; metadata: Record<string, unknown> }> = [];
  const getGraph = async (name: string) => {
    let graph = graphs.get(name);
    if (!graph) {
      graph = (await createLocalMemoryGraph(MemoryGraph)).graph;
      graphs.set(name, graph);
    }
    return graph;
  };
  // Pre-create graphs lazily through a synchronous facade for the namespace.
  const env = {
    MEMORY_GRAPHS: {
      idFromName: (name: string) => name,
      get: (name: string) => {
        const graph = graphs.get(name);
        if (!graph) throw new Error(`graph ${name} was not prepared`);
        return graph;
      },
    },
    ...(options.r2 === false ? {} : { MEMORY_EXPORTS: r2.bucket }),
    ...(options.vectors
      ? {
          EMBEDDING_MODEL: "@cf/test/embed",
          AI: { run: async () => ({ data: [[0.1, 0.2, 0.3]] }) },
          MEMORY_VECTORS: {
            upsert: async (
              vectors: Array<{ id: string; metadata: Record<string, unknown> }>,
            ) => {
              upserts.push(...vectors);
            },
            deleteByIds: async () => ({}),
            query: async () => ({ matches: [] }),
          },
        }
      : {}),
  } as unknown as Env;
  return { env, graphs, getGraph, r2, upserts };
}

const FREE: PlanLimits = PLAN_LIMITS.free;
const PRO: PlanLimits = PLAN_LIMITS.pro;

async function seed(graph: Graph, contents: string[]) {
  const created = [];
  for (const content of contents) {
    created.push(await graph.createMemory({ content, tags: ["seed"] }));
  }
  return created;
}

async function activeContents(graph: Graph) {
  return (await graph.listMemories(100, false)).map((m) => m.content).sort();
}

describe("named snapshots", () => {
  test("create, list, restore round-trip and delete", async () => {
    const h = await createHarness();
    const graph = await h.getGraph("user-a");
    await seed(graph, ["alpha fact", "beta fact"]);

    const snapshot = await createManualSnapshot({
      env: h.env,
      tenantId: "user-a",
      graph,
      plan: "pro",
      limits: PRO,
      label: "before cleanup",
    });
    expect(snapshot).toMatchObject({
      label: "before cleanup",
      reason: "manual",
      memoryCount: 2,
      edgeCount: expect.any(Number),
    });
    expect(snapshot).not.toHaveProperty("r2Key");
    expect(h.r2.objects.has(`user-a/snapshots/${snapshot.id}.json`)).toBe(true);
    const stored = JSON.parse(
      h.r2.objects.get(`user-a/snapshots/${snapshot.id}.json`) ?? "{}",
    ) as GraphExportPayload;
    expect(stored.version).toBe(1);
    expect(stored.memories).toHaveLength(2);

    // Experiment: forget one memory and add another.
    const [first] = await graph.listMemories(10, false);
    await graph.forgetMemory(first.id, { reason: "experiment" });
    await seed(graph, ["gamma experiment"]);
    expect(await activeContents(graph)).not.toEqual([
      "alpha fact",
      "beta fact",
    ]);

    const preview = await restoreSnapshot({
      env: h.env,
      tenantId: "user-a",
      graph,
      plan: "pro",
      limits: PRO,
      snapshotId: snapshot.id,
      preview: true,
      mode: "replace",
      conflictPolicy: "skip",
    });
    expect(preview.kind).toBe("preview");
    expect(preview.body).toMatchObject({
      preview: true,
      incoming: { memories: 2 },
    });
    // Preview leaves the graph untouched.
    expect(await activeContents(graph)).toContain("gamma experiment");

    const restored = await restoreSnapshot({
      env: h.env,
      tenantId: "user-a",
      graph,
      plan: "pro",
      limits: PRO,
      snapshotId: snapshot.id,
      preview: false,
      mode: "replace",
      conflictPolicy: "skip",
    });
    expect(restored.kind).toBe("applied");
    expect(await activeContents(graph)).toEqual(["alpha fact", "beta fact"]);
    // The pre-restore state was captured as an automatic safety snapshot.
    expect(
      restored.kind === "applied" && restored.safetySnapshot,
    ).toMatchObject({ status: "created" });
    const listed = await graph.listSnapshots();
    expect(listed.map((row) => row.reason).sort()).toEqual(["auto", "manual"]);
    expect(listed.find((row) => row.reason === "auto")).toMatchObject({
      trigger: "snapshot_restore",
      memoryCount: 3,
    });

    await deleteSnapshot(h.env, graph, snapshot.id);
    expect(h.r2.objects.has(`user-a/snapshots/${snapshot.id}.json`)).toBe(
      false,
    );
    await expect(deleteSnapshot(h.env, graph, snapshot.id)).rejects.toThrow(
      RouteError,
    );
    await expect(
      deleteSnapshot(h.env, graph, "snap_../../user-b"),
    ).rejects.toMatchObject({ status: 404 });
  });

  test("manual snapshots respect the plan cap; automatic ones do not count", async () => {
    const h = await createHarness();
    const graph = await h.getGraph("user-a");
    await seed(graph, ["only memory"]);
    for (let i = 0; i < FREE.maxSnapshots; i += 1) {
      await createManualSnapshot({
        env: h.env,
        tenantId: "user-a",
        graph,
        plan: "free",
        limits: FREE,
      });
    }
    const auto = await takeSafetySnapshot({
      env: h.env,
      tenantId: "user-a",
      graph,
      limits: FREE,
      trigger: "tenant_purge",
    });
    expect(auto.status).toBe("created");
    const error = await createManualSnapshot({
      env: h.env,
      tenantId: "user-a",
      graph,
      plan: "free",
      limits: FREE,
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(PlanQuotaError);
    expect(error).toMatchObject({
      code: "snapshot_limit_exceeded",
      limit: FREE.maxSnapshots,
      used: FREE.maxSnapshots,
    });
  });

  test("manual snapshots fail clearly without R2", async () => {
    const h = await createHarness({ r2: false });
    const graph = await h.getGraph("user-a");
    await expect(
      createManualSnapshot({
        env: h.env,
        tenantId: "user-a",
        graph,
        plan: "pro",
        limits: PRO,
      }),
    ).rejects.toMatchObject({
      status: 503,
      code: "snapshot_storage_unavailable",
    });
  });
});

describe("automatic safety snapshots", () => {
  test("debounce within the window, then retain only the newest automatic snapshots", async () => {
    const h = await createHarness();
    const graph = await h.getGraph("user-a");
    await seed(graph, ["keep me"]);
    const start = Date.parse("2026-12-01T00:00:00.000Z");
    const limits = {
      ...FREE,
      autoSnapshotRetention: 2,
    } as unknown as PlanLimits;

    const first = await takeSafetySnapshot({
      env: h.env,
      tenantId: "user-a",
      graph,
      limits,
      trigger: "import_replace",
      now: start,
    });
    const second = await takeSafetySnapshot({
      env: h.env,
      tenantId: "user-a",
      graph,
      limits,
      trigger: "dream_apply",
      now: start + AUTO_SNAPSHOT_DEBOUNCE_MS - 1,
    });
    expect(first.status).toBe("created");
    expect(second).toEqual({
      status: "reused",
      snapshotId: first.status === "created" ? first.snapshotId : "",
      createdAt: new Date(start).toISOString(),
    });
    expect(safetySnapshotHeaders(second)).toEqual({
      "x-openmemory-safety-snapshot":
        first.status === "created" ? first.snapshotId : "",
    });

    for (let i = 1; i <= 3; i += 1) {
      const next = await takeSafetySnapshot({
        env: h.env,
        tenantId: "user-a",
        graph,
        limits,
        trigger: "tenant_purge",
        now: start + i * (AUTO_SNAPSHOT_DEBOUNCE_MS + 1),
      });
      expect(next.status).toBe("created");
    }
    const autos = await graph.listSnapshots();
    expect(autos).toHaveLength(2);
    expect(
      [...h.r2.objects.keys()].filter((key) => key.includes("/snapshots/")),
    ).toHaveLength(2);
    expect(autos.map((row) => row.id)).not.toContain(
      first.status === "created" ? first.snapshotId : "",
    );
  });

  test("fails open with a warning when R2 is unavailable and skips empty graphs and sandboxes", async () => {
    const noR2 = await createHarness({ r2: false });
    const graph = await noR2.getGraph("user-a");
    await seed(graph, ["something"]);
    const failed = await takeSafetySnapshot({
      env: noR2.env,
      tenantId: "user-a",
      graph,
      limits: FREE,
      trigger: "tenant_purge",
    });
    expect(failed).toEqual({
      status: "failed",
      warning: "snapshot_storage_unavailable",
    });
    expect(safetySnapshotHeaders(failed)).toEqual({
      "x-openmemory-safety-snapshot-warning": "snapshot_storage_unavailable",
    });

    const throwing = await createHarness();
    const throwingGraph = await throwing.getGraph("user-a");
    await seed(throwingGraph, ["something"]);
    throwing.r2.bucket.put = async () => {
      throw new Error("r2 down");
    };
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(
      await takeSafetySnapshot({
        env: throwing.env,
        tenantId: "user-a",
        graph: throwingGraph,
        limits: FREE,
        trigger: "import_replace",
      }),
    ).toEqual({ status: "failed", warning: "snapshot_write_failed" });
    errorSpy.mockRestore();

    const empty = await createHarness();
    const emptyGraph = await empty.getGraph("user-a");
    expect(
      await takeSafetySnapshot({
        env: empty.env,
        tenantId: "user-a",
        graph: emptyGraph,
        limits: FREE,
        trigger: "tenant_purge",
      }),
    ).toEqual({ status: "skipped", reason: "empty_graph" });
    expect(
      await takeSafetySnapshot({
        env: empty.env,
        tenantId: "user-a~sbx-abcdef123456",
        graph: emptyGraph,
        limits: FREE,
        trigger: "tenant_purge",
        isSandbox: true,
      }),
    ).toEqual({ status: "skipped", reason: "sandbox" });
  });

  test("dream applies snapshot for large batches or any merge/archive proposal", () => {
    const link = { kind: "link_memories" };
    expect(shouldSnapshotDreamApply([link])).toBe(false);
    expect(
      shouldSnapshotDreamApply(Array.from({ length: 9 }, () => link)),
    ).toBe(false);
    expect(
      shouldSnapshotDreamApply(Array.from({ length: 10 }, () => link)),
    ).toBe(true);
    expect(shouldSnapshotDreamApply([{ kind: "merge_duplicate" }])).toBe(true);
    expect(shouldSnapshotDreamApply([{ kind: "supersede_outdated" }])).toBe(
      true,
    );
  });

  test("tenant purge keeps snapshot and sandbox registries; retirement clears them", async () => {
    const h = await createHarness();
    const graph = await h.getGraph("user-a");
    await seed(graph, ["will be purged"]);
    const safety = await takeSafetySnapshot({
      env: h.env,
      tenantId: "user-a",
      graph,
      limits: FREE,
      trigger: "tenant_purge",
    });
    await graph.createSandboxRecord(
      { id: "abcdef123456", name: "x", createdAt: new Date().toISOString() },
      1,
    );
    await graph.purgeTenantData();
    expect(await graph.listMemories(10, false)).toHaveLength(0);
    expect((await graph.listSnapshots()).map((row) => row.id)).toEqual([
      safety.status === "created" ? safety.snapshotId : "",
    ]);
    expect(await graph.listSandboxes()).toHaveLength(1);
    await graph.purgeTenantData(true);
    expect(await graph.listSnapshots()).toHaveLength(0);
    expect(await graph.listSandboxes()).toHaveLength(0);
  });
});

describe("sandboxes", () => {
  async function createForkedHarness(limits: PlanLimits = PRO) {
    const h = await createHarness({ vectors: true });
    const parent = await h.getGraph("user-a");
    await seed(parent, ["parent original memory about kayaks"]);
    // Prepare the derived graph the sandbox id will resolve to.
    const originalCreate = parent.createSandboxRecord.bind(parent);
    parent.createSandboxRecord = async (input, max) => {
      await h.getGraph(sandboxTenantId("user-a", input.id));
      return originalCreate(input, max);
    };
    const sandbox = await createSandbox({
      env: h.env,
      tenantId: "user-a",
      graph: parent,
      plan: limits === PRO ? "pro" : "free",
      limits,
      name: "experiment",
    });
    const child = h.graphs.get(sandbox.tenantId) as Graph;
    return { ...h, parent, sandbox, child };
  }

  test("forks the parent graph into an isolated tenant", async () => {
    const h = await createForkedHarness();
    expect(h.sandbox).toMatchObject({
      name: "experiment",
      tenantId: `user-a~sbx-${h.sandbox.id}`,
      seededMemoryCount: 1,
      semanticIndex: { indexed: 1, pending: 0 },
    });
    expect(await activeContents(h.child)).toEqual([
      "parent original memory about kayaks",
    ]);

    await seed(h.child, ["sandbox only memory about rockets"]);
    await seed(h.parent, ["parent only memory about gardens"]);

    const parentHits = await h.parent.search({ q: "rockets", limit: 10 });
    expect(parentHits.map((hit) => hit.content)).not.toContain(
      "sandbox only memory about rockets",
    );
    const childHits = await h.child.search({ q: "gardens", limit: 10 });
    expect(childHits.map((hit) => hit.content)).not.toContain(
      "parent only memory about gardens",
    );
    expect(
      (await h.child.search({ q: "rockets", limit: 10 })).map(
        (hit) => hit.content,
      ),
    ).toContain("sandbox only memory about rockets");

    // Seed vectors are partitioned under the sandbox tenant, never the parent.
    expect(h.upserts.length).toBeGreaterThan(0);
    for (const vector of h.upserts) {
      expect(String(vector.metadata.tenantId)).toContain(h.sandbox.tenantId);
    }
  });

  test("resolves only sandboxes registered to the caller", async () => {
    const h = await createForkedHarness();
    const other = await h.getGraph("user-b");
    expect(
      await resolveSandboxTarget(h.env, other, "user-b", h.sandbox.id),
    ).toEqual({ ok: false, error: "sandbox_not_found" });
    expect(
      await resolveSandboxTarget(h.env, h.parent, "user-a", "../user-b"),
    ).toEqual({ ok: false, error: "invalid_sandbox" });
    const resolved = await resolveSandboxTarget(
      h.env,
      h.parent,
      "user-a",
      h.sandbox.id.toUpperCase(),
    );
    expect(resolved).toMatchObject({ ok: true, tenantId: h.sandbox.tenantId });
  });

  test("caps sandboxes per plan", async () => {
    const h = await createForkedHarness(FREE);
    const error = await createSandbox({
      env: h.env,
      tenantId: "user-a",
      graph: h.parent,
      plan: "free",
      limits: FREE,
      name: "second",
    }).catch((caught: unknown) => caught);
    expect(error).toMatchObject({
      code: "sandbox_limit_exceeded",
      limit: FREE.maxSandboxes,
    });
  });

  test("promote previews without mutating, then merges sandbox work into the parent", async () => {
    const h = await createForkedHarness();
    await seed(h.child, ["sandbox discovery worth keeping"]);

    const preview = await promoteSandbox({
      env: h.env,
      tenantId: "user-a",
      graph: h.parent,
      plan: "pro",
      limits: PRO,
      sandboxId: h.sandbox.id,
      preview: true,
      conflictPolicy: "skip",
    });
    expect(preview.kind).toBe("preview");
    expect(preview.body).toMatchObject({
      preview: true,
      mode: "merge",
      impact: { memoriesImported: 1 },
    });
    expect(await activeContents(h.parent)).not.toContain(
      "sandbox discovery worth keeping",
    );

    const applied = await promoteSandbox({
      env: h.env,
      tenantId: "user-a",
      graph: h.parent,
      plan: "pro",
      limits: PRO,
      sandboxId: h.sandbox.id,
      preview: false,
      conflictPolicy: "skip",
    });
    expect(applied.kind).toBe("applied");
    expect(applied.body).toMatchObject({
      mode: "merge",
      memoriesImported: 1,
      safetySnapshot: { status: "created" },
    });
    expect(await activeContents(h.parent)).toContain(
      "sandbox discovery worth keeping",
    );
    await expect(
      promoteSandbox({
        env: h.env,
        tenantId: "user-a",
        graph: h.parent,
        plan: "pro",
        limits: PRO,
        sandboxId: "000000000000",
        preview: true,
        conflictPolicy: "skip",
      }),
    ).rejects.toMatchObject({ status: 404 });
  });

  test("delete retires the sandbox graph and frees the slot", async () => {
    const h = await createForkedHarness(FREE);
    const deleted = await deleteSandbox({
      env: h.env,
      tenantId: "user-a",
      graph: h.parent,
      sandboxId: h.sandbox.id,
    });
    expect(deleted).toMatchObject({ deleted: true, memoriesDeleted: 1 });
    expect(await h.parent.listSandboxes()).toHaveLength(0);
    await expect(
      h.child.createMemory({ content: "late write" }),
    ).rejects.toThrow("tenant_deleted");
    await expect(
      deleteSandbox({
        env: h.env,
        tenantId: "user-a",
        graph: h.parent,
        sandboxId: h.sandbox.id,
      }),
    ).rejects.toMatchObject({ status: 404 });
  });

  test("account deletion removes every sandbox and snapshot object", async () => {
    const h = await createForkedHarness();
    await createManualSnapshot({
      env: h.env,
      tenantId: "user-a",
      graph: h.parent,
      plan: "pro",
      limits: PRO,
    });
    const result = await deleteTenantSnapshotsAndSandboxes(
      h.env,
      h.parent,
      "user-a",
    );
    expect(result).toMatchObject({
      sandboxesDeleted: 1,
      sandboxErrors: 0,
      snapshots: { deleted: 1 },
    });
    expect(
      [...h.r2.objects.keys()].filter((key) => key.startsWith("user-a/")),
    ).toEqual([]);
    expect(await h.child.listMemories(10, false)).toHaveLength(0);
  });
});

test("browser clients may send the sandbox header and read safety snapshot headers", () => {
  const origin = "https://app.openmemory.test";
  const headers = corsHeaders(
    new Request(`${origin}/v1/memories`, {
      method: "OPTIONS",
      headers: { origin },
    }),
    {} as Env,
  );
  const split = (name: string) =>
    (headers.get(name) ?? "").split(",").map((value) => value.trim());
  expect(split("access-control-allow-headers")).toContain(
    "x-openmemory-sandbox",
  );
  expect(split("access-control-expose-headers")).toEqual(
    expect.arrayContaining([
      "x-openmemory-safety-snapshot",
      "x-openmemory-safety-snapshot-warning",
    ]),
  );
});
