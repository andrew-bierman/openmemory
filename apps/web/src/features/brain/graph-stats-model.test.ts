import { describe, expect, test } from "bun:test";
import type { GraphStats } from "@openmemory/client";
import { formatExportBytes, summarizeGraphStats } from "./graph-stats-model";

function makeStats(overrides: Partial<GraphStats> = {}): GraphStats {
  return {
    totalMemories: 40,
    activeMemories: 30,
    historicalMemories: 8,
    forgottenMemories: 2,
    totalEdges: 36,
    relationshipCount: 3,
    relationshipDistribution: [
      {
        relationship: "relates_to",
        label: "Relates to",
        category: "similarity",
        count: 20,
        averageWeight: 0.78,
      },
      {
        relationship: "supports",
        label: "Supports",
        category: "causal",
        count: 10,
        averageWeight: 0.84,
      },
      {
        relationship: "replaces",
        label: "Replaces",
        category: "versioning",
        count: 6,
        averageWeight: 0.9,
      },
    ],
    graphDensity: 0.083,
    entityCount: 14,
    tagCount: 19,
    generatedAt: "2026-12-29T18:00:00Z",
    ...overrides,
  };
}

describe("summarizeGraphStats", () => {
  test("computes active/historical ratios, average degree, connectivity tier, and breakdowns", () => {
    const insight = summarizeGraphStats(makeStats());
    expect(insight.activeRatioPercent).toBe(75);
    expect(insight.historicalRatioPercent).toBe(20);
    expect(insight.averageDegree).toBeCloseTo(2.4, 4);
    expect(insight.connectivityTier).toBe("balanced");
    expect(insight.connectivityLabel).toBe("Balanced");
    expect(insight.densityPercent).toBe(8);
    expect(insight.topRelationships).toHaveLength(3);
    expect(insight.topRelationships[0]).toMatchObject({
      relationship: "relates_to",
      sharePercent: 56,
      barPercent: 100,
    });
    expect(insight.categoryTotals).toEqual([
      { category: "similarity", count: 20, sharePercent: 56 },
      { category: "causal", count: 10, sharePercent: 28 },
      { category: "versioning", count: 6, sharePercent: 17 },
    ]);
  });

  test("classifies empty, sparse, and dense graphs accurately", () => {
    expect(
      summarizeGraphStats(
        makeStats({
          totalMemories: 0,
          activeMemories: 0,
          historicalMemories: 0,
          totalEdges: 0,
          graphDensity: 0,
          relationshipDistribution: [],
        }),
      ).connectivityTier,
    ).toBe("empty");

    expect(
      summarizeGraphStats(
        makeStats({ activeMemories: 20, totalEdges: 5 }),
      ).connectivityTier,
    ).toBe("sparse");

    expect(
      summarizeGraphStats(
        makeStats({ activeMemories: 10, totalEdges: 30, graphDensity: 0.67 }),
      ).connectivityTier,
    ).toBe("dense");
  });
});

describe("formatExportBytes", () => {
  test("formats bytes, kilobytes, and megabytes cleanly", () => {
    expect(formatExportBytes(0)).toBe("0 B");
    expect(formatExportBytes(-10)).toBe("0 B");
    expect(formatExportBytes(512)).toBe("512 B");
    expect(formatExportBytes(1536)).toBe("1.5 KB");
    expect(formatExportBytes(2 * 1024 * 1024)).toBe("2.00 MB");
  });
});
