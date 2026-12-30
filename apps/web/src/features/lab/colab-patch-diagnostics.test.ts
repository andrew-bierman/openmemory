import { describe, expect, test } from "bun:test";
import {
  buildColabPatchMarkdownReport,
  buildEdgeWeightHistogram,
  buildFocusedPointNeighborhood,
} from "./colab-patch-diagnostics";
import {
  auditColabPatchQuality,
  buildSemanticMapPoints,
  diffColabPatches,
  parseColabPatchJson,
} from "./colab-patch-model";

const SAMPLE_PATCH = parseColabPatchJson(
  JSON.stringify({
    version: 1,
    generatedAt: "2026-12-30T00:00:00Z",
    bulkEdgesPayload: {
      edges: [
        {
          sourceId: "m1",
          targetId: "m2",
          relationship: "relates_to",
          weight: 0.92,
        },
        {
          sourceId: "m2",
          targetId: "m3",
          relationship: "supports",
          weight: 0.77,
        },
        {
          sourceId: "m1",
          targetId: "m3",
          relationship: "relates_to",
          weight: 0.56,
        },
        {
          sourceId: "m3",
          targetId: "m4",
          relationship: "relates_to",
          weight: 0.42,
        },
      ],
    },
    reviewQueue: {
      mergeCandidates: [
        {
          sourceId: "m1",
          targetId: "m2",
          similarity: 0.94,
          kind: "merge_duplicate",
          reason: "high overlap",
        },
      ],
      contradictionCandidates: [
        {
          sourceId: "m3",
          targetId: "m4",
          similarity: 0.71,
          kind: "contradiction_flag",
          reason: "opposing directive",
        },
      ],
    },
    clusterSummaries: [
      {
        clusterId: "c1",
        label: "Runtime & CI",
        size: 2,
        memberIds: ["m1", "m2"],
        medoidId: "m1",
        medoidPreview: "Use bun test",
        dominantType: "procedure",
        topTerms: ["bun", "test"],
        cohesion: 0.88,
      },
      {
        clusterId: "c2",
        label: "Database",
        size: 2,
        memberIds: ["m3", "m4"],
        medoidId: "m3",
        medoidPreview: "SQLite WAL",
        dominantType: "fact",
        topTerms: ["sqlite", "wal"],
        cohesion: 0.81,
      },
    ],
    projections: {
      m1: [0, 0],
      m2: [1, 0.2],
      m3: [5, 5],
      m4: [5.5, 4.8],
    },
    summary: {
      modularity: 0.412,
    },
    evalReport: {
      bestMrr: 0.865,
      mrrDelta: 0.085,
      leaderboard: [
        {
          semanticWeight: 0.5,
          keywordWeight: 0.2,
          graphWeight: 0.3,
          hopDepth: 2,
          decayModel: "fademem",
          decayHalfLifeDays: 45,
          mrr: 0.865,
          ndcgAt10: 0.91,
          recallAt5: 0.95,
          compositeScore: 0.89,
        },
      ],
    },
  }),
);

describe("colab-patch-diagnostics", () => {
  test("builds 10-bin edge weight histogram with underflow and threshold splits", () => {
    const hist = buildEdgeWeightHistogram(SAMPLE_PATCH.edges, 0.75);
    expect(hist.totalEdges).toBe(4);
    expect(hist.retainedEdges).toBe(2);
    expect(hist.prunedEdges).toBe(2);
    // 1 underflow bin (<0.50) + 10 regular bins (0.50..1.00)
    expect(hist.bins.length).toBe(11);
    expect(hist.bins[0]?.id).toBe("bin-underflow");
    expect(hist.bins[0]?.prunedCount).toBe(1);
    const totalCounted = hist.bins.reduce((acc, b) => acc + b.count, 0);
    expect(totalCounted).toBe(4);
    expect(hist.thresholdPct).toBeGreaterThan(50);
    expect(hist.thresholdPct).toBeLessThan(60);
  });

  test("omits underflow bin when all edges have weight >= 0.50", () => {
    const highEdges = SAMPLE_PATCH.edges.filter((e) => (e.weight ?? 1) >= 0.5);
    const hist = buildEdgeWeightHistogram(highEdges, 0.6);
    expect(hist.bins.length).toBe(10);
    expect(hist.bins[0]?.id).toBe("bin-0.50");
    expect(hist.retainedEdges).toBe(2);
    expect(hist.prunedEdges).toBe(1);
  });

  test("computes focused point neighborhood and cross-cluster bridge counts", () => {
    const points = buildSemanticMapPoints(SAMPLE_PATCH);
    const pointById = new Map(points.map((pt) => [pt.id, pt]));
    const neighborhood = buildFocusedPointNeighborhood(
      "m1",
      SAMPLE_PATCH.edges,
      pointById,
    );
    expect(neighborhood).not.toBeNull();
    expect(neighborhood?.degree).toBe(2);
    expect(neighborhood?.bridgeCount).toBe(1);
    // Sorted by descending edge weight: m2 (0.92, intra) then m3 (0.56, bridge)
    expect(neighborhood?.neighbors[0]?.id).toBe("m2");
    expect(neighborhood?.neighbors[0]?.isBridge).toBe(false);
    expect(neighborhood?.neighbors[1]?.id).toBe("m3");
    expect(neighborhood?.neighbors[1]?.isBridge).toBe(true);
  });

  test("builds executive Markdown diagnostic report respecting dismissed items and diff", () => {
    const baseline = parseColabPatchJson(
      JSON.stringify({
        version: 1,
        bulkEdgesPayload: { edges: [] },
        summary: { modularity: 0.35 },
        bestMrr: 0.78,
      }),
    );
    const filtered = SAMPLE_PATCH.edges.filter((e) => (e.weight ?? 1) >= 0.55);
    const audit = auditColabPatchQuality(SAMPLE_PATCH, filtered);
    const diff = diffColabPatches(baseline, SAMPLE_PATCH);
    const md = buildColabPatchMarkdownReport(SAMPLE_PATCH, audit, diff, {
      baselineLabel: "prev-patch.json",
      dismissedIds: new Set(["merge:m1:m2"]),
      minEdgeWeight: 0.55,
    });

    expect(md).toContain("# OpenMemory Colab ML Patch Diagnostic Report");
    expect(md).toContain("3 of 4 latent edges selected");
    expect(md).toContain("0 merge(s), 1 contradiction(s) (1 dismissed)");
    expect(md).toContain("## Snapshot Diff (vs prev-patch.json)");
    expect(md).toContain("## Semantic Clusters");
    expect(md).toContain("Runtime & CI");
    expect(md).toContain("## Retrieval Leaderboard (Top 5)");
    expect(md).toContain("**[Contradiction]** `m3` ↔ `m4`");
    expect(md).not.toContain("**[Merge]** `m1` ↔ `m2`");
  });
});
