import type { SearchResult } from "@openmemory/core";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { Env } from "../src/env";
import { buildRecallContext, rerankSearchResults } from "../src/recall";

describe("recall reranking", () => {
  afterEach(() => vi.useRealTimers());
  test("applies Workers AI order for known candidate ids", async () => {
    const memories = makeResults(["mem_a", "mem_b", "mem_c"]);
    const env = makeEnv({
      response: { response: JSON.stringify({ ids: ["mem_c", "mem_a"] }) },
    });

    const results = await rerankSearchResults(env, "launch owner", memories);

    expect(results.map((result) => result.id)).toEqual([
      "mem_c",
      "mem_a",
      "mem_b",
    ]);
    expect(results[0]?.metadata.rerank).toEqual({
      status: "applied",
      model: "@cf/test/reranker",
    });
  });

  test.each([
    { response: { ids: ["mem_c", "mem_a"] } },
    { result: { ids: ["mem_c", "mem_a"] } },
    { choices: [{ message: { content: { ids: ["mem_c", "mem_a"] } } }] },
  ])("applies output that arrives already parsed: %j", async (response) => {
    const results = await rerankSearchResults(
      makeEnv({ response }),
      "launch owner",
      makeResults(["mem_a", "mem_b", "mem_c"]),
    );

    expect(results.map((result) => result.id)).toEqual([
      "mem_c",
      "mem_a",
      "mem_b",
    ]);
    expect(results[0]?.metadata.rerank).toEqual({
      status: "applied",
      model: "@cf/test/reranker",
    });
  });

  test("ignores duplicate and unknown ids from model output", async () => {
    const memories = makeResults(["mem_a", "mem_b", "mem_c"]);
    const env = makeEnv({
      response: {
        response: JSON.stringify({
          ids: ["mem_missing", "mem_b", "mem_b", "mem_a"],
        }),
      },
    });

    const results = await rerankSearchResults(env, "launch owner", memories);

    expect(results.map((result) => result.id)).toEqual([
      "mem_b",
      "mem_a",
      "mem_c",
    ]);
  });

  test("applies model output that is followed by prose", async () => {
    const env = makeEnv({
      response: {
        response: '{"ids":["mem_b"]}\nThese are the most relevant memories.',
      },
    });

    const results = await rerankSearchResults(
      env,
      "launch owner",
      makeResults(["mem_a", "mem_b"]),
    );

    expect(results.map((result) => result.id)).toEqual(["mem_b", "mem_a"]);
  });

  test("falls back to deterministic order when model output is invalid", async () => {
    const memories = makeResults(["mem_a", "mem_b", "mem_c"]);
    const env = makeEnv({ response: { response: "not json" } });

    const results = await rerankSearchResults(env, "launch owner", memories);

    expect(results.map((result) => result.id)).toEqual([
      "mem_a",
      "mem_b",
      "mem_c",
    ]);
    expect(results[0]?.metadata.rerank).toEqual({
      status: "fallback",
      reason: "invalid_output",
      model: "@cf/test/reranker",
    });
  });

  test.each(["async rejection", "sync throw"])(
    "classifies %s without leaking provider details",
    async (mode) => {
      const memories = makeResults(["mem_a", "mem_b"]);
      const env = makeEnv({ response: {} });
      env.AI.run = (() => {
        const error = new Error("private provider prompt");
        if (mode === "sync throw") throw error;
        return Promise.reject(error);
      }) as NonNullable<Env["AI"]>["run"];
      const results = await rerankSearchResults(env, "private query", memories);
      expect(results.map((result) => result.id)).toEqual(["mem_a", "mem_b"]);
      expect(results[0]?.metadata.rerank).toEqual({
        status: "fallback",
        reason: "provider_error",
        model: "@cf/test/reranker",
      });
      expect(JSON.stringify(results)).not.toContain("private");
    },
  );

  test("times out and safely observes a later provider rejection", async () => {
    vi.useFakeTimers();
    const env = makeEnv({ response: {} });
    let reject!: (error: Error) => void;
    env.AI.run = (() =>
      new Promise((_, fail) => {
        reject = fail;
      })) as NonNullable<Env["AI"]>["run"];
    env.OPENMEMORY_RERANK_TIMEOUT_MS = "10";
    const pending = rerankSearchResults(
      env,
      "query",
      makeResults(["mem_a", "mem_b"]),
    );
    await vi.advanceTimersByTimeAsync(10);
    const results = await pending;
    expect(results.map((result) => result.id)).toEqual(["mem_a", "mem_b"]);
    expect(results[0]?.metadata.rerank).toEqual({
      status: "fallback",
      reason: "timeout",
      model: "@cf/test/reranker",
    });
    reject(new Error("late private provider failure"));
    await vi.advanceTimersByTimeAsync(0);
  });

  test.each([
    {
      response: { response: '{"ids":[]}' },
      status: "empty",
      reason: undefined,
    },
    {
      response: { response: '{"ids":["unknown"]}' },
      status: "fallback",
      reason: "invalid_output",
    },
    {
      response: { response: '{"ids":[123]}' },
      status: "fallback",
      reason: "invalid_output",
    },
    {
      response: { response: { ids: [] } },
      status: "empty",
      reason: undefined,
    },
    {
      response: { response: { ids: [123] } },
      status: "fallback",
      reason: "invalid_output",
    },
    { response: null, status: "fallback", reason: "invalid_output" },
    {
      response: { response: '{"ids":"mem_a"}' },
      status: "fallback",
      reason: "invalid_output",
    },
  ])(
    "distinguishes empty output from invalid output: $response",
    async ({ response, status, reason }) => {
      const results = await rerankSearchResults(
        makeEnv({ response }),
        "query",
        makeResults(["mem_a", "mem_b"]),
      );
      expect(results.map((result) => result.id)).toEqual(["mem_a", "mem_b"]);
      expect(results[0]?.metadata.rerank).toEqual({
        status,
        model: "@cf/test/reranker",
        ...(reason ? { reason } : {}),
      });
    },
  );

  test("exposes the bounded failure reason in recall context metadata", async () => {
    const result = await buildRecallContext(
      makeEnv({ response: { response: "invalid" } }),
      "tenant",
      {
        search: async () => makeResults(["mem_a", "mem_b"]),
        getProfile: async () => {
          throw new Error("profile should not be requested");
        },
      },
      { q: "query", limit: 2, includeProfile: false, includeHistorical: false },
    );
    expect(result.rerank).toEqual({
      attempted: true,
      applied: false,
      model: "@cf/test/reranker",
      candidateCount: 2,
      reason: "invalid_output",
    });
  });

  test("skips reranking without an explicit model", async () => {
    const memories = makeResults(["mem_a", "mem_b"]);

    const results = await rerankSearchResults({} as Env, "launch", memories);

    expect(results.map((result) => result.id)).toEqual(["mem_a", "mem_b"]);
    expect(results[0]?.metadata.rerank).toEqual({ status: "skipped" });
  });

  test("propagates asOf into graph.getProfile(asOf) during buildRecallContext", async () => {
    const seenAsOf: Array<string | undefined> = [];
    const asOf = "2026-03-10T00:00:00.000Z";
    const result = await buildRecallContext(
      {} as Env,
      "tenant",
      {
        search: async () => makeResults(["mem_a"]),
        getProfile: async (profileAsOf?: string) => {
          seenAsOf.push(profileAsOf);
          return {
            stable: [],
            current: [],
            summary: "- Historical profile fact",
            generatedAt: asOf,
          };
        },
      },
      {
        q: "query",
        limit: 2,
        includeProfile: true,
        includeHistorical: false,
        asOf,
      },
    );
    expect(seenAsOf).toEqual([asOf]);
    expect(result.context).toContain("Historical profile fact");
  });

  test("supports native cross-encoder bge-reranker response format", async () => {
    const env = {
      AI: {
        run: async (_model: string, input: Record<string, unknown>) => {
          expect(input.query).toBe("cross-encoder query");
          expect(Array.isArray(input.contexts)).toBe(true);
          return {
            response: [
              { id: 1, score: 0.94 },
              { id: 0, score: 0.41 },
            ],
          };
        },
      },
      EMBEDDING_MODEL: "@cf/test/embedding",
      OPENMEMORY_RERANK_MODEL: "@cf/baai/bge-reranker-base",
    } as unknown as Env;

    const results = await rerankSearchResults(
      env,
      "cross-encoder query",
      makeResults(["mem_a", "mem_b"]),
    );
    expect(results.map((result) => result.id)).toEqual(["mem_b", "mem_a"]);
    expect(results[0]?.metadata.rerank).toEqual({
      status: "applied",
      model: "@cf/baai/bge-reranker-base",
    });
  });

  test("forwards tuning and explain to graph.search", async () => {
    const seenInputs: Array<Record<string, unknown>> = [];
    const tuning = {
      semanticWeight: 0.6,
      keywordWeight: 0.2,
      graphWeight: 0.2,
      hopDepth: 3,
      decayModel: "act_r" as const,
      decayHalfLifeDays: 60,
    };
    await buildRecallContext(
      {} as Env,
      "tenant",
      {
        search: async (input) => {
          seenInputs.push(input as unknown as Record<string, unknown>);
          return makeResults(["mem_a"]);
        },
        getProfile: async () => ({
          stable: [],
          current: [],
          summary: "- Profile",
          generatedAt: "2026-03-10T00:00:00.000Z",
        }),
      },
      {
        q: "tuning query",
        limit: 4,
        includeProfile: false,
        includeHistorical: false,
        explain: true,
        tuning,
      },
    );
    expect(seenInputs[0]?.explain).toBe(true);
    expect(seenInputs[0]?.tuning).toEqual(tuning);
  });

  test("includes compact score breakdown in context when breakdown is present", async () => {
    const result = await buildRecallContext(
      {} as Env,
      "tenant",
      {
        search: async () => [
          {
            ...makeResults(["mem_a"])[0]!,
            breakdown: {
              vector: 0.82,
              bm25: 0.6,
              ppr: 0.4,
              directRelevance: 0.85,
              relevance: 0.85,
              freshness: 0.9,
              activation: 0.5,
              utilityQ: 0.75,
              prior: 0.78,
            },
          },
        ],
        getProfile: async () => ({
          stable: [],
          current: [],
          summary: "- Profile",
          generatedAt: "2026-03-10T00:00:00.000Z",
        }),
      },
      {
        q: "explain query",
        limit: 2,
        includeProfile: false,
        includeHistorical: false,
        explain: true,
      },
    );
    expect(result.context).toContain("[vec=0.82 bm25=0.60 ppr=0.40 Q=0.75]");
  });

  test("cross-encoder reranker ignores NaN scores, non-integer ids, and duplicates", async () => {
    const env = {
      ...makeEnv({
        response: {
          response: [
            { id: 0, score: Number.NaN },
            { id: 1.5, score: 0.99 },
            { id: 2, score: 0.9 },
            { id: 2, score: 0.1 },
            { id: 1, score: 0.5 },
          ],
        },
      }),
      OPENMEMORY_RERANK_MODEL: "@cf/baai/bge-reranker-base",
    } as unknown as Env;

    const reranked = await rerankSearchResults(
      env,
      "deploy",
      makeResults(["m0", "m1", "m2"]),
    );
    expect(reranked.map((item) => item.id)).toEqual(["m2", "m1", "m0"]);
  });

  test("buildRecallContext runs graph.search and graph.getProfile concurrently", async () => {
    const started: string[] = [];
    let releaseSearch: (() => void) | undefined;
    let releaseProfile: (() => void) | undefined;
    const searchGate = new Promise<void>((resolve) => {
      releaseSearch = resolve;
    });
    const profileGate = new Promise<void>((resolve) => {
      releaseProfile = resolve;
    });

    const resultPromise = buildRecallContext(
      makeEnv({ response: {} }),
      "tenant-a",
      {
        search: async () => {
          started.push("search");
          releaseProfile?.();
          await searchGate;
          return [];
        },
        getProfile: async () => {
          started.push("profile");
          await profileGate;
          // Both search and profile are in flight concurrently before either resolves.
          expect(started).toContain("search");
          expect(started).toContain("profile");
          releaseSearch?.();
          return {
            stable: [],
            current: [],
            summary: "- Concurrent profile",
            generatedAt: "2026-03-10T00:00:00.000Z",
          };
        },
      },
      {
        q: "parallel check",
        limit: 2,
        includeProfile: true,
        includeHistorical: false,
      },
    );

    const result = await resultPromise;
    expect(result.context).toContain("- Concurrent profile");
  });
});

function makeEnv(options: {
  response: unknown;
}): Env & { AI: NonNullable<Env["AI"]> } {
  return {
    AI: {
      run: async () => options.response,
    },
    EMBEDDING_MODEL: "@cf/test/embedding",
    OPENMEMORY_RERANK_MODEL: "@cf/test/reranker",
  } as unknown as Env & { AI: NonNullable<Env["AI"]> };
}

function makeResults(ids: string[]): SearchResult[] {
  return ids.map((id, index) => ({
    id,
    content: `Memory ${id}`,
    source: "test",
    tags: [],
    metadata: {},
    type: "fact",
    status: "active",
    isLatest: true,
    confidence: 0.8,
    importance: 0.5,
    entityIds: [],
    score: 1 - index * 0.1,
    reason: "keyword",
    createdAt: "2026-07-18T00:00:00.000Z",
    updatedAt: "2026-07-18T00:00:00.000Z",
  }));
}
