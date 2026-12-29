import type { MemoryLabConfig } from "@openmemory/core";

export type ColabReviewCandidate = {
  sourceId: string;
  targetId: string;
  similarity: number;
  kind: string;
  tokenJaccard?: number;
  reason?: string;
  signals?: string[];
  newerId?: string;
  olderId?: string;
  suggestedAction?: string;
};

export type ColabEdgeInput = {
  sourceId: string;
  targetId: string;
  relationship: string;
  weight?: number;
  metadata?: Record<string, unknown>;
};

export type ColabClusterSummary = {
  clusterId: string;
  label: string;
  size: number;
  memberIds: string[];
  medoidId: string;
  medoidPreview: string;
  dominantType: string;
  topTerms: string[];
  cohesion: number;
  centroid2d?: [number, number];
};

export type ColabPatchSummary = {
  activeMemories?: number;
  existingEdges?: number;
  suggestedEdges?: number;
  clusterCount?: number;
  communityCount?: number;
  lpaCommunityCount?: number;
  modularity?: number;
  mergeCandidateCount?: number;
  contradictionCandidateCount?: number;
};

export type ColabEvalReport = {
  evalCaseCount?: number;
  selfSupervised?: boolean;
  metric?: string;
  bestMrr?: number;
  bestNdcgAt10?: number;
  bestRecallAt5?: number;
  bestComposite?: number;
  baselineMrr?: number;
  mrrDelta?: number;
  bestDecayModel?: string;
  bestDecayHalfLifeDays?: number;
};

export type ParsedColabPatch = {
  version: 1;
  generatedAt?: string;
  edges: ColabEdgeInput[];
  mergeCandidates: ColabReviewCandidate[];
  contradictionCandidates: ColabReviewCandidate[];
  communities?: string[][];
  clusterSummaries: ColabClusterSummary[];
  summary?: ColabPatchSummary;
  evalReport?: ColabEvalReport;
  tunedConfig?: Record<string, unknown>;
  bestMrr?: number;
};

export type ReviewQueueFilter = "all" | "merge" | "contradiction";

export type TaggedReviewCandidate = {
  id: string;
  kind: "merge" | "contradiction";
  candidate: ColabReviewCandidate;
};

export type ConfigDiffRow = {
  section: "retrieval" | "evolution";
  field: string;
  label: string;
  currentValue: string;
  nextValue: string;
};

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
    ? value
    : undefined;
}

function readStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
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
    const tokenJaccard = readFiniteNumber(entry.tokenJaccard);
    const reason = readNonEmptyString(entry.reason);
    const signals = readStringArray(entry.signals);
    const newerId = readNonEmptyString(entry.newerId);
    const olderId = readNonEmptyString(entry.olderId);
    const suggestedAction = readNonEmptyString(entry.suggestedAction);

    items.push({
      sourceId: entry.sourceId,
      targetId: entry.targetId,
      similarity: readFiniteNumber(entry.similarity) ?? 0,
      kind: typeof entry.kind === "string" ? entry.kind : "review",
      ...(tokenJaccard !== undefined ? { tokenJaccard } : {}),
      ...(reason ? { reason } : {}),
      ...(signals.length > 0 ? { signals } : {}),
      ...(newerId ? { newerId } : {}),
      ...(olderId ? { olderId } : {}),
      ...(suggestedAction ? { suggestedAction } : {}),
    });
  }
  return items;
}

function parseClusterSummaries(raw: unknown): ColabClusterSummary[] {
  if (!Array.isArray(raw)) return [];
  const clusters: ColabClusterSummary[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    const clusterId = readNonEmptyString(entry.clusterId);
    const medoidId = readNonEmptyString(entry.medoidId);
    const memberIds = readStringArray(entry.memberIds);
    if (!clusterId || !medoidId || memberIds.length === 0) continue;

    const rawCentroid = entry.centroid2d;
    const centroid2d: [number, number] | undefined =
      Array.isArray(rawCentroid) &&
      rawCentroid.length >= 2 &&
      typeof rawCentroid[0] === "number" &&
      Number.isFinite(rawCentroid[0]) &&
      typeof rawCentroid[1] === "number" &&
      Number.isFinite(rawCentroid[1])
        ? [rawCentroid[0], rawCentroid[1]]
        : undefined;

    clusters.push({
      clusterId,
      label: readNonEmptyString(entry.label) ?? clusterId,
      size: readFiniteNumber(entry.size) ?? memberIds.length,
      memberIds,
      medoidId,
      medoidPreview:
        typeof entry.medoidPreview === "string" ? entry.medoidPreview : "",
      dominantType: readNonEmptyString(entry.dominantType) ?? "fact",
      topTerms: readStringArray(entry.topTerms),
      cohesion: readFiniteNumber(entry.cohesion) ?? 0,
      ...(centroid2d ? { centroid2d } : {}),
    });
  }
  return clusters;
}

function parseSummary(raw: unknown): ColabPatchSummary | undefined {
  if (!isRecord(raw)) return undefined;
  const summary: ColabPatchSummary = {};
  const numericFields = [
    "activeMemories",
    "existingEdges",
    "suggestedEdges",
    "clusterCount",
    "communityCount",
    "lpaCommunityCount",
    "modularity",
    "mergeCandidateCount",
    "contradictionCandidateCount",
  ] as const;
  let hasAny = false;
  for (const key of numericFields) {
    const val = readFiniteNumber(raw[key]);
    if (val !== undefined) {
      summary[key] = val;
      hasAny = true;
    }
  }
  return hasAny ? summary : undefined;
}

function parseEvalReport(raw: unknown): ColabEvalReport | undefined {
  if (!isRecord(raw)) return undefined;
  const decayBest =
    isRecord(raw.decayComparison) && isRecord(raw.decayComparison.best)
      ? raw.decayComparison.best
      : null;
  const report: ColabEvalReport = {
    ...(readFiniteNumber(raw.evalCaseCount) !== undefined
      ? { evalCaseCount: readFiniteNumber(raw.evalCaseCount) }
      : {}),
    ...(typeof raw.selfSupervised === "boolean"
      ? { selfSupervised: raw.selfSupervised }
      : {}),
    ...(readNonEmptyString(raw.metric)
      ? { metric: readNonEmptyString(raw.metric) }
      : {}),
    ...(readFiniteNumber(raw.bestMrr) !== undefined
      ? { bestMrr: readFiniteNumber(raw.bestMrr) }
      : {}),
    ...(readFiniteNumber(raw.bestNdcgAt10) !== undefined
      ? { bestNdcgAt10: readFiniteNumber(raw.bestNdcgAt10) }
      : {}),
    ...(readFiniteNumber(raw.bestRecallAt5) !== undefined
      ? { bestRecallAt5: readFiniteNumber(raw.bestRecallAt5) }
      : {}),
    ...(readFiniteNumber(raw.bestComposite) !== undefined
      ? { bestComposite: readFiniteNumber(raw.bestComposite) }
      : {}),
    ...(readFiniteNumber(raw.baselineMrr) !== undefined
      ? { baselineMrr: readFiniteNumber(raw.baselineMrr) }
      : {}),
    ...(readFiniteNumber(raw.mrrDelta) !== undefined
      ? { mrrDelta: readFiniteNumber(raw.mrrDelta) }
      : {}),
    ...(decayBest && readNonEmptyString(decayBest.decayModel)
      ? { bestDecayModel: readNonEmptyString(decayBest.decayModel) }
      : {}),
    ...(decayBest && readFiniteNumber(decayBest.halfLifeDays) !== undefined
      ? { bestDecayHalfLifeDays: readFiniteNumber(decayBest.halfLifeDays) }
      : {}),
  };
  return Object.keys(report).length > 0 ? report : undefined;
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
    const weight = readFiniteNumber(entry.weight);
    edges.push({
      sourceId: entry.sourceId,
      targetId: entry.targetId,
      relationship: entry.relationship,
      ...(weight !== undefined ? { weight } : {}),
      ...(isRecord(entry.metadata) ? { metadata: entry.metadata } : {}),
    });
  }

  const reviewQueue = isRecord(parsed.reviewQueue) ? parsed.reviewQueue : {};
  const communities = Array.isArray(parsed.communities)
    ? parsed.communities
        .filter((group): group is unknown[] => Array.isArray(group))
        .map((group) => readStringArray(group))
        .filter((group) => group.length > 0)
    : undefined;
  const generatedAt = readNonEmptyString(parsed.generatedAt);
  const summary = parseSummary(parsed.summary);
  const evalReport = parseEvalReport(parsed.evalReport);
  const bestMrr = readFiniteNumber(parsed.bestMrr);

  return {
    version: 1,
    ...(generatedAt ? { generatedAt } : {}),
    edges,
    mergeCandidates: parseCandidates(reviewQueue.mergeCandidates),
    contradictionCandidates: parseCandidates(
      reviewQueue.contradictionCandidates,
    ),
    ...(communities ? { communities } : {}),
    clusterSummaries: parseClusterSummaries(parsed.clusterSummaries),
    ...(summary ? { summary } : {}),
    ...(evalReport ? { evalReport } : {}),
    ...(isRecord(parsed.tunedConfig)
      ? { tunedConfig: parsed.tunedConfig }
      : {}),
    ...(bestMrr !== undefined ? { bestMrr } : {}),
  };
}

export function filterEdgesByMinWeight(
  edges: readonly ColabEdgeInput[],
  minWeight: number,
): ColabEdgeInput[] {
  return edges.filter((edge) => (edge.weight ?? 1) >= minWeight);
}

export function getFilteredReviewCandidates(
  patch: Pick<ParsedColabPatch, "mergeCandidates" | "contradictionCandidates">,
  options: Readonly<{
    filter: ReviewQueueFilter;
    query: string;
    dismissedIds: ReadonlySet<string>;
  }>,
): TaggedReviewCandidate[] {
  const combined: TaggedReviewCandidate[] = [];
  if (options.filter === "all" || options.filter === "merge") {
    for (const candidate of patch.mergeCandidates) {
      combined.push({
        id: `merge:${candidate.sourceId}:${candidate.targetId}`,
        kind: "merge",
        candidate,
      });
    }
  }
  if (options.filter === "all" || options.filter === "contradiction") {
    for (const candidate of patch.contradictionCandidates) {
      combined.push({
        id: `contra:${candidate.sourceId}:${candidate.targetId}`,
        kind: "contradiction",
        candidate,
      });
    }
  }

  const needle = options.query.trim().toLowerCase();
  return combined.filter((item) => {
    if (options.dismissedIds.has(item.id)) return false;
    if (!needle) return true;
    const haystack = [
      item.candidate.sourceId,
      item.candidate.targetId,
      item.candidate.reason ?? "",
      item.candidate.suggestedAction ?? "",
      ...(item.candidate.signals ?? []),
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(needle);
  });
}

function formatConfigValue(value: unknown): string {
  if (typeof value === "number") {
    return Number.isInteger(value) ? String(value) : value.toFixed(2);
  }
  if (typeof value === "boolean") {
    return value ? "On" : "Off";
  }
  return String(value);
}

export function computeTunedConfigDiff(
  currentConfig: MemoryLabConfig,
  tunedConfig: Record<string, unknown> | undefined,
): ConfigDiffRow[] {
  if (!tunedConfig) return [];
  const rows: ConfigDiffRow[] = [];

  const nextRetrieval = isRecord(tunedConfig.retrieval)
    ? tunedConfig.retrieval
    : null;
  if (nextRetrieval) {
    const retrievalFields: Array<{
      key: keyof MemoryLabConfig["retrieval"];
      label: string;
    }> = [
      { key: "semanticWeight", label: "Semantic weight" },
      { key: "keywordWeight", label: "Keyword weight" },
      { key: "graphWeight", label: "Graph weight" },
      { key: "hopDepth", label: "Graph hop depth" },
      { key: "resultLimit", label: "Result limit" },
      { key: "aiRerank", label: "AI rerank" },
    ];
    for (const { key, label } of retrievalFields) {
      const nextVal = nextRetrieval[key];
      if (nextVal === undefined) continue;
      const curVal = currentConfig.retrieval[key];
      if (formatConfigValue(curVal) !== formatConfigValue(nextVal)) {
        rows.push({
          section: "retrieval",
          field: key,
          label,
          currentValue: formatConfigValue(curVal),
          nextValue: formatConfigValue(nextVal),
        });
      }
    }
  }

  const nextEvolution = isRecord(tunedConfig.evolution)
    ? tunedConfig.evolution
    : null;
  if (nextEvolution) {
    const evolutionFields: Array<{
      key: keyof MemoryLabConfig["evolution"];
      label: string;
    }> = [
      { key: "decayModel", label: "Decay model" },
      { key: "decayHalfLifeDays", label: "Decay half-life (days)" },
      { key: "timeTravelEnabled", label: "Time-travel" },
      { key: "showSuperseded", label: "Show superseded" },
    ];
    for (const { key, label } of evolutionFields) {
      const nextVal = nextEvolution[key];
      if (nextVal === undefined) continue;
      const curVal = currentConfig.evolution[key];
      if (formatConfigValue(curVal) !== formatConfigValue(nextVal)) {
        rows.push({
          section: "evolution",
          field: key,
          label,
          currentValue: formatConfigValue(curVal),
          nextValue: formatConfigValue(nextVal),
        });
      }
    }
  }

  return rows;
}

export function formatSuggestedActionLabel(action: string | undefined): string {
  switch (action) {
    case "merge_keep_newer":
      return "Keep newer";
    case "supersede_older":
      return "Supersede older";
    case "review_conflict":
      return "Review conflict";
    case "merge_review":
      return "Review merge";
    default:
      return action ? action.replace(/_/g, " ") : "Review";
  }
}
