import { PLAN_LIMITS } from "@openmemory/core";
import { describe, expect, test, vi } from "vitest";
import type { Env } from "../src/env";
import { createFakeSemanticProviders } from "./support/fake-semantic-providers";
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
const { createAndIndexMemory, syncDreamVectorChanges } =
  await import("../src/memory-lifecycle");
const { searchMemories } = await import("../src/recall");
const { indexMemory } = await import("../src/semantic-index");

const TENANT = "tenant-a";
const FOREIGN_TENANT = "tenant-b";
const CONTENT = "Espresso machine descaling happens every March.";
// Shares a concept with CONTENT in the fake embedding space, but no words.
const SEMANTIC_QUERY = "caffeine appliance upkeep";
// Same concept, never searched before the provider fails, so not cached.
const UNSEEN_SEMANTIC_QUERY = "caffeine gadget upkeep";
const KEYWORD_QUERY = "machine descaling";

async function createHarness() {
  const { graph } = await createLocalMemoryGraph(MemoryGraph);
  const { graph: foreignGraph } = await createLocalMemoryGraph(MemoryGraph);
  const graphs = new Map([
    [TENANT, graph],
    [FOREIGN_TENANT, foreignGraph],
  ]);
  const providers = createFakeSemanticProviders();
  const env = {
    EMBEDDING_MODEL: "@cf/test/embedding",
    MEMORY_GRAPHS: {
      idFromName: (name: string) => name,
      get: (name: string) => graphs.get(name),
    },
    AI: providers.AI,
    MEMORY_VECTORS: providers.MEMORY_VECTORS,
  } as unknown as Env;
  const remember = async (content: string) => {
    const { memory } = await createAndIndexMemory({
      env,
      tenantId: TENANT,
      graph,
      input: { content },
      plan: "pro",
      limits: PLAN_LIMITS.pro,
    });
    return memory;
  };
  const search = (q: string, options: { includeHistorical?: boolean } = {}) =>
    searchMemories(env, TENANT, graph, { q, ...options });
  return { env, foreignGraph, graph, providers, remember, search };
}

describe("semantic recall", () => {
  test("finds a memory that shares no words with the query", async () => {
    const h = await createHarness();
    const memory = await h.remember(CONTENT);
    await h.remember("The quarterly report is due on Friday.");

    const results = await h.search(SEMANTIC_QUERY);

    expect(results).toMatchObject([{ id: memory.id, reason: "semantic" }]);
  });

  test.each(["ai", "vectorize"] as const)(
    "falls back to keyword recall when %s rejects",
    async (provider) => {
      const h = await createHarness();
      const memory = await h.remember(CONTENT);
      expect(await h.search(SEMANTIC_QUERY)).toHaveLength(1);

      h.providers.modes[provider] = "fail";

      expect(await h.search(UNSEEN_SEMANTIC_QUERY)).toEqual([]);
      // A repeated query needs Vectorize but no new embedding.
      expect(await h.search(SEMANTIC_QUERY)).toHaveLength(
        provider === "ai" ? 1 : 0,
      );
      expect(await h.search(KEYWORD_QUERY)).toMatchObject([
        { id: memory.id, reason: "keyword" },
      ]);
    },
  );

  test("never returns forgotten, superseded, foreign or missing ids that Vectorize matches", async () => {
    const h = await createHarness();
    const superseded = await h.graph.createMemory({ content: CONTENT });
    const live = await h.graph.updateMemory(superseded.id, {
      content: "Espresso machine descaling happens every April.",
    });
    if (!live) throw new Error("update did not create a successor");
    const forgotten = await h.graph.createMemory({ content: CONTENT });
    await h.graph.forgetMemory(forgotten.id, {});
    const foreign = await h.foreignGraph.createMemory({ content: CONTENT });
    const missingId = "mem_missing";

    const ids = [foreign.id, missingId, forgotten.id, superseded.id, live.id];
    const query = vi.fn(async () => ({
      matches: ids.map((memoryId) => ({ score: 0.99, metadata: { memoryId } })),
    }));
    Object.assign(h.env.MEMORY_VECTORS ?? {}, { query });

    // Each excluded id is excluded for its own reason, not for being absent.
    expect(await h.graph.getMemory(live.id)).toMatchObject({
      status: "active",
      isLatest: true,
    });
    expect(await h.graph.getMemory(superseded.id)).toMatchObject({
      status: "superseded",
    });
    expect(await h.graph.getMemory(forgotten.id)).toMatchObject({
      status: "forgotten",
    });
    expect(await h.foreignGraph.getMemory(foreign.id)).toMatchObject({
      status: "active",
      isLatest: true,
    });
    expect(await h.graph.getMemory(foreign.id)).toBeUndefined();
    const unfiltered = await searchMemories(h.env, TENANT, h.graph, {
      q: SEMANTIC_QUERY,
      includeHistorical: true,
      includeForgotten: true,
    });
    expect(unfiltered.map((result) => result.id).sort()).toEqual(
      [live.id, superseded.id, forgotten.id].sort(),
    );
    const foreignResults = await searchMemories(
      h.env,
      FOREIGN_TENANT,
      h.foreignGraph,
      { q: SEMANTIC_QUERY },
    );
    expect(foreignResults.map((result) => result.id)).toEqual([foreign.id]);
    query.mockClear();

    const current = await h.search(SEMANTIC_QUERY);
    expect(current).toMatchObject([{ id: live.id, reason: "semantic" }]);

    const historical = await h.search(SEMANTIC_QUERY, {
      includeHistorical: true,
    });
    expect(historical.map((result) => result.id).sort()).toEqual(
      [live.id, superseded.id].sort(),
    );
    expect(query).toHaveBeenCalledTimes(2);
  });

  test("does not index expired or not-yet-valid memories", async () => {
    const h = await createHarness();
    const validUntil = new Date().toISOString();
    const expired = await createAndIndexMemory({
      env: h.env,
      tenantId: TENANT,
      graph: h.graph,
      input: { content: CONTENT, validUntil },
      plan: "pro",
      limits: PLAN_LIMITS.pro,
    });
    const scheduled = await createAndIndexMemory({
      env: h.env,
      tenantId: TENANT,
      graph: h.graph,
      input: {
        content: CONTENT,
        validFrom: new Date(Date.now() + 60_000).toISOString(),
      },
      plan: "pro",
      limits: PLAN_LIMITS.pro,
    });
    expect(expired.memory.id).toMatch(/^mem_/);
    expect(scheduled.memory.id).toMatch(/^mem_/);
    expect(h.providers.vectors.size).toBe(0);
    expect(await h.search(SEMANTIC_QUERY)).toEqual([]);
  });

  test("many expired memories do not hide a live semantic match", async () => {
    const h = await createHarness();
    const validUntil = new Date(Date.now() - 60_000).toISOString();
    for (let i = 0; i < 60; i += 1) {
      await createAndIndexMemory({
        env: h.env,
        tenantId: TENANT,
        graph: h.graph,
        input: { content: `Espresso note ${i}`, validUntil },
        plan: "pro",
        limits: PLAN_LIMITS.pro,
      });
    }
    const live = await h.remember(CONTENT);
    expect(h.providers.vectors.size).toBe(1);
    expect((await h.search(SEMANTIC_QUERY)).map((memory) => memory.id)).toEqual(
      [live.id],
    );
  });

  test("dream vector sync skips expired memories and indexes current ones", async () => {
    const h = await createHarness();
    const expired = await h.graph.createMemory({
      content: CONTENT,
      validUntil: "2020-01-01T00:00:00.000Z",
    });
    const live = await h.graph.createMemory({ content: CONTENT });
    const result = await syncDreamVectorChanges({
      env: h.env,
      tenantId: TENANT,
      graph: h.graph,
      indexMemoryIds: [expired.id, live.id],
      deindexMemoryIds: [],
    });
    expect(result.indexed).toBe(1);
    expect(h.providers.vectors.size).toBe(1);
    expect(await h.search(SEMANTIC_QUERY)).toMatchObject([{ id: live.id }]);
  });
});

test("the vector query is as wide as allowed, because filters apply after it", async () => {
  const { env, graph, providers } = await createHarness();
  const query = vi.spyOn(providers.MEMORY_VECTORS, "query");
  await searchMemories(env, TENANT, graph, { q: SEMANTIC_QUERY, limit: 5 });
  await searchMemories(env, TENANT, graph, {
    q: SEMANTIC_QUERY,
    limit: 5,
    tags: ["travel"],
  });
  expect(query.mock.calls.map((call) => call[1]?.topK)).toEqual([50, 50]);
});

test("indexMemory does not upsert a zombie vector if the memory is forgotten while embedding is in flight", async () => {
  const { env, graph, providers } = await createHarness();
  const memory = await graph.createMemory({ content: CONTENT });
  const upsertSpy = vi.spyOn(providers.MEMORY_VECTORS, "upsert");
  const originalRun = providers.AI.run.bind(providers.AI);
  let forgetDuringEmbed = true;
  vi.spyOn(providers.AI, "run").mockImplementation(async (model, input) => {
    if (forgetDuringEmbed) {
      forgetDuringEmbed = false;
      await graph.forgetMemory(memory.id, { reason: "user_deleted" });
    }
    return originalRun(model, input);
  });

  const result = await indexMemory(env, TENANT, memory);
  expect(result.indexed).toBe(false);
  expect(result.error).toBe("stale_memory_generation");
  expect(upsertSpy).not.toHaveBeenCalled();

  const matches = await searchMemories(env, TENANT, graph, {
    q: SEMANTIC_QUERY,
    includeForgotten: true,
  });
  expect(matches).toEqual([]);
});
