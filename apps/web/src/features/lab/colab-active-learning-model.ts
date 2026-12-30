import type {
  ColabReviewCandidate,
  ParsedColabPatch,
} from "./colab-patch-model";

export type ActiveLearningStratum =
  | "duplicate_boundary"
  | "contradiction_boundary"
  | "lexical_semantic_disagreement"
  | "patch_review";

export type ActiveLearningLabel =
  | "duplicate"
  | "contradiction"
  | "distinct"
  | "skip";

export type ActiveLearningPositiveTarget = "duplicate" | "contradiction";

export type ActiveLearningQueueItem = {
  pairKey: string;
  sourceId: string;
  targetId: string;
  cosineSimilarity: number;
  tokenJaccard?: number;
  hasConflictCue?: boolean;
  sourcePreview?: string;
  targetPreview?: string;
  uncertaintyScore: number;
  samplingStratum: ActiveLearningStratum;
  labelPrompt?: string;
};

export type ParsedActiveLearningQueue = {
  source: "uploaded" | "patch";
  evaluatedPairs: number;
  selectedCount: number;
  meanUncertainty: number;
  stratumCounts: Record<string, number>;
  queue: ActiveLearningQueueItem[];
};

export type CalibrationThresholdMetrics = {
  threshold: number;
  precision: number;
  recall: number;
  f1: number;
  f05: number;
  tp: number;
  fp: number;
  fn: number;
  tn: number;
};

export type ActiveLearningCalibration = {
  positiveLabel: ActiveLearningPositiveTarget;
  status: "needs_labels" | "ready";
  labeledCount: number;
  positiveCount: number;
  negativeCount: number;
  skippedCount: number;
  rocAuc: number;
  prAuc: number;
  recommendedF1: CalibrationThresholdMetrics;
  recommendedSafe: CalibrationThresholdMetrics;
};

const VALID_STRATA = new Set<ActiveLearningStratum>([
  "duplicate_boundary",
  "contradiction_boundary",
  "lexical_semantic_disagreement",
  "patch_review",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readFiniteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

function readNonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : undefined;
}

export function buildActiveLearningPairKey(
  sourceId: string,
  targetId: string,
): string {
  return sourceId <= targetId
    ? `${sourceId}\u0000${targetId}`
    : `${targetId}\u0000${sourceId}`;
}

function normalizeStratum(raw: unknown): ActiveLearningStratum {
  if (
    typeof raw === "string" &&
    VALID_STRATA.has(raw as ActiveLearningStratum)
  ) {
    return raw as ActiveLearningStratum;
  }
  return "patch_review";
}

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

function summarizeQueue(
  queue: ActiveLearningQueueItem[],
  source: "uploaded" | "patch",
  evaluatedPairs?: number,
): ParsedActiveLearningQueue {
  const stratumCounts: Record<string, number> = {};
  let uncertaintySum = 0;
  for (const item of queue) {
    stratumCounts[item.samplingStratum] =
      (stratumCounts[item.samplingStratum] ?? 0) + 1;
    uncertaintySum += item.uncertaintyScore;
  }
  return {
    source,
    evaluatedPairs: evaluatedPairs ?? queue.length,
    selectedCount: queue.length,
    meanUncertainty:
      queue.length > 0 ? round4(uncertaintySum / queue.length) : 0,
    stratumCounts,
    queue,
  };
}

export function parseActiveLearningQueueJson(
  rawJson: string,
): ParsedActiveLearningQueue {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new Error("Active-learning queue must be valid JSON.");
  }

  let rawItems: unknown;
  let evaluatedPairs: number | undefined;
  if (Array.isArray(parsed)) {
    rawItems = parsed;
  } else if (isRecord(parsed) && Array.isArray(parsed.queue)) {
    rawItems = parsed.queue;
    evaluatedPairs = readFiniteNumber(parsed.evaluatedPairs);
  } else {
    throw new Error(
      "Active-learning queue JSON must be an array or an object with a queue array.",
    );
  }

  const seen = new Set<string>();
  const items: ActiveLearningQueueItem[] = [];
  for (const entry of rawItems as unknown[]) {
    if (!isRecord(entry)) continue;
    const sourceId = readNonEmptyString(entry.sourceId);
    const targetId = readNonEmptyString(entry.targetId);
    const cosine =
      readFiniteNumber(entry.cosineSimilarity) ??
      readFiniteNumber(entry.similarity);
    if (!sourceId || !targetId || sourceId === targetId || cosine === undefined) {
      continue;
    }
    const pairKey = buildActiveLearningPairKey(sourceId, targetId);
    if (seen.has(pairKey)) continue;
    seen.add(pairKey);

    const tokenJaccard = readFiniteNumber(entry.tokenJaccard);
    const uncertaintyScore =
      readFiniteNumber(entry.uncertaintyScore) ??
      round4(Math.exp(-(((cosine - 0.84) / 0.15) ** 2)));
    const sourcePreview = readNonEmptyString(entry.sourcePreview);
    const targetPreview = readNonEmptyString(entry.targetPreview);
    const labelPrompt = readNonEmptyString(entry.labelPrompt);

    items.push({
      pairKey,
      sourceId,
      targetId,
      cosineSimilarity: round4(Math.max(0, Math.min(1, cosine))),
      ...(tokenJaccard !== undefined
        ? { tokenJaccard: round4(Math.max(0, Math.min(1, tokenJaccard))) }
        : {}),
      ...(typeof entry.hasConflictCue === "boolean"
        ? { hasConflictCue: entry.hasConflictCue }
        : {}),
      ...(sourcePreview ? { sourcePreview } : {}),
      ...(targetPreview ? { targetPreview } : {}),
      uncertaintyScore: round4(Math.max(0, Math.min(1, uncertaintyScore))),
      samplingStratum: normalizeStratum(entry.samplingStratum),
      ...(labelPrompt ? { labelPrompt } : {}),
    });
  }

  if (items.length === 0) {
    throw new Error(
      "No valid active-learning pairs with sourceId, targetId, and similarity found.",
    );
  }

  items.sort(
    (a, b) =>
      b.uncertaintyScore - a.uncertaintyScore ||
      a.sourceId.localeCompare(b.sourceId) ||
      a.targetId.localeCompare(b.targetId),
  );
  return summarizeQueue(items, "uploaded", evaluatedPairs);
}

function candidateToQueueItem(
  candidate: ColabReviewCandidate,
  stratum: ActiveLearningStratum,
): ActiveLearningQueueItem {
  const anchor = stratum === "contradiction_boundary" ? 0.55 : 0.84;
  const uncertainty = round4(
    Math.exp(-(((candidate.similarity - anchor) / 0.16) ** 2)),
  );
  const prompt =
    candidate.reason ??
    (stratum === "contradiction_boundary"
      ? "Conflict signal detected — verify contradiction vs distinct facts."
      : "High semantic similarity — verify duplicate merge vs distinct memories.");

  return {
    pairKey: buildActiveLearningPairKey(candidate.sourceId, candidate.targetId),
    sourceId: candidate.sourceId,
    targetId: candidate.targetId,
    cosineSimilarity: round4(Math.max(0, Math.min(1, candidate.similarity))),
    ...(candidate.tokenJaccard !== undefined
      ? { tokenJaccard: round4(candidate.tokenJaccard) }
      : {}),
    hasConflictCue: stratum === "contradiction_boundary",
    uncertaintyScore: uncertainty,
    samplingStratum: stratum,
    labelPrompt: prompt,
  };
}

export function buildActiveLearningQueueFromPatch(
  patch: Pick<ParsedColabPatch, "mergeCandidates" | "contradictionCandidates">,
): ParsedActiveLearningQueue {
  const byKey = new Map<string, ActiveLearningQueueItem>();
  for (const candidate of patch.contradictionCandidates) {
    const item = candidateToQueueItem(candidate, "contradiction_boundary");
    byKey.set(item.pairKey, item);
  }
  for (const candidate of patch.mergeCandidates) {
    const item = candidateToQueueItem(candidate, "duplicate_boundary");
    if (!byKey.has(item.pairKey)) {
      byKey.set(item.pairKey, item);
    }
  }
  const items = Array.from(byKey.values()).sort(
    (a, b) =>
      b.uncertaintyScore - a.uncertaintyScore ||
      a.sourceId.localeCompare(b.sourceId) ||
      a.targetId.localeCompare(b.targetId),
  );
  return summarizeQueue(items, "patch", items.length);
}

function computeRocAndPrAuc(
  scored: ReadonlyArray<readonly [number, boolean]>,
): { prAuc: number; rocAuc: number } {
  let totalPos = 0;
  for (const [, isPos] of scored) {
    if (isPos) totalPos += 1;
  }
  const totalNeg = scored.length - totalPos;
  if (totalPos === 0 || totalNeg === 0) {
    return { prAuc: 0, rocAuc: 0 };
  }

  const ordered = [...scored].sort(
    (a, b) => b[0] - a[0] || Number(b[1]) - Number(a[1]),
  );

  let tp = 0;
  let fp = 0;
  let prevTpr = 0;
  let prevFpr = 0;
  let prevRec = 0;
  let rocAuc = 0;
  let prAuc = 0;

  for (const [, isPos] of ordered) {
    if (isPos) {
      tp += 1;
    } else {
      fp += 1;
    }
    const tpr = tp / totalPos;
    const fpr = fp / totalNeg;
    const precision = tp / (tp + fp);
    rocAuc += (fpr - prevFpr) * (tpr + prevTpr) * 0.5;
    if (isPos) {
      prAuc += (tpr - prevRec) * precision;
      prevRec = tpr;
    }
    prevTpr = tpr;
    prevFpr = fpr;
  }

  return { prAuc: round4(prAuc), rocAuc: round4(rocAuc) };
}

function evaluateThreshold(
  scored: ReadonlyArray<readonly [number, boolean]>,
  threshold: number,
): CalibrationThresholdMetrics {
  let tp = 0;
  let fp = 0;
  let fn = 0;
  let tn = 0;
  for (const [score, isPos] of scored) {
    const predicted = score >= threshold;
    if (predicted && isPos) tp += 1;
    else if (predicted && !isPos) fp += 1;
    else if (!predicted && isPos) fn += 1;
    else tn += 1;
  }
  const precision = tp + fp > 0 ? tp / (tp + fp) : 0;
  const recall = tp + fn > 0 ? tp / (tp + fn) : 0;
  const f1 =
    precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;
  const f05Denom = 0.25 * precision + recall;
  const f05 = f05Denom > 0 ? (1.25 * precision * recall) / f05Denom : 0;

  return {
    threshold: round4(threshold),
    precision: round4(precision),
    recall: round4(recall),
    f1: round4(f1),
    f05: round4(f05),
    tp,
    fp,
    fn,
    tn,
  };
}

const DEFAULT_THRESHOLD_METRICS: CalibrationThresholdMetrics = {
  threshold: 0.84,
  precision: 0,
  recall: 0,
  f1: 0,
  f05: 0,
  tp: 0,
  fp: 0,
  fn: 0,
  tn: 0,
};

export function calibrateActiveLearningThresholds(
  items: readonly ActiveLearningQueueItem[],
  labels: ReadonlyMap<string, ActiveLearningLabel>,
  positiveLabel: ActiveLearningPositiveTarget = "duplicate",
): ActiveLearningCalibration {
  const scored: Array<readonly [number, boolean]> = [];
  let positiveCount = 0;
  let negativeCount = 0;
  let skippedCount = 0;

  for (const item of items) {
    const label = labels.get(item.pairKey);
    if (!label) continue;
    if (label === "skip") {
      skippedCount += 1;
      continue;
    }
    const isPos = label === positiveLabel;
    if (isPos) positiveCount += 1;
    else negativeCount += 1;
    scored.push([item.cosineSimilarity, isPos]);
  }

  if (scored.length === 0 || positiveCount === 0 || negativeCount === 0) {
    const fallbackF1 = positiveLabel === "contradiction" ? 0.55 : 0.84;
    const fallbackSafe = positiveLabel === "contradiction" ? 0.65 : 0.88;
    return {
      positiveLabel,
      status: "needs_labels",
      labeledCount: scored.length,
      positiveCount,
      negativeCount,
      skippedCount,
      rocAuc: 0,
      prAuc: 0,
      recommendedF1: { ...DEFAULT_THRESHOLD_METRICS, threshold: fallbackF1 },
      recommendedSafe: {
        ...DEFAULT_THRESHOLD_METRICS,
        threshold: fallbackSafe,
      },
    };
  }

  const grid = new Set<number>();
  for (let i = 0; i < 14; i += 1) {
    grid.add(round4(0.3 + 0.05 * i));
  }
  const observed = Array.from(
    new Set(scored.map(([sim]) => round4(sim))),
  ).sort((a, b) => a - b);
  for (let i = 0; i < observed.length; i += 1) {
    grid.add(observed[i]);
    if (i + 1 < observed.length) {
      grid.add(round4((observed[i] + observed[i + 1]) * 0.5));
    }
  }

  const candidates = Array.from(grid)
    .sort((a, b) => a - b)
    .map((threshold) => evaluateThreshold(scored, threshold));

  let bestF1 = candidates[0] ?? DEFAULT_THRESHOLD_METRICS;
  let bestSafe = candidates[0] ?? DEFAULT_THRESHOLD_METRICS;
  for (const cand of candidates) {
    if (
      cand.f1 > bestF1.f1 ||
      (cand.f1 === bestF1.f1 && cand.precision > bestF1.precision)
    ) {
      bestF1 = cand;
    }
    if (
      cand.f05 > bestSafe.f05 ||
      (cand.f05 === bestSafe.f05 && cand.threshold > bestSafe.threshold)
    ) {
      bestSafe = cand;
    }
  }

  const { prAuc, rocAuc } = computeRocAndPrAuc(scored);
  return {
    positiveLabel,
    status: "ready",
    labeledCount: scored.length,
    positiveCount,
    negativeCount,
    skippedCount,
    rocAuc,
    prAuc,
    recommendedF1: bestF1,
    recommendedSafe: bestSafe,
  };
}

export function buildActiveLearningLabelsExportJson(
  items: readonly ActiveLearningQueueItem[],
  labels: ReadonlyMap<string, ActiveLearningLabel>,
  calibration: ActiveLearningCalibration,
): string {
  const labeledPairs = items
    .map((item) => {
      const label = labels.get(item.pairKey);
      if (!label || label === "skip") return null;
      return {
        sourceId: item.sourceId,
        targetId: item.targetId,
        cosineSimilarity: item.cosineSimilarity,
        similarity: item.cosineSimilarity,
        ...(item.tokenJaccard !== undefined
          ? { tokenJaccard: item.tokenJaccard }
          : {}),
        samplingStratum: item.samplingStratum,
        label,
      };
    })
    .filter((row): row is NonNullable<typeof row> => row !== null);

  return `${JSON.stringify(
    {
      version: 1,
      positiveLabel: calibration.positiveLabel,
      labeledCount: labeledPairs.length,
      calibrationSummary:
        calibration.status === "ready"
          ? {
              rocAuc: calibration.rocAuc,
              prAuc: calibration.prAuc,
              recommendedThresholdF1: calibration.recommendedF1.threshold,
              recommendedThresholdSafe: calibration.recommendedSafe.threshold,
              f1AtRecommended: calibration.recommendedF1.f1,
              precisionAtSafe: calibration.recommendedSafe.precision,
            }
          : null,
      labeledPairs,
    },
    null,
    2,
  )}\n`;
}

export function formatStratumLabel(stratum: ActiveLearningStratum): string {
  switch (stratum) {
    case "duplicate_boundary":
      return "Duplicate boundary";
    case "contradiction_boundary":
      return "Conflict boundary";
    case "lexical_semantic_disagreement":
      return "Lexical/semantic gap";
    default:
      return "Patch review";
  }
}
