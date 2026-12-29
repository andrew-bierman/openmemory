import { describe, expect, test } from "bun:test";
import { DEFAULT_MEMORY_LAB_CONFIG } from "@openmemory/core";
import {
  computeTunedConfigDiff,
  filterEdgesByMinWeight,
  formatSuggestedActionLabel,
  getFilteredReviewCandidates,
  parseColabPatchJson,
} from "./colab-patch-model";

describe("parseColabPatchJson", () => {
  test("parses edges, reviewQueue, clusterSummaries, summary, evalReport, and tunedConfig", () => {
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
          decayComparison: {
            best: { decayModel: "fademem", halfLifeDays: 90 },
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
    expect(parsed.summary?.modularity).toBe(0.61);
    expect(parsed.evalReport?.mrrDelta).toBe(0.07);
    expect(parsed.evalReport?.bestDecayModel).toBe("fademem");
    expect(parsed.evalReport?.bestDecayHalfLifeDays).toBe(90);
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
      currentValue: DEFAULT_MEMORY_LAB_CONFIG.retrieval.semanticWeight.toFixed(2),
      nextValue: "0.60",
    });
  });

  test("formatSuggestedActionLabel returns readable labels", () => {
    expect(formatSuggestedActionLabel("merge_keep_newer")).toBe("Keep newer");
    expect(formatSuggestedActionLabel("supersede_older")).toBe(
      "Supersede older",
    );
    expect(formatSuggestedActionLabel(undefined)).toBe("Review");
  });
});
