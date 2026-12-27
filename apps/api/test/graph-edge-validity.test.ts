import { GraphExportPayloadSchema } from "@openmemory/core";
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
type Graph = InstanceType<typeof MemoryGraph>;

const START = "2024-01-01T00:00:00.000Z";
const END = "2025-01-01T00:00:00.000Z";

async function setup() {
  const { graph } = await createLocalMemoryGraph<Graph>(MemoryGraph);
  const source = await graph.createMemory({ content: "Source" });
  const target = await graph.createMemory({ content: "Target" });
  const key = {
    sourceId: source.id,
    targetId: target.id,
    relationship: "supports",
  };
  return { graph, key };
}

describe("edge validity", () => {
  test("saving an ended edge again keeps when it held", async () => {
    const { graph, key } = await setup();
    const window = { validFrom: START, validUntil: END };
    await graph.addEdge({ ...key, ...window });
    const again = await graph.addEdge({ ...key, validUntil: END, weight: 0.4 });
    expect(again).toMatchObject({ ...window, weight: 0.4 });
    expect((await graph.listEdges())[0]).toMatchObject(window);
  });

  test("saving an ended edge without an end starts it over", async () => {
    const { graph, key } = await setup();
    await graph.addEdge({ ...key, validFrom: START, validUntil: END });
    const again = await graph.addEdge(key);
    expect(again.validUntil).toBeUndefined();
    expect(again.validFrom).toBe(again.updatedAt);
  });

  test("an end in the past does not get a start after it", async () => {
    const { graph, key } = await setup();
    const saved = await graph.addEdge({ ...key, validUntil: END });
    expect(saved.validFrom).toBeUndefined();
    const [stored] = await graph.listEdges();
    expect(stored?.validUntil).toBe(END);
    expect(stored).not.toHaveProperty("validFrom");
  });

  test("an end before the saved start drops that start", async () => {
    const { graph, key } = await setup();
    await graph.addEdge({ ...key, validFrom: END });
    const saved = await graph.addEdge({ ...key, validUntil: START });
    expect(saved.validFrom).toBeUndefined();
    expect(saved.validUntil).toBe(START);
  });

  test("a self-loop or an empty window is refused and costs no write", async () => {
    const { graph, key } = await setup();
    const quota = { maxMemories: 10, dailyWrites: 10 };
    for (const invalid of [
      { ...key, targetId: key.sourceId },
      { ...key, validFrom: END, validUntil: START },
      { ...key, validFrom: START, validUntil: START },
    ]) {
      await expect(graph.addEdge(invalid)).rejects.toThrow();
      await expect(
        graph.addEdgeBetweenMemories(invalid, quota),
      ).rejects.toThrow();
    }
    expect(await graph.listEdges()).toEqual([]);
    expect((await graph.getUsageSnapshot()).dailyWrites).toBe(0);
  });

  test("an old export with a self-loop and an empty window still restores", async () => {
    const { graph, key } = await setup();
    const exported = await graph.exportGraph();
    const stored = { ...key, weight: 0.5, createdAt: START, updatedAt: START };
    const old = GraphExportPayloadSchema.parse({
      ...exported,
      edges: [
        { ...stored, targetId: key.sourceId },
        { ...stored, validFrom: END, validUntil: START },
      ],
    });
    expect((await graph.restoreGraph(old)).edgesImported).toBe(2);
    expect(await graph.listEdges()).toHaveLength(2);
  });
});
