import {
  type GraphExportPayload,
  PLAN_LIMITS,
  type PlanLimits,
} from "@openmemory/core";
import { describe, expect, test, vi } from "vitest";
import type { Env } from "../src/env";
import { createLocalMemoryGraph } from "./support/local-memory-graph";
import {
  clampMemoryLists,
  enrichMemoryInput,
  entityId,
  extractMemorySignals,
  MEMORY_TAG_LIMIT,
  mergeCapped,
} from "../src/memory-signals";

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
const { executeGraphImport, prepareGraphImport, RouteError } =
  await import("../src/graph-import");
const { PlanQuotaError } = await import("../src/plans");

type Graph = InstanceType<typeof MemoryGraph>;
type Memory = GraphExportPayload["memories"][number];
type Edge = GraphExportPayload["edges"][number];

const LIMITS = {
  ...PLAN_LIMITS.free,
  maxMemories: 2,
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

function edge(
  sourceId: string,
  targetId: string,
  overrides: Partial<Edge> = {},
): Edge {
  return {
    sourceId,
    targetId,
    relationship: "supports",
    weight: 0.5,
    metadata: {},
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function payload(memories: Memory[], edges: Edge[] = []): GraphExportPayload {
  return {
    version: 1,
    exportedAt: "2026-01-01T00:00:00.000Z",
    memories,
    edges,
  };
}

function context(
  graph: Graph,
  graphExport: GraphExportPayload,
  overrides: Partial<{ limits: PlanLimits; mode: "replace" | "merge" }> = {},
) {
  return {
    env: {} as Env,
    tenantId: "tenant-import",
    graph,
    plan: "free" as const,
    limits: LIMITS,
    graphExport,
    mode: "replace" as const,
    conflictPolicy: "skip" as const,
    ...overrides,
  };
}

async function localGraph() {
  return (await createLocalMemoryGraph(MemoryGraph)).graph;
}

describe("graph import bounds and referential integrity", () => {
  test("rejects oversized content before preview or quota consumption", async () => {
    const graph = await localGraph();
    const preview = vi.spyOn(graph, "previewGraphImport");
    const error = await prepareGraphImport(
      context(graph, payload([memory("a", { content: "123456789" })]), {
        limits: { ...LIMITS, maxMemoryChars: 8 } as unknown as PlanLimits,
      }),
    ).catch((caught) => caught);

    expect(error).toBeInstanceOf(PlanQuotaError);
    expect(error).toMatchObject({
      status: 400,
      code: "memory_content_too_large",
      limit: 8,
      used: 9,
    });
    expect(preview).not.toHaveBeenCalled();
    expect((await graph.getUsageSnapshot()).dailyWrites).toBe(0);
  });

  test("enforces the free edge import limit at 2,500 before preview", async () => {
    const graph = await localGraph();
    const preview = vi.spyOn(graph, "previewGraphImport");
    const memories = [memory("a"), memory("b")];
    const tooMany = Array.from({ length: 2_501 }, () => edge("a", "b"));
    const error = await prepareGraphImport(
      context(graph, payload(memories, tooMany)),
    ).catch((caught) => caught);

    expect(error).toBeInstanceOf(PlanQuotaError);
    expect(error).toMatchObject({
      status: 429,
      code: "memory_limit_exceeded",
      limit: 2_500,
      used: 2_501,
    });
    expect(preview).not.toHaveBeenCalled();
    expect((await graph.getUsageSnapshot()).dailyWrites).toBe(0);

    const atLimit = await prepareGraphImport(
      context(graph, payload(memories, tooMany.slice(0, 2_500))),
    );
    expect(atLimit.incoming.edges).toBe(2_500);
  });

  test("rejects dangling edges without changing the graph or quota", async () => {
    const graph = await localGraph();
    await graph.restoreGraph(payload([memory("a"), memory("b")]));

    const replaceError = await prepareGraphImport(
      context(graph, payload([memory("a")], [edge("a", "b")])),
    ).catch((caught) => caught);
    expect(replaceError).toBeInstanceOf(RouteError);
    expect(replaceError).toMatchObject({
      status: 400,
      code: "graph_import_failed",
      message: "graph_export_contains_dangling_edges",
    });

    const mergeError = await prepareGraphImport(
      context(graph, payload([memory("a")], [edge("a", "missing_memory")]), {
        mode: "merge",
      }),
    ).catch((caught) => caught);
    expect(mergeError).toMatchObject({
      status: 400,
      code: "graph_import_failed",
      message: "graph_export_contains_dangling_edges",
    });
    expect(await graph.listMemories()).toHaveLength(2);
    expect(await graph.listEdges()).toEqual([]);
    expect((await graph.getUsageSnapshot()).dailyWrites).toBe(0);
  });

  test("legacy self-loops and duplicate edge records stay importable and collapse to one row", async () => {
    const graph = await localGraph();
    const importContext = context(
      graph,
      payload(
        [memory("a"), memory("b")],
        [
          edge("a", "b", { weight: 0.9 }),
          edge("a", "b", { weight: 0.25 }),
          edge("a", "a", { weight: 0.1 }),
        ],
      ),
    );

    await prepareGraphImport(importContext);
    const result = await executeGraphImport(importContext);

    expect(result.edgesImported).toBe(3);
    expect(await graph.listEdges()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ sourceId: "a", targetId: "b", weight: 0.25 }),
        expect.objectContaining({ sourceId: "a", targetId: "a", weight: 0.1 }),
      ]),
    );
    expect(await graph.listEdges()).toHaveLength(2);
  });
});

describe("memory signal bounds and deterministic aggregation", () => {
  test("treats hashtags as tags without leaking acronyms into entities", () => {
    const signals = extractMemorySignals("Notes on #API and #MCP plus RAG.");
    expect(signals.tags).toEqual(expect.arrayContaining(["api", "mcp", "rag"]));
    expect(signals.entityIds).not.toContain("api");
    expect(signals.entityIds).not.toContain("mcp");
    expect(signals.entityIds).toContain("rag");
  });

  test("caps entities, relationships, and tags deterministically", () => {
    const suffix = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
    const entities = Array.from(
      { length: 40 },
      (_, i) =>
        `Asset${suffix[i % suffix.length]}${Math.floor(i / suffix.length)}`,
    ).join(". ");
    const tags = Array.from({ length: 25 }, (_, i) => `#tag${i}`).join(" ");
    const relationships = Array.from(
      { length: 25 },
      (_, i) =>
        `Source${suffix[i % suffix.length]} supports Target${suffix[(i + 1) % suffix.length]}.`,
    ).join(" ");
    const content = `${entities} ${tags} ${relationships}`;

    const first = extractMemorySignals(content);
    expect(first.entityIds).toHaveLength(30);
    expect(first.relationships).toHaveLength(20);
    expect(first.tags).toHaveLength(20);
    expect(first.tags).toEqual(Array.from({ length: 20 }, (_, i) => `tag${i}`));
    expect(extractMemorySignals(content)).toEqual(first);
  });

  test("drops self-loop and duplicate relationships", () => {
    const signals = extractMemorySignals(
      "Alpha supports Alpha. Beta supports Gamma. Beta supports Gamma. Beta depends on Gamma.",
    );
    const keys = signals.relationships.map(
      (rel) =>
        `${rel.sourceEntityId}:${rel.relationship}:${rel.targetEntityId}`,
    );
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).not.toContain("alpha:supports:alpha");
    expect(keys).toEqual(
      expect.arrayContaining(["beta:supports:gamma", "beta:depends_on:gamma"]),
    );
  });

  test("mergeCapped preserves oversized callers while clampMemoryLists leaves other values alone", () => {
    const oversized = Array.from(
      { length: MEMORY_TAG_LIMIT + 5 },
      (_, i) => `tag${i}`,
    );
    expect(mergeCapped(oversized, ["derived"], MEMORY_TAG_LIMIT)).toEqual(
      oversized,
    );
    expect(mergeCapped([" Graph ", "graph", "rag"], ["mcp"], 3)).toEqual([
      "Graph",
      "rag",
      "mcp",
    ]);

    const untouched = clampMemoryLists({
      id: "mem_1",
      tags: "not-an-array" as unknown as string[],
      entityIds: null as unknown as string[],
    });
    expect(untouched.tags).toBe("not-an-array");
    expect(untouched.entityIds).toBeNull();
    expect(entityId(`A ${"b".repeat(200)}`)).toHaveLength(160);
  });
});
