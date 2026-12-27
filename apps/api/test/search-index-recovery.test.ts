import {
  createDreamProposalId,
  createDreamRunId,
  type DreamProposal,
  DreamRunSchema,
  type GraphExportPayload,
} from "@openmemory/core";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { summarizeDreamProposals } from "../src/dreaming";
import type { MemoryPageRequest } from "../src/memory-pagination";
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
type Memory = GraphExportPayload["memories"][number];
type Local = Awaited<ReturnType<typeof createLocalMemoryGraph<Graph>>>;

const AT = "2026-01-01T00:00:00.000Z";
const FTS_WRITE = /insert into memories_fts \(rowid/;
const TRIGRAM_WRITE = /insert into memories_search \(rowid/;

function memory(id: string, overrides: Partial<Memory> = {}): Memory {
  return {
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
    createdAt: AT,
    updatedAt: AT,
    ...overrides,
  };
}

async function setup(memories: Memory[] = []) {
  const local = await createLocalMemoryGraph<Graph>(MemoryGraph);
  if (memories.length > 0) {
    await local.graph.restoreGraph({
      version: 1,
      exportedAt: AT,
      memories,
      edges: [],
    });
  }
  return local;
}

/** Statements matching `pattern` fail until the returned function is called. */
function breakSql(sql: Local["sql"], pattern: RegExp) {
  const original = sql.exec;
  sql.exec = ((query: string, ...bindings: unknown[]) => {
    if (pattern.test(query)) throw new Error("index failure");
    return original(query, ...bindings);
  }) as typeof sql.exec;
  return () => {
    sql.exec = original;
  };
}

/** A fresh instance over the same storage runs the schema-init path. */
function restart(graph: Graph) {
  return new MemoryGraph((graph as unknown as { ctx: never }).ctx, {});
}

function pageRequest(q: string): MemoryPageRequest {
  return {
    q,
    limit: 50,
    status: "active",
    sort: "updated",
    order: "desc",
  } as MemoryPageRequest;
}

const listed = async (graph: Graph, q: string) =>
  (await graph.listMemoriesPage(pageRequest(q))).items.map(({ id }) => id);
const recalled = async (graph: Graph, q: string) =>
  (await graph.search({ q })).map(({ id }) => id);
// Read directly: describeMemoryPageQuery runs an EXPLAIN, which bun:sqlite leaves
// open, and SQLite then refuses to drop a table.
const searchIndex = (graph: Graph) => {
  const flags = graph as unknown as {
    searchIndexWritable: boolean;
    searchIndexReady: boolean;
  };
  return { writable: flags.searchIndexWritable, ready: flags.searchIndexReady };
};
const indexedText = (sql: Local["sql"]) =>
  sql
    .exec<{ memory_id: string; content: string; tags: string }>(
      "select memory_id, content, tags from memories_fts order by memory_id",
    )
    .toArray()
    .map((row) => ({ ...row }));
const usesFts5 = (graph: Graph) =>
  (graph as unknown as { fts5Available: boolean }).fts5Available;

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("memories_fts recovery", () => {
  test("rebuilds old text left by a failed write, though row counts match", async () => {
    const { graph, sql } = await setup([memory("a", { tags: ["old"] })]);
    const repair = breakSql(sql, /delete from memories_fts where rowid/);
    await graph.applyExtractedSignals(
      "a",
      { tags: ["giraffe"], entityIds: [], relationships: [] },
      await graph.getIngestionGeneration(),
    );
    repair();
    expect(usesFts5(graph)).toBe(false);
    expect(await recalled(graph, "giraffe")).toEqual(["a"]);
    expect(indexedText(sql)[0]?.tags).toBe("old");

    const restarted = restart(graph);
    expect(usesFts5(restarted)).toBe(true);
    expect(indexedText(sql)).toEqual([
      { memory_id: "a", content: "Memory a", tags: "old giraffe" },
    ]);
    expect(await recalled(restarted, "giraffe")).toEqual(["a"]);

    // Once rebuilt, the next start keeps the index.
    const rebuilds: string[] = [];
    const original = sql.exec;
    sql.exec = ((query: string, ...bindings: unknown[]) => {
      if (/drop table.*memories_fts/.test(query)) rebuilds.push(query);
      return original(query, ...bindings);
    }) as typeof sql.exec;
    restart(restarted);
    expect(rebuilds).toEqual([]);
  });

  test("detects a missing and a leftover row that cancel out in the count", async () => {
    const { graph, sql } = await setup(["a", "b", "c"].map((id) => memory(id)));
    // Row "a" stays correct, so looking at the first row alone finds nothing.
    sql.exec(
      "update memories_fts set memory_id = 'gone', content = 'gone' where memory_id = 'c'",
    );
    const restarted = restart(graph);
    expect(indexedText(sql).map((row) => row.memory_id)).toEqual([
      "a",
      "b",
      "c",
    ]);
    expect(await recalled(restarted, "memory c")).toContain("c");
  });

  test("a failed start does not leave an index that later starts trust", async () => {
    const { graph, sql } = await setup([memory("a"), memory("b")]);
    const repair = breakSql(sql, /count\(\*\) as count from memories_fts/);
    const degraded = restart(graph);
    repair();
    expect(usesFts5(degraded)).toBe(false);
    const { id } = await degraded.createMemory({ content: "Zebra note" });
    await degraded.forgetMemory("b", {});

    const restarted = restart(degraded);
    expect(usesFts5(restarted)).toBe(true);
    expect(indexedText(sql).map((row) => row.memory_id)).toEqual(["a", id]);
  });

  test("a purge turns both indexes on again", async () => {
    const { graph, sql } = await setup([memory("a")]);
    const repair = breakSql(
      sql,
      new RegExp(`${FTS_WRITE.source}|${TRIGRAM_WRITE.source}`),
    );
    await graph.createMemory({ content: "Not indexed" });
    repair();
    expect(usesFts5(graph)).toBe(false);
    expect(searchIndex(graph).writable).toBe(false);

    await graph.purgeTenantData();
    expect(usesFts5(graph)).toBe(true);
    expect(searchIndex(graph)).toEqual({ writable: true, ready: true });
    const { id } = await graph.createMemory({ content: "Fresh needle" });
    expect(await recalled(graph, "needle")).toEqual([id]);
    expect(await listed(graph, "needle")).toEqual([id]);
    expect(await listed(restart(graph), "needle")).toEqual([id]);
  });
});

describe("memories_search recovery", () => {
  test("a ready state without its table is rebuilt, not trusted", async () => {
    const { graph, sql } = await setup([
      memory("a", { content: "Lost needle" }),
    ]);
    sql.exec("drop table memories_search");
    const restarted = restart(graph);
    expect(searchIndex(restarted)).toEqual({
      writable: true,
      ready: false,
    });
    expect(await listed(restarted, "needle")).toEqual(["a"]);
    restarted.backfillSearchIndex(1_000);
    expect(searchIndex(restarted).ready).toBe(true);
    expect(await listed(restarted, "needle")).toEqual(["a"]);
  });

  test("a failed start forces a rebuild of what it did not index", async () => {
    const { graph, sql } = await setup([memory("a")]);
    const repair = breakSql(
      sql,
      /create virtual table if not exists memories_search/,
    );
    const degraded = restart(graph);
    repair();
    const { id } = await degraded.createMemory({ content: "Skipped needle" });
    const restarted = restart(degraded);
    expect(await listed(restarted, "needle")).toEqual([id]);
    restarted.backfillSearchIndex(1_000);
    expect(searchIndex(restarted).ready).toBe(true);
    expect(await listed(restarted, "needle")).toEqual([id]);
  });

  test("a listing scans when the index fails to read, then rebuilds it", async () => {
    const { graph, sql } = await setup([memory("a", { content: "A needle" })]);
    const repair = breakSql(sql, /memories_search match/);
    expect(await listed(graph, "needle")).toEqual(["a"]);
    expect(searchIndex(graph)).toEqual({ writable: false, ready: false });
    repair();
    const restarted = restart(graph);
    expect(searchIndex(restarted)).toEqual({
      writable: true,
      ready: false,
    });
    restarted.backfillSearchIndex(1_000);
    expect(searchIndex(restarted).ready).toBe(true);
  });

  test("a listing that fails without the index too leaves the index on", async () => {
    const { graph, sql } = await setup([memory("a", { content: "A needle" })]);
    const repair = breakSql(sql, /page_sort_key/);
    await expect(listed(graph, "needle")).rejects.toThrow("index failure");
    repair();
    expect(searchIndex(graph)).toEqual({ writable: true, ready: true });
  });
});

describe("dream rollback", () => {
  async function saveMerge(graph: Graph) {
    const runId = createDreamRunId();
    const proposals = [
      {
        id: createDreamProposalId(),
        runId,
        kind: "merge_duplicate",
        status: "pending",
        origin: "deterministic",
        confidence: 0.9,
        summary: "Merge.",
        createdAt: AT,
        payload: {
          keepId: "a",
          duplicateId: "b",
          mergedTags: ["merged"],
          mergedEntityIds: [],
          rationale: "Duplicate.",
        },
      },
    ] as DreamProposal[];
    await graph.saveDreamRun(
      DreamRunSchema.parse({
        id: runId,
        status: "pending",
        useAi: false,
        aiUsed: false,
        analyzedMemoryCount: 2,
        proposals,
        summary: summarizeDreamProposals(proposals),
        createdAt: AT,
      }),
    );
    return runId;
  }

  test.each(["apply", "revert"] as const)(
    "a rolled back %s keeps both indexes in use",
    async (step) => {
      const { graph, sql } = await setup([memory("a"), memory("b")]);
      const runId = await saveMerge(graph);
      if (step === "revert") await graph.applyDreamRun(runId);
      // The index writes fail first, then the run itself does.
      const repair = breakSql(
        sql,
        new RegExp(
          `${FTS_WRITE.source}|${TRIGRAM_WRITE.source}|update dream_runs`,
        ),
      );
      await expect(
        step === "apply"
          ? graph.applyDreamRun(runId)
          : graph.revertDreamRun(runId),
      ).rejects.toThrow("index failure");
      repair();

      // The rollback restored a ready index, so writes must keep feeding it.
      expect(usesFts5(graph)).toBe(true);
      const { id } = await graph.createMemory({ content: "Later needle" });
      const restarted = restart(graph);
      expect(searchIndex(restarted).ready).toBe(true);
      expect(await listed(restarted, "needle")).toEqual([id]);
    },
  );
});

describe("recall without FTS5", () => {
  const minute = (index: number) =>
    new Date(Date.parse(AT) + index * 60_000).toISOString();
  const wanted = (overrides: Partial<Memory> = {}) =>
    memory("wanted", { content: "Quokka habitat", ...overrides });
  const newer = (overrides: Partial<Memory>) =>
    Array.from({ length: 1_000 }, (_, index) =>
      memory(`newer_${index}`, {
        createdAt: minute(index + 1),
        updatedAt: minute(index + 1),
        ...overrides,
      }),
    );

  async function scanning(memories: Memory[]) {
    const { graph, sql } = await setup(memories);
    breakSql(sql, /memories_fts match/);
    return graph;
  }

  test.each([
    ["forgotten", { status: "forgotten", isLatest: false, forgottenAt: AT }],
    ["superseded", { status: "superseded", isLatest: false }],
    ["expired", { validUntil: "2026-01-02T00:00:00.000Z" }],
  ] as const)(
    "newer %s memories do not use up the scan",
    async (_, overrides) => {
      const graph = await scanning([wanted(), ...newer(overrides)]);
      expect(await recalled(graph, "quokka")).toEqual(["wanted"]);
    },
  );

  test("newer untagged memories do not hide a tagged match", async () => {
    const graph = await scanning([wanted({ tags: ["zoo"] }), ...newer({})]);
    const hits = await graph.search({ q: "quokka", tags: ["zoo"] });
    expect(hits.map(({ id }) => id)).toEqual(["wanted"]);
  });

  test("forgotten memories are found only when asked for", async () => {
    const graph = await scanning([
      wanted({ status: "forgotten", isLatest: false, forgottenAt: AT }),
    ]);
    expect(await recalled(graph, "quokka")).toEqual([]);
    const hits = await graph.search({
      q: "quokka",
      includeForgotten: true,
      includeHistorical: true,
    });
    expect(hits.map(({ id }) => id)).toEqual(["wanted"]);
  });
});
