import { describe, expect, test, vi } from "vitest";
import type { MemoryRecord } from "@openmemory/core";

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

const { MAX_VERSION_LINKS, MemoryGraph } = await import("../src/memory-graph");
const {
  formatProceduresMarkdown,
  isEdgeVisibleAtTime,
  isVisibleAtTime,
  normalizeIsoTimestamp,
  parseIsoMs,
  runBoundedPpr,
  tokenize,
} = await import("../src/frontier-ranking");

type SqlDriver = {
  exec(sql: string): void;
  all<T>(sql: string, bindings: unknown[]): T[];
  run(sql: string, bindings: unknown[]): void;
};

type BunSqliteModule = {
  Database: new (path: string) => {
    exec(sql: string): void;
    query(sql: string): {
      all(...bindings: unknown[]): unknown[];
      run(...bindings: unknown[]): void;
    };
  };
};

type NodeSqliteModule = {
  DatabaseSync: new (path: string) => {
    exec(sql: string): void;
    prepare(sql: string): {
      all(...bindings: unknown[]): unknown[];
      run(...bindings: unknown[]): void;
    };
  };
};

async function createSqliteDriver(): Promise<SqlDriver> {
  const bunModuleName = "bun:sqlite";
  try {
    const bunSqlite = (await import(bunModuleName)) as BunSqliteModule;
    const db = new bunSqlite.Database(":memory:");
    return {
      exec: (sql) => db.exec(sql),
      all: <T>(sql: string, bindings: unknown[]) =>
        db.query(sql).all(...bindings) as T[],
      run: (sql, bindings) => {
        db.query(sql).run(...bindings);
      },
    };
  } catch {
    const nodeModuleName = "node:sqlite";
    const nodeSqlite = (await import(nodeModuleName)) as NodeSqliteModule;
    const db = new nodeSqlite.DatabaseSync(":memory:");
    return {
      exec: (sql) => db.exec(sql),
      all: <T>(sql: string, bindings: unknown[]) =>
        db.prepare(sql).all(...bindings) as T[],
      run: (sql, bindings) => {
        db.prepare(sql).run(...bindings);
      },
    };
  }
}

async function createLocalMemoryGraph(options: { disableFts5?: boolean } = {}) {
  const driver = await createSqliteDriver();
  const sqlApi = {
    exec<T = Record<string, unknown>>(query: string, ...bindings: unknown[]) {
      const trimmed = query.trim();
      const lower = trimmed.toLowerCase();
      if (options.disableFts5 && lower.includes("using fts5")) {
        throw new Error("no such module: fts5");
      }
      if (
        bindings.length === 0 &&
        !lower.startsWith("select") &&
        !lower.startsWith("pragma") &&
        !lower.startsWith("with")
      ) {
        driver.exec(trimmed);
        return { toArray: () => [] as T[] };
      }
      if (
        lower.startsWith("select") ||
        lower.startsWith("pragma") ||
        lower.startsWith("with")
      ) {
        const rows = driver.all<T>(trimmed, bindings);
        return { toArray: () => rows };
      }
      driver.run(trimmed, bindings);
      return { toArray: () => [] as T[] };
    },
  };

  let initPromise: Promise<void> = Promise.resolve();
  const ctx = {
    blockConcurrencyWhile(fn: () => Promise<void>) {
      initPromise = fn();
      return initPromise;
    },
    storage: {
      sql: sqlApi,
      transactionSync<T>(closure: () => T): T {
        driver.exec("begin immediate");
        try {
          const result = closure();
          driver.exec("commit");
          return result;
        } catch (error) {
          driver.exec("rollback");
          throw error;
        }
      },
    },
  };

  const graph = new MemoryGraph(ctx as never, {});
  await initPromise;
  return { graph, sql: sqlApi };
}

// Deterministic 64-dim synthetic embedding simulating a realistic dense encoder:
// topic clusters produce high cosine similarity across related wording, while
// exact rare codes, multi-hop unconnected targets, and temporal validity remain
// challenging for vector-only retrieval.
const CONCEPT_GROUPS: Array<[string, string[]]> = [
  [
    "deploy",
    [
      "deploy",
      "release",
      "rollout",
      "ship",
      "production",
      "canary",
      "pipeline",
    ],
  ],
  [
    "database",
    [
      "database",
      "sqlite",
      "d1",
      "migration",
      "schema",
      "sql",
      "storage",
      "backup",
    ],
  ],
  [
    "review",
    [
      "review",
      "typescript",
      "lint",
      "concise",
      "pr",
      "code",
      "style",
      "format",
    ],
  ],
  [
    "work",
    ["work", "works", "employer", "company", "team", "role", "job", "engineer"],
  ],
  [
    "security",
    [
      "security",
      "oauth",
      "token",
      "scope",
      "auth",
      "audit",
      "secret",
      "rotate",
    ],
  ],
  [
    "incident",
    ["incident", "debug", "log", "outage", "retry", "alert", "error", "queue"],
  ],
  [
    "search",
    [
      "search",
      "recall",
      "vector",
      "graph",
      "rank",
      "index",
      "retrieval",
      "query",
    ],
  ],
  [
    "meeting",
    ["meeting", "standup", "agenda", "retro", "calendar", "schedule", "sync"],
  ],
  [
    "coffee",
    ["coffee", "espresso", "kitchen", "descale", "lunch", "snack", "office"],
  ],
  [
    "procedure",
    [
      "procedure",
      "checklist",
      "playbook",
      "runbook",
      "workflow",
      "always",
      "before",
    ],
  ],
];

function deterministicEmbed(text: string): number[] {
  const dim = 256;
  const vec = new Array<number>(dim).fill(0);
  const tokens = text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

  for (let groupIdx = 0; groupIdx < CONCEPT_GROUPS.length; groupIdx += 1) {
    const [, words] = CONCEPT_GROUPS[groupIdx]!;
    for (const token of tokens) {
      if (
        words.some((w) => token === w || (w.length >= 4 && token.startsWith(w)))
      ) {
        vec[groupIdx * 2] = (vec[groupIdx * 2] ?? 0) + 1.4;
        vec[groupIdx * 2 + 1] = (vec[groupIdx * 2 + 1] ?? 0) + 0.7;
      }
    }
  }

  // Whole-token + character-trigram hashing into dims 20..255
  for (const token of tokens) {
    if (token.length < 3) {
      continue;
    }
    const tokenHash = fnv1a(`w:${token}`);
    const tokenIdx = 20 + (tokenHash % (dim - 20));
    vec[tokenIdx] = (vec[tokenIdx] ?? 0) + ((tokenHash & 1) === 0 ? 1.1 : -1.1);

    for (let i = 0; i <= token.length - 3; i += 1) {
      const trigram = token.slice(i, i + 3);
      const h = fnv1a(trigram);
      const idx = 20 + (h % (dim - 20));
      const sign = (h & 1) === 0 ? 1 : -1;
      vec[idx] = (vec[idx] ?? 0) + sign * 0.22;
    }
  }

  let norm = 0;
  for (const v of vec) {
    norm += v * v;
  }
  norm = Math.sqrt(norm);
  if (norm === 0) {
    return vec;
  }
  return vec.map((v) => v / norm);
}

function cosineSimilarity(a: number[], b: number[]): number {
  let dot = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += (a[i] ?? 0) * (b[i] ?? 0);
  }
  return Math.max(0, Math.min(1, dot));
}

function fnv1a(input: string): number {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

class DeterministicVectorStore {
  private readonly vectors = new Map<string, number[]>();

  upsert(id: string, content: string) {
    this.vectors.set(id, deterministicEmbed(content));
  }

  queryAll(query: string, topK = 15): Array<{ id: string; score: number }> {
    const qVec = deterministicEmbed(query);
    const scored: Array<{ id: string; score: number }> = [];
    for (const [id, vec] of this.vectors) {
      scored.push({ id, score: cosineSimilarity(qVec, vec) });
    }
    scored.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
    return scored.slice(0, topK);
  }

  toSearchArgs(query: string, topK = 15) {
    const matches = this.queryAll(query, topK);
    const semanticIds = matches.map((m) => m.id);
    const semanticScores: Record<string, number> = {};
    for (const match of matches) {
      semanticScores[match.id] = match.score;
    }
    return { semanticIds, semanticScores };
  }
}

type SliceMetrics = {
  slice: string;
  hybridMrr: number;
  naiveMrr: number;
  hybridHitAt3: number;
  naiveHitAt3: number;
  hybridRecallAt5: number;
  naiveRecallAt5: number;
  primaryMetricLabel: string;
  hybridPrimary: number;
  naivePrimary: number;
};

function evaluateRankList(ids: string[], expectedId: string) {
  const idx = ids.indexOf(expectedId);
  return {
    rr: idx >= 0 ? 1 / (idx + 1) : 0,
    hit3: idx >= 0 && idx < 3 ? 1 : 0,
    recall5: idx >= 0 && idx < 5 ? 1 : 0,
  };
}

function avg(values: number[]): number {
  if (values.length === 0) return 0;
  return Number(
    (values.reduce((sum, v) => sum + v, 0) / values.length).toFixed(4),
  );
}

describe("Frontier Memory Phase 1 — unit & migration invariants", () => {
  test("additive DO SQLite migrations are idempotent and work via PRAGMA table_info", async () => {
    const { graph, sql } = await createLocalMemoryGraph();
    // Run a second migration pass on an already-migrated DB
    (graph as unknown as { migrate(): void }).migrate();

    const memoryCols = sql
      .exec<{ name: string }>("pragma table_info(memories)")
      .toArray()
      .map((c) => c.name);
    expect(memoryCols).toEqual(
      expect.arrayContaining([
        "valid_from",
        "valid_until",
        "superseded_at",
        "access_count",
        "last_accessed_at",
        "utility_q",
      ]),
    );

    const edgeCols = sql
      .exec<{ name: string }>("pragma table_info(edges)")
      .toArray()
      .map((c) => c.name);
    expect(edgeCols).toEqual(
      expect.arrayContaining(["valid_from", "valid_until"]),
    );
  });

  test("falls back gracefully to lexical token scoring when FTS5 is unavailable", async () => {
    const { graph } = await createLocalMemoryGraph({ disableFts5: true });
    const created = await graph.createMemory({
      content: "Durable Object SQLite fallback handles queries without FTS5.",
      tags: ["sqlite", "fallback"],
      type: "fact",
    });

    const results = await graph.search({
      q: "SQLite fallback without FTS5",
      limit: 5,
    });
    expect(results[0]?.id).toBe(created.id);
    expect(results[0]?.reason).toBe("keyword");
  });

  test("reinforceMemory updates utilityQ via EMA and shifts ranking", async () => {
    const { graph } = await createLocalMemoryGraph();
    const memA = await graph.createMemory({
      content: "Cloudflare Worker deployment checklist for staging API.",
      tags: ["deploy"],
      type: "procedure",
      importance: 0.5,
    });
    const memB = await graph.createMemory({
      content: "Cloudflare Worker deployment checklist for staging API.",
      tags: ["deploy"],
      type: "procedure",
      importance: 0.5,
    });

    const boosted = await graph.reinforceMemory(memB.id, {
      helpful: true,
      weight: 0.5,
    });
    const penalized = await graph.reinforceMemory(memA.id, {
      helpful: false,
      weight: 0.5,
    });

    expect(boosted?.utilityQ).toBeCloseTo(0.75, 3);
    expect(boosted?.accessCount).toBe(1);
    expect(penalized?.utilityQ).toBeCloseTo(0.25, 3);

    const results = await graph.search({
      q: "Cloudflare Worker deployment checklist staging API",
      limit: 5,
    });
    expect(results[0]?.id).toBe(memB.id);
  });

  test("search is read-only, so results never reinforce themselves", async () => {
    const { graph, sql } = await createLocalMemoryGraph();
    for (const city of ["Dublin", "Frankfurt"]) {
      await graph.createMemory({
        content: `Falcon gateway region is ${city}.`,
        type: "fact",
      });
    }
    const old = "2026-01-01T00:00:00.000Z";
    sql.exec(`update memories set created_at = ?, updated_at = ?`, old, old);
    const now = "2026-07-01T00:00:00.000Z";
    const rows = () => sql.exec(`select * from memories order by id`).toArray();
    const rowsBefore = rows();
    const before = await graph.search({ q: "Falcon gateway region", now });
    expect(before).toHaveLength(2);

    for (let i = 0; i < 5; i += 1) {
      await graph.search({ q: "Falcon gateway region", limit: 1, now });
    }

    expect(rows()).toEqual(rowsBefore);
    expect(await graph.search({ q: "Falcon gateway region", now })).toEqual(
      before,
    );
  });

  test("only positive feedback counts as an access, and it leaves updatedAt alone", async () => {
    const { graph, sql } = await createLocalMemoryGraph();
    const { id } = await graph.createMemory({ content: "Feedback target." });
    const old = "2026-01-01T00:00:00.000Z";
    sql.exec(`update memories set updated_at = ?`, old);

    const negative = await graph.reinforceMemory(id, { helpful: false });
    expect(negative).toMatchObject({ accessCount: 0, updatedAt: old });
    expect(negative?.lastAccessedAt).toBeUndefined();

    const positive = await graph.reinforceMemory(id, { helpful: true });
    expect(positive).toMatchObject({ accessCount: 1, updatedAt: old });
    expect(positive?.lastAccessedAt).toBeTruthy();
  });

  test("the current version ranks above an old version that matches better", async () => {
    const { graph } = await createLocalMemoryGraph();
    const v1 = await graph.createMemory({
      content: "Samir works at Acme Search as a staff engineer.",
      importance: 1,
    });
    const v2 = await graph.updateMemory(v1.id, {
      content: "Samir moved teams.",
      relationship: "updates",
    });
    const v3 = await graph.updateMemory(v2!.id, {
      content: "Samir is a principal engineer at Cloudflare.",
      relationship: "updates",
      importance: 0,
      confidence: 0,
    });
    const q = "Samir Acme Search engineer";

    const historical = await graph.search({ q, includeHistorical: true });
    expect(historical.map((item) => item.id).slice(0, 2)).toEqual([
      v3!.id,
      v1.id,
    ]);
    expect((await graph.search({ q })).map((item) => item.id)).toEqual([
      v3!.id,
    ]);
  });

  test("a current version reached only through the graph does not outrank the direct match", async () => {
    const { graph } = await createLocalMemoryGraph();
    const v1 = await graph.createMemory({ content: "Kestrel uses Postgres." });
    const v2 = await graph.updateMemory(v1.id, {
      content: "Migrated onto SQLite.",
      relationship: "updates",
      importance: 1,
      confidence: 1,
    });
    const results = await graph.search({
      q: "Kestrel Postgres",
      includeHistorical: true,
    });
    expect(results).toMatchObject([
      { id: v1.id, reason: "keyword" },
      { id: v2!.id, reason: "graph" },
    ]);
  });

  test.each(["replaces", "updates"])(
    "an unrelated memory with a %s edge does not take an old version's relevance",
    async (relationship) => {
      const { graph } = await createLocalMemoryGraph();
      const v1 = await graph.createMemory({
        content: "Billing Ledger runs in Dublin on Postgres.",
      });
      const unrelated = await graph.createMemory({
        content:
          "Invoice Portal replaces Billing Ledger screens in the mobile app menu.",
        importance: 1,
        confidence: 1,
      });
      // Signal extraction and the public edge API can both write such an edge.
      await graph.addEdge({
        sourceId: unrelated.id,
        targetId: v1.id,
        relationship,
        metadata: { origin: "signal" },
      });
      const v2 = await graph.updateMemory(v1.id, {
        content: "Billing Ledger runs in Frankfurt on Postgres.",
        relationship: "updates",
        importance: 0,
        confidence: 0,
      });
      const results = await graph.search({
        q: "Billing Dublin Postgres",
        includeHistorical: true,
      });
      expect(results.map((item) => item.id)).toEqual([
        v2!.id,
        v1.id,
        unrelated.id,
      ]);
    },
  );

  test.each([
    ["replaces", "dream_merge"],
    ["updates", "dream_supersede"],
  ])(
    "a memory that dreaming kept over an old one (%s, %s) ranks above it",
    async (relationship, origin) => {
      const { graph, sql } = await createLocalMemoryGraph();
      const old = await graph.createMemory({
        content: "Falcon gateway region is Dublin.",
        importance: 1,
      });
      const kept = await graph.createMemory({
        content: "Falcon runs in the Dublin data centre.",
        importance: 0,
        confidence: 0,
      });
      sql.exec(
        `update memories set status = 'superseded', is_latest = 0 where id = ?`,
        old.id,
      );
      await graph.addEdge({
        sourceId: kept.id,
        targetId: old.id,
        relationship,
        metadata: { origin },
      });
      const results = await graph.search({
        q: "Falcon gateway region Dublin",
        includeHistorical: true,
      });
      expect(results.map((item) => item.id)).toEqual([kept.id, old.id]);
    },
  );

  test("the version walk is one capped query, skipped when it cannot matter", async () => {
    const { graph, sql } = await createLocalMemoryGraph();
    let latest = await graph.createMemory({ content: "Orion region is Oslo." });
    for (let version = 0; version < MAX_VERSION_LINKS + 20; version += 1) {
      const next = await graph.updateMemory(latest.id, {
        content: `Orion region is site ${version}.`,
        relationship: "updates",
      });
      latest = next!;
    }
    const walks: number[] = [];
    const exec = sql.exec;
    sql.exec = <T>(query: string, ...bindings: unknown[]) => {
      const cursor = exec<T>(query, ...bindings);
      if (query.includes("with recursive versions")) {
        walks.push(cursor.toArray().length);
      }
      return cursor;
    };

    // Naming the latest site keeps it inside the 120-row full-text cutoff.
    const q = `Orion region site ${MAX_VERSION_LINKS + 19}`;
    await graph.search({ q, includeHistorical: true });
    // One seed row for the current version, then one row per older version.
    expect(walks).toEqual([MAX_VERSION_LINKS + 1]);

    walks.length = 0;
    // Only the first version matches these words.
    await graph.search({ q: "Oslo", includeHistorical: true });
    await graph.search({ q });
    expect(walks).toEqual([]);
  });

  test("graph-only results keep their order when a tag filter removes every direct match", async () => {
    const { graph } = await createLocalMemoryGraph();
    const seed = await graph.createMemory({
      content: "Kestrel billing daemon.",
    });
    const near = await graph.createMemory({
      content: "Helios ledger service.",
      tags: ["ops"],
    });
    const far = await graph.createMemory({
      content: "Swiss franc invoices.",
      tags: ["ops"],
    });
    for (const [sourceId, targetId] of [
      [seed.id, near.id],
      [near.id, far.id],
    ] as const) {
      await graph.addEdge({
        sourceId,
        targetId,
        relationship: "depends_on",
        weight: 0.9,
        metadata: {},
      });
    }
    const results = await graph.search({ q: "Kestrel billing", tags: ["ops"] });
    expect(results.map((item) => item.id)).toEqual([near.id, far.id]);
    expect(results[1]?.score).toBeGreaterThan(0);
    expect(results[0]?.score).toBeGreaterThan(results[1]!.score);
    expect(await graph.search({ q: "?!" })).toEqual([]);
  });

  test("listProcedures returns active procedure memories formatted for openmemory://procedures", async () => {
    const { graph } = await createLocalMemoryGraph();
    const proc1 = await graph.createMemory({
      content:
        "Capture a D1 Time Travel bookmark before applying remote SQL migrations.",
      tags: ["d1", "migrations"],
      type: "procedure",
      importance: 0.9,
    });
    const proc2 = await graph.createMemory({
      content: "Run bun run verify before opening a release pull request.",
      tags: ["ci", "release"],
      type: "procedure",
      importance: 0.8,
    });
    await graph.createMemory({
      content: "Debugged migration 0006 on Tuesday afternoon.",
      tags: ["d1"],
      type: "episode",
      importance: 0.95,
    });
    await graph.forgetMemory(proc2.id, { reason: "obsolete" });

    const procedures = await graph.listProcedures(20);
    expect(procedures.map((p) => p.id)).toEqual([proc1.id]);

    const markdown = formatProceduresMarkdown(procedures);
    expect(markdown).toContain("# Active Procedures");
    expect(markdown).toContain("D1 Time Travel bookmark");
    expect(markdown).not.toContain("Debugged migration 0006");
    expect(markdown).not.toContain("obsolete");
  });

  test("bounded 2-hop PPR propagates monotonically from seed -> 1-hop -> 2-hop", () => {
    const ranks = runBoundedPpr(
      new Map([["A", 1]]),
      [
        { sourceId: "A", targetId: "B", relationship: "uses", weight: 0.9 },
        {
          sourceId: "B",
          targetId: "C",
          relationship: "depends_on",
          weight: 0.9,
        },
      ],
      { damping: 0.85, iterations: 2 },
    );

    expect(ranks.get("A") ?? 0).toBeGreaterThan(ranks.get("B") ?? 0);
    expect(ranks.get("B") ?? 0).toBeGreaterThan(ranks.get("C") ?? 0);
    expect(ranks.get("C") ?? 0).toBeGreaterThan(0.15);
  });

  test("memories_fts is keyed by memories.rowid and heals drift cleanly on migrate", async () => {
    const { graph, sql } = await createLocalMemoryGraph();
    const first = await graph.createMemory({
      content: "Rowid keyed full text entry alpha",
      tags: ["fts"],
      type: "fact",
    });
    const second = await graph.createMemory({
      content: "Rowid keyed full text entry beta",
      tags: ["fts"],
      type: "fact",
    });

    const joined = sql
      .exec<{ mem_rowid: number; fts_rowid: number; id: string }>(
        `select m.rowid as mem_rowid, f.rowid as fts_rowid, m.id as id
         from memories m
         join memories_fts f on f.rowid = m.rowid and f.memory_id = m.id
         order by m.rowid asc`,
      )
      .toArray();
    expect(joined.map((r) => r.id)).toEqual([first.id, second.id]);
    for (const row of joined) {
      expect(row.fts_rowid).toBe(row.mem_rowid);
    }

    // Simulate partial FTS5 drift (1 row missing while ftsCount > 0)
    sql.exec(`delete from memories_fts where memory_id = ?`, second.id);
    const driftedCount = sql
      .exec<{ count: number }>(`select count(*) as count from memories_fts`)
      .toArray()[0]?.count;
    expect(driftedCount).toBe(1);

    // Re-running migrate detects ftsCount !== memCount and rebuilds cleanly
    (graph as unknown as { migrate(): void }).migrate();
    const healedCount = sql
      .exec<{ count: number }>(`select count(*) as count from memories_fts`)
      .toArray()[0]?.count;
    expect(healedCount).toBe(2);

    const hits = await graph.search({ q: "entry beta", limit: 5 });
    expect(hits[0]?.id).toBe(second.id);
  });

  test("asOf context with includeProfile: true excludes future profile and preference facts", async () => {
    const { graph } = await createLocalMemoryGraph();
    const t1 = "2026-01-10T00:00:00.000Z";
    const tMid = "2026-03-10T00:00:00.000Z";
    const t2 = "2026-06-10T00:00:00.000Z";

    const oldPref = await graph.createMemory({
      content: "Jordan prefers Vim keybindings in every editor.",
      tags: ["editor"],
      type: "preference",
      importance: 0.9,
      validFrom: t1,
    });
    const newPref = await graph.updateMemory(oldPref.id, {
      content: "Jordan prefers Helix modal editing in every editor.",
      relationship: "updates",
      tags: ["editor"],
      importance: 0.95,
      validFrom: t2,
    });
    expect(newPref?.supersedesId).toBe(oldPref.id);

    await graph.createMemory({
      content: "Jordan became Principal Architect in Q3.",
      tags: ["role"],
      type: "profile",
      importance: 0.95,
      validFrom: t2,
    });

    const historicalCtx = await graph.getContext({
      q: "editor keybindings",
      limit: 5,
      includeProfile: true,
      asOf: tMid,
    });
    expect(historicalCtx.profile?.summary).toContain("Vim keybindings");
    expect(historicalCtx.profile?.summary).not.toContain("Helix modal");
    expect(historicalCtx.profile?.summary).not.toContain("Principal Architect");
    expect(historicalCtx.context).toContain("Vim keybindings");
    expect(historicalCtx.context).not.toContain("Helix modal");
    expect(historicalCtx.context).not.toContain("Principal Architect");
  });

  test("reinforceMemoryWithQuota checks existence before burning quota and respects retired tenants", async () => {
    const { graph } = await createLocalMemoryGraph();
    const mem = await graph.createMemory({
      content: "Verify quota accounting on reinforcement feedback.",
      tags: ["quota"],
      type: "fact",
      importance: 0.5,
    });

    // Missing memory returns undefined and burns 0 daily writes
    const missing = await graph.reinforceMemoryWithQuota(
      "mem_does_not_exist",
      { helpful: true },
      { maxMemories: 10, dailyWrites: 1 },
    );
    expect(missing).toEqual({ ok: true, memory: undefined });
    expect((await graph.getUsageSnapshot()).dailyWrites).toBe(0);

    // First real reinforcement succeeds and consumes 1 write
    const first = await graph.reinforceMemoryWithQuota(
      mem.id,
      { helpful: true, weight: 0.5 },
      { maxMemories: 10, dailyWrites: 1 },
    );
    expect(first.ok).toBe(true);
    expect((await graph.getUsageSnapshot()).dailyWrites).toBe(1);

    // Second reinforcement hits daily_write_limit_exceeded
    const second = await graph.reinforceMemoryWithQuota(
      mem.id,
      { helpful: true, weight: 0.5 },
      { maxMemories: 10, dailyWrites: 1 },
    );
    expect(second.ok).toBe(false);
    if (!second.ok) {
      expect(second.quota.reason).toBe("daily_write_limit_exceeded");
    }

    // Retired tenant rejects reinforceMemory
    await graph.purgeTenantData(true);
    await expect(
      graph.reinforceMemory(mem.id, { helpful: true }),
    ).rejects.toThrow("tenant_deleted");
  });

  test("temporal comparisons use epoch ms, normalize Z vs .000Z, and fail safe on invalid timestamps", async () => {
    expect(parseIsoMs("not-a-date")).toBeUndefined();
    expect(normalizeIsoTimestamp("2026-03-10T00:00:00Z")).toBe(
      "2026-03-10T00:00:00.000Z",
    );

    const baseMemory: MemoryRecord = {
      id: "mem_temporal",
      content: "Temporal test record",
      source: "api",
      tags: [],
      metadata: {},
      type: "fact",
      status: "active",
      isLatest: true,
      confidence: 0.8,
      importance: 0.8,
      validFrom: "2026-01-10T00:00:00Z",
      validUntil: "2026-03-10T00:00:00Z",
      entityIds: [],
      createdAt: "2026-01-10T00:00:00.000Z",
      updatedAt: "2026-01-10T00:00:00.000Z",
    };

    // Equal timestamps formatted differently (Z vs .000Z) must compare equal (excluded at validUntil <= asOf)
    expect(
      isVisibleAtTime(baseMemory, {
        includeHistorical: false,
        includeForgotten: false,
        now: "2026-03-10T00:00:00.000Z",
        asOf: "2026-03-10T00:00:00.000Z",
      }),
    ).toBe(false);
    // 1ms before validUntil is visible
    expect(
      isVisibleAtTime(baseMemory, {
        includeHistorical: false,
        includeForgotten: false,
        now: "2026-03-09T23:59:59.999Z",
        asOf: "2026-03-09T23:59:59.999Z",
      }),
    ).toBe(true);
    // Invalid asOf fails safe
    expect(
      isVisibleAtTime(baseMemory, {
        includeHistorical: false,
        includeForgotten: false,
        now: "2026-02-01T00:00:00.000Z",
        asOf: "invalid-iso",
      }),
    ).toBe(false);
    expect(
      isEdgeVisibleAtTime(
        {
          sourceId: "a",
          targetId: "b",
          relationship: "supports",
          weight: 0.8,
          validFrom: "2026-01-10T00:00:00Z",
        },
        "invalid-iso",
      ),
    ).toBe(false);

    // listProcedures excludes a procedure whose validUntil (given without .000) is in the past
    const { graph } = await createLocalMemoryGraph();
    await graph.createMemory({
      content: "Expired temporary deployment checklist",
      tags: ["ops"],
      type: "procedure",
      validUntil: "2020-01-01T00:00:00Z",
    });
    const activeProc = await graph.createMemory({
      content: "Active durable deployment checklist",
      tags: ["ops"],
      type: "procedure",
      validUntil: "2099-01-01T00:00:00Z",
    });
    expect(activeProc.validUntil).toBe("2099-01-01T00:00:00.000Z");
    const procedures = await graph.listProcedures(10);
    expect(procedures.map((p) => p.id)).toEqual([activeProc.id]);
  });

  test("live PPR ignores high-weight updates edges so active neighbors are not starved", async () => {
    const { graph } = await createLocalMemoryGraph();
    let seed = await graph.createMemory({
      content: "Sentinel anchor node v0 for Aurora routing.",
      tags: ["aurora"],
      type: "fact",
      importance: 0.8,
    });
    // Create 15 superseding updates (each adds a weight=1.0 'updates' edge)
    for (let i = 1; i <= 15; i += 1) {
      const next = await graph.updateMemory(seed.id, {
        content: `Sentinel anchor node v${i} for Aurora routing.`,
        relationship: "updates",
        tags: ["aurora"],
      });
      if (!next) throw new Error("Expected update");
      // Also attach historical updates edges pointing directly to the latest seed
      await graph.addEdge({
        sourceId: next.id,
        targetId: seed.id,
        relationship: "updates",
        weight: 1,
        metadata: {},
      });
      seed = next;
    }

    const activeNeighbor = await graph.createMemory({
      content: "Boreal gateway terminates mTLS certificates on port 8443.",
      tags: ["network"],
      type: "decision",
      importance: 0.85,
    });
    await graph.addEdge({
      sourceId: seed.id,
      targetId: activeNeighbor.id,
      relationship: "depends_on",
      weight: 0.65,
      metadata: {},
    });

    const results = await graph.search({
      q: "Sentinel anchor node v15 Aurora routing",
      limit: 5,
    });
    expect(results.map((r) => r.id)).toContain(activeNeighbor.id);
  });

  test("tokenize preserves Unicode letters/numbers, folds diacritics, and caps token length at 64", async () => {
    const longToken = "a".repeat(120);
    const tokens = tokenize(`Café München Москва 東京 ${longToken}`);
    expect(tokens).toContain("cafe");
    expect(tokens).toContain("munchen");
    expect(tokens).toContain("москва");
    expect(tokens).toContain("東京");
    expect(tokens.find((t) => t.startsWith("aaaa"))?.length).toBe(64);

    // Verify FTS5 lexical search finds Unicode / diacritic memories
    const { graph } = await createLocalMemoryGraph();
    const unicodeMem = await graph.createMemory({
      content: "Café meeting in München about 東京 deployment",
      tags: ["travel"],
      type: "fact",
    });
    const hits = await graph.search({ q: "cafe munchen 東京", limit: 5 });
    expect(hits[0]?.id).toBe(unicodeMem.id);
  });

  test("applyParsedMemoryUpdate runs atomically inside transactionSync and rolls back on failure", async () => {
    const { graph, sql } = await createLocalMemoryGraph();
    const original = await graph.createMemory({
      content: "Original atomic memory state.",
      tags: ["atomic"],
      type: "fact",
    });

    // Force an error when inserting into edges to prove transactionSync rolls back both insert and supersession update
    sql.exec(`
      create trigger fail_updates_edge
      before insert on edges
      when new.relationship = 'updates'
      begin
        select raise(abort, 'forced_edge_failure');
      end;
    `);

    await expect(
      graph.updateMemory(original.id, {
        content: "Replacement that should roll back.",
        relationship: "updates",
      }),
    ).rejects.toThrow("forced_edge_failure");

    const allMemories = sql
      .exec<{ id: string; status: string; is_latest: number }>(
        `select id, status, is_latest from memories`,
      )
      .toArray();
    expect(allMemories).toEqual([
      { id: original.id, status: "active", is_latest: 1 },
    ]);
  });
});

describe("Frontier Memory Phase 1 — 5-Slice Deterministic Benchmark vs Naïve Vector-Only RAG", () => {
  test("OpenMemory Hybrid outperforms Naïve Vector-Only RAG across the 5 benchmark slices", async () => {
    const report: SliceMetrics[] = [];

    // -----------------------------------------------------------------------
    // SLICE 1: Single-Hop Factual & Lexical Precision
    // -----------------------------------------------------------------------
    {
      const { graph } = await createLocalMemoryGraph();
      const vectors = new DeterministicVectorStore();

      const cases: Array<{
        query: string;
        content: string;
        tags: string[];
        distractors: string[];
      }> = [
        {
          query: "ERR_D1_MIG_0006 recovery code",
          content:
            "Error code ERR_D1_MIG_0006 requires restoring the D1 Time Travel checkpoint.",
          tags: ["d1", "errors"],
          distractors: [
            "Error code ERR_D1_MIG_0001 triggers automatic schema validation in staging.",
            "Database migration errors are logged to the operational alert channel.",
          ],
        },
        {
          query: "X-Tenant-Fence-42 header purpose",
          content:
            "Header X-Tenant-Fence-42 guards ingestion generation fencing across Durable Objects.",
          tags: ["security", "headers"],
          distractors: [
            "Header X-RateLimit-Remaining indicates remaining per-minute quota.",
            "Security headers include strict transport security and nosniff.",
          ],
        },
        {
          query: "BGE_VEC_768 embedding dimension",
          content:
            "Index profile BGE_VEC_768 pins Vectorize cosine embeddings at 768 dimensions.",
          tags: ["vectorize", "embeddings"],
          distractors: [
            "Vectorize indexes support metadata filters on tenantId and status.",
            "Search retrieval combines embeddings with local keyword scoring.",
          ],
        },
        {
          query: "Maya TypeScript review preference",
          content:
            "Maya prefers concise TypeScript code reviews focused on correctness.",
          tags: ["people", "reviews"],
          distractors: [
            "Maya enjoys long-form essays in the quarterly book club review.",
            "Code review style guides recommend running format checks before push.",
          ],
        },
      ];

      const targets: Array<{ query: string; targetId: string }> = [];
      for (const item of cases) {
        const target = await graph.createMemory({
          content: item.content,
          tags: item.tags,
          type: "fact",
          importance: 0.8,
        });
        vectors.upsert(target.id, target.content);
        targets.push({ query: item.query, targetId: target.id });

        for (const distractorText of item.distractors) {
          const distractor = await graph.createMemory({
            content: distractorText,
            tags: ["distractor"],
            type: "fact",
            importance: 0.5,
          });
          vectors.upsert(distractor.id, distractor.content);
        }
      }

      const hybridEval = [];
      const naiveEval = [];
      for (const tc of targets) {
        const naiveIds = vectors.queryAll(tc.query, 5).map((m) => m.id);
        const hybridRes = await graph.search({
          q: tc.query,
          limit: 5,
          ...vectors.toSearchArgs(tc.query, 10),
        });
        hybridEval.push(
          evaluateRankList(
            hybridRes.map((r) => r.id),
            tc.targetId,
          ),
        );
        naiveEval.push(evaluateRankList(naiveIds, tc.targetId));
      }

      report.push({
        slice: "1. Single-Hop Factual & Lexical",
        hybridMrr: avg(hybridEval.map((e) => e.rr)),
        naiveMrr: avg(naiveEval.map((e) => e.rr)),
        hybridHitAt3: avg(hybridEval.map((e) => e.hit3)),
        naiveHitAt3: avg(naiveEval.map((e) => e.hit3)),
        hybridRecallAt5: avg(hybridEval.map((e) => e.recall5)),
        naiveRecallAt5: avg(naiveEval.map((e) => e.recall5)),
        primaryMetricLabel: "MRR",
        hybridPrimary: avg(hybridEval.map((e) => e.rr)),
        naivePrimary: avg(naiveEval.map((e) => e.rr)),
      });
    }

    // -----------------------------------------------------------------------
    // SLICE 2: Multi-Hop 2-Hop Associative Recall (HippoRAG PPR)
    // -----------------------------------------------------------------------
    {
      const { graph } = await createLocalMemoryGraph();
      const vectors = new DeterministicVectorStore();

      const chains = [
        {
          query: "Kestrel engineer Elena Vance",
          seed: "Kestrel is maintained by engineer Elena Vance.",
          bridge: "Elena Vance leads the Helios Ledger service.",
          target:
            "Helios Ledger settles invoices in Swiss Francs via ISO-20022.",
        },
        {
          query: "Orion Borealis collector metrics",
          seed: "Orion emits metrics into the Borealis collector.",
          bridge: "Borealis collector archives shards onto Glacier Vault Nine.",
          target:
            "Glacier Vault Nine enforces 7-year WORM compliance retention.",
        },
        {
          query: "Zephyr Solstice release train",
          seed: "Zephyr client ships weekly through the Solstice release train.",
          bridge: "Solstice release train gates on Cobalt smoke harness.",
          target:
            "Cobalt smoke harness validates biometric passkey enrollment.",
        },
        {
          query: "Vega Polaris GPU batch prompts",
          seed: "Vega routes batch prompts to the Polaris GPU pool.",
          bridge: "Polaris GPU pool draws power from Substation Delta.",
          target:
            "Substation Delta runs automated load-shedding every Sunday at 02:00 UTC.",
        },
      ];

      // Add topical distractors so vector-only retrieval is crowded
      for (const noise of [
        "General billing overview covers invoices and monthly customer statements.",
        "Telemetry pipelines send standard metrics and trace logs to dashboards.",
        "Mobile rollout planning uses feature flags and staged percentages.",
        "Inference clusters monitor latency percentiles and batch throughput.",
        "Engineering teams review operational runbooks every quarter.",
        "Service owners coordinate maintenance windows with customer support.",
      ]) {
        const d = await graph.createMemory({
          content: noise,
          tags: ["distractor"],
          type: "fact",
          importance: 0.5,
        });
        vectors.upsert(d.id, d.content);
      }

      const evalCases: Array<{ query: string; targetId: string }> = [];
      for (const chain of chains) {
        const seed = await graph.createMemory({
          content: chain.seed,
          tags: ["chain"],
          type: "fact",
          importance: 0.75,
        });
        const bridge = await graph.createMemory({
          content: chain.bridge,
          tags: ["chain"],
          type: "fact",
          importance: 0.75,
        });
        const target = await graph.createMemory({
          content: chain.target,
          tags: ["chain"],
          type: "decision",
          importance: 0.85,
        });
        vectors.upsert(seed.id, seed.content);
        vectors.upsert(bridge.id, bridge.content);
        vectors.upsert(target.id, target.content);

        await graph.addEdge({
          sourceId: seed.id,
          targetId: bridge.id,
          relationship: "depends_on",
          weight: 0.92,
          metadata: {},
        });
        await graph.addEdge({
          sourceId: bridge.id,
          targetId: target.id,
          relationship: "supports",
          weight: 0.92,
          metadata: {},
        });

        evalCases.push({ query: chain.query, targetId: target.id });
      }

      const hybridEval = [];
      const naiveEval = [];
      for (const tc of evalCases) {
        const naiveIds = vectors.queryAll(tc.query, 5).map((m) => m.id);
        const hybridRes = await graph.search({
          q: tc.query,
          limit: 5,
          ...vectors.toSearchArgs(tc.query, 8),
        });
        hybridEval.push(
          evaluateRankList(
            hybridRes.map((r) => r.id),
            tc.targetId,
          ),
        );
        naiveEval.push(evaluateRankList(naiveIds, tc.targetId));
      }

      report.push({
        slice: "2. Multi-Hop 2-Hop PPR Recall",
        hybridMrr: avg(hybridEval.map((e) => e.rr)),
        naiveMrr: avg(naiveEval.map((e) => e.rr)),
        hybridHitAt3: avg(hybridEval.map((e) => e.hit3)),
        naiveHitAt3: avg(naiveEval.map((e) => e.hit3)),
        hybridRecallAt5: avg(hybridEval.map((e) => e.recall5)),
        naiveRecallAt5: avg(naiveEval.map((e) => e.recall5)),
        primaryMetricLabel: "Hit@3",
        hybridPrimary: avg(hybridEval.map((e) => e.hit3)),
        naivePrimary: avg(naiveEval.map((e) => e.hit3)),
      });
    }

    // -----------------------------------------------------------------------
    // SLICE 3: Temporal Supersession & `asOf` Point-in-Time Queries
    // -----------------------------------------------------------------------
    {
      const { graph } = await createLocalMemoryGraph();
      const vectors = new DeterministicVectorStore();

      const t1 = "2026-01-15T00:00:00.000Z";
      const tMid = "2026-03-15T00:00:00.000Z";
      const t2 = "2026-06-15T00:00:00.000Z";
      const tLive = "2026-09-01T00:00:00.000Z";

      const temporalPairs = [
        {
          query: "where does Alex work",
          oldContent: "Alex works at Google on search infrastructure.",
          newContent: "Alex works at Stripe on payments infrastructure.",
        },
        {
          query: "Atlas launch day schedule",
          oldContent: "Atlas launch day is scheduled for Monday morning.",
          newContent: "Atlas launch day moved to Thursday afternoon.",
        },
        {
          query: "primary database engine choice",
          oldContent: "Primary database engine is hosted Postgres in us-east.",
          newContent:
            "Primary database engine migrated to Cloudflare D1 SQLite.",
        },
      ];

      const temporalChecks: Array<{
        query: string;
        asOf?: string;
        expectedId: string;
        forbiddenId: string;
      }> = [];

      for (const pair of temporalPairs) {
        const v1 = await graph.createMemory({
          content: pair.oldContent,
          tags: ["temporal"],
          type: "fact",
          importance: 0.85,
          validFrom: t1,
        });
        vectors.upsert(v1.id, v1.content);

        const v2 = await graph.updateMemory(v1.id, {
          content: pair.newContent,
          relationship: "updates",
          tags: ["temporal"],
          importance: 0.85,
          validFrom: t2,
        });
        if (!v2) {
          throw new Error("Expected superseding update to succeed");
        }
        vectors.upsert(v2.id, v2.content);

        // Verify bi-temporal columns were stamped on superseded v1
        const storedV1 = await graph.getMemory(v1.id);
        expect(storedV1?.status).toBe("superseded");
        expect(storedV1?.validUntil).toBe(t2);
        expect(storedV1?.supersededAt).toBeTruthy();

        // Check 1: Live recall must surface v2 and NEVER v1
        temporalChecks.push({
          query: pair.query,
          expectedId: v2.id,
          forbiddenId: v1.id,
        });
        // Check 2: Historical asOf=tMid recall must surface v1 and NEVER v2
        temporalChecks.push({
          query: pair.query,
          asOf: tMid,
          expectedId: v1.id,
          forbiddenId: v2.id,
        });
      }

      const hybridTemporalAcc: number[] = [];
      const naiveTemporalAcc: number[] = [];
      const hybridEval = [];
      const naiveEval = [];

      for (const check of temporalChecks) {
        const naiveIds = vectors.queryAll(check.query, 5).map((m) => m.id);
        // Temporal accuracy requires expectedId ranked #1 AND forbiddenId absent from top-5
        const naivePass =
          naiveIds[0] === check.expectedId &&
          !naiveIds.includes(check.forbiddenId)
            ? 1
            : 0;
        naiveTemporalAcc.push(naivePass);
        naiveEval.push(evaluateRankList(naiveIds, check.expectedId));

        const hybridRes = await graph.search({
          q: check.query,
          limit: 5,
          ...(check.asOf ? { asOf: check.asOf } : { now: tLive }),
          ...vectors.toSearchArgs(check.query, 10),
        });
        const hybridIds = hybridRes.map((r) => r.id);
        const hybridPass =
          hybridIds[0] === check.expectedId &&
          !hybridIds.includes(check.forbiddenId)
            ? 1
            : 0;
        hybridTemporalAcc.push(hybridPass);
        hybridEval.push(evaluateRankList(hybridIds, check.expectedId));
      }

      report.push({
        slice: "3. Bi-Temporal & asOf Time-Travel",
        hybridMrr: avg(hybridEval.map((e) => e.rr)),
        naiveMrr: avg(naiveEval.map((e) => e.rr)),
        hybridHitAt3: avg(hybridEval.map((e) => e.hit3)),
        naiveHitAt3: avg(naiveEval.map((e) => e.hit3)),
        hybridRecallAt5: avg(hybridEval.map((e) => e.recall5)),
        naiveRecallAt5: avg(naiveEval.map((e) => e.recall5)),
        primaryMetricLabel: "Temporal Acc",
        hybridPrimary: avg(hybridTemporalAcc),
        naivePrimary: avg(naiveTemporalAcc),
      });
    }

    // -----------------------------------------------------------------------
    // SLICE 4: Abstention & Distractor Resistance
    // -----------------------------------------------------------------------
    {
      const { graph } = await createLocalMemoryGraph();
      const vectors = new DeterministicVectorStore();

      const corpus = [
        "OpenMemory stores per-tenant graph state inside Durable Object SQLite.",
        "Maya prefers concise TypeScript code reviews.",
        "The coffee machine requires descaling every Friday schedule.",
        "Cloudflare Workers deploy globally across edge colos.",
        "OAuth tokens require memory:write scope for remember mutations.",
        "Standups run Monday mornings with written notes.",
      ];
      for (const content of corpus) {
        const mem = await graph.createMemory({
          content,
          tags: ["corpus"],
          type: "fact",
        });
        vectors.upsert(mem.id, mem.content);
      }

      const unanswerableQueries = [
        "Mars rover hydrazine propellant mixture ratio",
        "Baroque harpsichord tuning temperament in Leipzig",
        "Antarctic penguin rookery census coordinates",
        "Quantum entanglement submarine sonar calibration schedule",
        "Volcanic basalt mineral composition in Iceland",
        "Sourdough fermentation hydration ratio for rye boules",
      ];

      const hybridAbstain: number[] = [];
      const naiveAbstain: number[] = [];
      for (const q of unanswerableQueries) {
        const naiveResults = vectors.queryAll(q, 5);
        naiveAbstain.push(naiveResults.length === 0 ? 1 : 0);

        const hybridResults = await graph.search({
          q,
          limit: 5,
          ...vectors.toSearchArgs(q, 10),
        });
        hybridAbstain.push(hybridResults.length === 0 ? 1 : 0);
      }

      report.push({
        slice: "4. Abstention & Distractor Resistance",
        hybridMrr: avg(hybridAbstain),
        naiveMrr: avg(naiveAbstain),
        hybridHitAt3: avg(hybridAbstain),
        naiveHitAt3: avg(naiveAbstain),
        hybridRecallAt5: avg(hybridAbstain),
        naiveRecallAt5: avg(naiveAbstain),
        primaryMetricLabel: "Abstention Prec",
        hybridPrimary: avg(hybridAbstain),
        naivePrimary: avg(naiveAbstain),
      });
    }

    // -----------------------------------------------------------------------
    // SLICE 5: Procedural & Preference Consistency under Episodic Noise
    // -----------------------------------------------------------------------
    {
      const { graph, sql } = await createLocalMemoryGraph();
      const vectors = new DeterministicVectorStore();

      const oldTimestamp = "2026-06-01T00:00:00.000Z";
      const evalNow = "2026-08-15T00:00:00.000Z";

      const durableTargets: Array<{
        query: string;
        type: MemoryRecord["type"];
        content: string;
        tags: string[];
        episodes: string[];
      }> = [
        {
          query: "production database migration workflow",
          type: "procedure",
          content:
            "Procedure: verify migration ordering and capture a D1 Time Travel checkpoint before running production database migrations.",
          tags: ["d1", "migrations", "playbook"],
          episodes: [
            "Episode 1: production database migration workflow ran slow during Tuesday canary check.",
            "Episode 2: production database migration workflow printed verbose timing logs in staging.",
            "Episode 3: chatted about production database migration workflow after standup.",
            "Episode 4: retried production database migration workflow once after transient network blip.",
          ],
        },
        {
          query: "TypeScript pull request review preference",
          type: "preference",
          content:
            "Preference: keep TypeScript pull request reviews concise, actionable, and focused on behavioral regressions.",
          tags: ["reviews", "typescript"],
          episodes: [
            "Episode 1: TypeScript pull request review took twenty minutes during Friday triage.",
            "Episode 2: TypeScript pull request review mentioned formatting nitpicks on a test helper.",
            "Episode 3: TypeScript pull request review comments synced to Slack notifications.",
            "Episode 4: discussed TypeScript pull request review backlog in sprint planning.",
          ],
        },
        {
          query: "Cloudflare Worker release deployment checklist",
          type: "procedure",
          content:
            "Procedure: run bun run verify, local wrangler integration tests, and smoke health checks before Cloudflare Worker release deployment.",
          tags: ["release", "cloudflare"],
          episodes: [
            "Episode 1: Cloudflare Worker release deployment finished in 42 seconds on Wednesday.",
            "Episode 2: Cloudflare Worker release deployment dashboard badge refreshed after deploy.",
            "Episode 3: watched Cloudflare Worker release deployment logs while grabbing lunch.",
            "Episode 4: Cloudflare Worker release deployment triggered a Slack webhook alert.",
          ],
        },
      ];

      const evalCases: Array<{ query: string; targetId: string }> = [];
      for (const spec of durableTargets) {
        const target = await graph.createMemory({
          content: spec.content,
          tags: spec.tags,
          type: spec.type,
          importance: 0.88,
        });
        // Age all memories 75 days so FadeMem differential decay distinguishes
        // slow-decaying procedures/preferences from fast-decaying episodes, and
        // reinforce the durable procedure/preference via MemRL feedback.
        sql.exec(
          `update memories set created_at = ?, updated_at = ?, access_count = 6, last_accessed_at = ? where id = ?`,
          oldTimestamp,
          oldTimestamp,
          "2026-08-10T00:00:00.000Z",
          target.id,
        );
        await graph.reinforceMemory(target.id, { helpful: true, weight: 0.4 });
        await graph.reinforceMemory(target.id, { helpful: true, weight: 0.4 });
        vectors.upsert(target.id, target.content);

        for (const epText of spec.episodes) {
          const ep = await graph.createMemory({
            content: epText,
            tags: ["episode", "noise"],
            type: "episode",
            importance: 0.4,
          });
          sql.exec(
            `update memories set created_at = ?, updated_at = ?, utility_q = 0.25 where id = ?`,
            oldTimestamp,
            oldTimestamp,
            ep.id,
          );
          vectors.upsert(ep.id, ep.content);
        }

        evalCases.push({ query: spec.query, targetId: target.id });
      }

      const hybridEval = [];
      const naiveEval = [];
      for (const tc of evalCases) {
        const naiveIds = vectors.queryAll(tc.query, 5).map((m) => m.id);
        const hybridRes = await graph.search({
          q: tc.query,
          limit: 5,
          now: evalNow,
          ...vectors.toSearchArgs(tc.query, 12),
        });
        hybridEval.push(
          evaluateRankList(
            hybridRes.map((r) => r.id),
            tc.targetId,
          ),
        );
        naiveEval.push(evaluateRankList(naiveIds, tc.targetId));
      }

      report.push({
        slice: "5. Procedural & Preference Consistency",
        hybridMrr: avg(hybridEval.map((e) => e.rr)),
        naiveMrr: avg(naiveEval.map((e) => e.rr)),
        hybridHitAt3: avg(hybridEval.map((e) => e.hit3)),
        naiveHitAt3: avg(naiveEval.map((e) => e.hit3)),
        hybridRecallAt5: avg(hybridEval.map((e) => e.recall5)),
        naiveRecallAt5: avg(naiveEval.map((e) => e.recall5)),
        primaryMetricLabel: "MRR",
        hybridPrimary: avg(hybridEval.map((e) => e.rr)),
        naivePrimary: avg(naiveEval.map((e) => e.rr)),
      });
    }

    // Print deterministic summary table for benchmark inspection
    const tableLines = [
      "",
      "| Benchmark Slice | Primary Metric | OpenMemory Hybrid | Naïve Vector RAG | Hybrid MRR | Naïve MRR | Hybrid Hit@3 | Naïve Hit@3 |",
      "| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: |",
      ...report.map(
        (r) =>
          `| ${r.slice} | ${r.primaryMetricLabel} | ${r.hybridPrimary.toFixed(2)} | ${r.naivePrimary.toFixed(2)} | ${r.hybridMrr.toFixed(2)} | ${r.naiveMrr.toFixed(2)} | ${r.hybridHitAt3.toFixed(2)} | ${r.naiveHitAt3.toFixed(2)} |`,
      ),
      "",
    ];
    console.info(tableLines.join("\n"));

    const [singleHop, multiHop, temporal, abstention, procedural] = report;
    // Slice 1: Single-hop lexical/factual precision — Hybrid matches or beats Naïve
    expect(singleHop!.hybridPrimary).toBeGreaterThanOrEqual(
      singleHop!.naivePrimary,
    );
    expect(singleHop!.hybridHitAt3).toBe(1);

    // Slice 2: Multi-hop 2-hop PPR — Hybrid strictly beats Naïve Vector-Only RAG
    expect(multiHop!.hybridPrimary).toBeGreaterThan(multiHop!.naivePrimary);
    expect(multiHop!.hybridRecallAt5).toBeGreaterThanOrEqual(0.75);

    // Slice 3: Temporal supersession & asOf — Hybrid strictly beats Naïve Vector-Only RAG
    expect(temporal!.hybridPrimary).toBeGreaterThan(temporal!.naivePrimary);
    expect(temporal!.hybridPrimary).toBe(1);

    // Slice 4: Abstention & distractor resistance — Hybrid strictly beats Naïve Vector-Only RAG
    expect(abstention!.hybridPrimary).toBeGreaterThan(abstention!.naivePrimary);
    expect(abstention!.hybridPrimary).toBe(1);

    // Slice 5: Procedural & preference consistency — Hybrid strictly beats Naïve Vector-Only RAG
    expect(procedural!.hybridPrimary).toBeGreaterThan(procedural!.naivePrimary);
    expect(procedural!.hybridMrr).toBe(1);
  });

  test("search respects hopDepth=1, 2, and 3 with temporal edge validity and explain breakdown", async () => {
    const { graph } = await createLocalMemoryGraph();

    const seed = await graph.createMemory({
      content: "Project Helios uses Cloudflare Durable Objects",
      source: "test",
      type: "fact",
    });
    const hop1 = await graph.createMemory({
      content: "Durable Objects store SQLite state per tenant",
      source: "test",
      type: "fact",
    });
    const hop2 = await graph.createMemory({
      content: "Per-tenant SQLite isolates FTS5 virtual tables",
      source: "test",
      type: "fact",
    });
    const hop3 = await graph.createMemory({
      content: "Virtual table tokenization drives deterministic BM25 scoring",
      source: "test",
      type: "fact",
    });
    const futureHop3 = await graph.createMemory({
      content: "Scheduled next-quarter tokenizer rollout notes",
      source: "test",
      type: "fact",
    });
    await graph.addEdge({
      sourceId: seed.id,
      targetId: hop1.id,
      relationship: "relates_to",
      weight: 0.95,
    });
    await graph.addEdge({
      sourceId: hop1.id,
      targetId: hop2.id,
      relationship: "relates_to",
      weight: 0.95,
    });
    await graph.addEdge({
      sourceId: hop2.id,
      targetId: hop3.id,
      relationship: "relates_to",
      weight: 0.95,
    });
    await graph.addEdge({
      sourceId: hop2.id,
      targetId: futureHop3.id,
      relationship: "relates_to",
      weight: 0.95,
      validFrom: "2099-01-01T00:00:00.000Z",
    });

    const oneHop = await graph.search({
      q: "Project Helios",
      limit: 10,
      explain: true,
      tuning: { hopDepth: 1 },
    });
    const oneHopIds = oneHop.map((item) => item.id);
    expect(oneHopIds).toContain(seed.id);
    expect(oneHopIds).toContain(hop1.id);
    expect(oneHopIds).not.toContain(hop2.id);
    expect(oneHopIds).not.toContain(hop3.id);
    expect(oneHop[0]?.breakdown).toBeDefined();
    expect(oneHop[0]?.breakdown?.bm25).toBeGreaterThan(0);

    const twoHop = await graph.search({
      q: "Project Helios",
      limit: 10,
      explain: true,
      tuning: { hopDepth: 2 },
    });
    const twoHopIds = twoHop.map((item) => item.id);
    expect(twoHopIds).toContain(hop2.id);
    expect(twoHopIds).not.toContain(hop3.id);
    const hop2Result = twoHop.find((item) => item.id === hop2.id);
    expect(hop2Result?.breakdown?.ppr).toBeGreaterThan(0);

    const threeHop = await graph.search({
      q: "Project Helios",
      limit: 10,
      explain: true,
      tuning: { hopDepth: 3 },
    });
    const threeHopIds = threeHop.map((item) => item.id);
    expect(threeHopIds).toContain(hop3.id);
    expect(threeHopIds).not.toContain(futureHop3.id);
    const hop3Result = threeHop.find((item) => item.id === hop3.id);
    expect(hop3Result?.breakdown?.ppr).toBeGreaterThan(0);

    // Temporal asOf inside futureHop3's edge validity reaches futureHop3 at 3 hops.
    const futureThreeHop = await graph.search({
      q: "Project Helios",
      limit: 10,
      asOf: "2099-06-01T00:00:00.000Z",
      tuning: { hopDepth: 3 },
    });
    expect(futureThreeHop.map((item) => item.id)).toContain(futureHop3.id);
  });

  test("search batches vector, lens, and multi-hop PPR SQLite queries in O(hops) round-trips", async () => {
    const { graph, sql } = await createLocalMemoryGraph();
    await graph.saveLens("work", {
      name: "Work",
      includeTags: ["work"],
      excludeTags: [],
      types: [],
    });

    const semanticIds: string[] = [];
    const semanticScores: Record<string, number> = {};
    const seeds: string[] = [];
    for (let i = 0; i < 6; i += 1) {
      const seed = await graph.createMemory({
        content: `Nebula release train milestone ${i}`,
        tags: ["work"],
        type: "fact",
      });
      seeds.push(seed.id);
      semanticIds.push(seed.id);
      semanticScores[seed.id] = 0.9 - i * 0.02;
    }
    for (let i = 0; i < 24; i += 1) {
      const candidate = await graph.createMemory({
        content: `Background service note ${i}`,
        tags: ["work"],
        type: "fact",
      });
      semanticIds.push(candidate.id);
      semanticScores[candidate.id] = 0.55 - i * 0.005;
    }
    for (let i = 0; i < 12; i += 1) {
      const hop1 = await graph.createMemory({
        content: `Dependency module alpha ${i}`,
        tags: ["work"],
        type: "fact",
      });
      const hop2 = await graph.createMemory({
        content: `Downstream checklist beta ${i}`,
        tags: ["work"],
        type: "fact",
      });
      await graph.addEdge({
        sourceId: seeds[i % seeds.length]!,
        targetId: hop1.id,
        relationship: "relates_to",
        weight: 0.9,
      });
      await graph.addEdge({
        sourceId: hop1.id,
        targetId: hop2.id,
        relationship: "relates_to",
        weight: 0.85,
      });
    }

    let queryCount = 0;
    const origExec = sql.exec.bind(sql);
    sql.exec = (<T = Record<string, unknown>>(
      query: string,
      ...bindings: unknown[]
    ) => {
      queryCount += 1;
      return origExec<T>(query, ...bindings);
    }) as typeof sql.exec;

    try {
      const results = await graph.search({
        q: "Nebula release train",
        lens: "work",
        limit: 20,
        semanticIds,
        semanticScores,
        tuning: { hopDepth: 2 },
      });
      expect(results.length).toBeGreaterThan(0);
      // Previously: 30 semantic reads + 30 lens checks + 6 hop1 + 12 hop2 + 24 neighbor lens checks (>100 queries).
      // With batched vector reads, lens preload, and per-hop UNION ALL CTEs, total queries stay <= 12.
      expect(queryCount).toBeLessThanOrEqual(12);
    } finally {
      sql.exec = origExec;
    }
  });
});
