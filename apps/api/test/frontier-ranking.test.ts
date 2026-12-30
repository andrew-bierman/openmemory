import {
  getMemoryLabPreset,
  type MemoryRecord,
  memoryLabConfigToSearchTuning,
} from "@openmemory/core";
import { describe, expect, test } from "vitest";
import {
  buildFts5MatchQuery,
  buildSearchBreakdown,
  computeActrActivation,
  computeDirectRelevance,
  computeFadeMemFreshness,
  computeHybridScore,
  computeHybridScoreWithBreakdown,
  computeRelevance,
  computeTermCoverage,
  extractQueryTerms,
  GRAPH_RELEVANCE_CAP,
  isEdgeVisibleAtTime,
  isVisibleAtTime,
  PRIOR_INFLUENCE,
  runBoundedPpr,
  updateUtilityQ,
} from "../src/frontier-ranking";

const NOW = "2026-12-24T00:00:00.000Z";
const YEAR_AGO = "2025-12-24T00:00:00.000Z";

function memory(overrides: Partial<MemoryRecord> = {}): MemoryRecord {
  return {
    id: "mem_1",
    content: "content",
    source: "test",
    tags: [],
    metadata: {},
    type: "fact",
    status: "active",
    isLatest: true,
    confidence: 0.75,
    importance: 0.5,
    entityIds: [],
    accessCount: 0,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

const score = (relevance: number, record: MemoryRecord, isAsOfQuery = false) =>
  computeHybridScore({ memory: record, relevance, now: NOW, isAsOfQuery });

// The strongest priors a memory can have, and the weakest.
const best = memory({
  type: "profile",
  importance: 1,
  confidence: 1,
  utilityQ: 1,
  accessCount: 1_000_000,
  lastAccessedAt: NOW,
});
const worst = memory({
  type: "episode",
  importance: 0,
  confidence: 0,
  utilityQ: 0,
  createdAt: "1970-01-01T00:00:00.000Z",
  updatedAt: "1970-01-01T00:00:00.000Z",
});
const superseded = memory({ status: "superseded", isLatest: false });

describe("prior bound", () => {
  test("a fresh, important but weaker match does not beat a relevant old one", () => {
    const relevant = memory({
      importance: 0.5,
      createdAt: YEAR_AGO,
      updatedAt: YEAR_AGO,
    });
    const unrelated = memory({ importance: 0.9 });
    expect(score(computeDirectRelevance(0.62, 0), relevant)).toBeGreaterThan(
      score(computeDirectRelevance(0.45, 0), unrelated),
    );
  });

  test("no prior outranks a match past the bound", () => {
    const bound = 1 - PRIOR_INFLUENCE;
    for (let step = 1; step <= 1_000; step += 1) {
      const relevance = step / 1_000;
      const justBelow = relevance * bound * (1 - 1e-12);
      for (const weak of [worst, superseded]) {
        expect(score(justBelow, best)).toBeLessThan(score(relevance, weak));
      }
    }
  });

  test("at the bound the best prior ties the zero prior, and no higher", () => {
    expect(score(1 - PRIOR_INFLUENCE, best)).toBe(score(1, superseded));
  });

  test("priors decide between near-equal matches", () => {
    expect(score(0.8, best)).toBeGreaterThan(score(0.9, worst));
  });

  test("a superseded version loses its prior, except in an asOf query", () => {
    expect(score(0.8, superseded)).toBeLessThan(score(0.8, worst));
    expect(score(0.8, superseded, true)).toBe(score(0.8, memory(), true));
    const forgotten = memory({ status: "forgotten", isLatest: false });
    expect(score(0.8, forgotten, true)).toBe(score(0.8, superseded));
  });

  test("malformed numbers and dates score finitely", () => {
    const broken = memory({
      importance: Number.NaN,
      confidence: Number.NaN,
      utilityQ: Number.NaN,
      accessCount: Number.NaN,
      createdAt: "not a date",
      updatedAt: "not a date",
    });
    for (const relevance of [0, 0.5, 1, Number.NaN]) {
      expect(score(relevance, broken)).toBeGreaterThanOrEqual(0);
      expect(score(relevance, broken)).toBeLessThanOrEqual(1);
    }
    expect(
      computeRelevance({
        directRelevance: Number.NaN,
        pprScore: Number.NaN,
        topDirectRelevance: Number.NaN,
      }),
    ).toBe(0);
  });
});

test("adding or raising a signal never lowers direct relevance", () => {
  expect(computeDirectRelevance(0.9, 0.05)).toBeGreaterThanOrEqual(
    computeDirectRelevance(0.86, 0),
  );
  const steps = Array.from({ length: 101 }, (_, index) => index / 100);
  for (const fixed of steps) {
    for (let index = 1; index < steps.length; index += 1) {
      const [lower, higher] = [steps[index - 1]!, steps[index]!];
      expect(computeDirectRelevance(fixed, higher)).toBeGreaterThanOrEqual(
        computeDirectRelevance(fixed, lower),
      );
      expect(computeDirectRelevance(higher, fixed)).toBeGreaterThanOrEqual(
        computeDirectRelevance(lower, fixed),
      );
    }
  }
});

describe("graph relevance", () => {
  test("a graph-only match never outranks the best direct match", () => {
    expect(GRAPH_RELEVANCE_CAP).toBeLessThan(1 - PRIOR_INFLUENCE);
    for (const topDirectRelevance of [0.01, 0.3, 0.527, 1]) {
      const graphOnly = computeRelevance({
        directRelevance: 0,
        pprScore: 1,
        topDirectRelevance,
      });
      expect(graphOnly).toBeCloseTo(
        GRAPH_RELEVANCE_CAP * topDirectRelevance,
        12,
      );
      expect(score(graphOnly, best)).toBeLessThan(
        score(topDirectRelevance, superseded),
      );
    }
  });

  test("the graph lifts a weak direct match but not past the cap", () => {
    const relevance = (directRelevance: number, pprScore: number) =>
      computeRelevance({ directRelevance, pprScore, topDirectRelevance: 1 });
    expect(relevance(0.3, 0.5)).toBeGreaterThan(0.3);
    expect(relevance(0.3, 1)).toBe(GRAPH_RELEVANCE_CAP);
    expect(relevance(0.9, 1)).toBe(0.9);
  });
});

test("freshness follows the content's age, not its last access", () => {
  const old = memory({ createdAt: YEAR_AGO, updatedAt: YEAR_AGO });
  const accessed = { ...old, lastAccessedAt: NOW };
  expect(computeFadeMemFreshness(accessed, NOW)).toBe(
    computeFadeMemFreshness(old, NOW),
  );
  expect(computeFadeMemFreshness(old, NOW)).toBeLessThan(
    computeFadeMemFreshness(memory(), NOW),
  );
});

describe("query terms", () => {
  test("a possessive leaves the name, not a stray one-letter term", () => {
    expect(extractQueryTerms("Sarah's favourite editor")).toEqual([
      "sarah",
      "favourite",
      "editor",
    ]);
    expect(extractQueryTerms("the team\u2019s roadmap")).toEqual([
      "team",
      "roadmap",
    ]);
    // Full coverage: before, the stray "s" was a third, unmatched term.
    expect(
      computeTermCoverage(
        extractQueryTerms("Sarah's editor"),
        "Sarah uses the Zed editor.",
        [],
      ),
    ).toBe(1);
  });

  test("a real one-letter term is kept", () => {
    expect(extractQueryTerms("R programming")).toEqual(["r", "programming"]);
    expect(extractQueryTerms("plan s")).toEqual(["plan", "s"]);
  });

  test("coverage is scored over the terms that are searched", () => {
    const words = Array.from({ length: 40 }, (_, index) => `term${index}`);
    const terms = extractQueryTerms(words.join(" "));
    expect(terms).toEqual(words.slice(0, 24));
    // A memory holding every searched term is a full match, though the query
    // had 16 more words that never reached the index.
    expect(computeTermCoverage(terms, words.slice(0, 24).join(" "), [])).toBe(
      1,
    );
  });
});

describe("validFrom in live queries", () => {
  const live = { includeHistorical: false, includeForgotten: false, now: NOW };
  const scheduled = memory({
    createdAt: YEAR_AGO,
    validFrom: "2027-01-01T00:00:00.000Z",
  });

  test("a memory that takes effect later is hidden until then", () => {
    expect(isVisibleAtTime(scheduled, live)).toBe(false);
    expect(
      isVisibleAtTime(scheduled, { ...live, now: "2027-01-01T00:00:00.000Z" }),
    ).toBe(true);
  });

  test("a past or missing validFrom stays visible", () => {
    expect(isVisibleAtTime(memory({ validFrom: YEAR_AGO }), live)).toBe(true);
    expect(isVisibleAtTime(memory(), live)).toBe(true);
  });

  test("history and asOf queries still reach a scheduled memory", () => {
    expect(
      isVisibleAtTime(scheduled, { ...live, includeHistorical: true }),
    ).toBe(true);
    expect(
      isVisibleAtTime(scheduled, { ...live, asOf: "2027-06-01T00:00:00.000Z" }),
    ).toBe(true);
    expect(isVisibleAtTime(scheduled, { ...live, asOf: NOW })).toBe(false);
  });
});

describe("config-driven SearchTuning and SearchBreakdown", () => {
  test("semanticWeight and keywordWeight shift direct relevance cleanly", () => {
    const semHeavy = computeDirectRelevance(0.8, 0.2, {
      semanticWeight: 0.9,
      keywordWeight: 0.1,
    });
    const kwHeavy = computeDirectRelevance(0.8, 0.2, {
      semanticWeight: 0.1,
      keywordWeight: 0.9,
    });
    expect(semHeavy).toBeGreaterThan(kwHeavy);
    expect(
      computeDirectRelevance(0.8, 0.2, { semanticWeight: 0, keywordWeight: 0 }),
    ).toBe(0);
  });

  test("graphWeight scales graph relevance without breaching GRAPH_RELEVANCE_CAP", () => {
    const lowGraph = computeRelevance({
      directRelevance: 0.2,
      pprScore: 0.9,
      topDirectRelevance: 0.9,
      graphWeight: 0.1,
    });
    const highGraph = computeRelevance({
      directRelevance: 0.2,
      pprScore: 0.9,
      topDirectRelevance: 0.9,
      graphWeight: 0.8,
    });
    expect(highGraph).toBeGreaterThan(lowGraph);
    expect(highGraph).toBeLessThanOrEqual(GRAPH_RELEVANCE_CAP);
  });

  test("decayModel none disables decay and longer half-life preserves freshness", () => {
    const oldEpisode = memory({
      type: "episode",
      createdAt: YEAR_AGO,
      updatedAt: YEAR_AGO,
    });
    expect(
      computeFadeMemFreshness(oldEpisode, NOW, { decayModel: "none" }),
    ).toBe(1);
    expect(computeActrActivation(oldEpisode, NOW, { decayModel: "none" })).toBe(
      1,
    );
    const shortHalfLife = computeFadeMemFreshness(oldEpisode, NOW, {
      decayModel: "fademem",
      decayHalfLifeDays: 14,
    });
    const longHalfLife = computeFadeMemFreshness(oldEpisode, NOW, {
      decayModel: "fademem",
      decayHalfLifeDays: 180,
    });
    expect(longHalfLife).toBeGreaterThan(shortHalfLife);
  });

  test("computeHybridScoreWithBreakdown and buildSearchBreakdown produce bounded parts", () => {
    const mem = memory({
      importance: 0.8,
      confidence: 0.9,
      utilityQ: 0.75,
      accessCount: 3,
      lastAccessedAt: NOW,
    });
    const hybrid = computeHybridScoreWithBreakdown({
      memory: mem,
      relevance: 0.85,
      now: NOW,
      isAsOfQuery: false,
    });
    const breakdown = buildSearchBreakdown({
      vectorScore: 0.8,
      bm25Score: 0.6,
      pprScore: 0.4,
      directRelevance: 0.85,
      relevance: 0.85,
      freshness: hybrid.freshness,
      activation: hybrid.activation,
      utilityQ: hybrid.utilityQ,
      prior: hybrid.prior,
    });
    expect(hybrid.score).toBeCloseTo(
      computeHybridScore({
        memory: mem,
        relevance: 0.85,
        now: NOW,
        isAsOfQuery: false,
      }),
      6,
    );
    expect(breakdown.vector).toBe(0.8);
    expect(breakdown.bm25).toBe(0.6);
    expect(breakdown.ppr).toBe(0.4);
    expect(breakdown.utilityQ).toBe(0.75);
    expect(breakdown.prior).toBeGreaterThan(0);
    expect(breakdown.prior).toBeLessThanOrEqual(1);
  });

  test("buildFts5MatchQuery normalizes possessives, accents, and skips empty queries", () => {
    expect(buildFts5MatchQuery("   --- !!!  ")).toBeUndefined();
    expect(buildFts5MatchQuery("Andrew's Café deployment")).toBe(
      '"andrew" OR "cafe" OR "deployment" OR "café"',
    );
  });

  test("runBoundedPpr respects iteration depth (1-hop vs 2-hop) and empty inputs", () => {
    expect(runBoundedPpr(new Map(), [])).toEqual(new Map());
    const seeds = new Map([["seed", 1]]);
    const edges = [
      {
        sourceId: "seed",
        targetId: "hop1",
        relationship: "relates_to",
        weight: 0.9,
        createdAt: NOW,
      },
      {
        sourceId: "hop1",
        targetId: "hop2",
        relationship: "relates_to",
        weight: 0.9,
        createdAt: NOW,
      },
    ];
    const oneHop = runBoundedPpr(seeds, edges, { iterations: 1 });
    expect(oneHop.get("hop1")).toBeGreaterThan(0);
    expect(oneHop.get("hop2")).toBeUndefined();

    const twoHop = runBoundedPpr(seeds, edges, { iterations: 2 });
    expect(twoHop.get("hop2")).toBeGreaterThan(0);
    expect(twoHop.get("hop1")).toBeGreaterThan(twoHop.get("hop2") ?? 0);
  });

  test("computeHybridScoreWithBreakdown differentiates fademem, act_r, and none", () => {
    const oldEpisode = memory({
      type: "episode",
      createdAt: YEAR_AGO,
      updatedAt: YEAR_AGO,
      accessCount: 2,
      lastAccessedAt: YEAR_AGO,
    });
    const noneBreakdown = computeHybridScoreWithBreakdown({
      memory: oldEpisode,
      relevance: 0.8,
      now: NOW,
      isAsOfQuery: false,
      tuning: { decayModel: "none" },
    });
    const actrBreakdown = computeHybridScoreWithBreakdown({
      memory: oldEpisode,
      relevance: 0.8,
      now: NOW,
      isAsOfQuery: false,
      tuning: { decayModel: "act_r" },
    });
    expect(noneBreakdown.freshness).toBe(1);
    expect(noneBreakdown.activation).toBe(1);
    expect(noneBreakdown.score).toBeGreaterThan(actrBreakdown.score);
  });

  test("guards NaN and negative tuning/alpha values", () => {
    expect(updateUtilityQ(0.8, true, Number.NaN)).toBe(0.85);
    expect(updateUtilityQ(0.8, false, -1)).toBe(0.76);

    const oldFact = memory({ createdAt: YEAR_AGO, updatedAt: YEAR_AGO });
    expect(
      computeFadeMemFreshness(oldFact, NOW, { decayHalfLifeDays: Number.NaN }),
    ).toBe(computeFadeMemFreshness(oldFact, NOW));
    expect(
      computeActrActivation(oldFact, NOW, { decayHalfLifeDays: Number.NaN }),
    ).toBe(computeActrActivation(oldFact, NOW));
    expect(
      computeDirectRelevance(0.8, 0.5, {
        semanticWeight: Number.NaN,
        keywordWeight: -0.5,
      }),
    ).toBeGreaterThan(0);
  });

  test("runBoundedPpr handles 3-hop chains, directional weights, dangling seeds, and disconnected edges", () => {
    const seeds = new Map([
      ["seed", 1],
      ["isolated_seed", 0.5],
      ["ignored_seed", Number.NaN],
    ]);
    const edges = [
      {
        sourceId: "seed",
        targetId: "seed",
        relationship: "relates_to",
        weight: 1,
      },
      {
        sourceId: "seed",
        targetId: "h1",
        relationship: "depends_on",
        weight: 0.9,
      },
      {
        sourceId: "h1",
        targetId: "h2",
        relationship: "relates_to",
        weight: 0.9,
      },
      {
        sourceId: "h2",
        targetId: "h3",
        relationship: "relates_to",
        weight: 0.9,
      },
      {
        sourceId: "orphan_a",
        targetId: "orphan_b",
        relationship: "relates_to",
        weight: 1,
      },
      {
        sourceId: "seed",
        targetId: "nan_node",
        relationship: "relates_to",
        weight: Number.NaN,
      },
    ];

    const twoHop = runBoundedPpr(seeds, edges, { iterations: 2 });
    expect(twoHop.get("h2")).toBeGreaterThan(0);
    expect(twoHop.get("h3")).toBeUndefined();
    expect(twoHop.get("isolated_seed")).toBeGreaterThan(0);
    expect(twoHop.get("orphan_a")).toBeUndefined();
    // A non-finite weight falls back to the 0.05 floor.
    expect(twoHop.get("nan_node")).toBeGreaterThan(0);

    const threeHop = runBoundedPpr(seeds, edges, { iterations: 3 });
    expect(threeHop.get("h3")).toBeGreaterThan(0);
    expect(threeHop.get("h2")!).toBeGreaterThan(threeHop.get("h3")!);
    expect(threeHop.get("h1")!).toBeGreaterThan(threeHop.get("h2")!);

    // Directional reverse weight is 0.85x of forward weight when crossing in reverse.
    const forward = runBoundedPpr(
      new Map([["a", 1]]),
      [{ sourceId: "a", targetId: "b", relationship: "depends_on", weight: 1 }],
      { iterations: 1 },
    );
    const reverse = runBoundedPpr(
      new Map([["b", 1]]),
      [{ sourceId: "a", targetId: "b", relationship: "depends_on", weight: 1 }],
      { iterations: 1 },
    );
    expect(forward.get("b")! / forward.get("a")!).toBeGreaterThan(
      reverse.get("a")! / reverse.get("b")!,
    );
  });

  test("pre-parsed timestamps and precomputed query terms match default behavior", () => {
    const nowMs = Date.parse(NOW);
    const asOf = "2026-06-01T00:00:00.000Z";
    const asOfMs = Date.parse(asOf);
    const mem = memory({
      type: "decision",
      createdAt: YEAR_AGO,
      updatedAt: YEAR_AGO,
      accessCount: 4,
      lastAccessedAt: asOf,
      validFrom: YEAR_AGO,
      validUntil: "2027-01-01T00:00:00.000Z",
    });

    expect(
      isVisibleAtTime(mem, {
        includeHistorical: false,
        includeForgotten: false,
        now: NOW,
        nowMs,
      }),
    ).toBe(
      isVisibleAtTime(mem, {
        includeHistorical: false,
        includeForgotten: false,
        now: NOW,
      }),
    );
    expect(
      isVisibleAtTime(mem, {
        includeHistorical: false,
        includeForgotten: false,
        now: NOW,
        asOf,
        asOfMs,
      }),
    ).toBe(
      isVisibleAtTime(mem, {
        includeHistorical: false,
        includeForgotten: false,
        now: NOW,
        asOf,
      }),
    );
    expect(
      computeHybridScoreWithBreakdown({
        memory: mem,
        relevance: 0.72,
        now: NOW,
        nowMs,
        isAsOfQuery: false,
      }),
    ).toEqual(
      computeHybridScoreWithBreakdown({
        memory: mem,
        relevance: 0.72,
        now: NOW,
        isAsOfQuery: false,
      }),
    );

    const asciiQuery = "project helios durable objects";
    expect(buildFts5MatchQuery(asciiQuery, extractQueryTerms(asciiQuery))).toBe(
      buildFts5MatchQuery(asciiQuery),
    );
    const unicodeQuery = "Andrew's Café deployment résumé";
    expect(
      buildFts5MatchQuery(unicodeQuery, extractQueryTerms(unicodeQuery)),
    ).toBe(buildFts5MatchQuery(unicodeQuery));
  });
});

describe("SearchTuning, decay, PPR, and asOf edge cases", () => {
  test("SearchTuning weight edge cases handle zero, negative, NaN, and Infinity", () => {
    expect(
      computeDirectRelevance(0.8, 0.6, { semanticWeight: 0, keywordWeight: 0 }),
    ).toBe(0);
    expect(
      computeDirectRelevance(0.8, 0.6, {
        semanticWeight: -1,
        keywordWeight: 0.5,
      }),
    ).toBe(
      computeDirectRelevance(0.8, 0.6, {
        semanticWeight: 0,
        keywordWeight: 0.5,
      }),
    );
    expect(
      computeDirectRelevance(0.8, 0.6, {
        semanticWeight: Number.POSITIVE_INFINITY,
        keywordWeight: 0.25,
      }),
    ).toBe(
      computeDirectRelevance(0.8, 0.6, {
        semanticWeight: 0.45,
        keywordWeight: 0.25,
      }),
    );

    expect(
      computeRelevance({
        directRelevance: 0.2,
        pprScore: 1,
        topDirectRelevance: 1,
        graphWeight: 0,
      }),
    ).toBe(0.2);
    expect(
      computeRelevance({
        directRelevance: 0.2,
        pprScore: 1,
        topDirectRelevance: 1,
        graphWeight: -0.5,
      }),
    ).toBe(0.2);
    expect(
      computeRelevance({
        directRelevance: 0.2,
        pprScore: 1,
        topDirectRelevance: 1,
        graphWeight: Number.NaN,
      }),
    ).toBe(GRAPH_RELEVANCE_CAP);
    expect(
      computeRelevance({
        directRelevance: 0.2,
        pprScore: 1,
        topDirectRelevance: 1,
        graphWeight: Number.POSITIVE_INFINITY,
      }),
    ).toBe(GRAPH_RELEVANCE_CAP);
  });

  test("decayModel differentiates none, act_r, and fademem by memory type", () => {
    const oldProfile = memory({
      type: "profile",
      createdAt: YEAR_AGO,
      updatedAt: YEAR_AGO,
    });
    const oldEpisode = memory({
      type: "episode",
      createdAt: YEAR_AGO,
      updatedAt: YEAR_AGO,
    });

    expect(
      computeFadeMemFreshness(oldProfile, NOW, { decayModel: "none" }),
    ).toBe(1);
    expect(computeActrActivation(oldEpisode, NOW, { decayModel: "none" })).toBe(
      1,
    );

    // profile has FadeMem rate 0.15 (< ACT-R 0.5), so FadeMem stays fresher.
    expect(
      computeFadeMemFreshness(oldProfile, NOW, { decayModel: "fademem" }),
    ).toBeGreaterThan(
      computeFadeMemFreshness(oldProfile, NOW, { decayModel: "act_r" }),
    );
    // episode has FadeMem rate 0.75 (> ACT-R 0.5), so ACT-R stays fresher.
    expect(
      computeFadeMemFreshness(oldEpisode, NOW, { decayModel: "act_r" }),
    ).toBeGreaterThan(
      computeFadeMemFreshness(oldEpisode, NOW, { decayModel: "fademem" }),
    );
  });

  test("decayHalfLifeDays clamps positive values to >= 7 and falls back on non-positive or non-finite", () => {
    const oldFact = memory({
      createdAt: YEAR_AGO,
      updatedAt: YEAR_AGO,
      accessCount: 3,
      lastAccessedAt: YEAR_AGO,
    });
    const defaultFreshness = computeFadeMemFreshness(oldFact, NOW);
    const defaultActivation = computeActrActivation(oldFact, NOW);

    for (const invalid of [
      0,
      -10,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ]) {
      expect(
        computeFadeMemFreshness(oldFact, NOW, { decayHalfLifeDays: invalid }),
      ).toBe(defaultFreshness);
      expect(
        computeActrActivation(oldFact, NOW, { decayHalfLifeDays: invalid }),
      ).toBe(defaultActivation);
    }

    expect(
      computeFadeMemFreshness(oldFact, NOW, { decayHalfLifeDays: 1 }),
    ).toBe(computeFadeMemFreshness(oldFact, NOW, { decayHalfLifeDays: 7 }));
    expect(computeActrActivation(oldFact, NOW, { decayHalfLifeDays: 1 })).toBe(
      computeActrActivation(oldFact, NOW, { decayHalfLifeDays: 7 }),
    );
    expect(
      computeFadeMemFreshness(oldFact, NOW, { decayHalfLifeDays: 180 }),
    ).toBeGreaterThan(defaultFreshness);
  });

  test("runBoundedPpr handles empty graphs, zero/non-finite seeds, and malformed options", () => {
    const sampleEdges = [
      {
        sourceId: "a",
        targetId: "b",
        relationship: "relates_to",
        weight: 0.8,
        createdAt: NOW,
      },
    ];

    expect(runBoundedPpr(new Map(), sampleEdges)).toEqual(new Map());
    expect(runBoundedPpr(new Map([["a", 1]]), [])).toEqual(new Map());
    expect(
      runBoundedPpr(
        new Map([
          ["a", 0],
          ["b", -1],
          ["c", Number.NaN],
          ["d", Number.POSITIVE_INFINITY],
        ]),
        sampleEdges,
      ),
    ).toEqual(new Map());

    const resilient = runBoundedPpr(
      new Map([["a", 1]]),
      [
        {
          sourceId: "a",
          targetId: "b",
          relationship: "relates_to",
          weight: Number.NaN,
          createdAt: NOW,
        },
      ],
      {
        damping: Number.NaN,
        iterations: Number.NaN,
        selfLoopWeight: Number.NaN,
      },
    );
    expect(resilient.get("a")).toBe(1);
    expect(resilient.get("b")).toBeGreaterThan(0);
    expect(resilient.get("b")).toBeLessThanOrEqual(1);
  });

  test("asOf temporal filtering enforces validFrom, validUntil, supersededAt, and edge windows", () => {
    const base = {
      includeHistorical: false,
      includeForgotten: false,
      now: NOW,
    };
    const windowed = memory({
      createdAt: "2026-01-01T00:00:00.000Z",
      validFrom: "2026-03-01T00:00:00.000Z",
      validUntil: "2026-09-01T00:00:00.000Z",
    });

    expect(isVisibleAtTime(windowed, { ...base, asOf: "not-a-date" })).toBe(
      false,
    );
    expect(
      isVisibleAtTime(windowed, { ...base, asOf: "2026-02-01T00:00:00.000Z" }),
    ).toBe(false);
    expect(
      isVisibleAtTime(windowed, { ...base, asOf: "2026-03-01T00:00:00.000Z" }),
    ).toBe(true);
    expect(
      isVisibleAtTime(windowed, { ...base, asOf: "2026-09-01T00:00:00.000Z" }),
    ).toBe(false);

    const supersededMem = memory({
      status: "superseded",
      isLatest: false,
      createdAt: "2026-01-01T00:00:00.000Z",
      supersededAt: "2026-06-01T00:00:00.000Z",
    });
    expect(
      isVisibleAtTime(supersededMem, {
        ...base,
        asOf: "2026-05-01T00:00:00.000Z",
      }),
    ).toBe(true);
    expect(
      isVisibleAtTime(supersededMem, {
        ...base,
        asOf: "2026-06-01T00:00:00.000Z",
      }),
    ).toBe(false);

    const forgottenMem = memory({ status: "forgotten", isLatest: false });
    expect(isVisibleAtTime(forgottenMem, { ...base, asOf: NOW })).toBe(false);
    expect(
      isVisibleAtTime(forgottenMem, {
        ...base,
        includeForgotten: true,
        asOf: NOW,
      }),
    ).toBe(false);
    // Like any non-active memory, a forgotten one also needs history.
    expect(
      isVisibleAtTime(forgottenMem, {
        ...base,
        includeForgotten: true,
        includeHistorical: true,
        asOf: NOW,
      }),
    ).toBe(true);

    const edge = {
      sourceId: "a",
      targetId: "b",
      relationship: "relates_to",
      weight: 0.9,
      validFrom: "2026-03-01T00:00:00.000Z",
      validUntil: "2026-09-01T00:00:00.000Z",
    };
    expect(isEdgeVisibleAtTime(edge, undefined)).toBe(true);
    expect(isEdgeVisibleAtTime(edge, "bad-date")).toBe(false);
    expect(isEdgeVisibleAtTime(edge, "2026-02-01T00:00:00.000Z")).toBe(false);
    expect(isEdgeVisibleAtTime(edge, "2026-05-01T00:00:00.000Z")).toBe(true);
    expect(isEdgeVisibleAtTime(edge, "2026-09-01T00:00:00.000Z")).toBe(false);
  });
});

// The dashboard sends this tuning with every recall, so it must rank as a
// request without one does.
describe("the tuning of the Memory Lab's Balanced preset", () => {
  const tuning = memoryLabConfigToSearchTuning(getMemoryLabPreset("balanced"));
  const aged = memory({
    type: "episode",
    accessCount: 3,
    createdAt: YEAR_AGO,
    updatedAt: YEAR_AGO,
    lastAccessedAt: YEAR_AGO,
  });

  test("scores a direct match as no tuning does", () => {
    const matches = [
      { vector: 0.8, bm25: 0.2 },
      { vector: 0.6, bm25: 0 },
      { vector: 0, bm25: 0.7 },
      { vector: 1, bm25: 1 },
      { vector: 0.07, bm25: 0.93 },
      { vector: 0, bm25: 0 },
    ];
    for (const { vector, bm25 } of matches) {
      expect(computeDirectRelevance(vector, bm25, tuning)).toBe(
        computeDirectRelevance(vector, bm25),
      );
    }
  });

  test("scores a graph match as no tuning does", () => {
    const signals = {
      directRelevance: 0.2,
      pprScore: 0.9,
      topDirectRelevance: 0.9,
    };
    expect(
      computeRelevance({ ...signals, graphWeight: tuning.graphWeight }),
    ).toBe(computeRelevance(signals));
  });

  test("decays a memory as no tuning does", () => {
    expect(computeFadeMemFreshness(aged, NOW, tuning)).toBe(
      computeFadeMemFreshness(aged, NOW),
    );
    expect(computeActrActivation(aged, NOW, tuning)).toBe(
      computeActrActivation(aged, NOW),
    );
    const signals = {
      memory: aged,
      relevance: 0.6,
      now: NOW,
      isAsOfQuery: false,
    };
    expect(computeHybridScoreWithBreakdown({ ...signals, tuning })).toEqual(
      computeHybridScoreWithBreakdown(signals),
    );
  });
});
