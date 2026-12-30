import type { SearchResult } from "@openmemory/core";
import { describe, expect, test, vi } from "vitest";
import type { Env } from "../src/env";
import {
  forgetAndDeindexMemories,
  forgetAndDeindexMemory,
  syncDreamVectorChanges,
} from "../src/memory-lifecycle";
import {
  encodeEdgeCursor,
  encodeMemoryCursor,
  parseEdgePageQuery,
  parseMemoryPageQuery,
  parseNeighborLimit,
  type RawQuery,
} from "../src/memory-pagination";
import { semanticVectorId } from "../src/semantic-index";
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

const SCOPE = "tenant-a";

function memoryPage(query: RawQuery) {
  const parsed = parseMemoryPageQuery(query, SCOPE);
  if (!parsed.ok) throw new Error(`unexpected: ${parsed.error.message}`);
  return parsed.value;
}

function cursorError(query: RawQuery) {
  const parsed = parseMemoryPageQuery(query, SCOPE);
  return parsed.ok ? "accepted" : parsed.error.error;
}

function vectorEnv() {
  const deleteByIds = vi.fn(async (ids: string[]) => ({ count: ids.length }));
  const env = { MEMORY_VECTORS: { deleteByIds } } as unknown as Env;
  return { env, deleteByIds };
}

const forgottenRecord: SearchResult = {
  id: "mem_1",
  content: "Kestrel deploys from main",
  source: "test",
  tags: [],
  metadata: {},
  type: "fact",
  status: "forgotten",
  isLatest: false,
  confidence: 0.8,
  importance: 0.5,
  entityIds: [],
  score: 0,
  reason: "keyword",
  createdAt: "2026-12-20T00:00:00.000Z",
  updatedAt: "2026-12-20T00:00:00.000Z",
};

describe("limit bounds", () => {
  test.each([
    ["absent", {}, 50],
    ["empty", { limit: "" }, 50],
    ["blank", { limit: "   " }, 50],
    ["padded", { limit: " 7 " }, 7],
    ["zero padded", { limit: "007" }, 7],
    ["the maximum", { limit: "200" }, 200],
    ["above the maximum", { limit: "201" }, 200],
  ])("a memory page limit that is %s", (_name, query, limit) => {
    expect(memoryPage(query).limit).toBe(limit);
  });

  test("edge and neighbor limits default, clamp and reject alike", () => {
    expect(parseEdgePageQuery({ format: "page" }, SCOPE)).toMatchObject({
      ok: true,
      value: { limit: 1000 },
    });
    expect(
      parseEdgePageQuery({ format: "page", limit: " 12 " }, SCOPE),
    ).toMatchObject({ ok: true, value: { limit: 12 } });
    expect(parseEdgePageQuery({ limit: "0" }, SCOPE)).toMatchObject({
      ok: false,
      error: { error: "invalid_memory_query" },
    });
    expect(parseNeighborLimit({})).toMatchObject({ ok: true, value: 100 });
    expect(parseNeighborLimit({ limit: " 9 " })).toMatchObject({
      ok: true,
      value: 9,
    });
    expect(parseNeighborLimit({ limit: "501" })).toMatchObject({
      ok: true,
      value: 500,
    });
    expect(parseNeighborLimit({ limit: "00" })).toMatchObject({
      ok: false,
      error: { error: "invalid_memory_query" },
    });
  });
});

describe("cursor position bounds", () => {
  const stringSort = memoryPage({ sort: "updated" });
  const signalsSort = memoryPage({ sort: "signals" });

  test.each([
    { name: "a 64 character key", key: "k".repeat(64), id: "mem_1", ok: true },
    { name: "a 65 character key", key: "k".repeat(65), id: "mem_1", ok: false },
    { name: "a 200 character id", key: "k", id: "m".repeat(200), ok: true },
    { name: "a 201 character id", key: "k", id: "m".repeat(201), ok: false },
    { name: "an empty id", key: "k", id: "", ok: false },
    { name: "a numeric key", key: 5, id: "mem_1", ok: false },
  ])("a string sort position with $name", ({ key, id, ok }) => {
    const cursor = encodeMemoryCursor(stringSort.fingerprint, { key, id });
    expect(cursorError({ sort: "updated", cursor })).toBe(
      ok ? "accepted" : "invalid_cursor",
    );
  });

  test.each([
    { name: "zero", key: 0, ok: true },
    {
      name: "the largest safe integer",
      key: Number.MAX_SAFE_INTEGER,
      ok: true,
    },
    { name: "negative", key: -1, ok: false },
    { name: "fractional", key: 1.5, ok: false },
    { name: "unsafe", key: Number.MAX_SAFE_INTEGER + 1, ok: false },
    { name: "a string", key: "3", ok: false },
  ])("a signals sort key that is $name", ({ key, ok }) => {
    const cursor = encodeMemoryCursor(signalsSort.fingerprint, {
      key,
      id: "mem_1",
    });
    expect(cursorError({ sort: "signals", cursor })).toBe(
      ok ? "accepted" : "invalid_cursor",
    );
  });

  test("an edge position is bounded on every part", () => {
    const first = parseEdgePageQuery({ format: "page" }, SCOPE);
    if (!first.ok) throw new Error("expected a valid query");
    const parse = (after: {
      sourceId: string;
      relationship: string;
      targetId: string;
    }) =>
      parseEdgePageQuery(
        {
          format: "page",
          cursor: encodeEdgeCursor(first.value.fingerprint, after),
        },
        SCOPE,
      );

    expect(
      parse({
        sourceId: "s".repeat(200),
        relationship: "r".repeat(80),
        targetId: "t".repeat(200),
      }),
    ).toMatchObject({ ok: true });
    for (const after of [
      { sourceId: "s".repeat(201), relationship: "relates_to", targetId: "t" },
      { sourceId: "s", relationship: "r".repeat(81), targetId: "t" },
      { sourceId: "s", relationship: "relates_to", targetId: "t".repeat(201) },
      { sourceId: "", relationship: "relates_to", targetId: "t" },
    ]) {
      expect(parse(after)).toMatchObject({
        ok: false,
        error: { error: "invalid_cursor" },
      });
    }
  });
});

describe("filter normalization", () => {
  test("tag and q are trimmed before they reach the fingerprint", () => {
    expect(memoryPage({ tag: "  alpha  " }).tag).toBe("alpha");
    expect(memoryPage({ tag: "  alpha  " }).fingerprint).toBe(
      memoryPage({ tag: "alpha" }).fingerprint,
    );
    expect(memoryPage({ tag: "   " }).tag).toBeUndefined();
    expect(memoryPage({ tag: "   " }).fingerprint).toBe(
      memoryPage({}).fingerprint,
    );
    expect(memoryPage({ q: "  falcon  " }).q).toBe("falcon");
    expect(memoryPage({ q: "  " }).q).toBeUndefined();
  });

  test("tag case is kept, so the fingerprint differs", () => {
    expect(memoryPage({ tag: "Work" }).fingerprint).not.toBe(
      memoryPage({ tag: "work" }).fingerprint,
    );
  });
});

describe("forget transitions", () => {
  test("an invalid reason never reaches the graph", async () => {
    const { env, deleteByIds } = vectorEnv();
    const forgetMemory = vi.fn(async () => undefined);
    await expect(
      forgetAndDeindexMemory({
        env,
        tenantId: SCOPE,
        graph: { forgetMemory },
        memoryId: "mem_1",
        input: { reason: "x".repeat(501) },
      }),
    ).rejects.toThrow();
    expect(forgetMemory).not.toHaveBeenCalled();
    expect(deleteByIds).not.toHaveBeenCalled();
  });

  test("a repeated forget deindexes again at the current generation", async () => {
    const { env, deleteByIds } = vectorEnv();
    let generation = 4;
    const forget = () =>
      forgetAndDeindexMemory({
        env,
        tenantId: SCOPE,
        graph: {
          getIngestionGeneration: async () => generation,
          forgetMemory: async () => forgottenRecord,
        },
        memoryId: "mem_1",
        input: { reason: "obsolete" },
      });

    expect(await forget()).toBe(forgottenRecord);
    generation = 5;
    expect(await forget()).toBe(forgottenRecord);
    expect(deleteByIds.mock.calls).toEqual([
      [[semanticVectorId(SCOPE, "mem_1", 4)]],
      [[semanticVectorId(SCOPE, "mem_1", 5)]],
    ]);
  });

  test("forgetting twice keeps the first transition and deindexes again", async () => {
    const { graph } = await createLocalMemoryGraph(MemoryGraph);
    const created = await graph.createMemory({
      content: "Kestrel deploys from main",
    });
    const { env, deleteByIds } = vectorEnv();
    const forget = (reason: string) =>
      forgetAndDeindexMemory({
        env,
        tenantId: SCOPE,
        graph,
        memoryId: created.id,
        input: { reason },
      });

    const first = await forget("obsolete");
    const second = await forget("changed my mind");

    expect(first?.status).toBe("forgotten");
    expect(first?.forgetReason).toBe("obsolete");
    // Nothing was written the second time: the reason, timestamp and
    // `updatedAt` the first call stored still stand.
    expect(second).toEqual(first);
    expect(deleteByIds).toHaveBeenCalledTimes(2);
  });

  test("a bulk forget that changes nothing deletes no vectors", async () => {
    const { env, deleteByIds } = vectorEnv();
    const result = await forgetAndDeindexMemories({
      env,
      tenantId: SCOPE,
      graph: {
        getIngestionGeneration: async () => 1,
        forgetMemories: async () => ({
          forgotten: [],
          alreadyForgotten: ["mem_1"],
          notFound: ["mem_2"],
        }),
      },
      memoryIds: ["mem_1", "mem_2"],
      input: {},
    });

    expect(result).toEqual({
      forgotten: [],
      alreadyForgotten: ["mem_1"],
      notFound: ["mem_2"],
      vectorIndex: { attempted: 0, deleted: 0, vectorizeConfigured: true },
    });
    expect(deleteByIds).not.toHaveBeenCalled();
  });

  test("a large bulk forget deletes in bounded batches", async () => {
    const { env, deleteByIds } = vectorEnv();
    const forgotten = Array.from({ length: 150 }, (_, index) => `mem_${index}`);
    const result = await forgetAndDeindexMemories({
      env,
      tenantId: SCOPE,
      graph: {
        getIngestionGeneration: async () => 2,
        forgetMemories: async () => ({
          forgotten,
          alreadyForgotten: [],
          notFound: [],
        }),
      },
      memoryIds: forgotten,
      input: { reason: "cleanup" },
    });

    expect(result.vectorIndex).toEqual({
      attempted: 150,
      deleted: 150,
      vectorizeConfigured: true,
    });
    expect(deleteByIds.mock.calls.map(([ids]) => ids.length)).toEqual([
      100, 50,
    ]);
    expect(deleteByIds.mock.calls.flatMap(([ids]) => ids)).toEqual(
      forgotten.map((id) => semanticVectorId(SCOPE, id, 2)),
    );
  });
});

describe("dream vector sync", () => {
  test("nothing to do reads nothing", async () => {
    const { env, deleteByIds } = vectorEnv();
    const getMemory = vi.fn(async () => undefined);
    const getIngestionGeneration = vi.fn(async () => 1);

    expect(
      await syncDreamVectorChanges({
        env,
        tenantId: SCOPE,
        graph: { getMemory, getIngestionGeneration },
        indexMemoryIds: ["", ""],
        deindexMemoryIds: [],
      }),
    ).toEqual({ indexed: 0, deindexedAttempted: 0 });
    expect(getMemory).not.toHaveBeenCalled();
    expect(getIngestionGeneration).not.toHaveBeenCalled();
    expect(deleteByIds).not.toHaveBeenCalled();
  });

  test("an explicit generation is used without reading the graph", async () => {
    const { env, deleteByIds } = vectorEnv();
    const getIngestionGeneration = vi.fn(async () => 9);

    expect(
      await syncDreamVectorChanges({
        env,
        tenantId: SCOPE,
        graph: { getMemory: async () => undefined, getIngestionGeneration },
        indexMemoryIds: [],
        deindexMemoryIds: ["mem_a", "mem_a", "mem_b"],
        generation: 3,
      }),
    ).toEqual({ indexed: 0, deindexedAttempted: 2 });
    expect(getIngestionGeneration).not.toHaveBeenCalled();
    expect(deleteByIds).toHaveBeenCalledWith([
      semanticVectorId(SCOPE, "mem_a", 3),
      semanticVectorId(SCOPE, "mem_b", 3),
    ]);
  });
});
