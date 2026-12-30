import {
  type GraphExportPayload,
  GraphExportPayloadSchema,
  MAX_LENSES,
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
  changedSinceFork,
  SANDBOX_SEED_INDEX_LIMIT,
} = await import("../src/snapshots");
const { enforceDailyQuota, enforceWriteQuota } = await import("../src/plans");
const { createAndIndexMemory } = await import("../src/memory-lifecycle");
const { prepareGraphImport, executeGraphImport } =
  await import("../src/graph-import");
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

  test("a graph too large to restore blocks the change instead of saving a useless snapshot", async () => {
    const h = await createHarness();
    const graph = await h.getGraph("user-a");
    await seed(graph, ["something"]);
    const exported = await graph.exportGraph();
    vi.spyOn(graph, "exportGraph").mockResolvedValue({
      ...exported,
      memories: Array.from({ length: 10_001 }, (_, index) => ({
        ...exported.memories[0]!,
        id: `mem_${index}`,
      })),
    });
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(
      takeSafetySnapshot({
        env: h.env,
        tenantId: "user-a",
        graph,
        limits: PRO,
        trigger: "dream_apply",
      }),
    ).rejects.toMatchObject({
      status: 409,
      code: "safety_snapshot_unrestorable",
      message: expect.stringContaining("10001 memories"),
    });
    errorSpy.mockRestore();
    expect(await graph.listSnapshots()).toEqual([]);
  });

  test("more edges than a restore accepts also blocks the change", async () => {
    const h = await createHarness();
    const graph = await h.getGraph("user-a");
    await seed(graph, ["something"]);
    const exported = await graph.exportGraph();
    const id = exported.memories[0]!.id;
    vi.spyOn(graph, "exportGraph").mockResolvedValue({
      ...exported,
      edges: Array.from({ length: 50_001 }, () => ({
        sourceId: id,
        targetId: id,
        relationship: "relates_to" as const,
        weight: 0.5,
        metadata: {},
        createdAt: exported.exportedAt,
        updatedAt: exported.exportedAt,
      })),
    });
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(
      takeSafetySnapshot({
        env: h.env,
        tenantId: "user-a",
        graph,
        limits: PRO,
        trigger: "dream_apply",
      }),
    ).rejects.toMatchObject({
      code: "safety_snapshot_unrestorable",
      message: expect.stringContaining("50001 edges"),
    });
    errorSpy.mockRestore();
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

const PLUGIN_SECRET = "omps_unit_test_secret_value_0123456789abcdef";

async function registerPlugin(graph: Graph, name: string) {
  const created = await graph.createPlugin(
    {
      name,
      runtime: "webhook",
      endpointUrl: `https://plugins.example.com/${name}`,
      hooks: ["on_remember"],
      signingSecret: PLUGIN_SECRET,
      timeoutMs: 1_000,
    },
    PRO.maxPlugins,
  );
  if (!created.ok) throw new Error("plugin setup failed");
  return created.plugin;
}

describe("review hardening", () => {
  test("debounce reuses only when the graph is unchanged and never for purge or replace", async () => {
    const h = await createHarness();
    const graph = await h.getGraph("user-a");
    await seed(graph, ["first"]);
    const start = Date.now();
    const take = (
      trigger: Parameters<typeof takeSafetySnapshot>[0]["trigger"],
      offset: number,
    ) =>
      takeSafetySnapshot({
        env: h.env,
        tenantId: "user-a",
        graph,
        limits: PRO,
        trigger,
        now: start + offset,
      });
    const first = await take("dream_apply", 0);
    expect(first.status).toBe("created");
    expect((await take("sandbox_promote", 1)).status).toBe("reused");
    await seed(graph, ["a change after the snapshot"]);
    const afterChange = await take("dream_apply", 2);
    expect(afterChange.status).toBe("created");
    // Unchanged graph, inside the window, but these triggers never reuse.
    expect((await take("tenant_purge", 3)).status).toBe("created");
    expect((await take("import_replace", 4)).status).toBe("created");
    expect((await take("snapshot_restore", 5)).status).toBe("created");
  });

  test("back to back bulk forget snapshots are both taken, never reused", async () => {
    const h = await createHarness();
    const graph = await h.getGraph("user-a");
    await seed(graph, ["first"]);
    const start = Date.now();
    const take = (offset: number) =>
      takeSafetySnapshot({
        env: h.env,
        tenantId: "user-a",
        graph,
        limits: PRO,
        trigger: "bulk_forget",
        now: start + offset,
      });
    // Unchanged graph, well inside the debounce window.
    const first = await take(0);
    const second = await take(1);
    expect(first.status).toBe("created");
    expect(second.status).toBe("created");
    if (first.status !== "created" || second.status !== "created") {
      throw new Error("expected two created snapshots");
    }
    expect(second.snapshotId).not.toBe(first.snapshotId);
    const snapshots = await graph.listSnapshots();
    expect(snapshots.map((snapshot) => snapshot.id)).toEqual(
      expect.arrayContaining([first.snapshotId, second.snapshotId]),
    );
  });

  test("a slow snapshot times out and the operation proceeds with a warning", async () => {
    const h = await createHarness();
    const graph = await h.getGraph("user-a");
    await seed(graph, ["slow"]);
    graph.exportGraph = () => new Promise(() => {});
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const outcome = await takeSafetySnapshot({
      env: h.env,
      tenantId: "user-a",
      graph,
      limits: PRO,
      trigger: "tenant_purge",
      timeoutMs: 20,
    });
    errorSpy.mockRestore();
    expect(outcome).toEqual({ status: "failed", warning: "snapshot_timeout" });
    expect(safetySnapshotHeaders(outcome)).toEqual({
      "x-openmemory-safety-snapshot-warning": "snapshot_timeout",
    });
  });

  test("sandbox daily counters are charged to the owner and survive delete + recreate", async () => {
    const h = await createHarness();
    const owner = await h.getGraph("user-a");
    await seed(owner, ["owner memory"]);
    const prepare = owner.createSandboxRecord.bind(owner);
    owner.createSandboxRecord = async (input, max) => {
      await h.getGraph(sandboxTenantId("user-a", input.id));
      return prepare(input, max);
    };
    const limits = { ...FREE, dailyWrites: 3 } as unknown as PlanLimits;
    const fork = async () => {
      const created = await createSandbox({
        env: h.env,
        tenantId: "user-a",
        graph: owner,
        plan: "free",
        limits,
        name: "x",
      });
      const target = await resolveSandboxTarget(
        h.env,
        owner,
        "user-a",
        created.id,
      );
      if (!target.ok) throw new Error("sandbox missing");
      return { created, target };
    };
    const { created, target } = await fork();
    const sandboxRaw = h.graphs.get(target.tenantId) as Graph;

    const write = await target.graph.createMemoryWithQuota(
      { content: "sandbox write" },
      undefined,
      { maxMemories: limits.maxMemories, dailyWrites: limits.dailyWrites },
    );
    expect(write.ok).toBe(true);
    await enforceWriteQuota(target.graph, "free", limits, { writeCost: 1 });
    await enforceDailyQuota(target.graph, "free", limits, "recalls", 1);
    expect((await owner.getUsageSnapshot()).dailyWrites).toBe(2);
    expect((await owner.getUsageSnapshot()).dailyRecalls).toBe(1);
    expect((await sandboxRaw.getUsageSnapshot()).dailyRecalls).toBe(0);
    // The sandbox reports the owner's counters but its own memory count.
    expect(await target.graph.getUsageSnapshot()).toMatchObject({
      dailyWrites: 2,
      activeMemories: 2,
    });

    await deleteSandbox({
      env: h.env,
      tenantId: "user-a",
      graph: owner,
      sandboxId: created.id,
    });
    const second = await fork();
    await enforceWriteQuota(second.target.graph, "free", limits, {
      writeCost: 1,
    });
    // 3 writes used across two sandboxes: the next one is refused.
    await expect(
      enforceWriteQuota(second.target.graph, "free", limits, { writeCost: 1 }),
    ).rejects.toMatchObject({ code: "daily_write_limit_exceeded" });
  });

  test("memory-lifecycle writes through a sandbox spend the owner's daily writes", async () => {
    const h = await createHarness();
    const owner = await h.getGraph("user-a");
    const prepare = owner.createSandboxRecord.bind(owner);
    owner.createSandboxRecord = async (input, max) => {
      await h.getGraph(sandboxTenantId("user-a", input.id));
      return prepare(input, max);
    };
    await seed(owner, ["owner memory"]);
    const created = await createSandbox({
      env: h.env,
      tenantId: "user-a",
      graph: owner,
      plan: "free",
      limits: FREE,
      name: "lifecycle",
    });
    const target = await resolveSandboxTarget(
      h.env,
      owner,
      "user-a",
      created.id,
    );
    if (!target.ok) throw new Error("sandbox missing");
    const sandboxRaw = h.graphs.get(target.tenantId) as Graph;
    const limits = { ...FREE, dailyWrites: 2 } as unknown as PlanLimits;

    // POST /v1/memories and the MCP `remember` tool both land here.
    const write = (content: string) =>
      createAndIndexMemory({
        env: h.env,
        tenantId: target.tenantId,
        graph: target.graph,
        input: { content, tags: ["sandbox"] },
        plan: "free",
        limits,
      });

    await write("first sandbox note");
    await write("second sandbox note");

    // The owner's ledger paid for both writes; the data stayed in the sandbox.
    expect((await owner.getUsageSnapshot()).dailyWrites).toBe(2);
    expect((await owner.getUsageSnapshot()).activeMemories).toBe(1);
    expect(await activeContents(sandboxRaw)).toEqual([
      "first sandbox note",
      "owner memory",
      "second sandbox note",
    ]);

    // The owner's limit, not the sandbox's, blocks the next sandbox write.
    await expect(write("third sandbox note")).rejects.toMatchObject({
      code: "daily_write_limit_exceeded",
    });
    expect((await owner.getUsageSnapshot()).dailyWrites).toBe(2);
    expect(await activeContents(sandboxRaw)).not.toContain(
      "third sandbox note",
    );
  });

  test("the active-memory cap is still checked on the sandbox itself", async () => {
    const h = await createHarness();
    const owner = await h.getGraph("user-a");
    const prepare = owner.createSandboxRecord.bind(owner);
    owner.createSandboxRecord = async (input, max) => {
      await h.getGraph(sandboxTenantId("user-a", input.id));
      return prepare(input, max);
    };
    await seed(owner, ["one", "two"]);
    const created = await createSandbox({
      env: h.env,
      tenantId: "user-a",
      graph: owner,
      plan: "pro",
      limits: PRO,
      name: "cap",
    });
    const target = await resolveSandboxTarget(
      h.env,
      owner,
      "user-a",
      created.id,
    );
    if (!target.ok) throw new Error("sandbox missing");
    const capped = { ...PRO, maxMemories: 2 } as unknown as PlanLimits;
    await expect(
      enforceWriteQuota(target.graph, "pro", capped, { memoryDelta: 1 }),
    ).rejects.toMatchObject({ code: "memory_limit_exceeded" });
  });

  test("seeding embeds a bounded number of memories inline and points at repair", async () => {
    const h = await createHarness({ vectors: true });
    const owner = await h.getGraph("user-a");
    const prepare = owner.createSandboxRecord.bind(owner);
    owner.createSandboxRecord = async (input, max) => {
      await h.getGraph(sandboxTenantId("user-a", input.id));
      return prepare(input, max);
    };
    await seed(
      owner,
      Array.from({ length: SANDBOX_SEED_INDEX_LIMIT + 5 }, (_, i) => `m${i}`),
    );
    h.upserts.length = 0;
    const created = await createSandbox({
      env: h.env,
      tenantId: "user-a",
      graph: owner,
      plan: "pro",
      limits: PRO,
      name: "big",
    });
    expect(SANDBOX_SEED_INDEX_LIMIT).toBe(500);
    expect(h.upserts).toHaveLength(SANDBOX_SEED_INDEX_LIMIT);
    expect(created.semanticIndex).toEqual({
      indexed: SANDBOX_SEED_INDEX_LIMIT,
      pending: 5,
      repair: {
        method: "POST",
        path: "/v1/index/repair",
        headers: { "x-openmemory-sandbox": created.id },
      },
    });
  });

  test("promote only carries changes made in the sandbox since the fork", async () => {
    const h = await createHarness();
    const owner = await h.getGraph("user-a");
    const prepare = owner.createSandboxRecord.bind(owner);
    owner.createSandboxRecord = async (input, max) => {
      await h.getGraph(sandboxTenantId("user-a", input.id));
      return prepare(input, max);
    };
    const [shared, toForget] = await seed(owner, [
      "shared memory",
      "memory the sandbox forgets",
    ]);
    const created = await createSandbox({
      env: h.env,
      tenantId: "user-a",
      graph: owner,
      plan: "pro",
      limits: PRO,
      name: "fork",
    });
    expect(created.forkedAt).toBeTruthy();
    const child = h.graphs.get(created.tenantId) as Graph;
    await new Promise((resolve) => setTimeout(resolve, 5));
    // The owner keeps evolving; the sandbox's stale copy must not overwrite it.
    await owner.forgetMemory(shared.id, { reason: "owner cleanup" });
    await child.forgetMemory(toForget.id, { reason: "sandbox cleanup" });
    await seed(child, ["new sandbox idea"]);

    const preview = await promoteSandbox({
      env: h.env,
      tenantId: "user-a",
      graph: owner,
      plan: "pro",
      limits: PRO,
      sandboxId: created.id,
      preview: true,
      conflictPolicy: "overwrite",
    });
    expect(preview.body).toMatchObject({
      incoming: { memories: 2 },
      impact: { memoriesImported: 1 },
    });

    await promoteSandbox({
      env: h.env,
      tenantId: "user-a",
      graph: owner,
      plan: "pro",
      limits: PRO,
      sandboxId: created.id,
      preview: false,
      conflictPolicy: "overwrite",
    });
    expect((await owner.getMemory(shared.id))?.status).toBe("forgotten");
    expect((await owner.getMemory(toForget.id))?.status).toBe("forgotten");
    expect(await activeContents(owner)).toEqual(["new sandbox idea"]);
  });

  test("changedSinceFork keeps everything for legacy sandboxes without a fork time", () => {
    const row = {
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    const payload = {
      memories: [{ id: "a", ...row }],
      edges: [
        { sourceId: "a", relationship: "supports", targetId: "b", ...row },
      ],
    };
    expect(changedSinceFork(payload, null)).toBe(payload);
    expect(
      changedSinceFork(payload, "2026-06-01T00:00:00.000Z").memories,
    ).toHaveLength(0);
  });

  test("account deletion aborts before the owner when a sandbox cannot be purged", async () => {
    const h = await createHarness();
    const owner = await h.getGraph("user-a");
    const prepare = owner.createSandboxRecord.bind(owner);
    owner.createSandboxRecord = async (input, max) => {
      await h.getGraph(sandboxTenantId("user-a", input.id));
      return prepare(input, max);
    };
    await seed(owner, ["keep until cleanup works"]);
    const created = await createSandbox({
      env: h.env,
      tenantId: "user-a",
      graph: owner,
      plan: "pro",
      limits: PRO,
      name: "stuck",
    });
    await createManualSnapshot({
      env: h.env,
      tenantId: "user-a",
      graph: owner,
      plan: "pro",
      limits: PRO,
    });
    const child = h.graphs.get(created.tenantId) as Graph;
    const realPurge = child.purgeTenantData.bind(child);
    child.purgeTenantData = async () => {
      throw new Error("do unavailable");
    };
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const failed = await deleteTenantSnapshotsAndSandboxes(
      h.env,
      owner,
      "user-a",
    );
    errorSpy.mockRestore();
    expect(failed).toEqual({ sandboxesDeleted: 0, sandboxErrors: 1 });
    expect(await owner.listSandboxes()).toHaveLength(1);
    expect(
      [...h.r2.objects.keys()].some((key) =>
        key.startsWith("user-a/snapshots/"),
      ),
    ).toBe(true);

    child.purgeTenantData = realPurge;
    const retried = await deleteTenantSnapshotsAndSandboxes(
      h.env,
      owner,
      "user-a",
    );
    expect(retried).toMatchObject({ sandboxesDeleted: 1, sandboxErrors: 0 });
    expect(await owner.listSandboxes()).toHaveLength(0);
  });

  test("a sandbox seeded while its owner is deleted is purged, not orphaned", async () => {
    const h = await createHarness();
    const owner = await h.getGraph("user-a");
    await seed(owner, ["owner"]);
    let childGraph: Graph | undefined;
    const prepare = owner.createSandboxRecord.bind(owner);
    owner.createSandboxRecord = async (input, max) => {
      childGraph = await h.getGraph(sandboxTenantId("user-a", input.id));
      const realRestore = childGraph.restoreGraph.bind(childGraph);
      childGraph.restoreGraph = async (payload) => {
        const result = await realRestore(payload);
        // Account deletion retires the owner mid-seed.
        await owner.purgeTenantData(true);
        return result;
      };
      return prepare(input, max);
    };
    await expect(
      createSandbox({
        env: h.env,
        tenantId: "user-a",
        graph: owner,
        plan: "pro",
        limits: PRO,
        name: "race",
      }),
    ).rejects.toMatchObject({ status: 409, code: "sandbox_seed_aborted" });
    expect(await childGraph?.listMemories(10, false)).toEqual([]);
  });
});

describe("snapshot plugin history", () => {
  test("snapshots store plugin config without secrets", async () => {
    const h = await createHarness();
    const graph = await h.getGraph("user-a");
    await registerPlugin(graph, "tagger");
    const snapshot = await createManualSnapshot({
      env: h.env,
      tenantId: "user-a",
      graph,
      plan: "pro",
      limits: PRO,
    });
    const raw = h.r2.objects.get(`user-a/snapshots/${snapshot.id}.json`) ?? "";
    expect(raw).not.toContain(PLUGIN_SECRET);
    expect(JSON.parse(raw).plugins).toEqual([
      expect.objectContaining({
        name: "tagger",
        runtime: "webhook",
        endpointUrl: "https://plugins.example.com/tagger",
        hooks: ["on_remember"],
        enabled: true,
        timeoutMs: 1_000,
      }),
    ]);
    expect(JSON.parse(raw).plugins[0]).not.toHaveProperty("signingSecret");
  });

  test("replace restore restores, disables and reports plugins; preview plans it; the safety snapshot undoes it", async () => {
    const h = await createHarness();
    const graph = await h.getGraph("user-a");
    await seed(graph, ["memory"]);
    const kept = await registerPlugin(graph, "kept");
    const removed = await registerPlugin(graph, "removed");
    const snapshot = await createManualSnapshot({
      env: h.env,
      tenantId: "user-a",
      graph,
      plan: "pro",
      limits: PRO,
    });
    // Drift after the snapshot.
    await graph.updatePlugin(kept.id, {
      enabled: false,
      endpointUrl: "https://plugins.example.com/changed",
    });
    await graph.deletePlugin(removed.id);
    const added = await registerPlugin(graph, "added");

    const restoreArgs = {
      env: h.env,
      tenantId: "user-a",
      graph,
      plan: "pro" as const,
      limits: PRO,
      snapshotId: snapshot.id,
      mode: "replace" as const,
      conflictPolicy: "skip" as const,
    };
    const preview = await restoreSnapshot({ ...restoreArgs, preview: true });
    expect(preview.body).toMatchObject({
      plugins: {
        restored: [kept.id],
        disabled: [added.id],
        pluginsNotRestored: [{ id: removed.id, name: "removed" }],
      },
      pluginsNotRestored: [{ id: removed.id, name: "removed" }],
    });
    expect((await graph.getPlugin(added.id))?.enabled).toBe(true);

    const applied = await restoreSnapshot({ ...restoreArgs, preview: false });
    expect(applied.body).toMatchObject({
      pluginsNotRestored: [{ id: removed.id, name: "removed" }],
      safetySnapshot: { status: "created" },
    });
    const keptAfter = await graph.getPlugin(kept.id);
    expect(keptAfter).toMatchObject({
      enabled: true,
      endpointUrl: "https://plugins.example.com/kept",
    });
    // The current secret is kept.
    expect((await graph.getPluginForInvocation(kept.id))?.signingSecret).toBe(
      PLUGIN_SECRET,
    );
    expect(await graph.getPlugin(added.id)).toMatchObject({
      enabled: false,
      lastError: `disabled_by_restore:${snapshot.id}`,
    });
    expect(await graph.getPlugin(removed.id)).toBeUndefined();

    // Undo: restoring the automatic safety snapshot brings the drifted state back.
    const safetyId =
      applied.kind === "applied" && applied.safetySnapshot?.status === "created"
        ? applied.safetySnapshot.snapshotId
        : "";
    await restoreSnapshot({
      ...restoreArgs,
      snapshotId: safetyId,
      preview: false,
    });
    expect((await graph.getPlugin(added.id))?.enabled).toBe(true);
    expect(await graph.getPlugin(kept.id)).toMatchObject({
      enabled: false,
      endpointUrl: "https://plugins.example.com/changed",
    });
  });

  test("merge restores and plain imports leave plugins untouched", async () => {
    const h = await createHarness();
    const graph = await h.getGraph("user-a");
    await seed(graph, ["memory"]);
    const snapshot = await createManualSnapshot({
      env: h.env,
      tenantId: "user-a",
      graph,
      plan: "pro",
      limits: PRO,
    });
    const added = await registerPlugin(graph, "added");
    const merged = await restoreSnapshot({
      env: h.env,
      tenantId: "user-a",
      graph,
      plan: "pro",
      limits: PRO,
      snapshotId: snapshot.id,
      preview: false,
      mode: "merge",
      conflictPolicy: "skip",
    });
    expect(merged.body).toMatchObject({
      plugins: null,
      pluginsNotRestored: [],
    });
    expect((await graph.getPlugin(added.id))?.enabled).toBe(true);

    const graphExport = GraphExportPayloadSchema.parse(
      await graph.exportGraph(),
    );
    const context = {
      env: h.env,
      tenantId: "user-a",
      graph,
      plan: "pro" as const,
      limits: PRO,
      graphExport: { ...graphExport, memories: [] },
      mode: "replace" as const,
      conflictPolicy: "skip" as const,
    };
    await prepareGraphImport(context);
    await executeGraphImport(context);
    expect((await graph.getPlugin(added.id))?.enabled).toBe(true);
  });
});

describe("snapshot lenses", () => {
  type LensRows = Awaited<ReturnType<Graph["exportLenses"]>>;
  type StoredSnapshot = { lenses?: LensRows | string };

  async function lensHarness() {
    const h = await createHarness();
    const graph = await h.getGraph("user-a");
    const [first, second, third] = await seed(graph, ["one", "two", "three"]);
    await graph.saveLens("coding", { name: "Coding", includeTags: ["code"] });
    await graph.assignLens("coding", {
      include: [first.id, second.id],
      exclude: [third.id],
    });
    const take = () =>
      createManualSnapshot({
        env: h.env,
        tenantId: "user-a",
        graph,
        plan: "pro",
        limits: PRO,
      });
    const restore = (
      snapshotId: string,
      options: { preview?: boolean; mode?: "replace" | "merge" } = {},
    ) =>
      restoreSnapshot({
        env: h.env,
        tenantId: "user-a",
        graph,
        plan: "pro",
        limits: PRO,
        snapshotId,
        preview: false,
        mode: "replace",
        conflictPolicy: "skip",
        ...options,
      });
    /** Changes the stored file of a snapshot, as an old or damaged one. */
    const rewrite = (id: string, change: (raw: StoredSnapshot) => void) => {
      const key = `user-a/snapshots/${id}.json`;
      const raw = JSON.parse(h.r2.objects.get(key) ?? "");
      change(raw);
      h.r2.objects.set(key, JSON.stringify(raw));
    };
    return { h, graph, take, restore, rewrite, picked: [first.id, second.id] };
  }
  const shown = async (graph: Graph, lens: string) =>
    (await graph.listMemories(50, false, 0, lens)).map((m) => m.id).sort();
  const CODING = [{ id: "coding", name: "Coding" }];

  test("a restore after a purge brings back a lens and its hand-picked memories", async () => {
    const { graph, take, restore, picked } = await lensHarness();
    const before = await graph.exportLenses();
    const snapshot = await take();
    await graph.purgeTenantData();
    expect(await graph.listLenses()).toEqual([]);

    const preview = await restore(snapshot.id, { preview: true });
    expect(preview.body).toMatchObject({
      lensesRestored: CODING,
      lensesNotRestored: [],
    });
    expect(await graph.listLenses()).toEqual([]);

    const applied = await restore(snapshot.id);
    expect(applied.body).toMatchObject({
      lensesRestored: CODING,
      lensesNotRestored: [],
    });
    expect(await graph.exportLenses()).toEqual(before);
    expect(await shown(graph, "coding")).toEqual([...picked].sort());
  });

  test("a graph that holds only lenses still gets a safety snapshot", async () => {
    const h = await createHarness();
    const graph = await h.getGraph("user-a");
    await graph.saveLens("coding", {});
    expect(
      await takeSafetySnapshot({
        env: h.env,
        tenantId: "user-a",
        graph,
        limits: PRO,
        trigger: "tenant_purge",
      }),
    ).toMatchObject({ status: "created" });
  });

  test("a recent automatic snapshot is not reused once a lens changed", async () => {
    const { h, graph, picked } = await lensHarness();
    const take = () =>
      takeSafetySnapshot({
        env: h.env,
        tenantId: "user-a",
        graph,
        limits: PRO,
        trigger: "dream_apply",
      });
    expect(await take()).toMatchObject({ status: "created" });
    expect(await take()).toMatchObject({ status: "reused" });
    await graph.saveLens("home", {});
    expect(await take()).toMatchObject({ status: "created" });
    await graph.assignLens("home", { exclude: picked });
    expect(await take()).toMatchObject({ status: "created" });
  });

  test("a lens that still exists keeps its own rules and assignments", async () => {
    const { graph, take, restore, picked } = await lensHarness();
    await graph.saveLens("removed", {});
    const snapshot = await take();
    await graph.saveLens("coding", { name: "Mine", match: "assigned" });
    await graph.assignLens("coding", { clear: picked });
    await graph.deleteLens("removed");
    await graph.saveLens("newer", {});

    const applied = await restore(snapshot.id);
    expect(applied.body).toMatchObject({
      lensesRestored: [{ id: "removed", name: "removed" }],
    });
    expect(await graph.getLens("coding")).toMatchObject({ name: "Mine" });
    expect(await shown(graph, "coding")).toEqual([]);
    expect((await graph.listLenses()).map((lens) => lens.id)).toEqual([
      "coding",
      "newer",
      "removed",
    ]);
  });

  test("a merge restore touches no lens", async () => {
    const { graph, take, restore } = await lensHarness();
    const snapshot = await take();
    await graph.deleteLens("coding");
    for (const preview of [true, false]) {
      const result = await restore(snapshot.id, { preview, mode: "merge" });
      expect(result.body).toMatchObject({
        lensesRestored: [],
        lensesNotRestored: [],
      });
    }
    expect(await graph.listLenses()).toEqual([]);
  });

  test("lenses past the limit are left out and named", async () => {
    const { graph, take, restore } = await lensHarness();
    await graph.saveLens("second", {});
    const snapshot = await take();
    await graph.deleteLens("coding");
    await graph.deleteLens("second");
    for (let index = 0; index < MAX_LENSES - 1; index += 1) {
      await graph.saveLens(`new-${index}`, {});
    }
    const expected = {
      lensesRestored: CODING,
      lensesNotRestored: [{ id: "second", name: "second" }],
    };
    expect((await restore(snapshot.id, { preview: true })).body).toMatchObject(
      expected,
    );
    expect((await restore(snapshot.id)).body).toMatchObject(expected);
    expect(await graph.listLenses()).toHaveLength(MAX_LENSES);
  });

  test("a snapshot from before lenses were stored restores as it did", async () => {
    const { graph, take, restore, rewrite } = await lensHarness();
    const snapshot = await take();
    rewrite(snapshot.id, (raw) => {
      expect((raw.lenses as LensRows).lenses).toHaveLength(1);
      delete raw.lenses;
    });
    await graph.purgeTenantData();
    expect((await restore(snapshot.id)).body).toMatchObject({
      memoriesImported: 3,
      lensesRestored: [],
      lensesNotRestored: [],
    });
    expect(await graph.listLenses()).toEqual([]);
  });

  test.each<[string, (lenses: LensRows) => unknown]>([
    ["not an object", () => "lenses"],
    [
      "rules that are not JSON",
      ({ lenses, ...rest }) => ({
        ...rest,
        lenses: lenses.map((row) => ({ ...row, rules_json: "{" })),
      }),
    ],
    [
      "rules no lens can have",
      ({ lenses, ...rest }) => ({
        ...rest,
        lenses: lenses.map((row) => ({ ...row, rules_json: '{"match":1}' })),
      }),
    ],
    [
      "an id no lens can have",
      ({ lenses, ...rest }) => ({
        ...rest,
        lenses: lenses.map((row) => ({ ...row, id: "Not An Id" })),
      }),
    ],
    [
      "an assignment without a memory",
      ({ assignments, ...rest }) => ({
        ...rest,
        assignments: assignments.map((row) => ({ ...row, memory_id: "" })),
      }),
    ],
  ])(
    "a damaged lens section is refused before any write: %s",
    async (_, damage) => {
      const { graph, take, restore, rewrite } = await lensHarness();
      const snapshot = await take();
      rewrite(snapshot.id, (raw) => {
        raw.lenses = damage(raw.lenses as LensRows) as LensRows;
      });
      await graph.deleteLens("coding");
      await graph.createMemory({ content: "Written after the snapshot" });
      const snapshots = (await graph.listSnapshots()).length;
      for (const preview of [true, false]) {
        await expect(restore(snapshot.id, { preview })).rejects.toMatchObject({
          code: "invalid_graph_export",
          message: "The stored snapshot has an invalid lens section.",
        });
      }
      expect(await activeContents(graph)).toContain(
        "Written after the snapshot",
      );
      expect(await graph.listLenses()).toEqual([]);
      expect(await graph.listSnapshots()).toHaveLength(snapshots);
    },
  );
});

describe("dangling edges", () => {
  const link = (sourceId: string, targetId: string) => ({
    sourceId,
    targetId,
    relationship: "supports" as const,
    metadata: {},
  });
  const pairs = async (graph: Graph) =>
    (await graph.exportGraph()).edges
      .map((edge) => `${edge.sourceId}>${edge.targetId}`)
      .sort();

  test("a stored snapshot holding a dangling edge restores in both modes", async () => {
    const h = await createHarness();
    const graph = await h.getGraph("user-a");
    const [a, b] = await seed(graph, ["first fact", "second fact"]);
    await graph.addEdge(link(a.id, b.id));
    const account = {
      env: h.env,
      tenantId: "user-a",
      graph,
      plan: "pro" as const,
      limits: PRO,
    };
    const snapshot = await createManualSnapshot(account);

    // What an older release could store: edges whose memory is missing.
    const [live] = await seed(graph, ["saved after the snapshot"]);
    const key = `user-a/snapshots/${snapshot.id}.json`;
    const stored = JSON.parse(h.r2.objects.get(key) ?? "{}");
    stored.edges.push(
      { ...stored.edges[0], targetId: "mem_gone" },
      { ...stored.edges[0], targetId: live.id },
    );
    h.r2.objects.set(key, JSON.stringify(stored));

    const restore = (mode: "merge" | "replace", preview: boolean) =>
      restoreSnapshot({
        ...account,
        snapshotId: snapshot.id,
        preview,
        mode,
        conflictPolicy: "skip",
      });
    expect((await restore("merge", true)).body).toMatchObject({
      incoming: { edges: 2 },
    });
    await restore("merge", false);
    // Merge keeps the edge to a memory the live graph still holds.
    expect(await pairs(graph)).toEqual(
      [`${a.id}>${b.id}`, `${a.id}>${live.id}`].sort(),
    );
    await restore("replace", false);
    expect(await pairs(graph)).toEqual([`${a.id}>${b.id}`]);
  });

  test("promote drops an edge to a memory the parent no longer has", async () => {
    const h = await createHarness({ vectors: true });
    const parent = await h.getGraph("user-a");
    const [original] = await seed(parent, ["parent fact"]);
    const createRecord = parent.createSandboxRecord.bind(parent);
    parent.createSandboxRecord = async (input, max) => {
      await h.getGraph(sandboxTenantId("user-a", input.id));
      return createRecord(input, max);
    };
    const account = {
      env: h.env,
      tenantId: "user-a",
      graph: parent,
      plan: "pro" as const,
      limits: PRO,
    };
    const sandbox = await createSandbox({ ...account, name: "experiment" });
    const child = h.graphs.get(sandbox.tenantId) as Graph;
    await new Promise((resolve) => setTimeout(resolve, 5));
    const [found] = await seed(child, ["sandbox discovery"]);
    await child.addEdge(link(found.id, original.id));
    // A replace import in the parent drops the memory the sandbox links to.
    await parent.restoreGraph({
      ...(await parent.exportGraph()),
      memories: [],
      edges: [],
    });

    const promote = (preview: boolean) =>
      promoteSandbox({
        ...account,
        sandboxId: sandbox.id,
        preview,
        conflictPolicy: "skip",
      });
    expect((await promote(true)).body).toMatchObject({
      impact: { memoriesImported: 1, edgesImported: 0 },
    });
    expect((await promote(false)).body).toMatchObject({
      memoriesImported: 1,
      edgesImported: 0,
    });
    expect(await activeContents(parent)).toEqual(["sandbox discovery"]);
  });

  test("a manual snapshot over the export quota does not export the graph", async () => {
    const h = await createHarness();
    const graph = await h.getGraph("user-a");
    await seed(graph, ["only memory"]);
    await enforceDailyQuota(graph, "free", FREE, "exports", FREE.dailyExports);
    const exportGraph = vi.spyOn(graph, "exportGraph");

    await expect(
      createManualSnapshot({
        env: h.env,
        tenantId: "user-a",
        graph,
        plan: "free",
        limits: FREE,
        beforeWrite: () => enforceDailyQuota(graph, "free", FREE, "exports", 1),
      }),
    ).rejects.toMatchObject({
      code: "daily_export_limit_exceeded",
      used: FREE.dailyExports,
    });
    expect(exportGraph).not.toHaveBeenCalled();
  });

  test("a graph holding only dangling edges saves no safety snapshot", async () => {
    const h = await createHarness();
    const graph = await h.getGraph("user-a");
    await graph.addEdge(link("mem_gone", "mem_also_gone"));

    expect(
      await takeSafetySnapshot({
        env: h.env,
        tenantId: "user-a",
        graph,
        limits: PRO,
        trigger: "tenant_purge",
      }),
    ).toMatchObject({ status: "skipped", reason: "empty_graph" });
    expect(await graph.listSnapshots()).toHaveLength(0);
  });

  test("an edge is not saved when an end is gone at insert time", async () => {
    const h = await createHarness();
    const graph = await h.getGraph("user-a");
    const [a, b] = await seed(graph, ["first fact", "second fact"]);

    const quota = { maxMemories: 100, dailyWrites: 100 };
    const add = (source: string, target: string) =>
      graph.addEdgeBetweenMemories(link(source, target), quota);
    expect(await add(a.id, "mem_gone")).toEqual({ ok: true, edge: null });
    expect(await add("mem_gone", b.id)).toEqual({ ok: true, edge: null });
    expect(await add(a.id, b.id)).toMatchObject({
      ok: true,
      edge: { sourceId: a.id, targetId: b.id },
    });
    expect(await pairs(graph)).toEqual([`${a.id}>${b.id}`]);
  });
});
