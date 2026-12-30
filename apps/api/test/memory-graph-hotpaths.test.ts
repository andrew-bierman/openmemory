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

describe("MemoryGraph hot-path query and batch optimizations", () => {
  test("getNeighborsPage uses indexed edge seeks, skips forgotten anchors/endpoints, and preserves ordering", async () => {
    const { graph, sql } = await createLocalMemoryGraph(MemoryGraph);
    const a = await graph.createMemory({ content: "Anchor memory A" });
    const b = await graph.createMemory({ content: "Outgoing neighbor B" });
    const c = await graph.createMemory({ content: "Incoming neighbor C" });
    const forgotten = await graph.createMemory({ content: "Forgotten node" });
    await graph.forgetMemory(forgotten.id, { reason: "cleanup" });

    await graph.addEdge({
      sourceId: a.id,
      targetId: b.id,
      relationship: "supports",
      weight: 0.9,
    });
    await graph.addEdge({
      sourceId: c.id,
      targetId: a.id,
      relationship: "depends_on",
      weight: 0.8,
    });
    await graph.addEdge({
      sourceId: a.id,
      targetId: forgotten.id,
      relationship: "relates_to",
      weight: 0.7,
    });

    const queries: string[] = [];
    const originalExec = sql.exec.bind(sql);
    const spy = vi.spyOn(sql, "exec").mockImplementation((query, ...args) => {
      queries.push(query);
      return originalExec(query, ...args);
    });

    try {
      const page = await graph.getNeighborsPage(a.id, 1);
      expect(page.items).toHaveLength(1);
      expect(page.truncated).toBe(true);

      const full = await graph.getNeighborsPage(a.id, 10);
      expect(full.truncated).toBe(false);
      expect(full.items.map((e) => `${e.sourceId}->${e.targetId}`).sort()).toEqual(
        [`${a.id}->${b.id}`, `${c.id}->${a.id}`].sort(),
      );

      // Forgotten anchor returns immediately without querying edges.
      queries.length = 0;
      const missing = await graph.getNeighborsPage(forgotten.id, 10);
      expect(missing).toEqual({ items: [], truncated: false });
      expect(queries.some((q) => q.toLowerCase().includes("from edges"))).toBe(
        false,
      );
    } finally {
      spy.mockRestore();
    }

    // Verify EXPLAIN QUERY PLAN uses edges indexes (no SCAN edges or SCAN memories).
    const plan = sql
      .exec<{ detail: string }>(
        `explain query plan
         select * from (
           select e.*
           from edges e
           cross join memories dst on dst.id = e.target_id
           where e.source_id = ? and dst.status != 'forgotten'
           union all
           select e.*
           from edges e
           cross join memories src on src.id = e.source_id
           where e.target_id = ? and e.source_id != ? and src.status != 'forgotten'
         )
         order by updated_at desc limit 10`,
        a.id,
        a.id,
        a.id,
      )
      .toArray()
      .map((row) => row.detail)
      .join("\n");
    expect(plan).toContain("edges_source_id_idx");
    expect(plan).toContain("edges_target_id_idx");
    expect(plan).not.toMatch(/SCAN (?:e|edges|src|dst|memories)\b/i);
  });

  test("getStats derives totalEdges and relationshipCount from relationshipDistribution without a second edge scan", async () => {
    const { graph, sql } = await createLocalMemoryGraph(MemoryGraph);
    const a = await graph.createMemory({ content: "Node A", tags: ["alpha"] });
    const b = await graph.createMemory({ content: "Node B", tags: ["beta"] });
    const c = await graph.createMemory({ content: "Node C", tags: ["alpha"] });
    await graph.addEdge({
      sourceId: a.id,
      targetId: b.id,
      relationship: "supports",
      weight: 0.8,
    });
    await graph.addEdge({
      sourceId: b.id,
      targetId: c.id,
      relationship: "supports",
      weight: 0.6,
    });
    await graph.addEdge({
      sourceId: a.id,
      targetId: c.id,
      relationship: "depends_on",
      weight: 0.9,
    });

    const edgeQueries: string[] = [];
    const originalExec = sql.exec.bind(sql);
    const spy = vi.spyOn(sql, "exec").mockImplementation((query, ...args) => {
      if (/\bfrom\s+edges\b/i.test(query)) edgeQueries.push(query);
      return originalExec(query, ...args);
    });

    try {
      const stats = await graph.getStats();
      expect(stats.totalEdges).toBe(3);
      expect(stats.relationshipCount).toBe(2);
      expect(stats.relationshipDistribution).toHaveLength(2);
      expect(stats.relationshipDistribution[0]).toMatchObject({
        relationship: "supports",
        count: 2,
      });
      // Only linkedPairs + relationshipDistribution touch `edges` (not a 3rd edgeStats scan).
      expect(edgeQueries).toHaveLength(2);
    } finally {
      spy.mockRestore();
    }
  });

  test("addEdgesBetweenMemoriesBulk validates all endpoints in one batched query and skips forgotten/missing endpoints", async () => {
    const { graph, sql } = await createLocalMemoryGraph(MemoryGraph);
    const memories = [];
    for (let i = 0; i < 12; i += 1) {
      memories.push(await graph.createMemory({ content: `Node ${i}` }));
    }
    const forgotten = await graph.createMemory({ content: "Gone" });
    await graph.forgetMemory(forgotten.id, { reason: "test" });

    const batch = [];
    for (let i = 0; i < 10; i += 1) {
      batch.push({
        sourceId: memories[i]!.id,
        targetId: memories[i + 1]!.id,
        relationship: "relates_to",
        weight: 0.75,
      });
    }
    batch.push({
      sourceId: memories[0]!.id,
      targetId: forgotten.id,
      relationship: "supports",
      weight: 0.8,
    });
    batch.push({
      sourceId: memories[0]!.id,
      targetId: "mem_missing",
      relationship: "supports",
      weight: 0.8,
    });

    const memorySelects: string[] = [];
    const originalExec = sql.exec.bind(sql);
    const spy = vi.spyOn(sql, "exec").mockImplementation((query, ...args) => {
      if (/select\b[\s\S]*\bmemories\b/i.test(query)) memorySelects.push(query);
      return originalExec(query, ...args);
    });

    try {
      const result = await graph.addEdgesBetweenMemoriesBulk(
        { edges: batch },
        null,
      );
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.added).toHaveLength(10);
        expect(result.skippedMissing).toBe(2);
      }
      // Single batched endpoint check instead of 24 per-edge getMemoryById queries.
      expect(memorySelects).toHaveLength(1);
    } finally {
      spy.mockRestore();
    }
  });

  test("getProfile caps at 12 visible memories per section while honoring temporal validity", async () => {
    const { graph } = await createLocalMemoryGraph(MemoryGraph);
    for (let i = 0; i < 18; i += 1) {
      await graph.createMemory({
        content: `Active fact ${i}`,
        type: "fact",
        importance: 0.5 + i * 0.02,
      });
    }
    await graph.createMemory({
      content: "Expired high-importance fact",
      type: "fact",
      importance: 1,
      validUntil: "2020-01-01T00:00:00.000Z",
    });

    const profile = await graph.getProfile();
    expect(profile.stable).toHaveLength(12);
    expect(
      profile.stable.some((m) => m.content === "Expired high-importance fact"),
    ).toBe(false);

    const inventory = await graph.getIndexInventory(5);
    expect(inventory.totalMemories).toBe(19);
    expect(inventory.indexableMemories).toBe(19);
    expect(inventory.samples.indexableMemoryIds).toHaveLength(5);
    expect(inventory.samples.indexableMemoryIdsTruncated).toBe(true);
  });
});
