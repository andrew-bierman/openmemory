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

export type ColabLeaderboardEntry = {
  semanticWeight: number;
  keywordWeight: number;
  graphWeight: number;
  hopDepth: number;
  decayModel: string;
  decayHalfLifeDays: number;
  mrr: number;
  ndcgAt10: number;
  recallAt5: number;
  compositeScore: number;
};

export type ColabAgeBuckets = {
  recent_0_7d: number;
  mid_8_30d: number;
  aged_31d_plus: number;
  unknown: number;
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
  leaderboard: ColabLeaderboardEntry[];
  ageBuckets?: ColabAgeBuckets;
};

export type ParsedColabPatch = {
  version: 1;
  generatedAt?: string;
  edges: ColabEdgeInput[];
  mergeCandidates: ColabReviewCandidate[];
  contradictionCandidates: ColabReviewCandidate[];
  communities?: string[][];
  clusterSummaries: ColabClusterSummary[];
  projections: Record<string, [number, number]>;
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

export type SemanticMapPoint = {
  id: string;
  x: number;
  y: number;
  svgX: number;
  svgY: number;
  clusterId: string | null;
  clusterLabel: string;
  color: string;
  isMedoid: boolean;
};

export const CLUSTER_MAP_PALETTE = [
  "#2563eb",
  "#7c3aed",
  "#059669",
  "#d97706",
  "#db2777",
  "#0891b2",
  "#4f46e5",
  "#dc2626",
] as const;

const UNCLUSTERED_COLOR = "#64748b";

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

function parseProjections(raw: unknown): Record<string, [number, number]> {
  if (!isRecord(raw)) return {};
  const projections: Record<string, [number, number]> = {};
  for (const [id, coords] of Object.entries(raw)) {
    if (
      !id ||
      !Array.isArray(coords) ||
      coords.length < 2 ||
      typeof coords[0] !== "number" ||
      !Number.isFinite(coords[0]) ||
      typeof coords[1] !== "number" ||
      !Number.isFinite(coords[1])
    ) {
      continue;
    }
    projections[id] = [coords[0], coords[1]];
  }
  return projections;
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

function parseLeaderboard(raw: unknown): ColabLeaderboardEntry[] {
  if (!Array.isArray(raw)) return [];
  const rows: ColabLeaderboardEntry[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    const semanticWeight = readFiniteNumber(entry.semanticWeight);
    const keywordWeight = readFiniteNumber(entry.keywordWeight);
    const graphWeight = readFiniteNumber(entry.graphWeight);
    const hopDepth = readFiniteNumber(entry.hopDepth);
    const decayModel = readNonEmptyString(entry.decayModel);
    const decayHalfLifeDays = readFiniteNumber(entry.decayHalfLifeDays);
    const mrr = readFiniteNumber(entry.mrr);
    if (
      semanticWeight === undefined ||
      keywordWeight === undefined ||
      graphWeight === undefined ||
      hopDepth === undefined ||
      !decayModel ||
      decayHalfLifeDays === undefined ||
      mrr === undefined
    ) {
      continue;
    }
    rows.push({
      semanticWeight,
      keywordWeight,
      graphWeight,
      hopDepth,
      decayModel,
      decayHalfLifeDays,
      mrr,
      ndcgAt10: readFiniteNumber(entry.ndcgAt10) ?? 0,
      recallAt5: readFiniteNumber(entry.recallAt5) ?? 0,
      compositeScore: readFiniteNumber(entry.compositeScore) ?? mrr,
    });
  }
  return rows;
}

function parseAgeBuckets(raw: unknown): ColabAgeBuckets | undefined {
  if (!isRecord(raw)) return undefined;
  const recent = readFiniteNumber(raw.recent_0_7d);
  const mid = readFiniteNumber(raw.mid_8_30d);
  const aged = readFiniteNumber(raw.aged_31d_plus);
  const unknown = readFiniteNumber(raw.unknown) ?? 0;
  if (recent === undefined && mid === undefined && aged === undefined) {
    return undefined;
  }
  return {
    recent_0_7d: recent ?? 0,
    mid_8_30d: mid ?? 0,
    aged_31d_plus: aged ?? 0,
    unknown,
  };
}

function parseEvalReport(raw: unknown): ColabEvalReport | undefined {
  if (!isRecord(raw)) return undefined;
  const decayComp = isRecord(raw.decayComparison) ? raw.decayComparison : null;
  const decayBest =
    decayComp && isRecord(decayComp.best) ? decayComp.best : null;
  const leaderboard = parseLeaderboard(raw.leaderboard);
  const ageBuckets = decayComp ? parseAgeBuckets(decayComp.ageBuckets) : undefined;

  const evalCaseCount = readFiniteNumber(raw.evalCaseCount);
  const metric = readNonEmptyString(raw.metric);
  const bestMrr = readFiniteNumber(raw.bestMrr);
  const bestNdcgAt10 = readFiniteNumber(raw.bestNdcgAt10);
  const bestRecallAt5 = readFiniteNumber(raw.bestRecallAt5);
  const bestComposite = readFiniteNumber(raw.bestComposite);
  const baselineMrr = readFiniteNumber(raw.baselineMrr);
  const mrrDelta = readFiniteNumber(raw.mrrDelta);
  const bestDecayModel = decayBest
    ? readNonEmptyString(decayBest.decayModel)
    : undefined;
  const bestDecayHalfLifeDays = decayBest
    ? readFiniteNumber(decayBest.halfLifeDays)
    : undefined;

  const hasFields =
    evalCaseCount !== undefined ||
    typeof raw.selfSupervised === "boolean" ||
    Boolean(metric) ||
    bestMrr !== undefined ||
    bestNdcgAt10 !== undefined ||
    bestRecallAt5 !== undefined ||
    bestComposite !== undefined ||
    baselineMrr !== undefined ||
    mrrDelta !== undefined ||
    Boolean(bestDecayModel) ||
    bestDecayHalfLifeDays !== undefined ||
    leaderboard.length > 0 ||
    Boolean(ageBuckets);

  if (!hasFields) return undefined;

  return {
    ...(evalCaseCount !== undefined ? { evalCaseCount } : {}),
    ...(typeof raw.selfSupervised === "boolean"
      ? { selfSupervised: raw.selfSupervised }
      : {}),
    ...(metric ? { metric } : {}),
    ...(bestMrr !== undefined ? { bestMrr } : {}),
    ...(bestNdcgAt10 !== undefined ? { bestNdcgAt10 } : {}),
    ...(bestRecallAt5 !== undefined ? { bestRecallAt5 } : {}),
    ...(bestComposite !== undefined ? { bestComposite } : {}),
    ...(baselineMrr !== undefined ? { baselineMrr } : {}),
    ...(mrrDelta !== undefined ? { mrrDelta } : {}),
    ...(bestDecayModel ? { bestDecayModel } : {}),
    ...(bestDecayHalfLifeDays !== undefined ? { bestDecayHalfLifeDays } : {}),
    ...(ageBuckets ? { ageBuckets } : {}),
    leaderboard,
  };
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
    projections: parseProjections(parsed.projections),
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

export function buildMemoryLabConfigFromLeaderboard(
  entry: ColabLeaderboardEntry,
): Record<string, unknown> {
  return {
    version: 1,
    preset: "custom",
    evolution: {
      timeTravelEnabled: true,
      showSuperseded: true,
      decayModel: entry.decayModel,
      decayHalfLifeDays: entry.decayHalfLifeDays,
    },
    retrieval: {
      semanticWeight: entry.semanticWeight,
      keywordWeight: entry.keywordWeight,
      graphWeight: entry.graphWeight,
      hopDepth: entry.hopDepth,
      resultLimit: 8,
      aiRerank: true,
    },
  };
}

export function buildSemanticMapPoints(
  patch: Pick<ParsedColabPatch, "clusterSummaries" | "projections">,
  width = 400,
  height = 220,
  padding = 24,
): SemanticMapPoint[] {
  const entries = Object.entries(patch.projections);
  if (entries.length === 0) return [];

  const clusterByMember = new Map<
    string,
    { clusterId: string; label: string; color: string; isMedoid: boolean }
  >();
  patch.clusterSummaries.forEach((cluster, idx) => {
    const color =
      CLUSTER_MAP_PALETTE[idx % CLUSTER_MAP_PALETTE.length] ??
      UNCLUSTERED_COLOR;
    for (const memberId of cluster.memberIds) {
      clusterByMember.set(memberId, {
        clusterId: cluster.clusterId,
        label: cluster.label,
        color,
        isMedoid: memberId === cluster.medoidId,
      });
    }
  });

  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const [, [x, y]] of entries) {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }

  const spanX = Math.max(1e-6, maxX - minX);
  const spanY = Math.max(1e-6, maxY - minY);
  const usableW = Math.max(1, width - padding * 2);
  const usableH = Math.max(1, height - padding * 2);

  return entries.map(([id, [x, y]]) => {
    const meta = clusterByMember.get(id);
    const normX = maxX === minX ? 0.5 : (x - minX) / spanX;
    const normY = maxY === minY ? 0.5 : (y - minY) / spanY;
    return {
      id,
      x,
      y,
      svgX: Math.round((padding + normX * usableW) * 10) / 10,
      svgY: Math.round((padding + (1 - normY) * usableH) * 10) / 10,
      clusterId: meta?.clusterId ?? null,
      clusterLabel: meta?.label ?? "Unclustered",
      color: meta?.color ?? UNCLUSTERED_COLOR,
      isMedoid: meta?.isMedoid ?? false,
    };
  });
}

export function buildFilteredPatchJson(
  patch: ParsedColabPatch,
  options: Readonly<{
    minEdgeWeight: number;
    dismissedIds: ReadonlySet<string>;
  }>,
): string {
  const edges = filterEdgesByMinWeight(patch.edges, options.minEdgeWeight);
  const mergeCandidates = patch.mergeCandidates.filter(
    (c) => !options.dismissedIds.has(`merge:${c.sourceId}:${c.targetId}`),
  );
  const contradictionCandidates = patch.contradictionCandidates.filter(
    (c) => !options.dismissedIds.has(`contra:${c.sourceId}:${c.targetId}`),
  );
  return `${JSON.stringify(
    {
      version: 1,
      ...(patch.generatedAt ? { generatedAt: patch.generatedAt } : {}),
      bulkEdgesPayload: { edges },
      reviewQueue: { mergeCandidates, contradictionCandidates },
      ...(patch.communities ? { communities: patch.communities } : {}),
      ...(patch.clusterSummaries.length > 0
        ? { clusterSummaries: patch.clusterSummaries }
        : {}),
      ...(Object.keys(patch.projections).length > 0
        ? { projections: patch.projections }
        : {}),
      ...(patch.tunedConfig ? { tunedConfig: patch.tunedConfig } : {}),
      ...(typeof patch.bestMrr === "number" ? { bestMrr: patch.bestMrr } : {}),
    },
    null,
    2,
  )}\n`;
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

export type ColabEdgeWeightBuckets = {
  high: number;
  medium: number;
  low: number;
};

export type ColabPatchQualityAudit = {
  totalEdges: number;
  validEdgeCount: number;
  selfLoopCount: number;
  duplicateEdgeCount: number;
  outOfRangeWeightCount: number;
  uniqueNodesTouched: number;
  crossClusterBridgeCount: number;
  meanEdgeWeight: number;
  weightBuckets: ColabEdgeWeightBuckets;
  relationshipCounts: Array<{ relationship: string; count: number }>;
  hygieneStatus: "clean" | "warnings";
  issues: string[];
};

export type ColabPatchDiffSummary = {
  addedEdges: ColabEdgeInput[];
  removedEdges: ColabEdgeInput[];
  retainedEdgeCount: number;
  resolvedMergeCount: number;
  newMergeCount: number;
  resolvedContradictionCount: number;
  newContradictionCount: number;
  modularityDelta: number | null;
  mrrDelta: number | null;
  clusterCountDelta: number;
};

function canonicalPairKey(sourceId: string, targetId: string): string {
  return sourceId <= targetId
    ? `${sourceId}\u0000${targetId}`
    : `${targetId}\u0000${sourceId}`;
}

function canonicalEdgeKey(edge: ColabEdgeInput): string {
  return `${canonicalPairKey(edge.sourceId, edge.targetId)}\u0000${edge.relationship}`;
}

export function auditColabPatchQuality(
  patch: Pick<ParsedColabPatch, "clusterSummaries">,
  edges: readonly ColabEdgeInput[],
): ColabPatchQualityAudit {
  const clusterByMember = new Map<string, string>();
  for (const cluster of patch.clusterSummaries) {
    for (const memberId of cluster.memberIds) {
      clusterByMember.set(memberId, cluster.clusterId);
    }
  }

  const seenEdges = new Set<string>();
  const touchedNodes = new Set<string>();
  const relMap = new Map<string, number>();
  const weightBuckets: ColabEdgeWeightBuckets = { high: 0, medium: 0, low: 0 };

  let selfLoopCount = 0;
  let duplicateEdgeCount = 0;
  let outOfRangeWeightCount = 0;
  let validEdgeCount = 0;
  let crossClusterBridgeCount = 0;
  let weightSum = 0;

  for (const edge of edges) {
    const isSelfLoop = edge.sourceId === edge.targetId;
    if (isSelfLoop) selfLoopCount += 1;

    const key = canonicalEdgeKey(edge);
    const isDuplicate = seenEdges.has(key);
    if (isDuplicate) duplicateEdgeCount += 1;
    seenEdges.add(key);

    const weight = edge.weight ?? 1;
    const isOutOfRange = weight < 0 || weight > 1;
    if (isOutOfRange) outOfRangeWeightCount += 1;

    if (!isSelfLoop && !isDuplicate && !isOutOfRange) {
      validEdgeCount += 1;
    }

    touchedNodes.add(edge.sourceId);
    touchedNodes.add(edge.targetId);
    relMap.set(edge.relationship, (relMap.get(edge.relationship) ?? 0) + 1);
    weightSum += weight;

    if (weight >= 0.8) {
      weightBuckets.high += 1;
    } else if (weight >= 0.65) {
      weightBuckets.medium += 1;
    } else {
      weightBuckets.low += 1;
    }

    const srcCluster = clusterByMember.get(edge.sourceId);
    const tgtCluster = clusterByMember.get(edge.targetId);
    if (srcCluster && tgtCluster && srcCluster !== tgtCluster) {
      crossClusterBridgeCount += 1;
    }
  }

  const issues: string[] = [];
  if (selfLoopCount > 0) {
    issues.push(`${selfLoopCount} self-loop edge(s) detected`);
  }
  if (duplicateEdgeCount > 0) {
    issues.push(`${duplicateEdgeCount} duplicate undirected edge(s) detected`);
  }
  if (outOfRangeWeightCount > 0) {
    issues.push(`${outOfRangeWeightCount} edge weight(s) outside [0, 1]`);
  }

  const relationshipCounts = [...relMap.entries()]
    .map(([relationship, count]) => ({ count, relationship }))
    .sort(
      (a, b) =>
        b.count - a.count || a.relationship.localeCompare(b.relationship),
    );

  return {
    crossClusterBridgeCount,
    duplicateEdgeCount,
    hygieneStatus: issues.length === 0 ? "clean" : "warnings",
    issues,
    meanEdgeWeight:
      edges.length > 0 ? Math.round((weightSum / edges.length) * 1000) / 1000 : 0,
    outOfRangeWeightCount,
    relationshipCounts,
    selfLoopCount,
    totalEdges: edges.length,
    uniqueNodesTouched: touchedNodes.size,
    validEdgeCount,
    weightBuckets,
  };
}

function getPatchMrr(patch: ParsedColabPatch): number | undefined {
  return patch.evalReport?.bestMrr ?? patch.bestMrr;
}

function getPatchClusterCount(patch: ParsedColabPatch): number {
  return (
    patch.summary?.clusterCount ??
    (patch.clusterSummaries.length || patch.communities?.length || 0)
  );
}

export function diffColabPatches(
  baseline: ParsedColabPatch,
  current: ParsedColabPatch,
): ColabPatchDiffSummary {
  const baselineEdges = new Map<string, ColabEdgeInput>();
  for (const edge of baseline.edges) {
    baselineEdges.set(canonicalEdgeKey(edge), edge);
  }
  const currentEdges = new Map<string, ColabEdgeInput>();
  for (const edge of current.edges) {
    currentEdges.set(canonicalEdgeKey(edge), edge);
  }

  const addedEdges: ColabEdgeInput[] = [];
  const removedEdges: ColabEdgeInput[] = [];
  let retainedEdgeCount = 0;

  for (const [key, edge] of currentEdges) {
    if (baselineEdges.has(key)) {
      retainedEdgeCount += 1;
    } else {
      addedEdges.push(edge);
    }
  }
  for (const [key, edge] of baselineEdges) {
    if (!currentEdges.has(key)) {
      removedEdges.push(edge);
    }
  }

  const baseMerges = new Set(
    baseline.mergeCandidates.map((c) => canonicalPairKey(c.sourceId, c.targetId)),
  );
  const curMerges = new Set(
    current.mergeCandidates.map((c) => canonicalPairKey(c.sourceId, c.targetId)),
  );
  let resolvedMergeCount = 0;
  let newMergeCount = 0;
  for (const key of baseMerges) {
    if (!curMerges.has(key)) resolvedMergeCount += 1;
  }
  for (const key of curMerges) {
    if (!baseMerges.has(key)) newMergeCount += 1;
  }

  const baseContras = new Set(
    baseline.contradictionCandidates.map((c) =>
      canonicalPairKey(c.sourceId, c.targetId),
    ),
  );
  const curContras = new Set(
    current.contradictionCandidates.map((c) =>
      canonicalPairKey(c.sourceId, c.targetId),
    ),
  );
  let resolvedContradictionCount = 0;
  let newContradictionCount = 0;
  for (const key of baseContras) {
    if (!curContras.has(key)) resolvedContradictionCount += 1;
  }
  for (const key of curContras) {
    if (!baseContras.has(key)) newContradictionCount += 1;
  }

  const baseMod = baseline.summary?.modularity;
  const curMod = current.summary?.modularity;
  const modularityDelta =
    typeof baseMod === "number" && typeof curMod === "number"
      ? Math.round((curMod - baseMod) * 10000) / 10000
      : null;

  const baseMrr = getPatchMrr(baseline);
  const curMrr = getPatchMrr(current);
  const mrrDelta =
    typeof baseMrr === "number" && typeof curMrr === "number"
      ? Math.round((curMrr - baseMrr) * 10000) / 10000
      : null;

  return {
    addedEdges,
    clusterCountDelta:
      getPatchClusterCount(current) - getPatchClusterCount(baseline),
    modularityDelta,
    mrrDelta,
    newContradictionCount,
    newMergeCount,
    removedEdges,
    resolvedContradictionCount,
    resolvedMergeCount,
    retainedEdgeCount,
  };
}
