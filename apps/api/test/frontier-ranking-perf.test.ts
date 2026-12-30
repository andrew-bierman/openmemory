import type { MemoryRecord } from "@openmemory/core";
import { describe, expect, test } from "vitest";
import {
  buildFts5MatchQuery,
  computeActrActivation,
  computeFadeMemFreshness,
  computeHybridScoreWithBreakdown,
  computeTermCoverage,
  extractQueryTerms,
  runBoundedPpr,
  tokenize,
} from "../src/frontier-ranking";
import {
  encodeEdgeCursor,
  encodeMemoryCursor,
  memoryFilterFingerprint,
  parseEdgePageQuery,
  parseMemoryPageQuery,
  trigramPhrase,
  wantsMemoryPage,
} from "../src/memory-pagination";

function makeMemory(overrides: Partial<MemoryRecord> = {}): MemoryRecord {
  return {
    id: "mem_1",
    content: "Deploy PostgreSQL replicas with automated failover.",
    source: "api",
    tags: ["postgres", "ops"],
    metadata: {},
    type: "fact",
    status: "active",
    isLatest: true,
    confidence: 0.9,
    importance: 0.7,
    entityIds: [],
    createdAt: "2026-06-01T00:00:00.000Z",
    updatedAt: "2026-06-01T00:00:00.000Z",
    accessCount: 3,
    lastAccessedAt: "2026-06-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("frontier-ranking hot-path invariants", () => {
  test("ASCII and Unicode tokenization match truncation, casing, and possessive rules", () => {
    expect(tokenize("Hello, WORLD! v2_beta-99")).toEqual([
      "hello",
      "world",
      "v2",
      "beta",
      "99",
    ]);
    expect(tokenize("a".repeat(80) + "B".repeat(20))).toEqual([
      "a".repeat(64),
    ]);
    expect(tokenize("Café résumé naïve")).toEqual(["cafe", "resume", "naive"]);
    expect(tokenize("東京 2026")).toEqual(["東京", "2026"]);
    expect(extractQueryTerms("What is Sarah's Postgres failover plan?")).toEqual(
      ["sarah", "postgres", "failover", "plan"],
    );
    expect(extractQueryTerms("the and of in to")).toEqual([
      "the",
      "and",
      "of",
      "in",
      "to",
    ]);
    expect(buildFts5MatchQuery("Postgres failover")).toBe(
      '"postgres" OR "failover"',
    );
  });

  test("computeTermCoverage handles exact matches, tags, stems, and empty docs", () => {
    expect(computeTermCoverage(["postgres", "failover"], "", [])).toBe(0);
    expect(
      computeTermCoverage(
        ["postgres", "failover", "automated"],
        "Automated Postgres replication",
        ["failover-runbook"],
      ),
    ).toBe(1);
    expect(
      computeTermCoverage(
        ["deploying", "migrations"],
        "Deploy database migration safely",
        [],
      ),
    ).toBe(1);
  });

  test("runBoundedPpr fast-paths self-loop-only graphs identically", () => {
    const scores = runBoundedPpr(
      new Map([
        ["a", 0.8],
        ["b", 0.4],
      ]),
      [
        {
          sourceId: "a",
          targetId: "a",
          relationship: "relates_to",
          weight: 0.9,
        },
      ],
    );
    expect(scores.get("a")).toBe(1);
    expect(scores.get("b")).toBeCloseTo(0.5, 6);
  });

  test("computeHybridScoreWithBreakdown agrees with standalone freshness and activation", () => {
    const now = "2026-06-20T00:00:00.000Z";
    const sameTs = makeMemory();
    const breakdownSame = computeHybridScoreWithBreakdown({
      memory: sameTs,
      relevance: 0.8,
      now,
      isAsOfQuery: false,
    });
    expect(breakdownSame.freshness).toBe(
      computeFadeMemFreshness(sameTs, now),
    );
    expect(breakdownSame.activation).toBe(computeActrActivation(sameTs, now));

    const distinctTs = makeMemory({
      updatedAt: "2026-06-10T00:00:00.000Z",
      lastAccessedAt: "2026-06-15T00:00:00.000Z",
      accessCount: 5,
    });
    const breakdownDistinct = computeHybridScoreWithBreakdown({
      memory: distinctTs,
      relevance: 0.8,
      now,
      isAsOfQuery: false,
    });
    expect(breakdownDistinct.freshness).toBe(
      computeFadeMemFreshness(distinctTs, now),
    );
    expect(breakdownDistinct.activation).toBe(
      computeActrActivation(distinctTs, now),
    );

    const noDecay = computeHybridScoreWithBreakdown({
      memory: distinctTs,
      relevance: 0.8,
      now,
      isAsOfQuery: false,
      tuning: { decayModel: "none" },
    });
    expect(noDecay.freshness).toBe(1);
    expect(noDecay.activation).toBe(1);
  });
});

describe("memory-pagination fast paths", () => {
  test("round-trips UTF-8 memory and edge cursors and quotes trigram phrases", () => {
    expect(wantsMemoryPage({ limit: "25" })).toBe(false);
    expect(wantsMemoryPage({ tag: "ops" })).toBe(true);
    expect(trigramPhrase("plain query")).toBe('"plain query"');
    expect(trigramPhrase('say "hi"')).toBe('"say ""hi"""');

    const fp = memoryFilterFingerprint("tenant-utf8", {
      q: "café 東京",
      status: "active",
      sort: "updated",
      order: "desc",
    });
    const memCursor = encodeMemoryCursor(fp, {
      key: "2026-06-01T00:00:00.000Z",
      id: "mem_東京_1",
    });
    const parsedMem = parseMemoryPageQuery(
      { q: "café 東京", cursor: memCursor },
      "tenant-utf8",
    );
    expect(parsedMem.ok).toBe(true);
    if (parsedMem.ok) {
      expect(parsedMem.value.after).toEqual({
        key: "2026-06-01T00:00:00.000Z",
        id: "mem_東京_1",
      });
    }

    const edgePage = parseEdgePageQuery({ format: "page" }, "tenant-utf8");
    expect(edgePage.ok).toBe(true);
    if (edgePage.ok) {
      const edgeCursor = encodeEdgeCursor(edgePage.value.fingerprint, {
        sourceId: "mem_a",
        relationship: "relates_to",
        targetId: "mem_東京",
      });
      const parsedEdge = parseEdgePageQuery(
        { cursor: edgeCursor },
        "tenant-utf8",
      );
      expect(parsedEdge.ok).toBe(true);
      if (parsedEdge.ok) {
        expect(parsedEdge.value.after).toEqual({
          sourceId: "mem_a",
          relationship: "relates_to",
          targetId: "mem_東京",
        });
      }
    }
  });
});
