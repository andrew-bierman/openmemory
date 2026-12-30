import { PLAN_LIMITS, sandboxTenantId } from "@openmemory/core";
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
}));

const { MemoryGraph } = await import("../src/memory-graph");
const snapshots = await import("../src/snapshots");
const sandboxes = await import("../src/sandboxes");
const snapshotStore = await import("../src/snapshot-store");
const snapshotValidation = await import("../src/snapshot-validation");

type Graph = InstanceType<typeof MemoryGraph>;

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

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

describe("snapshots/sandboxes modularization and parallel I/O", () => {
  test("snapshots barrel re-exports split module entry points", () => {
    expect(snapshots.createManualSnapshot).toBe(
      snapshotStore.createManualSnapshot,
    );
    expect(snapshots.restoreSnapshot).toBe(snapshotStore.restoreSnapshot);
    expect(snapshots.createSandbox).toBe(sandboxes.createSandbox);
    expect(snapshots.promoteSandbox).toBe(sandboxes.promoteSandbox);
    expect(snapshots.changedSinceFork).toBe(
      snapshotValidation.changedSinceFork,
    );
  });

  test("withoutDanglingEdges returns empty-edge exports without allocating", () => {
    const graphExport = {
      memories: [{ id: "m1" }, { id: "m2" }],
      edges: [] as Array<{ sourceId: string; targetId: string }>,
    };
    expect(snapshotValidation.withoutDanglingEdges(graphExport)).toBe(
      graphExport,
    );
  });

  test("changedSinceFork handles empty untimed lists and delimiter-containing edge keys without collision", () => {
    const forkedAt = "2026-12-20T00:00:00.000Z";
    const before = "2026-12-19T00:00:00.000Z";
    const after = "2026-12-21T00:00:00.000Z";
    const exported = {
      memories: [
        { id: "m1", createdAt: before, updatedAt: before },
        { id: "m2", createdAt: after, updatedAt: after },
      ],
      edges: [
        {
          sourceId: "a|b",
          relationship: "rel:1",
          targetId: "c",
          createdAt: before,
          updatedAt: before,
        },
        {
          sourceId: "a",
          relationship: "b|rel:1",
          targetId: "c",
          createdAt: before,
          updatedAt: before,
        },
        {
          sourceId: "m1",
          relationship: "supports",
          targetId: "m2",
          createdAt: after,
          updatedAt: after,
        },
      ],
    };

    const emptyUntimed = snapshots.changedSinceFork(exported, forkedAt);
    expect(emptyUntimed.memories.map((m) => m.id)).toEqual(["m2"]);
    expect(emptyUntimed.edges.map((e) => e.sourceId)).toEqual(["m1"]);

    const withUntimedEdge = snapshots.changedSinceFork(exported, forkedAt, {
      memoryIds: ["m1"],
      edges: [{ sourceId: "a|b", relationship: "rel:1", targetId: "c" }],
    });
    expect(withUntimedEdge.memories.map((m) => m.id)).toEqual(["m1", "m2"]);
    expect(withUntimedEdge.edges.map((e) => e.sourceId)).toEqual(["a|b", "m1"]);
  });

  test("restoreSnapshot preview runs plugin and lens dry-runs concurrently", async () => {
    const { graph } = await createLocalMemoryGraph(MemoryGraph);
    await graph.createMemory({ content: "alpha memory", tags: ["t"] });
    await graph.saveLens("work", { name: "Work", includeTags: ["t"] });
    const r2 = createFakeR2();
    const env = { MEMORY_EXPORTS: r2.bucket } as unknown as Env;

    const snap = await snapshots.createManualSnapshot({
      env,
      tenantId: "user-a",
      graph,
      plan: "pro",
      limits: PLAN_LIMITS.pro,
    });
    await graph.deleteLens("work");

    const pluginStarted = deferred<void>();
    const lensStarted = deferred<void>();
    const origPlugins = graph.restorePluginConfigs.bind(graph);
    const origLenses = graph.restoreLenses.bind(graph);

    graph.restorePluginConfigs = async (plugins, snapshotId, options) => {
      pluginStarted.resolve();
      await lensStarted.promise;
      return origPlugins(plugins, snapshotId, options);
    };
    graph.restoreLenses = async (lenses, options) => {
      lensStarted.resolve();
      await pluginStarted.promise;
      return origLenses(lenses, options);
    };

    const preview = await snapshots.restoreSnapshot({
      env,
      tenantId: "user-a",
      graph,
      plan: "pro",
      limits: PLAN_LIMITS.pro,
      snapshotId: snap.id,
      preview: true,
      mode: "replace",
      conflictPolicy: "skip",
    });
    expect(preview.kind).toBe("preview");
    expect(preview.body.lensesRestored).toEqual([{ id: "work", name: "Work" }]);
  });

  test("createSandbox overlaps child.restoreGraph with parent.exportLenses", async () => {
    const graphs = new Map<string, Graph>();
    const parent = (await createLocalMemoryGraph(MemoryGraph)).graph;
    graphs.set("user-a", parent);
    await parent.createMemory({ content: "parent fact", tags: ["seed"] });

    const env = {
      MEMORY_GRAPHS: {
        idFromName: (name: string) => name,
        get: (name: string) => {
          const graph = graphs.get(name);
          if (!graph) throw new Error(`missing graph ${name}`);
          return graph;
        },
      },
    } as unknown as Env;

    const restoreStarted = deferred<void>();
    const exportLensesStarted = deferred<void>();
    const origExportLenses = parent.exportLenses.bind(parent);
    parent.exportLenses = async () => {
      exportLensesStarted.resolve();
      await restoreStarted.promise;
      return origExportLenses();
    };

    const origCreateRecord = parent.createSandboxRecord.bind(parent);
    parent.createSandboxRecord = async (record, max) => {
      const child = (await createLocalMemoryGraph(MemoryGraph)).graph;
      const origRestore = child.restoreGraph.bind(child);
      child.restoreGraph = async (payload) => {
        restoreStarted.resolve();
        await exportLensesStarted.promise;
        return origRestore(payload);
      };
      graphs.set(sandboxTenantId("user-a", record.id), child);
      return origCreateRecord(record, max);
    };

    const created = await snapshots.createSandbox({
      env,
      tenantId: "user-a",
      graph: parent,
      plan: "pro",
      limits: PLAN_LIMITS.pro,
      name: "parallel-seed",
    });
    expect(created.seededMemoryCount).toBe(1);
  });

  test("deleteSandbox purges vectors and R2 exports concurrently", async () => {
    const graphs = new Map<string, Graph>();
    const parent = (await createLocalMemoryGraph(MemoryGraph)).graph;
    const child = (await createLocalMemoryGraph(MemoryGraph)).graph;
    graphs.set("user-a", parent);
    await parent.createSandboxRecord(
      { id: "abcdef123456", name: "cleanup", createdAt: new Date().toISOString() },
      5,
    );
    graphs.set(sandboxTenantId("user-a", "abcdef123456"), child);
    await child.createMemory({ content: "temp", tags: [] });

    const vectorsStarted = deferred<void>();
    const r2Started = deferred<void>();

    const env = {
      MEMORY_GRAPHS: {
        idFromName: (name: string) => name,
        get: (name: string) => {
          const graph = graphs.get(name);
          if (!graph) throw new Error(`missing graph ${name}`);
          return graph;
        },
      },
      MEMORY_VECTORS: {
        deleteByIds: async () => {
          vectorsStarted.resolve();
          await r2Started.promise;
          return {};
        },
      },
      MEMORY_EXPORTS: {
        list: async () => {
          r2Started.resolve();
          await vectorsStarted.promise;
          return { objects: [], truncated: false };
        },
        delete: async () => {},
      },
    } as unknown as Env;

    const deleted = await snapshots.deleteSandbox({
      env,
      tenantId: "user-a",
      graph: parent,
      sandboxId: "abcdef123456",
    });
    expect(deleted.deleted).toBe(true);
    expect(deleted.memoriesDeleted).toBe(1);
  });

  test("promoteSandbox overlaps readGraphExport with listChangesSinceSeed", async () => {
    const graphs = new Map<string, Graph>();
    const parent = (await createLocalMemoryGraph(MemoryGraph)).graph;
    const child = (await createLocalMemoryGraph(MemoryGraph)).graph;
    graphs.set("user-a", parent);
    await parent.createSandboxRecord(
      { id: "fedcba654321", name: "promo", createdAt: new Date().toISOString() },
      5,
    );
    await parent.updateSandboxSeed("fedcba654321", {
      memories: 0,
      edges: 0,
      forkedAt: "2026-01-01T00:00:00.000Z",
    });
    graphs.set(sandboxTenantId("user-a", "fedcba654321"), child);
    await child.createMemory({ content: "new sandbox idea", tags: [] });

    const exportStarted = deferred<void>();
    const changesStarted = deferred<void>();
    const origExport = child.exportGraph.bind(child);
    const origChanges = child.listChangesSinceSeed.bind(child);
    child.exportGraph = async () => {
      exportStarted.resolve();
      await changesStarted.promise;
      return origExport();
    };
    child.listChangesSinceSeed = async (seed) => {
      changesStarted.resolve();
      await exportStarted.promise;
      return origChanges(seed);
    };

    const env = {
      MEMORY_GRAPHS: {
        idFromName: (name: string) => name,
        get: (name: string) => {
          const graph = graphs.get(name);
          if (!graph) throw new Error(`missing graph ${name}`);
          return graph;
        },
      },
    } as unknown as Env;

    const preview = await snapshots.promoteSandbox({
      env,
      tenantId: "user-a",
      graph: parent,
      plan: "pro",
      limits: PLAN_LIMITS.pro,
      sandboxId: "fedcba654321",
      preview: true,
      conflictPolicy: "skip",
    });
    expect(preview.kind).toBe("preview");
    if (preview.kind === "preview") {
      expect(preview.body.incoming.memories).toBe(1);
    }
  });
});
