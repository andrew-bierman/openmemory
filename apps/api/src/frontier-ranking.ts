import type { MemoryRecord, MemoryType, SearchResult } from "@openmemory/core";

export const FADEMEM_DECAY_RATES: Record<MemoryType, number> = {
  profile: 0.15,
  procedure: 0.18,
  decision: 0.2,
  preference: 0.2,
  fact: 0.38,
  insight: 0.42,
  episode: 0.75,
};

export const DEFAULT_PPR_DAMPING = 0.85;
export const DEFAULT_PPR_ITERATIONS = 2;
export const DEFAULT_PPR_SELF_LOOP = 0.35;
export const DEFAULT_MEMRL_ALPHA = 0.25;
export const MIN_SEMANTIC_SCORE = 0.35;

const STOP_WORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "by",
  "do",
  "does",
  "for",
  "from",
  "has",
  "have",
  "how",
  "i",
  "in",
  "is",
  "it",
  "me",
  "my",
  "of",
  "on",
  "or",
  "our",
  "that",
  "the",
  "their",
  "this",
  "to",
  "was",
  "we",
  "what",
  "when",
  "where",
  "which",
  "who",
  "why",
  "with",
]);

export type TemporalVisibilityOptions = {
  includeHistorical: boolean;
  includeForgotten: boolean;
  now: string;
  asOf?: string;
};

export type PprEdge = {
  sourceId: string;
  targetId: string;
  relationship: string;
  weight: number;
  createdAt?: string;
  validFrom?: string;
  validUntil?: string;
};

export type PprOptions = {
  damping?: number;
  iterations?: number;
  selfLoopWeight?: number;
};

export type HybridScoreSignals = {
  memory: MemoryRecord;
  vectorScore: number;
  bm25Score: number;
  pprScore: number;
  hasExplicitSemanticScores: boolean;
  now: string;
  isAsOfQuery: boolean;
};

const MAX_TOKEN_LENGTH = 64;

export function parseIsoMs(value: string | undefined): number | undefined {
  if (!value) {
    return undefined;
  }
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : undefined;
}

export function normalizeIsoTimestamp(value: string): string;
export function normalizeIsoTimestamp(value: undefined): undefined;
export function normalizeIsoTimestamp(
  value: string | undefined,
): string | undefined;
export function normalizeIsoTimestamp(
  value: string | undefined,
): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  const ms = parseIsoMs(value);
  if (ms === undefined) {
    return undefined;
  }
  return new Date(ms).toISOString();
}

export function tokenize(value: string): string[] {
  return value
    .normalize("NFKD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .map((token) =>
      token.length > MAX_TOKEN_LENGTH
        ? token.slice(0, MAX_TOKEN_LENGTH)
        : token,
    );
}

export function extractQueryTerms(query: string): string[] {
  const all = [...new Set(tokenize(query))];
  const contentTerms = all.filter((term) => !STOP_WORDS.has(term));
  return contentTerms.length > 0 ? contentTerms : all;
}

export function buildFts5MatchQuery(query: string): string | undefined {
  const terms = extractQueryTerms(query)
    .map((term) =>
      term.replace(/[^\p{L}\p{N}]/gu, "").slice(0, MAX_TOKEN_LENGTH),
    )
    .filter((term) => term.length > 0)
    .slice(0, 24);
  if (terms.length === 0) {
    return undefined;
  }
  return terms.map((term) => `"${term}"`).join(" OR ");
}

export function computeTermCoverage(
  queryTerms: string[],
  content: string,
  tags: string[],
): number {
  if (queryTerms.length === 0) {
    return 0;
  }
  const contentTerms = new Set(tokenize(content));
  const tagTerms = new Set(tags.flatMap(tokenize));
  let matched = 0;
  for (const term of queryTerms) {
    if (contentTerms.has(term) || tagTerms.has(term)) {
      matched += 1;
      continue;
    }
    // Lightweight stem prefix fallback so FTS5 porter hits align with coverage
    if (term.length >= 4) {
      const stem = term.slice(0, Math.max(4, term.length - 2));
      if (
        hasPrefixMatch(contentTerms, stem) ||
        hasPrefixMatch(tagTerms, stem)
      ) {
        matched += 1;
      }
    }
  }
  return matched / queryTerms.length;
}

function hasPrefixMatch(terms: Set<string>, stem: string): boolean {
  for (const candidate of terms) {
    if (candidate.startsWith(stem) || stem.startsWith(candidate)) {
      if (Math.min(candidate.length, stem.length) >= 4) {
        return true;
      }
    }
  }
  return false;
}

export function normalizeFts5Bm25(
  rawBm25: number,
  coverage: number,
  queryTermCount: number,
): number {
  // SQLite FTS5 bm25() returns negative numbers where more negative = stronger match.
  // On very small corpora (< 3 rows), IDF can flip sign slightly positive, so clamp cleanly.
  const effectiveCoverage =
    coverage > 0 ? coverage : 1 / Math.max(queryTermCount, 1);
  const negBm25 = -rawBm25;
  const bm25Strength =
    negBm25 >= 0
      ? negBm25 / (negBm25 + 2.5)
      : Math.max(0.05, 0.25 / (1 + Math.abs(negBm25)));
  return clamp01(0.55 * effectiveCoverage + 0.45 * bm25Strength);
}

export function isWeakLexicalDistractor(options: {
  queryTermCount: number;
  coverage: number;
  bm25Score: number;
  vectorScore: number;
  pprScore: number;
}): boolean {
  if (options.pprScore > 0 || options.queryTermCount < 4) {
    return false;
  }
  if (options.queryTermCount >= 5 && options.coverage < 0.25) {
    return options.vectorScore < 0.45;
  }
  if (options.vectorScore >= MIN_SEMANTIC_SCORE) {
    return false;
  }
  return options.coverage < 0.25;
}

export function isVisibleAtTime(
  memory: MemoryRecord,
  options: TemporalVisibilityOptions,
): boolean {
  if (!options.includeForgotten && memory.status === "forgotten") {
    return false;
  }

  if (options.asOf !== undefined) {
    const asOfMs = parseIsoMs(options.asOf);
    if (asOfMs === undefined) {
      return false;
    }
    const effectiveStartMs = parseIsoMs(memory.validFrom ?? memory.createdAt);
    if (effectiveStartMs === undefined || effectiveStartMs > asOfMs) {
      return false;
    }
    if (memory.validUntil !== undefined) {
      const validUntilMs = parseIsoMs(memory.validUntil);
      if (validUntilMs === undefined || validUntilMs <= asOfMs) {
        return false;
      }
    }
    if (memory.validUntil === undefined && memory.supersededAt !== undefined) {
      const supersededAtMs = parseIsoMs(memory.supersededAt);
      if (supersededAtMs === undefined || supersededAtMs <= asOfMs) {
        return false;
      }
    }
    if (
      memory.validUntil === undefined &&
      memory.supersededAt === undefined &&
      !options.includeHistorical &&
      (memory.status !== "active" || !memory.isLatest)
    ) {
      return false;
    }
    return true;
  }

  if (
    !options.includeHistorical &&
    (memory.status !== "active" || !memory.isLatest)
  ) {
    return false;
  }
  if (!options.includeHistorical && memory.validUntil !== undefined) {
    const nowMs = parseIsoMs(options.now);
    const validUntilMs = parseIsoMs(memory.validUntil);
    if (
      nowMs === undefined ||
      validUntilMs === undefined ||
      validUntilMs <= nowMs
    ) {
      return false;
    }
  }
  return true;
}

export function isEdgeVisibleAtTime(edge: PprEdge, asOf?: string): boolean {
  if (asOf === undefined) {
    return true;
  }
  const asOfMs = parseIsoMs(asOf);
  if (asOfMs === undefined) {
    return false;
  }
  const effectiveStartRaw = edge.validFrom ?? edge.createdAt;
  if (effectiveStartRaw !== undefined) {
    const effectiveStartMs = parseIsoMs(effectiveStartRaw);
    if (effectiveStartMs === undefined || effectiveStartMs > asOfMs) {
      return false;
    }
  }
  if (edge.validUntil !== undefined) {
    const validUntilMs = parseIsoMs(edge.validUntil);
    if (validUntilMs === undefined || validUntilMs <= asOfMs) {
      return false;
    }
  }
  return true;
}

/**
 * Bounded 2-hop HippoRAG-style Personalized PageRank over a local subgraph.
 * Uses a lazy random walk self-loop so 2 iterations propagate cleanly from
 * seeds -> 1-hop -> 2-hop without bipartite parity oscillation.
 */
export function runBoundedPpr(
  seedWeights: Map<string, number>,
  edges: PprEdge[],
  options: PprOptions = {},
): Map<string, number> {
  if (seedWeights.size === 0 || edges.length === 0) {
    return new Map();
  }

  const damping = options.damping ?? DEFAULT_PPR_DAMPING;
  const iterations = Math.max(
    1,
    Math.min(options.iterations ?? DEFAULT_PPR_ITERATIONS, 6),
  );
  const selfLoop = options.selfLoopWeight ?? DEFAULT_PPR_SELF_LOOP;

  const personalization = new Map<string, number>();
  let seedTotal = 0;
  for (const [id, weight] of seedWeights) {
    if (weight > 0) {
      personalization.set(id, weight);
      seedTotal += weight;
    }
  }
  if (seedTotal <= 0) {
    return new Map();
  }
  for (const [id, weight] of personalization) {
    personalization.set(id, weight / seedTotal);
  }

  const adjacency = new Map<string, Array<{ to: string; weight: number }>>();
  const pushArc = (from: string, to: string, weight: number) => {
    if (from === to || weight <= 0) {
      return;
    }
    let list = adjacency.get(from);
    if (!list) {
      list = [];
      adjacency.set(from, list);
    }
    list.push({ to, weight });
  };

  for (const edge of edges) {
    const baseWeight = Math.max(0.05, Math.min(1, edge.weight));
    const isBidirectional =
      edge.relationship === "shares_entity" ||
      edge.relationship === "relates_to";
    pushArc(edge.sourceId, edge.targetId, baseWeight);
    pushArc(
      edge.targetId,
      edge.sourceId,
      isBidirectional ? baseWeight : baseWeight * 0.85,
    );
  }

  let ranks = new Map<string, number>(personalization);
  for (let iter = 0; iter < iterations; iter += 1) {
    const next = new Map<string, number>();
    for (const [id, p] of personalization) {
      next.set(id, (1 - damping) * p);
    }

    for (const [nodeId, mass] of ranks) {
      if (mass <= 0) {
        continue;
      }
      const neighbors = adjacency.get(nodeId);
      if (!neighbors || neighbors.length === 0) {
        next.set(nodeId, (next.get(nodeId) ?? 0) + damping * mass);
        continue;
      }

      let outgoingTotal = selfLoop;
      for (const neighbor of neighbors) {
        outgoingTotal += neighbor.weight;
      }

      next.set(
        nodeId,
        (next.get(nodeId) ?? 0) + damping * mass * (selfLoop / outgoingTotal),
      );
      for (const neighbor of neighbors) {
        const transferred = damping * mass * (neighbor.weight / outgoingTotal);
        next.set(neighbor.to, (next.get(neighbor.to) ?? 0) + transferred);
      }
    }

    ranks = next;
  }

  let maxRank = 0;
  for (const score of ranks.values()) {
    if (score > maxRank) {
      maxRank = score;
    }
  }
  if (maxRank <= 0) {
    return new Map();
  }

  const normalized = new Map<string, number>();
  for (const [id, score] of ranks) {
    normalized.set(id, clamp01(score / maxRank));
  }
  return normalized;
}

export function getFadeMemDecayRate(type: MemoryType): number {
  return FADEMEM_DECAY_RATES[type] ?? FADEMEM_DECAY_RATES.fact;
}

export function computeFadeMemFreshness(
  memory: Pick<
    MemoryRecord,
    "type" | "lastAccessedAt" | "updatedAt" | "createdAt"
  >,
  now: string,
): number {
  const anchor = memory.lastAccessedAt ?? memory.updatedAt ?? memory.createdAt;
  const ageDays = computeAgeDays(anchor, now);
  const decay = getFadeMemDecayRate(memory.type);
  return clamp01((1 + ageDays) ** -decay);
}

export function computeActrActivation(
  memory: Pick<
    MemoryRecord,
    "type" | "accessCount" | "lastAccessedAt" | "createdAt"
  >,
  now: string,
): number {
  const decay = getFadeMemDecayRate(memory.type);
  const encodingAgeDays = computeAgeDays(memory.createdAt, now);
  const accessCount = Math.max(0, memory.accessCount ?? 0);

  let activationSum = (1 + encodingAgeDays) ** -decay;
  if (accessCount > 0) {
    const lastAgeDays = computeAgeDays(
      memory.lastAccessedAt ?? memory.createdAt,
      now,
    );
    const midAgeDays = (lastAgeDays + encodingAgeDays) / 2;
    activationSum += (1 + lastAgeDays) ** -decay;
    if (accessCount > 1) {
      activationSum += (accessCount - 1) * (1 + midAgeDays) ** -decay;
    }
  }

  return clamp01(Math.log1p(activationSum) / Math.log1p(12));
}

export function updateUtilityQ(
  currentQ: number,
  helpful: boolean,
  alpha = DEFAULT_MEMRL_ALPHA,
): number {
  const safeAlpha = Math.max(0.05, Math.min(1, alpha));
  const safeCurrent = clamp01(currentQ);
  const reward = helpful ? 1 : 0;
  return Number(
    clamp01((1 - safeAlpha) * safeCurrent + safeAlpha * reward).toFixed(4),
  );
}

export function classifySearchReason(
  vectorScore: number,
  bm25Score: number,
): SearchResult["reason"] {
  if (vectorScore > 0 && vectorScore >= bm25Score) {
    return "semantic";
  }
  if (bm25Score > 0) {
    return "keyword";
  }
  return "graph";
}

export function computeHybridScore(signals: HybridScoreSignals): number {
  const { memory, vectorScore, bm25Score, pprScore, now, isAsOfQuery } =
    signals;
  const reason = classifySearchReason(vectorScore, bm25Score);

  let directScore = 0;
  if (vectorScore > 0 && bm25Score > 0) {
    directScore = clamp01(vectorScore * 0.55 + bm25Score * 0.55 + 0.12);
  } else if (vectorScore > 0) {
    directScore = clamp01(vectorScore * 0.85);
  } else if (bm25Score > 0) {
    directScore = clamp01(bm25Score * 0.78);
  }

  const pprContribution = pprScore > 0 ? clamp01(pprScore ** 0.65 * 0.8) : 0;
  const baseRelevance = clamp01(
    Math.max(directScore, pprContribution) +
      0.35 * Math.min(directScore, pprContribution),
  );

  const freshness = computeFadeMemFreshness(memory, now);
  const activation = computeActrActivation(memory, now);
  const utilityQ = clamp01(memory.utilityQ ?? memory.importance ?? 0.5);

  const score =
    baseRelevance * 0.54 +
    reasonBoost(reason) +
    memory.importance * 0.08 +
    memory.confidence * 0.06 +
    utilityQ * 0.11 +
    freshness * 0.09 +
    activation * 0.06 +
    currentnessBoost(memory, isAsOfQuery);

  return Number(Math.max(0, score).toFixed(6));
}

function reasonBoost(reason: SearchResult["reason"]): number {
  if (reason === "semantic") {
    return 0.06;
  }
  if (reason === "keyword") {
    return 0.05;
  }
  return 0.03;
}

function currentnessBoost(memory: MemoryRecord, isAsOfQuery: boolean): number {
  if (memory.status === "forgotten") {
    return -0.3;
  }
  if (isAsOfQuery) {
    return 0.04;
  }
  if (memory.status === "active" && memory.isLatest) {
    return 0.04;
  }
  return -0.08;
}

export function formatProceduresMarkdown(procedures: MemoryRecord[]): string {
  if (procedures.length === 0) {
    return "No active procedures have been recorded yet.";
  }

  const lines = ["# Active Procedures", ""];
  for (let index = 0; index < procedures.length; index += 1) {
    const procedure = procedures[index];
    if (!procedure) {
      continue;
    }
    const tagPrefix =
      procedure.tags.length > 0 ? `[${procedure.tags.join(", ")}] ` : "";
    lines.push(
      `${index + 1}. ${tagPrefix}${procedure.content} (${procedure.id})`,
    );
  }
  return lines.join("\n");
}

function computeAgeDays(timestamp: string, now: string): number {
  const nowMs = parseIsoMs(now);
  const tsMs = parseIsoMs(timestamp);
  if (nowMs === undefined || tsMs === undefined) {
    return 0;
  }
  const deltaMs = nowMs - tsMs;
  if (!Number.isFinite(deltaMs) || deltaMs <= 0) {
    return 0;
  }
  return deltaMs / 86_400_000;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.max(0, Math.min(1, value));
}
