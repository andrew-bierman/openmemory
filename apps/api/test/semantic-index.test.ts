import { afterEach, describe, expect, test, vi } from "vitest";
import type { Env } from "../src/env";
import {
  autoLinkSemanticNeighbors,
  deleteTenantVectors,
  embed,
  getSemanticIndexDiagnostic,
  indexMemory,
  isMemoryForIndex,
  SEMANTIC_SEARCH_TIMEOUT_MS,
  type SemanticAutoLinkGraph,
  semanticSearch,
  semanticSearchMatches,
  semanticTenantPartition,
  semanticVectorId,
} from "../src/semantic-index";

describe("semantic index provider contracts", () => {
  afterEach(() => vi.useRealTimers());

  test.each(["embedding", "vector query"])(
    "recall stops waiting for a stalled %s",
    async (stalled) => {
      vi.useFakeTimers();
      const never = vi.fn(() => new Promise(() => {}));
      const env = fakeEnv(
        stalled === "embedding" ? { aiRun: never } : { vectorQuery: never },
      );
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        const pending = semanticSearch(env, "tenant-a", "query", 5);
        await vi.advanceTimersByTimeAsync(SEMANTIC_SEARCH_TIMEOUT_MS);
        await expect(pending).resolves.toEqual([]);
        expect(never).toHaveBeenCalledTimes(1);
      } finally {
        errorSpy.mockRestore();
      }
    },
  );

  test("embeds text through the configured Workers AI model", async () => {
    const aiRun = vi.fn(async () => ({ data: [[0.1, 0.2, 0.3]] }));
    const env = fakeEnv({ aiRun });

    await expect(embed(env, "Graph Indexing")).resolves.toEqual([
      0.1, 0.2, 0.3,
    ]);
    expect(aiRun).toHaveBeenCalledWith("@cf/test/embedding", {
      text: "Graph Indexing",
    });
  });

  test("builds Vectorize ids under Cloudflare's hosted limit", () => {
    const vectorId = semanticVectorId(
      "2wb0oyknll738tgsbraljldthgylwprb",
      "mem_ad20b24d-1ac1-4caa-8a5a-c5a062bf91f7",
    );

    expect(vectorId).toMatch(
      /^t_[\da-f]{16}:mem_[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/,
    );
    expect(new TextEncoder().encode(vectorId).length).toBeLessThanOrEqual(64);
  });

  test("upserts Vectorize records with tenant-scoped ids and scalar recall metadata", async () => {
    const vectorUpsert = vi.fn(async () => {});
    const env = fakeEnv({ vectorUpsert });

    await expect(
      indexMemory(env, "tenant-a", {
        id: "mem_1",
        content: "Graph memory uses Vectorize.",
        source: "api",
        tags: ["graph"],
        status: "active",
        isLatest: true,
      }),
    ).resolves.toMatchObject({
      attempted: true,
      indexed: true,
      vectorId: semanticVectorId("tenant-a", "mem_1"),
    });

    expect(vectorUpsert).toHaveBeenCalledWith([
      {
        id: semanticVectorId("tenant-a", "mem_1"),
        values: [0.1, 0.2, 0.3],
        metadata: {
          tenantId: "tenant-a",
          generation: 0,
          memoryId: "mem_1",
          source: "api",
          status: "active",
          isLatest: true,
        },
      },
    ]);
  });

  test("returns bounded semantic index errors without throwing graph writes", async () => {
    const vectorUpsert = vi.fn(async () => {
      throw new Error("provider included private diagnostics");
    });
    const env = fakeEnv({ vectorUpsert });

    await expect(
      indexMemory(env, "tenant-a", {
        id: "mem_1",
        content: "Graph memory uses Vectorize.",
        source: "api",
        tags: ["graph"],
        status: "active",
        isLatest: true,
      }),
    ).resolves.toEqual({
      attempted: true,
      indexed: false,
      vectorId: semanticVectorId("tenant-a", "mem_1"),
      error: "semantic_index_failed",
    });
  });

  test("reports no-op index results when semantic bindings are unavailable", async () => {
    const env = { EMBEDDING_MODEL: "@cf/test/embedding" } as Env;

    await expect(
      indexMemory(env, "tenant-a", {
        id: "mem_1",
        content: "Graph memory uses Vectorize.",
        source: "api",
        tags: ["graph"],
        status: "active",
        isLatest: true,
      }),
    ).resolves.toEqual({
      attempted: false,
      indexed: false,
      vectorId: semanticVectorId("tenant-a", "mem_1"),
      error: "semantic_bindings_unavailable",
    });
  });

  test("normalizes Vectorize delete result shapes", async () => {
    const vectorDeleteByIds = vi.fn(async () => undefined);
    const env = fakeEnv({ vectorDeleteByIds });

    await expect(
      deleteTenantVectors(env, "tenant-a", ["mem_1", "mem_2"]),
    ).resolves.toEqual({
      attempted: 2,
      deleted: 2,
      vectorizeConfigured: true,
    });
    expect(vectorDeleteByIds).toHaveBeenCalledWith([
      semanticVectorId("tenant-a", "mem_1"),
      semanticVectorId("tenant-a", "mem_2"),
    ]);
  });

  test("uses Vectorize delete count when provided", async () => {
    const vectorDeleteByIds = vi.fn(async () => ({ count: 1 }));
    const env = fakeEnv({ vectorDeleteByIds });

    await expect(
      deleteTenantVectors(env, "tenant-a", ["mem_1", "mem_2"]),
    ).resolves.toMatchObject({
      attempted: 2,
      deleted: 1,
    });
  });

  test("queries Vectorize with active latest tenant filter and returns memory ids", async () => {
    const vectorQuery = vi.fn(async () => ({
      matches: [
        { metadata: { memoryId: "mem_a" } },
        { metadata: { memoryId: "mem_b" } },
        { metadata: { ignored: true } },
      ],
    }));
    const env = fakeEnv({ vectorQuery });

    await expect(
      semanticSearch(env, "tenant-a", "graph recall", 20),
    ).resolves.toEqual(["mem_a", "mem_b"]);
    expect(vectorQuery).toHaveBeenCalledWith([0.1, 0.2, 0.3], {
      topK: 50,
      filter: { tenantId: "tenant-a", status: "active", isLatest: true },
      returnMetadata: true,
    });
  });

  test("falls back cleanly when bindings are absent or memory shape is invalid", async () => {
    const env = { EMBEDDING_MODEL: "@cf/test/embedding" } as Env;

    await expect(semanticSearch(env, "tenant-a", "query", 5)).resolves.toEqual(
      [],
    );
    await expect(
      indexMemory(env, "tenant-a", { id: "mem_1" }),
    ).resolves.toEqual({
      attempted: false,
      indexed: false,
      error: "invalid_memory_shape",
    });
    expect(isMemoryForIndex({ id: "mem_1" })).toBe(false);
    expect(
      isMemoryForIndex({
        id: "mem_1",
        content: "hello",
        source: "api",
        tags: [],
      }),
    ).toBe(false);
    expect(
      isMemoryForIndex({
        id: "mem_1",
        content: "hello",
        source: "api",
        tags: [],
        status: "active",
        isLatest: "true",
      }),
    ).toBe(false);
    expect(
      isMemoryForIndex({
        id: "mem_1",
        content: "hello",
        source: "api",
        tags: [],
        status: "active",
        isLatest: true,
      }),
    ).toBe(true);
  });

  test("diagnoses missing and stale vector samples from graph inventory", async () => {
    const vectorGetByIds = vi.fn(async (ids: string[]) =>
      ids.includes(semanticVectorId("tenant-a", "mem_old"))
        ? [{ id: semanticVectorId("tenant-a", "mem_old"), values: [0.1] }]
        : [{ id: semanticVectorId("tenant-a", "mem_current"), values: [0.2] }],
    );
    const env = fakeEnv({ vectorGetByIds });

    await expect(
      getSemanticIndexDiagnostic(env, "tenant-a", {
        indexableMemories: 2,
        purgeableMemories: 1,
        indexableMemoryIds: ["mem_current", "mem_missing"],
        purgeableMemoryIds: ["mem_old"],
      }),
    ).resolves.toEqual({
      checkedVectorSample: 2,
      configured: true,
      expectedVectors: 2,
      missingVectorSample: ["mem_missing"],
      repairRecommended: true,
      staleVectorCandidates: 1,
      staleVectorSample: ["mem_old"],
      status: "needs_repair",
      vectorizeConfigured: true,
      workersAiConfigured: true,
    });
    expect(vectorGetByIds).toHaveBeenCalledWith([
      semanticVectorId("tenant-a", "mem_current"),
      semanticVectorId("tenant-a", "mem_missing"),
    ]);
    expect(vectorGetByIds).toHaveBeenCalledWith([
      semanticVectorId("tenant-a", "mem_old"),
    ]);
  });

  test.each([
    ["no data", async () => ({}), "embedding_unavailable"],
    ["empty data", async () => ({ data: [] }), "embedding_unavailable"],
    ["no response", async () => undefined, "semantic_index_failed"],
    [
      "a rejection",
      async () => {
        throw new Error("provider included private diagnostics");
      },
      "semantic_index_failed",
    ],
  ])(
    "neither indexes nor queries when Workers AI returns %s",
    async (_name, run, error) => {
      const vectorUpsert = vi.fn(async () => {});
      const vectorQuery = vi.fn(async () => ({
        matches: [{ score: 0.9, metadata: { memoryId: "mem_1" } }],
      }));
      const env = fakeEnv({ aiRun: vi.fn(run), vectorQuery, vectorUpsert });

      await expect(
        indexMemory(env, "tenant-a", {
          id: "mem_1",
          content: "Graph memory uses Vectorize.",
          source: "api",
          tags: ["graph"],
          status: "active",
          isLatest: true,
        }),
      ).resolves.toEqual({
        attempted: true,
        indexed: false,
        vectorId: semanticVectorId("tenant-a", "mem_1"),
        error,
      });
      await expect(
        semanticSearchMatches(env, "tenant-a", "graph recall", 5),
      ).resolves.toEqual([]);
      expect(vectorUpsert).not.toHaveBeenCalled();
      expect(vectorQuery).not.toHaveBeenCalled();
    },
  );

  test("returns no matches when the Vectorize query rejects", async () => {
    const vectorQuery = vi.fn(async () => {
      throw new Error("provider included private diagnostics");
    });

    await expect(
      semanticSearchMatches(fakeEnv({ vectorQuery }), "tenant-a", "graph", 5),
    ).resolves.toEqual([]);
    expect(vectorQuery).toHaveBeenCalledTimes(1);
  });

  test("scopes the query to the tenant generation and drops matches without a memory id", async () => {
    const vectorQuery = vi.fn(async () => ({
      matches: [
        { score: 0.9, metadata: { memoryId: "mem_a" } },
        { score: 0.8, metadata: { memoryId: 42 } },
        { score: 0.8, metadata: null },
        { score: 0.8 },
        { metadata: { memoryId: "mem_b" } },
      ],
    }));
    const env = fakeEnv({ getIngestionGeneration: async () => 3, vectorQuery });

    await expect(
      semanticSearchMatches(env, "tenant-a", "graph recall", 5),
    ).resolves.toEqual([
      { id: "mem_a", score: 0.9 },
      { id: "mem_b", score: undefined },
    ]);
    expect(vectorQuery).toHaveBeenCalledWith([0.1, 0.2, 0.3], {
      topK: 15,
      filter: {
        tenantId: semanticTenantPartition("tenant-a", 3),
        status: "active",
        isLatest: true,
      },
      returnMetadata: true,
    });
  });

  test("discards matches when the tenant generation changes during the query", async () => {
    let generation = 0;
    let generationAfterQuery = 0;
    const vectorQuery = vi.fn(async () => {
      generation = generationAfterQuery;
      return { matches: [{ score: 0.9, metadata: { memoryId: "mem_a" } }] };
    });
    const env = fakeEnv({
      getIngestionGeneration: async () => generation,
      vectorQuery,
    });
    const search = () => semanticSearchMatches(env, "tenant-a", "graph", 5);

    await expect(search()).resolves.toEqual([{ id: "mem_a", score: 0.9 }]);
    generationAfterQuery = 1;
    await expect(search()).resolves.toEqual([]);
  });

  test.each([
    [0, false],
    [1, true],
  ])(
    "reports an unchecked index when Vectorize lookups fail with %i purgeable memories",
    async (purgeableMemories, repairRecommended) => {
      const env = fakeEnv({
        vectorGetByIds: vi.fn(async () => {
          throw new Error("provider included private diagnostics");
        }),
      });

      await expect(
        getSemanticIndexDiagnostic(env, "tenant-a", {
          indexableMemories: 1,
          purgeableMemories,
          indexableMemoryIds: ["mem_current"],
          purgeableMemoryIds: purgeableMemories > 0 ? ["mem_old"] : [],
        }),
      ).resolves.toEqual({
        checkedVectorSample: 0,
        configured: true,
        expectedVectors: 1,
        missingVectorSample: [],
        repairRecommended,
        staleVectorCandidates: purgeableMemories,
        staleVectorSample: [],
        status: "unchecked",
        vectorizeConfigured: true,
        workersAiConfigured: true,
      });
    },
  );
});

function fakeEnv({
  aiRun = vi.fn(async () => ({ data: [[0.1, 0.2, 0.3]] })),
  getIngestionGeneration = async () => 0,
  vectorDeleteByIds = vi.fn(async () => ({ count: 0 })),
  vectorQuery = vi.fn(async () => ({ matches: [] })),
  vectorGetByIds = vi.fn(async () => []),
  vectorUpsert = vi.fn(async () => {}),
}: {
  aiRun?: ReturnType<typeof vi.fn>;
  getIngestionGeneration?: () => Promise<number>;
  vectorDeleteByIds?: ReturnType<typeof vi.fn>;
  vectorGetByIds?: ReturnType<typeof vi.fn>;
  vectorQuery?: ReturnType<typeof vi.fn>;
  vectorUpsert?: ReturnType<typeof vi.fn>;
} = {}) {
  return {
    MEMORY_GRAPHS: {
      idFromName: (id: string) => id,
      get: () => ({
        getIngestionGeneration,
        getIndexSnapshot: async (ids: string[]) => ({
          generation: await getIngestionGeneration(),
          memories: ids.map((id) => ({
            id,
            content: "Graph memory uses Vectorize.",
            source: "api",
            status: "active",
            isLatest: true,
          })),
        }),
      }),
    },
    EMBEDDING_MODEL: "@cf/test/embedding",
    AI: {
      run: aiRun,
    },
    MEMORY_VECTORS: {
      deleteByIds: vectorDeleteByIds,
      getByIds: vectorGetByIds,
      query: vectorQuery,
      upsert: vectorUpsert,
    },
  } as unknown as Env;
}

describe("autoLinkSemanticNeighbors parameter guards", () => {
  test("returns empty without querying Vectorize when topK or maxLinks is NaN or non-positive", async () => {
    const vectorQuery = vi.fn(async () => ({ matches: [] }));
    const env = fakeEnv({ vectorQuery });
    const graph: SemanticAutoLinkGraph = {
      addEdge: vi.fn(async () => ({
        sourceId: "m1",
        targetId: "m2",
        relationship: "relates_to" as const,
        weight: 0.8,
        metadata: {
          relationshipCategory: "associative",
          relationshipDirection: "bidirectional",
        },
        validFrom: undefined,
        validUntil: undefined,
        createdAt: "2026-12-20T00:00:00.000Z",
        updatedAt: "2026-12-20T00:00:00.000Z",
      })),
      getMemory: vi.fn(async () => undefined),
    };

    expect(
      await autoLinkSemanticNeighbors(
        env,
        "tenant-a",
        graph,
        { id: "m1" },
        [0.1, 0.2],
        {
          maxLinks: Number.NaN,
        },
      ),
    ).toEqual([]);
    expect(
      await autoLinkSemanticNeighbors(
        env,
        "tenant-a",
        graph,
        { id: "m1" },
        [0.1, 0.2],
        {
          topK: 0,
        },
      ),
    ).toEqual([]);
    expect(vectorQuery).not.toHaveBeenCalled();
  });

  test("falls back to default minScore when minScore is NaN", async () => {
    const vectorQuery = vi.fn(async () => ({
      matches: [
        {
          id: "t_x:m2",
          score: 0.4,
          metadata: { tenantId: "tenant-a", memoryId: "m2" },
        },
      ],
    }));
    const env = fakeEnv({ vectorQuery });
    const addEdge = vi.fn(async () => ({
      sourceId: "m1",
      targetId: "m2",
      relationship: "relates_to" as const,
      weight: 0.8,
      metadata: {
        relationshipCategory: "associative",
        relationshipDirection: "bidirectional",
      },
      validFrom: undefined,
      validUntil: undefined,
      createdAt: "2026-12-20T00:00:00.000Z",
      updatedAt: "2026-12-20T00:00:00.000Z",
    }));
    const graph: SemanticAutoLinkGraph = {
      addEdge,
      getMemory: vi.fn(async () => undefined),
    };

    const added = await autoLinkSemanticNeighbors(
      env,
      "tenant-a",
      graph,
      { id: "m1" },
      [0.1, 0.2],
      { minScore: Number.NaN, timeoutMs: Number.NaN },
    );
    expect(added).toEqual([]);
    expect(addEdge).not.toHaveBeenCalled();
  });

  test("semanticSearchMatches overlaps embedding and generation lookup", async () => {
    const started: string[] = [];
    let releaseEmbed: (() => void) | undefined;
    let releaseGen: (() => void) | undefined;
    const embedGate = new Promise<void>((resolve) => {
      releaseEmbed = resolve;
    });
    const genGate = new Promise<void>((resolve) => {
      releaseGen = resolve;
    });
    let genCalls = 0;
    const env = fakeEnv({
      aiRun: vi.fn(async () => {
        started.push("embed");
        releaseGen?.();
        await embedGate;
        return { data: [[0.1, 0.2, 0.3]] };
      }),
      getIngestionGeneration: async () => {
        genCalls += 1;
        if (genCalls === 1) {
          started.push("gen");
          await genGate;
          expect(started).toContain("embed");
          expect(started).toContain("gen");
          releaseEmbed?.();
        }
        return 0;
      },
      vectorQuery: vi.fn(async () => ({
        matches: [{ score: 0.88, metadata: { memoryId: "mem_fast" } }],
      })),
    });

    await expect(
      semanticSearchMatches(env, "tenant-a", "parallel recall", 5),
    ).resolves.toEqual([{ id: "mem_fast", score: 0.88 }]);
  });

  test("autoLinkSemanticNeighbors overlaps post-query generation + neighbors and batches candidate lookup via getIndexSnapshot", async () => {
    const started: string[] = [];
    let releaseGen: (() => void) | undefined;
    let releaseNeighbors: (() => void) | undefined;
    const genGate = new Promise<void>((resolve) => {
      releaseGen = resolve;
    });
    const neighborsGate = new Promise<void>((resolve) => {
      releaseNeighbors = resolve;
    });

    const env = fakeEnv({
      vectorQuery: vi.fn(async () => ({
        matches: [
          {
            id: "t_x:m2",
            score: 0.91,
            metadata: { tenantId: "tenant-a", memoryId: "m2" },
          },
          {
            id: "t_x:m3",
            score: 0.85,
            metadata: { tenantId: "tenant-a", memoryId: "m3" },
          },
        ],
      })),
    });
    const getIndexSnapshot = vi.fn(async (ids: string[]) => ({
      generation: 0,
      memories: ids.map((id) => ({
        id,
        content: `Memory ${id}`,
        source: "api",
        status: (id === "m2" ? "active" : "superseded") as
          | "active"
          | "superseded",
        isLatest: id === "m2",
      })),
    }));
    const getMemory = vi.fn(async () => undefined);
    const addEdge = vi.fn(async () => ({
      sourceId: "m1",
      targetId: "m2",
      relationship: "relates_to" as const,
      weight: 0.91,
      metadata: {
        relationshipCategory: "associative",
        relationshipDirection: "bidirectional",
      },
      validFrom: undefined,
      validUntil: undefined,
      createdAt: "2026-12-20T00:00:00.000Z",
      updatedAt: "2026-12-20T00:00:00.000Z",
    }));

    const graph: SemanticAutoLinkGraph = {
      addEdge,
      getMemory,
      getIndexSnapshot,
      getIngestionGeneration: async () => {
        started.push("gen");
        releaseNeighbors?.();
        await genGate;
        return 0;
      },
      getNeighbors: async () => {
        started.push("neighbors");
        await neighborsGate;
        expect(started).toContain("gen");
        expect(started).toContain("neighbors");
        releaseGen?.();
        return [];
      },
    };

    const edges = await autoLinkSemanticNeighbors(
      env,
      "tenant-a",
      graph,
      { id: "m1" },
      [0.1, 0.2],
      { generation: 0 },
    );
    expect(edges).toHaveLength(1);
    expect(getIndexSnapshot).toHaveBeenCalledTimes(1);
    expect(getIndexSnapshot).toHaveBeenCalledWith(["m2", "m3"]);
    expect(getMemory).not.toHaveBeenCalled();
    expect(addEdge).toHaveBeenCalledTimes(1);
  });

  test("deleteTenantVectors batches deletes with bounded concurrency", async () => {
    let active = 0;
    let peak = 0;
    const vectorDeleteByIds = vi.fn(async (ids: string[]) => {
      active += 1;
      peak = Math.max(peak, active);
      await Promise.resolve();
      await Promise.resolve();
      active -= 1;
      return { count: ids.length };
    });
    const env = fakeEnv({ vectorDeleteByIds });
    const ids = Array.from({ length: 450 }, (_, i) => `mem_${i}`);

    const result = await deleteTenantVectors(env, "tenant-a", ids);
    expect(result).toEqual({
      attempted: 450,
      deleted: 450,
      vectorizeConfigured: true,
    });
    expect(vectorDeleteByIds).toHaveBeenCalledTimes(5);
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(4);
  });
});
