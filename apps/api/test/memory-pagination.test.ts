import type { GraphExportPayload } from "@openmemory/core";
import { describe, expect, test, vi } from "vitest";
import {
  encodeEdgeCursor,
  type MemoryPageRequest,
  parseEdgePageQuery,
  parseMemoryPageQuery,
  parseNeighborLimit,
  type RawQuery,
  wantsEdgePage,
  wantsMemoryPage,
} from "../src/memory-pagination";
import { parsePaginationParam } from "../src/pagination";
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
type Edge = GraphExportPayload["edges"][number];

const SCOPE = "tenant-a";
const TYPES = ["fact", "preference", "decision", "episode"] as const;

function request(query: RawQuery = {}, scope = SCOPE): MemoryPageRequest {
  const parsed = parseMemoryPageQuery(query, scope);
  if (!parsed.ok) {
    throw new Error(`unexpected parse error: ${parsed.error.message}`);
  }
  return parsed.value;
}

function iso(minute: number) {
  return new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString();
}

function memory(index: number, overrides: Partial<Memory> = {}): Memory {
  return {
    id: `mem_${String(index).padStart(5, "0")}`,
    content: `Memory number ${index}`,
    source: "test",
    tags: index % 3 === 0 ? ["alpha", "beta"] : index % 3 === 1 ? ["beta"] : [],
    metadata: {},
    type: TYPES[index % TYPES.length],
    status: "active",
    isLatest: true,
    confidence: 0.8,
    importance: 0.5,
    entityIds: index % 5 === 0 ? ["entity:a"] : [],
    // Several memories share each timestamp so the id tiebreak is exercised.
    createdAt: iso(Math.floor(index / 3)),
    updatedAt: iso(1000 - Math.floor(index / 4)),
    ...overrides,
  };
}

async function seededGraph(memories: Memory[], edges: Edge[] = []) {
  const { graph, sql } = await createLocalMemoryGraph(MemoryGraph);
  await graph.restoreGraph({
    version: 1,
    exportedAt: new Date().toISOString(),
    memories,
    edges,
  });
  return { graph, sql };
}

async function collect(graph: Graph, query: RawQuery, scope = SCOPE) {
  const items: Array<{ id: string }> = [];
  const pages: number[] = [];
  let cursor: string | undefined;
  let totalEstimate: number | undefined;
  for (let guard = 0; guard < 10_000; guard += 1) {
    const page = await graph.listMemoriesPage(
      request({ ...query, ...(cursor ? { cursor } : {}) }, scope),
    );
    if (guard === 0) totalEstimate = page.totalEstimate;
    else expect(page.totalEstimate).toBeUndefined();
    items.push(...page.items);
    pages.push(page.items.length);
    if (!page.nextCursor) break;
    cursor = page.nextCursor;
  }
  return { ids: items.map((item) => item.id), pages, totalEstimate };
}

const signals = (m: Memory) => m.tags.length + m.entityIds.length;
const sortKeys: Record<string, (m: Memory) => string | number> = {
  updated: (m) => m.updatedAt,
  created: (m) => m.createdAt,
  type: (m) => m.type,
  signals,
};

function expectedOrder(
  memories: Memory[],
  sort: keyof typeof sortKeys,
  order: "asc" | "desc",
) {
  const key = sortKeys[sort];
  const sign = order === "asc" ? 1 : -1;
  return [...memories]
    .sort((a, b) => {
      const ka = key(a);
      const kb = key(b);
      if (ka !== kb) return (ka < kb ? -1 : 1) * sign;
      return (a.id < b.id ? -1 : 1) * sign;
    })
    .map((m) => m.id);
}

describe("memory page query parsing", () => {
  test("only opts into the page shape for new params or format=page", () => {
    expect(wantsMemoryPage({})).toBe(false);
    expect(wantsMemoryPage({ limit: "10", offset: "5" })).toBe(false);
    expect(wantsMemoryPage({ includeHistorical: "true" })).toBe(false);
    expect(wantsMemoryPage({ format: "page" })).toBe(true);
    for (const key of [
      "cursor",
      "q",
      "type",
      "status",
      "sort",
      "order",
      "tag",
      "lens",
    ]) {
      expect(wantsMemoryPage({ [key]: "x" })).toBe(true);
    }
    expect(wantsEdgePage({ limit: "5" })).toBe(false);
    expect(wantsEdgePage({ format: "page" })).toBe(true);
  });

  test("applies defaults and clamps the limit to 200", () => {
    const parsed = request({ format: "page" });
    expect(parsed).toMatchObject({
      limit: 50,
      status: "active",
      sort: "updated",
      order: "desc",
    });
    expect(request({ limit: "500" }).limit).toBe(200);
    expect(request({ limit: "1" }).limit).toBe(1);
    expect(request({ includeHistorical: "true", format: "page" }).status).toBe(
      "historical",
    );
    expect(request({ type: "all" }).type).toBeUndefined();
  });

  test("clamps limits above the safe integer range to the max cap", () => {
    expect(request({ limit: "9007199254740992" }).limit).toBe(200);
    expect(request({ limit: "9".repeat(400) }).limit).toBe(200);
    expect(parseEdgePageQuery({ limit: "9".repeat(400) }, SCOPE)).toMatchObject(
      { ok: true, value: { limit: 5000 } },
    );
    expect(parseNeighborLimit({ limit: "9007199254740992" })).toMatchObject({
      ok: true,
      value: 500,
    });
  });

  test("legacy huge numeric offsets clamp to the end of the list", async () => {
    const { graph } = await seededGraph(dataset.slice(0, 15));
    const offset = parsePaginationParam("1e309", 0, 0, Number.MAX_SAFE_INTEGER);
    expect(offset).toBe(Number.MAX_SAFE_INTEGER);
    expect(await graph.listMemories(10, false, offset)).toEqual([]);
  });

  test.each([
    [{ limit: "0" }],
    [{ limit: "-5" }],
    [{ limit: "abc" }],
    [{ limit: "1.5" }],
    [{ format: "page", offset: "10" }],
    [{ sort: "content" }],
    [{ order: "sideways" }],
    [{ status: "deleted" }],
    [{ type: "nonsense" }],
    [{ q: "x".repeat(501) }],
    [{ tag: "t".repeat(81) }],
  ])("rejects invalid params %j", (query) => {
    const parsed = parseMemoryPageQuery(query, SCOPE);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.error.error).toBe("invalid_memory_query");
  });
});

const dataset = Array.from({ length: 137 }, (_, index) => memory(index));

describe("memory keyset pagination", () => {
  test.each([
    ["updated", "desc"],
    ["updated", "asc"],
    ["created", "desc"],
    ["created", "asc"],
    ["signals", "desc"],
    ["signals", "asc"],
    ["type", "asc"],
    ["type", "desc"],
  ] as const)(
    "sort=%s order=%s pages through every row once",
    async (sort, order) => {
      const { graph } = await seededGraph(dataset);
      const result = await collect(graph, { sort, order, limit: "20" });
      expect(result.ids).toEqual(expectedOrder(dataset, sort, order));
      expect(result.totalEstimate).toBe(dataset.length);
      expect(result.pages).toEqual([20, 20, 20, 20, 20, 20, 17]);
    },
  );

  test("filters by type, tag and status", async () => {
    const mixed = [
      ...dataset.slice(0, 40),
      memory(200, { status: "superseded", isLatest: false }),
      memory(201, { status: "archived", isLatest: false }),
      memory(202, { status: "forgotten", isLatest: false }),
      memory(203, { status: "active", isLatest: false }),
    ];
    const { graph } = await seededGraph(mixed);
    const active = mixed.filter((m) => m.status === "active" && m.isLatest);

    const byType = await collect(graph, { type: "decision", limit: "7" });
    expect(byType.ids.sort()).toEqual(
      active
        .filter((m) => m.type === "decision")
        .map((m) => m.id)
        .sort(),
    );

    const byTag = await collect(graph, { tag: "alpha", limit: "5" });
    expect(byTag.ids.sort()).toEqual(
      active
        .filter((m) => m.tags.includes("alpha"))
        .map((m) => m.id)
        .sort(),
    );

    const ids = async (status: string) =>
      (await collect(graph, { status, limit: "200" })).ids.sort();
    expect(await ids("active")).toEqual(active.map((m) => m.id).sort());
    expect(await ids("superseded")).toEqual(["mem_00200", "mem_00203"]);
    expect(await ids("archived")).toEqual(["mem_00201"]);
    expect(await ids("forgotten")).toEqual(["mem_00202"]);
    expect(await ids("historical")).toEqual(
      mixed
        .filter((m) => m.status !== "forgotten")
        .map((m) => m.id)
        .sort(),
    );
    expect(await ids("all")).toEqual(mixed.map((m) => m.id).sort());
  });

  test("stays stable when memories are inserted mid-iteration", async () => {
    const { graph } = await seededGraph(dataset);

    // Newest-first: inserts land before the cursor and never shift pages.
    const seen: string[] = [];
    let page = await graph.listMemoriesPage(
      request({ sort: "created", limit: "25" }),
    );
    seen.push(...page.items.map((m) => m.id));
    for (let round = 0; page.nextCursor; round += 1) {
      await graph.createMemory({ content: `Concurrent insert ${round}` });
      page = await graph.listMemoriesPage(
        request({ sort: "created", limit: "25", cursor: page.nextCursor }),
      );
      seen.push(...page.items.map((m) => m.id));
    }
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen).toEqual(expectedOrder(dataset, "created", "desc"));

    // Oldest-first: rows inserted during iteration show up exactly once at
    // the end, and nothing that existed at the start is skipped.
    const ascending: string[] = [];
    const inserted: string[] = [];
    page = await graph.listMemoriesPage(
      request({ sort: "updated", order: "asc", limit: "30" }),
    );
    ascending.push(...page.items.map((m) => m.id));
    while (page.nextCursor) {
      const created = await graph.createMemory({
        content: `Late insert ${inserted.length}`,
      });
      inserted.push(created.id);
      page = await graph.listMemoriesPage(
        request({
          sort: "updated",
          order: "asc",
          limit: "30",
          cursor: page.nextCursor,
        }),
      );
      ascending.push(...page.items.map((m) => m.id));
    }
    expect(new Set(ascending).size).toBe(ascending.length);
    for (const id of expectedOrder(dataset, "updated", "asc")) {
      expect(ascending).toContain(id);
    }
  });

  test("rejects tampered, foreign and mismatched cursors", async () => {
    const { graph } = await seededGraph(dataset);
    const first = await graph.listMemoriesPage(request({ limit: "10" }));
    const cursor = first.nextCursor;
    expect(cursor).toEqual(expect.any(String));
    if (!cursor) return;

    const reject = (query: RawQuery, scope = SCOPE) => {
      const parsed = parseMemoryPageQuery(query, scope);
      expect(parsed.ok).toBe(false);
      if (!parsed.ok) expect(parsed.error.error).toBe("invalid_cursor");
    };
    const [body, checksum] = cursor.split(".");
    const flipped = `${body.slice(0, 5)}${body[5] === "A" ? "B" : "A"}${body.slice(6)}`;
    reject({ limit: "10", cursor: `${flipped}.${checksum}` });
    reject({ limit: "10", cursor: `${body}.zzzz` });
    reject({ limit: "10", cursor: body });
    reject({ limit: "10", cursor: "not-a-cursor" });
    reject({ limit: "10", cursor: "" });
    reject({ limit: "10", cursor: "x".repeat(2000) });
    // Same cursor, different filters or sort.
    reject({ limit: "10", sort: "created", cursor });
    reject({ limit: "10", q: "memory", cursor });
    reject({ limit: "10", status: "all", cursor });
    // Another tenant (or a sandbox, which has its own tenant id).
    reject({ limit: "10", cursor }, "tenant-b");
    reject({ limit: "10", cursor }, `${SCOPE}~sbx-abcdefabcdef`);
    // A forged payload with a valid checksum but the wrong shape.
    const forged = btoa(JSON.stringify({ v: 1, k: "m", f: "x", a: [1] }))
      .replace(/=+$/, "")
      .replace(/\+/g, "-")
      .replace(/\//g, "_");
    reject({ limit: "10", cursor: `${forged}.0` });
    // An edge cursor is not a memory cursor.
    const edgeRequest = parseEdgePageQuery({ format: "page" }, SCOPE);
    expect(edgeRequest.ok).toBe(true);

    // The limit may change between pages.
    expect(parseMemoryPageQuery({ limit: "50", cursor }, SCOPE).ok).toBe(true);
  });
});

describe("listing through a lens", () => {
  // 120 of 200 memories are in the lens, spread over every sort key.
  const inLens = (index: number) => index % 5 < 3;
  const dataset = Array.from({ length: 200 }, (_, index) =>
    memory(index, {
      content: index % 2 === 0 ? `Falcon ${index}` : `Heron ${index}`,
      tags: [
        ...(inLens(index) ? ["Work"] : ["home"]),
        ...(index % 4 === 0 ? ["alpha"] : []),
      ],
    }),
  );
  const inside = dataset.filter((_, index) => inLens(index));

  test.each(
    (["updated", "created", "type", "signals"] as const).flatMap((sort) =>
      (["asc", "desc"] as const).map((order) => [sort, order] as const),
    ),
  )(
    "sort=%s order=%s pages the lens without repeat or gap",
    async (sort, order) => {
      const { graph } = await seededGraph(dataset);
      await graph.saveLens("work", { includeTags: ["work"] });
      const result = await collect(graph, {
        lens: "work",
        sort,
        order,
        limit: "25",
      });
      expect(inside).toHaveLength(120);
      expect(result.ids).toEqual(expectedOrder(inside, sort, order));
      expect(result.totalEstimate).toBe(120);
      expect(result.pages).toEqual([25, 25, 25, 25, 20]);
    },
  );

  test("combines with search, type and tag", async () => {
    const { graph } = await seededGraph(dataset);
    await graph.saveLens("work", { includeTags: ["work"] });
    for (const [query, matches] of [
      [{ q: "falcon" }, (m: Memory) => m.content.startsWith("Falcon")],
      [{ type: "fact" }, (m: Memory) => m.type === "fact"],
      [{ tag: "alpha" }, (m: Memory) => m.tags.includes("alpha")],
      [
        { q: "falcon", type: "decision", tag: "home" },
        // Nothing tagged `home` is in the lens.
        () => false,
      ],
    ] as const) {
      const expected = inside.filter(matches);
      const result = await collect(graph, {
        ...query,
        lens: "work",
        limit: "7",
      });
      expect(result.ids).toEqual(expectedOrder(expected, "updated", "desc"));
      expect(result.totalEstimate).toBe(expected.length);
    }
  });

  test("a cursor only continues the lens it came from", async () => {
    const { graph } = await seededGraph(dataset);
    await graph.saveLens("work", { includeTags: ["work"] });
    const first = await graph.listMemoriesPage(
      request({ lens: "work", limit: "10" }),
    );
    const all = await graph.listMemoriesPage(request({ limit: "10" }));
    const inLensCursor = first.nextCursor ?? "";
    for (const query of [
      { lens: "other", cursor: inLensCursor },
      { cursor: inLensCursor },
      { lens: "work", cursor: all.nextCursor ?? "" },
    ]) {
      const parsed = parseMemoryPageQuery(query, SCOPE);
      expect(parsed.ok ? "accepted" : parsed.error.error).toBe(
        "invalid_cursor",
      );
    }
    expect(
      parseMemoryPageQuery({ lens: "work", cursor: inLensCursor }, SCOPE).ok,
    ).toBe(true);
  });

  test("a cursor made before lenses still works without one", () => {
    const query = { type: "fact", q: "kestrel" };
    const parsed = parseMemoryPageQuery(query, SCOPE);
    // The value that releases without `lens` put in their cursors.
    expect(parsed.ok && parsed.value.fingerprint).toBe("3gwr6r");
  });

  test("a consolidated lens drops a duplicate, but not from its history", async () => {
    const { graph } = await seededGraph(
      [memory(1, { type: "episode" }), memory(2, { type: "procedure" })],
      [
        {
          sourceId: "mem_00002",
          targetId: "mem_00001",
          relationship: "derived_from",
          weight: 0.8,
          metadata: { origin: "dream_distill" },
          createdAt: iso(0),
          updatedAt: iso(0),
        },
      ],
    );
    await graph.saveLens("lean", { consolidated: true });
    const ids = async (query: RawQuery) =>
      (await collect(graph, { lens: "lean", ...query })).ids.sort();
    expect(await ids({})).toEqual(["mem_00002"]);
    expect(await ids({ status: "historical" })).toEqual([
      "mem_00001",
      "mem_00002",
    ]);
  });
});

describe("memory search", () => {
  const docs = [
    memory(1, { content: "Deploy reached 100% done on Friday" }),
    memory(2, { content: "Deploy reached 100 percent on Monday" }),
    memory(3, { content: "Rename to snake_case everywhere" }),
    memory(4, { content: "Rename to snakeXcase nowhere" }),
    memory(5, { content: "Escape a back\\slash path" }),
    memory(6, { content: "Plain note", tags: ["Project-Atlas"] }),
    memory(7, {
      content: "Chunk body",
      metadata: { title: "Quarterly Roadmap" },
    }),
    memory(8, { content: 'He said "hello" twice' }),
    memory(9, {
      content: "Forgotten 100% secret",
      status: "forgotten",
      isLatest: false,
    }),
  ];

  const search = async (graph: Graph, q: string, extra: RawQuery = {}) =>
    (await collect(graph, { q, limit: "200", ...extra })).ids.sort();

  test("treats LIKE wildcards and quotes literally on both search paths", async () => {
    const { graph } = await seededGraph(docs);
    // Trigram path (3+ characters).
    expect(await search(graph, "100%")).toEqual(["mem_00001"]);
    expect(await search(graph, "e_c")).toEqual(["mem_00003"]);
    expect(await search(graph, "k\\s")).toEqual(["mem_00005"]);
    expect(await search(graph, '"hello"')).toEqual(["mem_00008"]);
    // LIKE path (short queries).
    expect(await search(graph, "%")).toEqual(["mem_00001"]);
    expect(await search(graph, "_")).toEqual(["mem_00003"]);
    expect(await search(graph, "\\")).toEqual(["mem_00005"]);
    // LIKE path because the trigram index skips forgotten memories.
    expect(await search(graph, "100%", { status: "all" })).toEqual([
      "mem_00001",
      "mem_00009",
    ]);
    expect(await search(graph, "e_c", { status: "all" })).toEqual([
      "mem_00003",
    ]);
  });

  test("matches content, tags and title case-insensitively", async () => {
    const { graph } = await seededGraph(docs);
    expect(await search(graph, "DEPLOY")).toEqual(["mem_00001", "mem_00002"]);
    expect(await search(graph, "atlas")).toEqual(["mem_00006"]);
    expect(await search(graph, "roadmap")).toEqual(["mem_00007"]);
    expect(await search(graph, "eploy reach")).toEqual([
      "mem_00001",
      "mem_00002",
    ]);
    expect(await search(graph, "secret")).toEqual([]);
    expect(await search(graph, "secret", { status: "forgotten" })).toEqual([
      "mem_00009",
    ]);
  });

  test("keeps the search index in sync with writes and forgets", async () => {
    const { graph } = await seededGraph(docs);
    const created = await graph.createMemory({
      content: "Freshly written zebra fact",
      tags: ["savanna"],
    });
    const createdId = created.id;
    expect(await search(graph, "zebra")).toEqual([createdId]);
    expect(await search(graph, "savanna")).toEqual([createdId]);

    await graph.forgetMemory(createdId, { reason: "test" });
    expect(await search(graph, "zebra")).toEqual([]);

    await graph.forgetMemory("mem_00003", { reason: "test" });
    expect(await search(graph, "snake_case")).toEqual([]);
    expect(await search(graph, "snake_case", { status: "forgotten" })).toEqual([
      "mem_00003",
    ]);
  });

  test("returns identical results on the index and LIKE paths", async () => {
    const accents = [
      ...docs,
      memory(10, { content: "École normale supérieure" }),
      memory(11, { content: "Plain", tags: ["alpha", "beta"] }),
    ];
    const { graph } = await seededGraph(accents);
    for (const q of [
      "éco",
      "Éco",
      "ECOLE",
      "alpha beta",
      "a b",
      "100%",
      "e_c",
      "deploy reached",
      "PLAIN",
    ]) {
      // `historical` uses the trigram index; `all` forces the LIKE scan.
      const indexed = await search(graph, q, { status: "historical" });
      const scanned = (await search(graph, q, { status: "all" })).filter(
        (id) => id !== "mem_00009",
      );
      expect({ q, ids: indexed }).toEqual({ q, ids: scanned });
    }
    // memory(3) carries the default ["alpha", "beta"] tags too.
    expect(await search(graph, "alpha beta")).toEqual([
      "mem_00003",
      "mem_00011",
    ]);
    expect(await search(graph, "Éco")).toEqual(["mem_00010"]);
  });

  test("matches list and search tag filters exactly while lens rules ignore letter case", async () => {
    const { graph } = await seededGraph([
      memory(1, { content: "Shared phrase upper", tags: ["Work"] }),
      memory(2, { content: "Shared phrase lower", tags: ["work"] }),
      memory(3, { content: "Shared phrase both", tags: ["Work", "work"] }),
    ]);
    const listTags = async (tag: string) =>
      (await collect(graph, { tag })).ids.sort();
    const searchTags = async (tags: string[]) =>
      (await graph.search({ q: "Shared phrase", tags }))
        .map((item) => item.id)
        .sort();

    expect(await listTags("Work")).toEqual(["mem_00001", "mem_00003"]);
    expect(await listTags("work")).toEqual(["mem_00002", "mem_00003"]);
    expect(await searchTags(["Work"])).toEqual(["mem_00001", "mem_00003"]);
    expect(await searchTags(["work"])).toEqual(["mem_00002", "mem_00003"]);

    await graph.saveLens("work", { includeTags: ["work"] });
    expect((await collect(graph, { lens: "work" })).ids.sort()).toEqual([
      "mem_00001",
      "mem_00002",
      "mem_00003",
    ]);
  });
});

function restart(graph: Graph) {
  // A fresh instance over the same storage runs the schema-init path.
  return new MemoryGraph((graph as unknown as { ctx: never }).ctx, {});
}

describe("search index backfill", () => {
  const many = Array.from({ length: 1_234 }, (_, index) =>
    memory(index, {
      content: index % 100 === 0 ? `Needle ${index} haystack` : `Hay ${index}`,
    }),
  );
  const needles = many
    .filter((_, index) => index % 100 === 0)
    .map((m) => m.id)
    .sort();

  test("existing graphs backfill in batches and search falls back until ready", async () => {
    const { graph, sql } = await seededGraph(many);
    // Simulate a tenant created before the index existed.
    sql.exec("drop table memories_search");
    sql.exec("drop table memory_search_index_state");
    const upgraded = restart(graph);
    const parse = (q: string) => request({ q, limit: "200" });

    let described = await upgraded.describeMemoryPageQuery(parse("needle"));
    expect(described.searchIndex).toEqual({ writable: true, ready: false });
    expect(described.plan.join(" ")).not.toContain("memories_search");

    // Startup did no indexing; the first slice indexes a bounded batch.
    const [{ indexed: before }] = sql
      .exec<{ indexed: number }>(
        "select count(*) as indexed from memories_search",
      )
      .toArray();
    expect(before).toBe(0);
    expect(upgraded.backfillSearchIndex(500)).toBe(false);
    const [{ last }] = sql
      .exec<{ last: number }>(
        "select last_rowid as last from memory_search_index_state",
      )
      .toArray();
    expect(last).toBe(500);

    // Results are complete while the backfill is still running (LIKE path),
    // and writes during the backfill are indexed exactly once.
    const late = await upgraded.createMemory({ content: "Late needle" });
    expect(
      (await collect(upgraded, { q: "needle", limit: "200" })).ids.sort(),
    ).toEqual([...needles, late.id].sort());

    // Listing reads also advance the backfill until it completes.
    for (let guard = 0; guard < 20; guard += 1) {
      if (upgraded.backfillSearchIndex(500)) break;
    }
    described = await upgraded.describeMemoryPageQuery(parse("needle"));
    expect(described.searchIndex.ready).toBe(true);
    expect(described.plan.join(" ")).toContain("memories_search");
    expect(
      (await collect(upgraded, { q: "needle", limit: "200" })).ids.sort(),
    ).toEqual([...needles, late.id].sort());
    const [{ indexed }] = sql
      .exec<{ indexed: number }>(
        "select count(*) as indexed from memories_search",
      )
      .toArray();
    expect(indexed).toBe(many.length + 1);

    // A ready index is reused on the next start without any rebuild.
    const again = restart(upgraded);
    expect(
      (await again.describeMemoryPageQuery(parse("needle"))).searchIndex,
    ).toEqual({
      writable: true,
      ready: true,
    });
  });

  test("purging a graph leaves an empty, ready index", async () => {
    const { graph } = await seededGraph(many.slice(0, 20));
    await graph.purgeTenantData();
    const created = await graph.createMemory({ content: "After purge needle" });
    expect((await collect(graph, { q: "needle", limit: "200" })).ids).toEqual([
      created.id,
    ]);
    expect(
      (await graph.describeMemoryPageQuery(request({ q: "needle" })))
        .searchIndex.ready,
    ).toBe(true);
  });
});

describe("memory page query plans", () => {
  test.each(["updated", "created", "type", "signals"] as const)(
    "sort=%s seeks an index without a temp sort",
    async (sort) => {
      const { graph } = await seededGraph(
        Array.from({ length: 50 }, (_, index) => memory(index)),
      );
      for (const order of ["asc", "desc"] as const) {
        const first = await graph.listMemoriesPage(
          request({ sort, order, limit: "10" }),
        );
        const cursor = first.nextCursor ?? "";
        for (const [status, index] of [
          ["active", `memories_active_${sort}_idx`],
          ["all", `memories_${sort}_order_idx`],
        ] as const) {
          for (const query of [
            { sort, order, status, limit: "10" },
            ...(status === "active"
              ? [{ sort, order, status, limit: "10", cursor }]
              : []),
          ]) {
            const { plan } = await graph.describeMemoryPageQuery(
              request(query),
            );
            const text = plan.join(" | ");
            expect(text).toContain(`USING INDEX ${index}`);
            expect(text).not.toContain("TEMP B-TREE");
            if ("cursor" in query) {
              expect(text).toContain("SEARCH m USING INDEX");
              expect(text).toMatch(/\(.*,id\)[<>]\(\?,\?\)/);
            }
          }
        }
      }
    },
  );
});

describe("capped totals", () => {
  test("caps totalEstimate and flags it as a lower bound", async () => {
    const big = Array.from({ length: 10_000 }, (_, index) => memory(index));
    const { graph } = await seededGraph(big);
    const exact = await graph.listMemoriesPage(request({ limit: "1" }));
    expect(exact).toMatchObject({
      totalEstimate: 10_000,
      totalIsLowerBound: false,
    });
    await graph.createMemory({ content: "One more" });
    const capped = await graph.listMemoriesPage(request({ limit: "1" }));
    expect(capped).toMatchObject({
      totalEstimate: 10_000,
      totalIsLowerBound: true,
    });
    const small = await graph.listMemoriesPage(request({ type: "fact" }));
    expect(small.totalIsLowerBound).toBe(false);
  }, 60_000);
});

describe("graph edge keyset pagination", () => {
  test("pages through edges in key order and rejects tampered cursors", async () => {
    const memories = Array.from({ length: 30 }, (_, index) => memory(index));
    const edges: Edge[] = [];
    for (let index = 0; index < 29; index += 1) {
      edges.push({
        sourceId: memories[index].id,
        targetId: memories[index + 1].id,
        relationship: index % 2 === 0 ? "supports" : "relates_to",
        weight: (index % 10) / 10,
        metadata: {},
        createdAt: iso(index),
        updatedAt: iso(index),
      });
    }
    const { graph } = await seededGraph(memories, edges);
    const parse = (query: RawQuery) => {
      const parsed = parseEdgePageQuery(query, SCOPE);
      if (!parsed.ok) throw new Error(parsed.error.message);
      return parsed.value;
    };

    const keys: string[] = [];
    let page = await graph.listEdgesPage(parse({ format: "page", limit: "7" }));
    expect(page.totalEstimate).toBe(29);
    keys.push(
      ...page.items.map((e) => `${e.sourceId}|${e.relationship}|${e.targetId}`),
    );
    while (page.nextCursor) {
      // A weight change mid-iteration must not move an edge.
      await graph.addEdge({
        sourceId: memories[28].id,
        targetId: memories[29].id,
        relationship: "supports",
        weight: 1,
      });
      page = await graph.listEdgesPage(
        parse({ limit: "7", cursor: page.nextCursor }),
      );
      keys.push(
        ...page.items.map(
          (e) => `${e.sourceId}|${e.relationship}|${e.targetId}`,
        ),
      );
    }
    const expected = edges
      .map((e) => `${e.sourceId}|${e.relationship}|${e.targetId}`)
      .concat(`${memories[28].id}|supports|${memories[29].id}`)
      .sort();
    expect(keys).toEqual([...new Set(expected)].sort());

    const first = await graph.listEdgesPage(
      parse({ limit: "5", format: "page" }),
    );
    const cursor = first.nextCursor ?? "";
    expect(parseEdgePageQuery({ cursor: `${cursor}x` }, SCOPE).ok).toBe(false);
    expect(parseEdgePageQuery({ cursor }, "tenant-b").ok).toBe(false);
    expect(
      parseEdgePageQuery({ cursor, includeHistorical: "true" }, SCOPE).ok,
    ).toBe(false);
    // Memory and edge cursors are not interchangeable.
    expect(parseMemoryPageQuery({ cursor }, SCOPE).ok).toBe(false);
  });

  test("reports truncation for capped neighbor lists", async () => {
    const memories = Array.from({ length: 12 }, (_, index) => memory(index));
    const edges: Edge[] = memories.slice(1).map((target, index) => ({
      sourceId: memories[0].id,
      targetId: target.id,
      relationship: "relates_to",
      weight: 0.5,
      metadata: {},
      createdAt: iso(index),
      updatedAt: iso(index),
    }));
    const { graph } = await seededGraph(memories, edges);
    const capped = await graph.getNeighborsPage(memories[0].id, 5);
    expect(capped.items).toHaveLength(5);
    expect(capped.truncated).toBe(true);
    const full = await graph.getNeighborsPage(memories[0].id, 50);
    expect(full.items).toHaveLength(11);
    expect(full.truncated).toBe(false);
    expect(await graph.getNeighbors(memories[0].id)).toHaveLength(11);
  });
});

describe("pagination performance sanity", () => {
  test("pages, filters and searches 5k memories quickly", async () => {
    const memories = Array.from({ length: 5_000 }, (_, index) =>
      memory(index, {
        content: `Memory ${index} about ${index % 7 === 0 ? "kubernetes rollout" : "daily notes"}`,
      }),
    );
    const { graph } = await seededGraph(memories);

    const started = performance.now();
    const all = await collect(graph, { limit: "200", sort: "signals" });
    const fullScanMs = performance.now() - started;
    expect(all.ids).toHaveLength(5_000);
    expect(new Set(all.ids).size).toBe(5_000);

    const searchStarted = performance.now();
    const hits = await collect(graph, { q: "kubernetes", limit: "200" });
    const searchMs = performance.now() - searchStarted;
    expect(hits.ids).toHaveLength(
      memories.filter((_, i) => i % 7 === 0).length,
    );

    const deepStarted = performance.now();
    let page = await graph.listMemoriesPage(
      request({ limit: "50", sort: "created" }),
    );
    for (let index = 0; index < 90 && page.nextCursor; index += 1) {
      page = await graph.listMemoriesPage(
        request({ limit: "50", sort: "created", cursor: page.nextCursor }),
      );
    }
    const deepPageMs = performance.now() - deepStarted;

    // Generous bounds: shared CI machines are often oversubscribed.
    expect(fullScanMs).toBeLessThan(15_000);
    expect(searchMs).toBeLessThan(5_000);
    expect(deepPageMs).toBeLessThan(15_000);
  }, 60_000);
});

test("q with a NUL character is rejected instead of failing in FTS5", () => {
  expect(parseMemoryPageQuery({ q: "content\0of" }, "tenant")).toMatchObject({
    ok: false,
    error: { error: "invalid_memory_query" },
  });
});

test("an edge cursor for the longest ids is accepted back", () => {
  const first = parseEdgePageQuery({ format: "page" }, "tenant");
  if (!first.ok) throw new Error("expected a valid query");
  const after = {
    sourceId: "字".repeat(200),
    relationship: "relates_to",
    targetId: "漢".repeat(200),
  };
  const cursor = encodeEdgeCursor(first.value.fingerprint, after);
  expect(
    parseEdgePageQuery({ format: "page", cursor }, "tenant"),
  ).toMatchObject({ ok: true, value: { after } });
});

test("tag with a NUL character is rejected", () => {
  expect(parseMemoryPageQuery({ tag: "prod\0db" }, "tenant")).toMatchObject({
    ok: false,
    error: { error: "invalid_memory_query" },
  });
});

test("parseEdgePageQuery rejects offset and empty or oversized cursors", () => {
  expect(parseEdgePageQuery({ format: "page", offset: "10" }, "tenant")).toMatchObject({
    ok: false,
    error: { error: "invalid_memory_query" },
  });
  expect(parseEdgePageQuery({ cursor: "" }, "tenant")).toMatchObject({
    ok: false,
    error: { error: "invalid_cursor" },
  });
  expect(
    parseEdgePageQuery({ cursor: "a".repeat(5000) }, "tenant"),
  ).toMatchObject({
    ok: false,
    error: { error: "invalid_cursor" },
  });
});
