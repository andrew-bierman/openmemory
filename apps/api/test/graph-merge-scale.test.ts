import type { GraphExportPayload } from "@openmemory/core";
import { describe, expect, test, vi } from "vitest";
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
type Memory = GraphExportPayload["memories"][number];
type Edge = GraphExportPayload["edges"][number];

const AT = "2026-01-01T00:00:00.000Z";
const STORED = 600;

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
    createdAt: AT,
    updatedAt: AT,
    ...overrides,
  };
}

function edge(sourceId: string, targetId: string): Edge {
  return {
    sourceId,
    targetId,
    relationship: "relates_to",
    weight: 0.5,
    metadata: {},
    createdAt: AT,
    updatedAt: AT,
  };
}

function graphExport(memories: Memory[], edges: Edge[] = []) {
  return { version: 1 as const, exportedAt: AT, memories, edges };
}

async function setup() {
  const { graph, sql } = await createLocalMemoryGraph(MemoryGraph);
  await graph.restoreGraph(
    graphExport(
      Array.from({ length: STORED }, (_, index) => memory(`mem_${index}`)),
    ),
  );
  /** Statements run by `work`, and the rows they handed to JavaScript. */
  const measure = async <T>(work: () => Promise<T>) => {
    const original = sql.exec;
    let statements = 0;
    let rows = 0;
    sql.exec = ((query: string, ...bindings: unknown[]) => {
      const result = original(query, ...bindings);
      statements += 1;
      rows += result.toArray().length;
      return result;
    }) as typeof sql.exec;
    try {
      return { result: await work(), statements, rows };
    } finally {
      sql.exec = original;
    }
  };
  return { graph, sql, measure };
}

describe("merging a small file into a large graph", () => {
  const incoming = () =>
    graphExport(
      [memory("mem_new"), memory("mem_1", { content: "Changed" })],
      [edge("mem_new", "mem_2")],
    );

  test("a preview reads only the memories the file names", async () => {
    const { graph, measure } = await setup();
    const { result, rows } = await measure(() =>
      graph.previewGraphImport(incoming(), "merge", "overwrite"),
    );
    expect(result.impact).toMatchObject({
      memoriesImported: 1,
      memoriesOverwritten: 1,
      memoriesSkipped: 0,
    });
    expect(result.existing.memories).toBe(STORED);
    expect(result.conflicts.changedMemoryIds).toEqual(["mem_1"]);
    expect(result.candidates.newMemoryIds).toEqual(["mem_new"]);
    expect(rows).toBeLessThan(20);
  });

  test("a merge reads only the memories the file names", async () => {
    const { graph, measure } = await setup();
    const { result, rows } = await measure(() =>
      graph.mergeGraph(incoming(), "overwrite"),
    );
    expect(result).toMatchObject({
      importedMemoryIds: ["mem_new"],
      overwrittenMemoryIds: ["mem_1"],
      edgesImported: 1,
    });
    expect(rows).toBeLessThan(20);
    expect((await graph.getMemory("mem_1"))?.content).toBe("Changed");
    expect(await graph.countMemories(false)).toBe(STORED + 1);
  });

  test("an edge may end at a stored memory, even a forgotten one, but not at an unknown one", async () => {
    const { graph } = await setup();
    await graph.forgetMemory("mem_3", {});
    const file = (target: string) =>
      graphExport([memory("mem_new")], [edge("mem_new", target)]);

    await expect(
      graph.previewGraphImport(file("mem_3"), "merge"),
    ).resolves.toMatchObject({ impact: { edgesImported: 1 } });
    for (const attempt of [
      () => graph.previewGraphImport(file("mem_missing"), "merge"),
      () => graph.mergeGraph(file("mem_missing")),
      // A replace drops the stored memories, so they cannot be endpoints.
      () => graph.previewGraphImport(file("mem_3"), "replace"),
    ]) {
      await expect(attempt()).rejects.toThrow(
        "graph_export_contains_dangling_edges",
      );
    }
    expect(await graph.getMemory("mem_new")).toBeUndefined();
    await graph.mergeGraph(file("mem_3"));
    expect(await graph.getMemory("mem_new")).toBeDefined();
  });

  test("endpoints are found across lookup batches", async () => {
    const { graph } = await createLocalMemoryGraph(MemoryGraph);
    const count = 2_100;
    await graph.restoreGraph(
      graphExport(
        Array.from({ length: count }, (_, index) => memory(`mem_${index}`)),
      ),
    );
    const edges = Array.from({ length: count }, (_, index) =>
      edge("mem_new", `mem_${index}`),
    );
    const merged = await graph.mergeGraph(
      graphExport([memory("mem_new")], edges),
    );
    expect(merged.edgesImported).toBe(count);
  });
});

test("tags and entities of a memory are written in one statement each", async () => {
  const { graph, sql, measure } = await setup();
  const names = (prefix: string, count: number) =>
    Array.from({ length: count }, (_, index) => `${prefix}-${index}`);
  const few = await measure(() =>
    graph.mergeGraph(
      graphExport([memory("mem_few", { tags: ["a"], entityIds: ["b"] })]),
    ),
  );
  const tags = ["123", 'quote "it"', "École", ...names("tag", 40)];
  const entityIds = names("ent", 45);
  const many = await measure(() =>
    graph.mergeGraph(
      graphExport([memory("mem_many", { tags: [...tags, "123"], entityIds })]),
    ),
  );
  expect(many.statements).toBe(few.statements);
  const stored = (table: string, column: string) =>
    sql
      .exec<{ value: string }>(
        `select ${column} as value from ${table} where memory_id = 'mem_many'`,
      )
      .toArray()
      .map((row) => row.value)
      .sort();
  expect(stored("memory_tags", "tag")).toEqual([...tags].sort());
  expect(stored("memory_entities", "entity_id")).toEqual([...entityIds].sort());
});
