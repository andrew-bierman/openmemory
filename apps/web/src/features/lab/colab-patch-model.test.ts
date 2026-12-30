import { describe, expect, test } from "bun:test";
import { DEFAULT_MEMORY_LAB_CONFIG } from "@openmemory/core";
import {
  auditColabPatchQuality,
  buildFilteredPatchJson,
  buildMemoryLabConfigFromLeaderboard,
  buildSemanticMapPoints,
  computeTunedConfigDiff,
  diffColabPatches,
  filterEdgesByMinWeight,
  formatSuggestedActionLabel,
  getFilteredReviewCandidates,
  parseColabPatchJson,
} from "./colab-patch-model";

describe("parseColabPatchJson", () => {
  test("parses edges, reviewQueue, clusters, projections, summary, evalReport leaderboard, and tunedConfig", () => {
    const parsed = parseColabPatchJson(
      JSON.stringify({
        version: 1,
        generatedAt: "2026-12-29T18:00:00Z",
        bulkEdgesPayload: {
          edges: [
            {
              sourceId: "mem_1",
              targetId: "mem_2",
              relationship: "relates_to",
              weight: 0.9,
            },
            {
              sourceId: "mem_2",
              targetId: "mem_3",
              relationship: "relates_to",
              weight: 0.62,
            },
          ],
        },
        reviewQueue: {
          mergeCandidates: [
            {
              sourceId: "mem_1",
              targetId: "mem_2",
              similarity: 0.94,
              tokenJaccard: 0.88,
              kind: "merge_duplicate",
              reason: "high semantic overlap with consistent polarity",
              newerId: "mem_2",
              olderId: "mem_1",
              suggestedAction: "merge_keep_newer",
            },
          ],
          contradictionCandidates: [
            {
              sourceId: "mem_1",
              targetId: "mem_3",
              similarity: 0.81,
              kind: "contradiction_flag",
              reason: "temporal replacement (migrated)",
              signals: ["supersession:migrated"],
              newerId: "mem_3",
              olderId: "mem_1",
              suggestedAction: "supersede_older",
            },
          ],
        },
        clusterSummaries: [
          {
            clusterId: "cluster_01",
            label: "tooling · bun · typescript",
            size: 3,
            memberIds: ["mem_1", "mem_2", "mem_3"],
            medoidId: "mem_1",
            medoidPreview: "Prefer Bun over Node for all TypeScript scripts",
            dominantType: "preference",
            topTerms: ["tooling", "bun", "typescript"],
            cohesion: 0.86,
            centroid2d: [0.25, -0.5],
          },
        ],
        projections: {
          mem_1: [-1, 0.5],
          mem_2: [0, 0],
          mem_3: [1, -0.5],
          mem_bad: ["oops"],
        },
        summary: {
          activeMemories: 10,
          suggestedEdges: 2,
          clusterCount: 1,
          modularity: 0.61,
        },
        evalReport: {
          evalCaseCount: 8,
          selfSupervised: true,
          metric: "composite",
          bestMrr: 0.92,
          bestNdcgAt10: 0.94,
          bestRecallAt5: 0.89,
          baselineMrr: 0.85,
          mrrDelta: 0.07,
          leaderboard: [
            {
              semanticWeight: 0.55,
              keywordWeight: 0.2,
              graphWeight: 0.25,
              hopDepth: 2,
              decayModel: "fademem",
              decayHalfLifeDays: 45,
              mrr: 0.92,
              ndcgAt10: 0.94,
              recallAt5: 0.89,
              compositeScore: 0.9225,
            },
          ],
          decayComparison: {
            best: { decayModel: "fademem", halfLifeDays: 90 },
            ageBuckets: {
              recent_0_7d: 4,
              mid_8_30d: 3,
              aged_31d_plus: 3,
              unknown: 0,
            },
          },
        },
        tunedConfig: {
          version: 1,
          preset: "custom",
          evolution: { decayModel: "act_r", decayHalfLifeDays: 90 },
          retrieval: { semanticWeight: 0.6, hopDepth: 3 },
        },
        bestMrr: 0.92,
      }),
    );

    expect(parsed.edges).toHaveLength(2);
    expect(parsed.mergeCandidates).toHaveLength(1);
    expect(parsed.mergeCandidates[0]?.newerId).toBe("mem_2");
    expect(parsed.contradictionCandidates[0]?.signals).toEqual([
      "supersession:migrated",
    ]);
    expect(parsed.clusterSummaries).toHaveLength(1);
    expect(parsed.clusterSummaries[0]?.centroid2d).toEqual([0.25, -0.5]);
    expect(Object.keys(parsed.projections)).toEqual([
      "mem_1",
      "mem_2",
      "mem_3",
    ]);
    expect(parsed.summary?.modularity).toBe(0.61);
    expect(parsed.evalReport?.mrrDelta).toBe(0.07);
    expect(parsed.evalReport?.bestDecayModel).toBe("fademem");
    expect(parsed.evalReport?.bestDecayHalfLifeDays).toBe(90);
    expect(parsed.evalReport?.leaderboard).toHaveLength(1);
    expect(parsed.evalReport?.ageBuckets?.recent_0_7d).toBe(4);
    expect(parsed.bestMrr).toBe(0.92);
  });

  test("rejects invalid JSON and missing fields", () => {
    expect(() => parseColabPatchJson("{")).toThrow(/valid JSON/);
    expect(() => parseColabPatchJson('{"version":2}')).toThrow(/version: 1/);
    expect(() => parseColabPatchJson('{"version":1}')).toThrow(
      /bulkEdgesPayload\.edges/,
    );
    expect(() =>
      parseColabPatchJson(
        JSON.stringify({
          version: 1,
          bulkEdgesPayload: { edges: [{ sourceId: "m1" }] },
        }),
      ),
    ).toThrow(/sourceId, targetId, and relationship/);
  });

  test("skips malformed review candidates and preserves edge metadata", () => {
    const parsed = parseColabPatchJson(
      JSON.stringify({
        version: 1,
        bulkEdgesPayload: {
          edges: [
            {
              sourceId: "m1",
              targetId: "m2",
              relationship: "relates_to",
              metadata: { origin: "colab_ml" },
            },
          ],
        },
        reviewQueue: {
          mergeCandidates: [
            { sourceId: "m1" },
            { sourceId: "m1", targetId: "m2", similarity: "bad" },
          ],
        },
      }),
    );

    expect(parsed.edges[0]?.metadata).toEqual({ origin: "colab_ml" });
    expect(parsed.mergeCandidates).toEqual([
      { sourceId: "m1", targetId: "m2", similarity: 0, kind: "review" },
    ]);
  });
});

describe("colab patch studio helpers", () => {
  test("filterEdgesByMinWeight filters edges using default weight 1 when omitted", () => {
    const edges = [
      { sourceId: "a", targetId: "b", relationship: "relates_to", weight: 0.9 },
      { sourceId: "b", targetId: "c", relationship: "relates_to", weight: 0.6 },
      { sourceId: "c", targetId: "d", relationship: "relates_to" },
    ];
    expect(filterEdgesByMinWeight(edges, 0.75)).toHaveLength(2);
    expect(filterEdgesByMinWeight(edges, 0.95)).toHaveLength(1);
  });

  test("getFilteredReviewCandidates filters by kind, search query, and dismissed IDs", () => {
    const patch = {
      mergeCandidates: [
        {
          sourceId: "mem_bun_1",
          targetId: "mem_bun_2",
          similarity: 0.95,
          kind: "merge_duplicate",
          reason: "high overlap",
        },
      ],
      contradictionCandidates: [
        {
          sourceId: "mem_db_old",
          targetId: "mem_db_new",
          similarity: 0.78,
          kind: "contradiction_flag",
          reason: "temporal replacement (migrated)",
          signals: ["supersession:migrated"],
        },
      ],
    };

    expect(
      getFilteredReviewCandidates(patch, {
        dismissedIds: new Set(),
        filter: "all",
        query: "",
      }),
    ).toHaveLength(2);

    expect(
      getFilteredReviewCandidates(patch, {
        dismissedIds: new Set(),
        filter: "contradiction",
        query: "migrated",
      }),
    ).toHaveLength(1);

    expect(
      getFilteredReviewCandidates(patch, {
        dismissedIds: new Set(["merge:mem_bun_1:mem_bun_2"]),
        filter: "merge",
        query: "",
      }),
    ).toHaveLength(0);
  });

  test("computeTunedConfigDiff reports only changed retrieval and evolution fields", () => {
    const diff = computeTunedConfigDiff(DEFAULT_MEMORY_LAB_CONFIG, {
      version: 1,
      preset: "custom",
      retrieval: {
        semanticWeight: 0.6,
        keywordWeight: DEFAULT_MEMORY_LAB_CONFIG.retrieval.keywordWeight,
        hopDepth: 3,
      },
      evolution: {
        decayModel: "act_r",
        decayHalfLifeDays: 120,
      },
    });
    expect(diff.map((row) => row.field)).toEqual([
      "semanticWeight",
      "hopDepth",
      "decayModel",
      "decayHalfLifeDays",
    ]);
    expect(diff[0]).toMatchObject({
      currentValue:
        DEFAULT_MEMORY_LAB_CONFIG.retrieval.semanticWeight.toFixed(2),
      nextValue: "0.60",
    });
  });

  test("buildSemanticMapPoints normalizes 2D projections and marks cluster medoids", () => {
    const points = buildSemanticMapPoints({
      clusterSummaries: [
        {
          clusterId: "cluster_01",
          label: "tooling · bun",
          size: 2,
          memberIds: ["a", "b"],
          medoidId: "a",
          medoidPreview: "Prefer Bun",
          dominantType: "preference",
          topTerms: ["bun"],
          cohesion: 0.9,
        },
      ],
      projections: {
        a: [-1, -1],
        b: [1, 1],
        orphan: [0, 0],
      },
    });
    expect(points).toHaveLength(3);
    const ptA = points.find((p) => p.id === "a")!;
    const ptB = points.find((p) => p.id === "b")!;
    const ptO = points.find((p) => p.id === "orphan")!;
    expect(ptA.isMedoid).toBe(true);
    expect(ptB.isMedoid).toBe(false);
    expect(ptO.clusterId).toBeNull();
    expect(ptA.svgX).toBeLessThan(ptB.svgX);
    expect(ptA.svgY).toBeGreaterThan(ptB.svgY);
  });

  test("buildMemoryLabConfigFromLeaderboard and buildFilteredPatchJson produce valid v1 payloads", () => {
    const cfg = buildMemoryLabConfigFromLeaderboard({
      semanticWeight: 0.55,
      keywordWeight: 0.2,
      graphWeight: 0.25,
      hopDepth: 3,
      decayModel: "fademem",
      decayHalfLifeDays: 90,
      mrr: 0.95,
      ndcgAt10: 0.96,
      recallAt5: 0.9,
      compositeScore: 0.94,
    });
    expect(cfg.version).toBe(1);
    expect((cfg.retrieval as Record<string, unknown>).hopDepth).toBe(3);

    const parsed = parseColabPatchJson(
      JSON.stringify({
        version: 1,
        bulkEdgesPayload: {
          edges: [
            { sourceId: "a", targetId: "b", relationship: "relates_to", weight: 0.9 },
            { sourceId: "b", targetId: "c", relationship: "relates_to", weight: 0.55 },
          ],
        },
        reviewQueue: {
          mergeCandidates: [
            { sourceId: "a", targetId: "b", similarity: 0.92, kind: "merge_duplicate" },
          ],
          contradictionCandidates: [],
        },
      }),
    );

    const filteredJson = buildFilteredPatchJson(parsed, {
      minEdgeWeight: 0.75,
      dismissedIds: new Set(["merge:a:b"]),
    });
    const reparsed = parseColabPatchJson(filteredJson);
    expect(reparsed.edges).toHaveLength(1);
    expect(reparsed.mergeCandidates).toHaveLength(0);
  });

  test("formatSuggestedActionLabel returns readable labels", () => {
    expect(formatSuggestedActionLabel("merge_keep_newer")).toBe("Keep newer");
    expect(formatSuggestedActionLabel("supersede_older")).toBe(
      "Supersede older",
    );
    expect(formatSuggestedActionLabel(undefined)).toBe("Review");
  });

  test("auditColabPatchQuality computes confidence buckets, cross-cluster bridges, and hygiene issues", () => {
    const patch = {
      clusterSummaries: [
        {
          clusterId: "cluster_01",
          label: "tooling",
          size: 2,
          memberIds: ["a", "b"],
          medoidId: "a",
          medoidPreview: "A",
          dominantType: "fact",
          topTerms: ["bun"],
          cohesion: 0.9,
        },
        {
          clusterId: "cluster_02",
          label: "cloudflare",
          size: 1,
          memberIds: ["c"],
          medoidId: "c",
          medoidPreview: "C",
          dominantType: "fact",
          topTerms: ["d1"],
          cohesion: 0.85,
        },
      ],
    };

    const cleanAudit = auditColabPatchQuality(patch, [
      { sourceId: "a", targetId: "b", relationship: "relates_to", weight: 0.88 },
      { sourceId: "b", targetId: "c", relationship: "supports", weight: 0.72 },
      { sourceId: "a", targetId: "d", relationship: "relates_to", weight: 0.58 },
    ]);
    expect(cleanAudit.hygieneStatus).toBe("clean");
    expect(cleanAudit.validEdgeCount).toBe(3);
    expect(cleanAudit.uniqueNodesTouched).toBe(4);
    expect(cleanAudit.crossClusterBridgeCount).toBe(1);
    expect(cleanAudit.weightBuckets).toEqual({ high: 1, low: 1, medium: 1 });
    expect(cleanAudit.relationshipCounts).toEqual([
      { count: 2, relationship: "relates_to" },
      { count: 1, relationship: "supports" },
    ]);

    const dirtyAudit = auditColabPatchQuality(patch, [
      { sourceId: "a", targetId: "a", relationship: "relates_to", weight: 0.9 },
      { sourceId: "a", targetId: "b", relationship: "relates_to", weight: 0.85 },
      { sourceId: "b", targetId: "a", relationship: "relates_to", weight: 1.2 },
    ]);
    expect(dirtyAudit.hygieneStatus).toBe("warnings");
    expect(dirtyAudit.selfLoopCount).toBe(1);
    expect(dirtyAudit.duplicateEdgeCount).toBe(1);
    expect(dirtyAudit.outOfRangeWeightCount).toBe(1);
    expect(dirtyAudit.validEdgeCount).toBe(1);
    expect(dirtyAudit.issues).toHaveLength(3);
  });

  test("diffColabPatches tracks edge churn, resolved queue items, and modularity/MRR deltas", () => {
    const baseline = parseColabPatchJson(
      JSON.stringify({
        version: 1,
        bulkEdgesPayload: {
          edges: [
            { sourceId: "a", targetId: "b", relationship: "relates_to", weight: 0.8 },
            { sourceId: "b", targetId: "c", relationship: "supports", weight: 0.75 },
          ],
        },
        reviewQueue: {
          mergeCandidates: [
            { sourceId: "m1", targetId: "m2", similarity: 0.93, kind: "merge_duplicate" },
          ],
          contradictionCandidates: [
            { sourceId: "c1", targetId: "c2", similarity: 0.7, kind: "contradiction_flag" },
          ],
        },
        summary: { clusterCount: 2, modularity: 0.42 },
        bestMrr: 0.81,
      }),
    );

    const current = parseColabPatchJson(
      JSON.stringify({
        version: 1,
        bulkEdgesPayload: {
          edges: [
            // Reversed orientation of a<->b should count as retained
            { sourceId: "b", targetId: "a", relationship: "relates_to", weight: 0.82 },
            { sourceId: "c", targetId: "d", relationship: "relates_to", weight: 0.86 },
          ],
        },
        reviewQueue: {
          mergeCandidates: [],
          contradictionCandidates: [
            { sourceId: "c1", targetId: "c2", similarity: 0.7, kind: "contradiction_flag" },
            { sourceId: "c3", targetId: "c4", similarity: 0.68, kind: "contradiction_flag" },
          ],
        },
        summary: { clusterCount: 3, modularity: 0.56 },
        evalReport: { bestMrr: 0.92, leaderboard: [] },
      }),
    );

    const diff = diffColabPatches(baseline, current);
    expect(diff.retainedEdgeCount).toBe(1);
    expect(diff.addedEdges).toHaveLength(1);
    expect(diff.addedEdges[0]?.sourceId).toBe("c");
    expect(diff.removedEdges).toHaveLength(1);
    expect(diff.removedEdges[0]?.targetId).toBe("c");
    expect(diff.resolvedMergeCount).toBe(1);
    expect(diff.newMergeCount).toBe(0);
    expect(diff.resolvedContradictionCount).toBe(0);
    expect(diff.newContradictionCount).toBe(1);
    expect(diff.modularityDelta).toBe(0.14);
    expect(diff.mrrDelta).toBe(0.11);
    expect(diff.clusterCountDelta).toBe(1);
  });
});
