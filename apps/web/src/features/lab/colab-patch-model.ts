export type ColabReviewCandidate = {
  sourceId: string;
  targetId: string;
  similarity: number;
  kind: string;
};

export type ColabEdgeInput = {
  sourceId: string;
  targetId: string;
  relationship: string;
  weight?: number;
  metadata?: Record<string, unknown>;
};

export type ParsedColabPatch = {
  version: 1;
  edges: ColabEdgeInput[];
  mergeCandidates: ColabReviewCandidate[];
  contradictionCandidates: ColabReviewCandidate[];
  tunedConfig?: Record<string, unknown>;
  bestMrr?: number;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function parseCandidates(raw: unknown): ColabReviewCandidate[] {
  if (!Array.isArray(raw)) return [];
  const items: ColabReviewCandidate[] = [];
  for (const entry of raw) {
    if (
      !isRecord(entry) ||
      typeof entry.sourceId !== "string" ||
      !entry.sourceId ||
      typeof entry.targetId !== "string" ||
      !entry.targetId
    ) {
      continue;
    }
    items.push({
      sourceId: entry.sourceId,
      targetId: entry.targetId,
      similarity:
        typeof entry.similarity === "number" &&
        Number.isFinite(entry.similarity)
          ? entry.similarity
          : 0,
      kind: typeof entry.kind === "string" ? entry.kind : "review",
    });
  }
  return items;
}

export function parseColabPatchJson(rawJson: string): ParsedColabPatch {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new Error("Patch must be valid JSON.");
  }
  if (!isRecord(parsed) || parsed.version !== 1) {
    throw new Error("Colab patch must have version: 1.");
  }
  const bulk = parsed.bulkEdgesPayload;
  if (!isRecord(bulk) || !Array.isArray(bulk.edges)) {
    throw new Error("Missing bulkEdgesPayload.edges array.");
  }

  const edges: ColabEdgeInput[] = [];
  for (const entry of bulk.edges) {
    if (
      !isRecord(entry) ||
      typeof entry.sourceId !== "string" ||
      !entry.sourceId ||
      typeof entry.targetId !== "string" ||
      !entry.targetId ||
      typeof entry.relationship !== "string" ||
      !entry.relationship
    ) {
      throw new Error(
        "Each edge must include sourceId, targetId, and relationship.",
      );
    }
    edges.push({
      sourceId: entry.sourceId,
      targetId: entry.targetId,
      relationship: entry.relationship,
      ...(typeof entry.weight === "number" && Number.isFinite(entry.weight)
        ? { weight: entry.weight }
        : {}),
      ...(isRecord(entry.metadata) ? { metadata: entry.metadata } : {}),
    });
  }

  const reviewQueue = isRecord(parsed.reviewQueue) ? parsed.reviewQueue : {};
  return {
    version: 1,
    edges,
    mergeCandidates: parseCandidates(reviewQueue.mergeCandidates),
    contradictionCandidates: parseCandidates(
      reviewQueue.contradictionCandidates,
    ),
    ...(isRecord(parsed.tunedConfig)
      ? { tunedConfig: parsed.tunedConfig }
      : {}),
    ...(typeof parsed.bestMrr === "number" && Number.isFinite(parsed.bestMrr)
      ? { bestMrr: parsed.bestMrr }
      : {}),
  };
}
