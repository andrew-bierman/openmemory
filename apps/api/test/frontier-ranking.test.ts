import type { MemoryRecord } from "@openmemory/core";
import { describe, expect, test } from "vitest";
import {
  computeDirectRelevance,
  computeFadeMemFreshness,
  computeHybridScore,
  computeRelevance,
  GRAPH_RELEVANCE_CAP,
  PRIOR_INFLUENCE,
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
