import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Env } from "../src/env";
import { ingestSourceDocument } from "../src/source-ingestion";
import {
  indexMemories,
  SEMANTIC_INDEX_BATCH_SIZE,
  semanticVectorId,
} from "../src/semantic-index";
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

const TENANT = "tenant-a";
type Row = { id: string; values: number[] };

async function setup() {
  const { graph } = await createLocalMemoryGraph(MemoryGraph);
  const vectors = new Map<string, number[]>();
  const embedText = (text: string) => [text.length, 1];
  const aiRun = vi.fn(
    async (_model: string, { text }: { text: string | string[] }) => ({
      data: [text].flat().map(embedText),
    }),
  );
  const upsert = vi.fn(async (rows: Row[]) => {
    for (const row of rows) vectors.set(row.id, row.values);
  });
  const snapshot = vi.spyOn(graph, "getIndexSnapshot");
  const env = {
    EMBEDDING_MODEL: "@cf/test",
    MEMORY_GRAPHS: { idFromName: (id: string) => id, get: () => graph },
    MEMORY_EXTRACTION_QUEUE: { send: async () => {} },
    AI: { run: aiRun },
    MEMORY_VECTORS: {
      upsert,
      deleteByIds: async (ids: string[]) => {
        for (const id of ids) vectors.delete(id);
      },
    },
  } as unknown as Env;
  const remember = async (count: number) => {
    const memories = [];
    for (let index = 0; index < count; index += 1) {
      memories.push(
        await graph.createMemory({ content: `Note ${"x".repeat(index)}` }),
      );
    }
    return memories;
  };
  const vectorOf = (id: string) => vectors.get(semanticVectorId(TENANT, id));
  return { graph, env, vectors, aiRun, upsert, snapshot, remember, vectorOf };
}

describe("batched semantic indexing", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  test("indexes 120 memories in 3 batches, each vector under its own memory", async () => {
    const h = await setup();
    const memories = await h.remember(120);

    const results = await indexMemories(
      h.env,
      TENANT,
      memories.map((memory) => memory.id),
      0,
    );

    expect(results.map((result) => result.vectorId)).toEqual(
      memories.map((memory) => semanticVectorId(TENANT, memory.id)),
    );
    expect(results.every((result) => result.indexed)).toBe(true);
    expect(results.some((result) => "embedding" in result)).toBe(false);
    for (const memory of memories) {
      expect(h.vectorOf(memory.id)).toEqual([memory.content.length, 1]);
    }
    const batches = Math.ceil(120 / SEMANTIC_INDEX_BATCH_SIZE);
    expect(h.aiRun).toHaveBeenCalledTimes(batches);
    expect(h.upsert).toHaveBeenCalledTimes(batches);
    expect(h.snapshot).toHaveBeenCalledTimes(batches * 3);
  });

  test("skips memories that are missing or no longer current", async () => {
    const h = await setup();
    const [live, forgotten] = await h.remember(2);
    if (!live || !forgotten) throw new Error("setup failed");
    await h.graph.forgetMemory(forgotten.id, {});

    await expect(
      indexMemories(h.env, TENANT, [forgotten.id, live.id, "mem_missing"], 0),
    ).resolves.toMatchObject([
      { attempted: false, error: "stale_memory_generation" },
      { attempted: true, indexed: true },
      { attempted: false, error: "stale_memory_generation" },
    ]);
    expect(h.vectors.size).toBe(1);
  });

  test.each(["embedding", "upsert"] as const)(
    "a memory forgotten during the %s loses its vector, the rest keep theirs",
    async (stage) => {
      const h = await setup();
      const memories = await h.remember(3);
      const ids = memories.map((memory) => memory.id);
      const target = ids[1] as string;
      const step = stage === "embedding" ? h.aiRun : h.upsert;
      const run = step.getMockImplementation() as (
        ...args: unknown[]
      ) => Promise<never>;
      step.mockImplementationOnce(async (...args: unknown[]) => {
        await h.graph.forgetMemory(target, {});
        return run(...args);
      });

      const results = await indexMemories(h.env, TENANT, ids, 0);

      expect(results.map((result) => result.indexed)).toEqual([
        true,
        false,
        true,
      ]);
      expect(results[1]?.error).toBe("stale_memory_generation");
      expect(h.vectorOf(target)).toBeUndefined();
      expect(h.vectors.size).toBe(2);
    },
  );

  test("a purge during the embedding leaves no vectors", async () => {
    const h = await setup();
    const ids = (await h.remember(3)).map((memory) => memory.id);
    h.aiRun.mockImplementationOnce(async () => {
      await h.graph.purgeTenantData();
      return { data: ids.map(() => [1, 1]) };
    });

    const results = await indexMemories(h.env, TENANT, ids, 0);

    expect(new Set(results.map((result) => result.error))).toEqual(
      new Set(["stale_memory_generation"]),
    );
    expect(h.upsert).not.toHaveBeenCalled();
  });

  test("one text the provider rejects does not fail its batch", async () => {
    const h = await setup();
    const memories = await h.remember(4);
    const bad = memories[2]?.content as string;
    const run = h.aiRun.getMockImplementation() as NonNullable<
      ReturnType<typeof h.aiRun.getMockImplementation>
    >;
    h.aiRun.mockImplementation(async (model, input) => {
      if ([input.text].flat().includes(bad)) throw new Error("bad input");
      return run(model, input);
    });

    const results = await indexMemories(
      h.env,
      TENANT,
      memories.map((memory) => memory.id),
      0,
    );

    expect(results.map((result) => result.indexed)).toEqual([
      true,
      true,
      false,
      true,
    ]);
    expect(results[2]?.error).toBe("semantic_index_failed");
    expect(h.upsert).toHaveBeenCalledTimes(1);
  });

  test("never assigns vectors by position when the provider returns too few", async () => {
    const h = await setup();
    const memories = await h.remember(3);
    h.aiRun.mockImplementationOnce(async () => ({ data: [[9, 9]] }));

    await indexMemories(
      h.env,
      TENANT,
      memories.map((memory) => memory.id),
      0,
    );

    for (const memory of memories) {
      expect(h.vectorOf(memory.id)).toEqual([memory.content.length, 1]);
    }
  });

  const source = {
    content: Array.from({ length: 300 }, (_, i) => `word${i}`).join(" "),
    source: "test",
    tags: [],
    metadata: {},
    chunkSize: 400,
    overlap: 0,
  };

  test("a multi-chunk source is embedded in one call", async () => {
    const h = await setup();
    const result = await ingestSourceDocument({
      env: h.env,
      graph: h.graph,
      input: source,
      sourceId: "source-1",
      tenantId: TENANT,
    });
    expect(result.chunkCount).toBeGreaterThan(3);
    expect(h.vectors.size).toBe(result.chunkCount);
    expect(h.aiRun).toHaveBeenCalledTimes(1);
  });

  test("chunks written before an ingestion fails are still indexed", async () => {
    const h = await setup();
    const createMemory = h.graph.createMemory.bind(h.graph);
    let calls = 0;
    vi.spyOn(h.graph, "createMemory").mockImplementation(async (...args) => {
      calls += 1;
      if (calls === 3) throw new Error("storage failure");
      return createMemory(...args);
    });
    await expect(
      ingestSourceDocument({
        env: h.env,
        graph: h.graph,
        input: source,
        sourceId: "source-1",
        tenantId: TENANT,
      }),
    ).rejects.toThrow("storage failure");
    expect(h.vectors.size).toBe(2);
  });
});
