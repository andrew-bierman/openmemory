import { afterEach, describe, expect, test, vi } from "vitest";
import type { Env } from "../src/env";
import {
  embedQuery,
  QUERY_EMBEDDING_CACHE_MAX,
  QUERY_EMBEDDING_CACHE_TTL_MS,
} from "../src/query-embedding-cache";
import { embed, semanticSearchMatches } from "../src/semantic-index";

function fakeEnv(
  run: (model: string, input: { text: string }) => Promise<unknown> = async (
    _model,
    { text },
  ) => ({ data: [[text.length, 1]] }),
) {
  const aiRun = vi.fn(run);
  const env = { EMBEDDING_MODEL: "@cf/test/a", AI: { run: aiRun } };
  return { env: env as unknown as Env, aiRun };
}

describe("recall query embedding cache", () => {
  afterEach(() => vi.useRealTimers());

  test("embeds a repeated query once", async () => {
    const { env, aiRun } = fakeEnv();
    const first = await embedQuery(env, "tenant-a", "graph", embed);
    expect(first).toEqual([5, 1]);
    // The Worker may see a copied env around the same binding.
    await expect(
      embedQuery({ ...env }, "tenant-a", "graph", embed),
    ).resolves.toEqual([5, 1]);
    expect(aiRun).toHaveBeenCalledTimes(1);
  });

  test("does not share entries across tenants, models, texts or bindings", async () => {
    const { env, aiRun } = fakeEnv();
    await embedQuery(env, "tenant-a", "graph", embed);
    await embedQuery(env, "tenant-b", "graph", embed);
    await embedQuery(env, "tenant-a", "Graph", embed);
    await embedQuery(
      { ...env, EMBEDDING_MODEL: "@cf/test/b" },
      "tenant-a",
      "graph",
      embed,
    );
    expect(aiRun).toHaveBeenCalledTimes(4);

    const other = fakeEnv();
    await embedQuery(other.env, "tenant-a", "graph", embed);
    expect(other.aiRun).toHaveBeenCalledTimes(1);
  });

  test("retries after a rejection or an empty answer", async () => {
    const answers = [
      () => Promise.reject(new Error("provider down")),
      async () => ({ data: [] }),
      async () => ({ data: [[]] }),
      async () => ({ data: [[0.5]] }),
    ];
    const { env, aiRun } = fakeEnv(async () => answers.shift()?.());
    const run = () => embedQuery(env, "tenant-a", "graph", embed);

    await expect(run()).rejects.toThrow("provider down");
    await expect(run()).resolves.toBeUndefined();
    await expect(run()).resolves.toEqual([]);
    await expect(run()).resolves.toEqual([0.5]);
    await expect(run()).resolves.toEqual([0.5]);
    expect(aiRun).toHaveBeenCalledTimes(4);
  });

  test("expires a fixed time after the embedding call, even when read", async () => {
    vi.useFakeTimers();
    const { env, aiRun } = fakeEnv();
    const run = () => embedQuery(env, "tenant-a", "graph", embed);
    const start = Date.now();
    await run();
    vi.setSystemTime(start + QUERY_EMBEDDING_CACHE_TTL_MS - 1);
    await run();
    expect(aiRun).toHaveBeenCalledTimes(1);
    vi.setSystemTime(start + QUERY_EMBEDDING_CACHE_TTL_MS);
    await run();
    expect(aiRun).toHaveBeenCalledTimes(2);
  });

  test("evicts the least recently used query when full", async () => {
    const { env, aiRun } = fakeEnv();
    const run = (text: string) => embedQuery(env, "tenant-a", text, embed);
    for (let i = 0; i < QUERY_EMBEDDING_CACHE_MAX; i += 1) await run(`q${i}`);
    await run("q0");
    await run("one more");
    expect(aiRun).toHaveBeenCalledTimes(QUERY_EMBEDDING_CACHE_MAX + 1);

    await run("q0");
    expect(aiRun).toHaveBeenCalledTimes(QUERY_EMBEDDING_CACHE_MAX + 1);
    await run("q1");
    expect(aiRun).toHaveBeenCalledTimes(QUERY_EMBEDDING_CACHE_MAX + 2);
  });

  test("a repeated recall still queries Vectorize with the current generation", async () => {
    const { env, aiRun } = fakeEnv();
    let generation = 0;
    const query = vi.fn(async () => ({
      matches: [{ score: 0.9, metadata: { memoryId: `mem_${generation}` } }],
    }));
    Object.assign(env, {
      MEMORY_VECTORS: { query },
      MEMORY_GRAPHS: {
        idFromName: (id: string) => id,
        get: () => ({ getIngestionGeneration: async () => generation }),
      },
    });
    const search = () => semanticSearchMatches(env, "tenant-a", "graph", 5);

    await expect(search()).resolves.toEqual([{ id: "mem_0", score: 0.9 }]);
    generation = 1;
    await expect(search()).resolves.toEqual([{ id: "mem_1", score: 0.9 }]);
    expect(query).toHaveBeenCalledTimes(2);
    expect(aiRun).toHaveBeenCalledTimes(1);
  });
});
