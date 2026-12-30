import { describe, expect, test } from "vitest";
import {
  type ActiveLearningLabel,
  buildActiveLearningLabelsExportJson,
  buildActiveLearningPairKey,
  buildActiveLearningQueueFromPatch,
  calibrateActiveLearningThresholds,
  parseActiveLearningQueueJson,
} from "./colab-active-learning-model";

describe("parseActiveLearningQueueJson", () => {
  test("parses full sample_active_learning_pairs payload and deduplicates pairs", () => {
    const parsed = parseActiveLearningQueueJson(
      JSON.stringify({
        evaluatedPairs: 42,
        queue: [
          {
            sourceId: "m2",
            targetId: "m1",
            cosineSimilarity: 0.81,
            tokenJaccard: 0.62,
            hasConflictCue: false,
            sourcePreview: "Use Bun for scripts",
            targetPreview: "Always run Bun scripts",
            uncertaintyScore: 0.94,
            samplingStratum: "duplicate_boundary",
            labelPrompt: "Merge or keep distinct?",
          },
          {
            sourceId: "m1",
            targetId: "m2",
            cosineSimilarity: 0.81,
            uncertaintyScore: 0.5,
          },
          {
            sourceId: "m3",
            targetId: "m4",
            similarity: 0.52,
            samplingStratum: "contradiction_boundary",
            uncertaintyScore: 0.87,
          },
        ],
      }),
    );

    expect(parsed.source).toBe("uploaded");
    expect(parsed.evaluatedPairs).toBe(42);
    expect(parsed.selectedCount).toBe(2);
    expect(parsed.queue[0]?.sourceId).toBe("m2");
    expect(parsed.queue[0]?.uncertaintyScore).toBe(0.94);
    expect(parsed.stratumCounts).toEqual({
      contradiction_boundary: 1,
      duplicate_boundary: 1,
    });
  });

  test("rejects malformed JSON or empty queues", () => {
    expect(() => parseActiveLearningQueueJson("not-json")).toThrow(/valid JSON/);
    expect(() => parseActiveLearningQueueJson("{}")).toThrow(/queue array/);
    expect(() => parseActiveLearningQueueJson("[]")).toThrow(/No valid/);
  });
});

describe("buildActiveLearningQueueFromPatch", () => {
  test("synthesizes deduplicated queue from patch merge & contradiction candidates", () => {
    const queue = buildActiveLearningQueueFromPatch({
      mergeCandidates: [
        {
          sourceId: "a",
          targetId: "b",
          similarity: 0.85,
          kind: "duplicate",
          tokenJaccard: 0.72,
        },
        {
          sourceId: "c",
          targetId: "d",
          similarity: 0.61,
          kind: "duplicate",
        },
      ],
      contradictionCandidates: [
        {
          sourceId: "c",
          targetId: "d",
          similarity: 0.61,
          kind: "contradiction",
          reason: "antonym conflict",
        },
      ],
    });

    expect(queue.source).toBe("patch");
    expect(queue.selectedCount).toBe(2);
    expect(queue.stratumCounts).toEqual({
      contradiction_boundary: 1,
      duplicate_boundary: 1,
    });
  });
});

describe("calibrateActiveLearningThresholds", () => {
  const queue = parseActiveLearningQueueJson(
    JSON.stringify([
      { sourceId: "a1", targetId: "a2", cosineSimilarity: 0.91 },
      { sourceId: "b1", targetId: "b2", cosineSimilarity: 0.78 },
      { sourceId: "c1", targetId: "c2", cosineSimilarity: 0.76 },
      { sourceId: "d1", targetId: "d2", cosineSimilarity: 0.42 },
      { sourceId: "e1", targetId: "e2", cosineSimilarity: 0.65 },
    ]),
  ).queue;

  test("finds exact midpoint threshold separating 0.76 negative from 0.78 positive", () => {
    const labels = new Map<string, ActiveLearningLabel>([
      [buildActiveLearningPairKey("a1", "a2"), "duplicate"],
      [buildActiveLearningPairKey("b1", "b2"), "duplicate"],
      [buildActiveLearningPairKey("c1", "c2"), "distinct"],
      [buildActiveLearningPairKey("d1", "d2"), "distinct"],
      [buildActiveLearningPairKey("e1", "e2"), "skip"],
    ]);

    const result = calibrateActiveLearningThresholds(queue, labels, "duplicate");
    expect(result.status).toBe("ready");
    expect(result.labeledCount).toBe(4);
    expect(result.skippedCount).toBe(1);
    expect(result.rocAuc).toBe(1);
    expect(result.prAuc).toBe(1);
    expect(result.recommendedF1.f1).toBe(1);
    expect(result.recommendedF1.threshold).toBeGreaterThan(0.76);
    expect(result.recommendedF1.threshold).toBeLessThanOrEqual(0.78);
    expect(result.recommendedSafe.precision).toBe(1);
  });

  test("returns needs_labels when only one class has been labeled", () => {
    const labels = new Map<string, ActiveLearningLabel>([
      [buildActiveLearningPairKey("a1", "a2"), "duplicate"],
    ]);
    const result = calibrateActiveLearningThresholds(queue, labels, "duplicate");
    expect(result.status).toBe("needs_labels");
    expect(result.positiveCount).toBe(1);
    expect(result.negativeCount).toBe(0);
  });

  test("exports Colab-compatible labeledPairs JSON excluding skipped items", () => {
    const labels = new Map<string, ActiveLearningLabel>([
      [buildActiveLearningPairKey("a1", "a2"), "duplicate"],
      [buildActiveLearningPairKey("d1", "d2"), "distinct"],
      [buildActiveLearningPairKey("e1", "e2"), "skip"],
    ]);
    const cal = calibrateActiveLearningThresholds(queue, labels, "duplicate");
    const exported = JSON.parse(
      buildActiveLearningLabelsExportJson(queue, labels, cal),
    ) as {
      version: number;
      labeledCount: number;
      calibrationSummary: { rocAuc: number; recommendedThresholdF1: number };
      labeledPairs: Array<{ sourceId: string; label: string }>;
    };

    expect(exported.version).toBe(1);
    expect(exported.labeledCount).toBe(2);
    expect(exported.calibrationSummary.rocAuc).toBe(1);
    expect(exported.labeledPairs.map((p) => p.label).sort()).toEqual([
      "distinct",
      "duplicate",
    ]);
  });
});
