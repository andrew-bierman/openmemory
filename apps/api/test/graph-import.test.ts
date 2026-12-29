import {
  type GraphExportPayload,
  PLAN_LIMITS,
  type PlanLimits,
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
const { executeGraphImport, prepareGraphImport } =
  await import("../src/graph-import");

type Memory = GraphExportPayload["memories"][number];

// Small version of the free plan limits so the tenant sits near maxMemories
// while the daily write quota stays large enough for a full import.
const LIMITS = {
  ...PLAN_LIMITS.free,
  maxMemories: 10,
  dailyWrites: 100,
} as unknown as PlanLimits;

function memory(id: string, overrides: Partial<Memory> = {}): Memory {
  return {
    id,
    content: `Content of ${id}`,
    source: "test",
    tags: [],
    metadata: {},
    type: "fact",
    status: "active",
    isLatest: true,
    confidence: 0.8,
    importance: 0.5,
    entityIds: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function superseded(id: string): Memory {
  return memory(id, {
    status: "superseded",
    isLatest: false,
    supersededAt: "2026-01-02T00:00:00.000Z",
  });
}

function forgotten(id: string): Memory {
  return memory(id, {
    status: "forgotten",
    isLatest: false,
    forgottenAt: "2026-01-02T00:00:00.000Z",
    forgetReason: "test_history",
  });
}

function graphExport(memories: Memory[]): GraphExportPayload {
  return {
    version: 1,
    exportedAt: "2026-01-01T00:00:00.000Z",
    memories,
    edges: [],
  };
}

function importContext(
  graph: InstanceType<typeof MemoryGraph>,
  memories: Memory[],
  mode: "replace" | "merge",
) {
  return {
    env: {} as Env,
    tenantId: "tenant-near-limit",
    graph,
    plan: "free" as const,
    limits: LIMITS,
    graphExport: graphExport(memories),
    mode,
    conflictPolicy: "skip" as const,
  };
}

async function expectMemoryLimitError(
  context: ReturnType<typeof importContext>,
  used: number,
) {
  const error = await prepareGraphImport(context).catch((caught) => caught);
  expect(error).toBeInstanceOf(PlanQuotaError);
  expect((error as PlanQuotaError).code).toBe("memory_limit_exceeded");
  expect((error as PlanQuotaError).limit).toBe(LIMITS.maxMemories);
  expect((error as PlanQuotaError).used).toBe(used);
}

/**
 * Seeds a tenant one active memory below maxMemories, plus superseded and
 * forgotten history rows that push the total row count above maxMemories.
 */
async function seededNearLimitGraph() {
  const local = await createLocalMemoryGraph(MemoryGraph);
  const seeded = [
    ...Array.from({ length: 9 }, (_, index) => memory(`mem_active_${index}`)),
    superseded("mem_superseded_1"),
    superseded("mem_superseded_2"),
    forgotten("mem_forgotten_1"),
    forgotten("mem_forgotten_2"),
  ];
  await local.graph.restoreGraph(graphExport(seeded));
  return local;
}

describe("prepareGraphImport memory limit accounting", () => {
  test("merge allows an import that reaches maxMemories while active rows stay under it", async () => {
    const { graph } = await seededNearLimitGraph();
    const before = await graph.getIndexInventory();
    expect(before).toMatchObject({
      totalMemories: 13,
      indexableMemories: 9,
    });
    expect(before.totalMemories).toBeGreaterThan(LIMITS.maxMemories);

    // One new active memory takes active+latest to 10 (the limit). The extra
    // superseded/forgotten rows take total rows to 18, above maxMemories.
    const context = importContext(
      graph,
      [
        memory("mem_new_active"),
        superseded("mem_new_superseded_1"),
        superseded("mem_new_superseded_2"),
        forgotten("mem_new_forgotten_1"),
        forgotten("mem_new_forgotten_2"),
      ],
      "merge",
    );

    await expect(prepareGraphImport(context)).resolves.toMatchObject({
      mode: "merge",
    });
    await executeGraphImport(context);

    const after = await graph.getIndexInventory();
    expect(after).toMatchObject({
      totalMemories: 18,
      indexableMemories: 10,
    });
  });

  test("merge still rejects when newly imported active memories exceed maxMemories", async () => {
    const { graph } = await seededNearLimitGraph();
    const context = importContext(
      graph,
      [
        memory("mem_new_active_1"),
        memory("mem_new_active_2"),
        superseded("mem_new_superseded"),
        forgotten("mem_new_forgotten"),
      ],
      "merge",
    );

    await expectMemoryLimitError(context, 11);
    expect(await graph.getIndexInventory()).toMatchObject({
      totalMemories: 13,
      indexableMemories: 9,
    });
  });

  test("replace allows a payload whose active+latest rows fit even with historical rows above the limit", async () => {
    const { graph } = await seededNearLimitGraph();
    const incoming = [
      ...Array.from({ length: 10 }, (_, index) =>
        memory(`mem_replacement_${index}`),
      ),
      superseded("mem_replacement_superseded_1"),
      forgotten("mem_replacement_forgotten_1"),
    ];
    const context = importContext(graph, incoming, "replace");

    await expect(prepareGraphImport(context)).resolves.toMatchObject({
      mode: "replace",
    });
    await executeGraphImport(context);

    const after = await graph.getIndexInventory();
    expect(after).toMatchObject({
      totalMemories: 12,
      indexableMemories: 10,
    });
  });

  test("replace still rejects when the payload's active+latest rows exceed maxMemories", async () => {
    const { graph } = await seededNearLimitGraph();
    const incoming = [
      ...Array.from({ length: 11 }, (_, index) =>
        memory(`mem_replacement_${index}`),
      ),
      superseded("mem_replacement_superseded_1"),
      forgotten("mem_replacement_forgotten_1"),
    ];
    const context = importContext(graph, incoming, "replace");

    await expectMemoryLimitError(context, 11);
    expect(await graph.getIndexInventory()).toMatchObject({
      totalMemories: 13,
      indexableMemories: 9,
    });
  });
});

describe("merge import integrity", () => {
  async function merge(
    graph: InstanceType<typeof MemoryGraph>,
    memories: Memory[],
    maxMemoryChars?: number,
  ) {
    return graph.mergeGraph(
      graphExport(memories),
      "semantic_merge",
      maxMemoryChars,
    );
  }

  test("rejects a payload that repeats a memory id", async () => {
    const { graph } = await createLocalMemoryGraph(MemoryGraph);
    const twice = [memory("a"), memory("a", { content: "Other" })];
    const error = await prepareGraphImport(
      importContext(graph, twice, "merge"),
    ).catch((caught) => caught);
    expect(error).toMatchObject({
      status: 400,
      message: "graph_export_contains_duplicate_memory_ids",
    });
    await expect(merge(graph, twice)).rejects.toThrow("duplicate_memory_ids");
    expect(await graph.listMemories()).toEqual([]);
  });

  test("repeating a semantic merge adds the text once", async () => {
    const { graph } = await createLocalMemoryGraph(MemoryGraph);
    await merge(graph, [memory("a", { content: "First" })]);
    await merge(graph, [memory("a", { content: "Second" })]);
    await merge(graph, [memory("a", { content: "Second" })]);
    expect((await graph.getMemory("a"))?.content).toBe(
      "First\n\nImported update:\nSecond",
    );
  });

  test("a semantic merge never shortens stored text", async () => {
    const { graph } = await createLocalMemoryGraph(MemoryGraph);
    const content = "x".repeat(200);
    await merge(graph, [memory("a", { content })]);
    await merge(graph, [memory("a", { content, tags: ["new"] })], 100);
    await merge(graph, [memory("a", { content: "Other" })], 100);
    expect(await graph.getMemory("a")).toMatchObject({
      content,
      tags: ["new"],
    });
  });

  test("the same moment written differently is not a conflict", async () => {
    const { graph } = await createLocalMemoryGraph(MemoryGraph);
    const item = memory("a", { validFrom: "2026-01-01T00:00:00Z" });
    await merge(graph, [item]);
    expect(await merge(graph, [item])).toMatchObject({
      memoriesMerged: 0,
      memoriesSkipped: 1,
    });
  });

  test("overwriting a live memory with a forgotten one deletes its vector", async () => {
    const { graph } = await createLocalMemoryGraph(MemoryGraph);
    await graph.restoreGraph(graphExport([memory("a"), memory("b")]));
    const deleteByIds = vi.fn(async (ids: string[]) => ({ count: ids.length }));
    await executeGraphImport({
      ...importContext(graph, [forgotten("a"), memory("b")], "merge"),
      env: { MEMORY_VECTORS: { deleteByIds } } as unknown as Env,
      conflictPolicy: "overwrite",
    });
    expect(deleteByIds).toHaveBeenCalledTimes(1);
    expect(deleteByIds.mock.calls[0]?.[0]).toHaveLength(1);
  });

  test("prepareGraphImport enforces edge and active memory plan limits", async () => {
    const { graph } = await createLocalMemoryGraph(MemoryGraph);
    const tooManyEdges = Array.from({ length: 2_501 }, (_, i) => ({
      sourceId: `m_${i}`,
      targetId: `m_${i + 1}`,
      relationship: "relates_to" as const,
      weight: 0.5,
      metadata: {},
      createdAt: "2026-12-20T00:00:00.000Z",
      updatedAt: "2026-12-20T00:00:00.000Z",
    }));
    const edgeErr = await prepareGraphImport({
      ...importContext(graph, [memory("m_0")], "replace"),
      graphExport: { ...graphExport([memory("m_0")]), edges: tooManyEdges },
    }).catch((caught) => caught);
    expect(edgeErr).toMatchObject({
      status: 429,
      code: "memory_limit_exceeded",
    });

    const overCapMemories = Array.from({ length: 251 }, (_, i) =>
      memory(`cap_${i}`),
    );
    const memErr = await prepareGraphImport(
      importContext(graph, overCapMemories, "replace"),
    ).catch((caught) => caught);
    expect(memErr).toMatchObject({
      status: 429,
      code: "memory_limit_exceeded",
    });
  });

  test("executeGraphImport attaches safetySnapshot to RouteError on failure", async () => {
    const { graph } = await createLocalMemoryGraph(MemoryGraph);
    vi.spyOn(graph, "restoreGraph").mockRejectedValueOnce(
      new Error("disk full"),
    );
    const snapshot = { snapshotId: "snp_1", created: true } as unknown as NonNullable<
      Parameters<typeof executeGraphImport>[1]
    >;
    const err = await executeGraphImport(
      importContext(graph, [memory("a")], "replace"),
      snapshot,
    ).catch((caught) => caught);
    expect(err).toMatchObject({
      status: 400,
      code: "graph_import_failed",
      message: "disk full",
      safetySnapshot: snapshot,
    });
  });
});
