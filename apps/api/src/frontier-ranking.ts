import type {
  MemoryRecord,
  MemoryType,
  SearchBreakdown,
  SearchResult,
  SearchTuning,
} from "@openmemory/core";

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
export const DEFAULT_HALF_LIFE_DAYS = 45;
export const MIN_SEMANTIC_SCORE = 0.35;

/**
 * Largest share of a memory's relevance that its priors (utility, freshness,
 * importance, confidence, activation) can take away. X can outrank Y only if
 * `rel(X) >= (1 - PRIOR_INFLUENCE) * rel(Y)`.
 */
export const PRIOR_INFLUENCE = 0.22;
/**
 * Relevance ceiling of a graph-only match, as a share of the best direct match.
 * Must stay below `1 - PRIOR_INFLUENCE`, or priors could lift a graph-only
 * match above the best direct one.
 */
export const GRAPH_RELEVANCE_CAP = 0.75;
/** Weights sum to 1, so the combined prior stays in [0, 1]. */
const PRIOR_WEIGHTS = {
  utilityQ: 0.35,
  freshness: 0.25,
  importance: 0.2,
  confidence: 0.1,
  activation: 0.1,
};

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
  /** Pre-parsed `Date.parse(now)` to avoid repeating timestamp parsing per row. */
  nowMs?: number;
  asOf?: string;
  /** Pre-parsed `Date.parse(asOf)` to avoid repeating timestamp parsing per row. */
  asOfMs?: number;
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
  /** From `computeRelevance`. */
  relevance: number;
  now: string;
  /** Pre-parsed `Date.parse(now)` to avoid repeating timestamp parsing per candidate. */
  nowMs?: number;
  isAsOfQuery: boolean;
  tuning?: SearchTuning;
};

export type HybridScoreWithBreakdown = {
  score: number;
  prior: number;
  freshness: number;
  activation: number;
  utilityQ: number;
};

const MAX_TOKEN_LENGTH = 64;
const DIACRITIC_RE = /\p{Diacritic}/gu;
const NON_WORD_UNICODE_RE = /[^\p{L}\p{N}]+/u;
const POSSESSIVE_RE = /(\p{L})['\u2019]s(?![\p{L}\p{N}])/giu;
const AS_WRITTEN_SPLIT_RE = /[^\p{L}\p{N}\p{M}]+/u;
const LOG1P_12 = Math.log1p(12);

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

function hasNonAscii(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    if (value.charCodeAt(i) > 0x7f) {
      return true;
    }
  }
  return false;
}

function scanAsciiTokens(
  value: string,
  emit: (token: string) => void,
): void {
  const len = value.length;
  let start = -1;
  let hasUpper = false;
  for (let i = 0; i < len; i += 1) {
    const code = value.charCodeAt(i);
    const isUpper = code >= 65 && code <= 90;
    const isWord =
      isUpper || (code >= 97 && code <= 122) || (code >= 48 && code <= 57);
    if (isWord) {
      if (start === -1) {
        start = i;
        hasUpper = isUpper;
      } else if (isUpper && i - start < MAX_TOKEN_LENGTH) {
        hasUpper = true;
      }
    } else if (start !== -1) {
      const end = i - start > MAX_TOKEN_LENGTH ? start + MAX_TOKEN_LENGTH : i;
      const slice = value.slice(start, end);
      emit(hasUpper ? slice.toLowerCase() : slice);
      start = -1;
      hasUpper = false;
    }
  }
  if (start !== -1) {
    const end =
      len - start > MAX_TOKEN_LENGTH ? start + MAX_TOKEN_LENGTH : len;
    const slice = value.slice(start, end);
    emit(hasUpper ? slice.toLowerCase() : slice);
  }
}

function collectTokens(value: string, emit: (token: string) => void): void {
  if (!hasNonAscii(value)) {
    scanAsciiTokens(value, emit);
    return;
  }
  const normalized = value
    .normalize("NFKD")
    .replace(DIACRITIC_RE, "")
    .toLowerCase();
  if (!hasNonAscii(normalized)) {
    scanAsciiTokens(normalized, emit);
    return;
  }
  const rawTokens = normalized.split(NON_WORD_UNICODE_RE);
  for (const token of rawTokens) {
    if (!token) {
      continue;
    }
    emit(
      token.length > MAX_TOKEN_LENGTH
        ? token.slice(0, MAX_TOKEN_LENGTH)
        : token,
    );
  }
}

export function tokenize(value: string): string[] {
  const tokens: string[] = [];
  collectTokens(value, (token) => {
    tokens.push(token);
  });
  return tokens;
}

// FTS5 MATCH takes this many terms. Coverage is scored over the same terms,
// so a long query is not marked down for words that were never searched.
const MAX_QUERY_TERMS = 24;

// "Sarah's" would otherwise split into "sarah" and a stray "s" that matches
// every other possessive and drags coverage down where it does not.
function stripPossessives(query: string): string {
  if (!query.includes("'") && !query.includes("\u2019")) {
    return query;
  }
  return query.replace(POSSESSIVE_RE, "$1");
}

export function extractQueryTerms(query: string): string[] {
  const seen = new Set<string>();
  const all: string[] = [];
  const contentTerms: string[] = [];
  collectTokens(stripPossessives(query), (token) => {
    if (seen.has(token)) {
      return;
    }
    seen.add(token);
    if (all.length < MAX_QUERY_TERMS) {
      all.push(token);
    }
    if (contentTerms.length < MAX_QUERY_TERMS && !STOP_WORDS.has(token)) {
      contentTerms.push(token);
    }
  });
  return contentTerms.length > 0 ? contentTerms : all;
}

export function buildFts5MatchQuery(
  query: string,
  precomputedTerms?: readonly string[],
): string | undefined {
  const terms = new Set(precomputedTerms ?? extractQueryTerms(query));
  if (terms.size === 0) {
    return undefined;
  }
  // Pure ASCII queries shorter than MAX_TOKEN_LENGTH fold identically in SQLite
  // unicode61 and `tokenize`, so no as-written fallback terms are needed.
  if (!hasNonAscii(query) && query.length <= MAX_TOKEN_LENGTH) {
    const quoted: string[] = [];
    for (const term of terms) {
      quoted.push(`"${term}"`);
    }
    return quoted.join(" OR ");
  }
  // The index keeps the text as written, and its tokenizer folds fewer
  // characters than `tokenize` does (not Hangul, voiced kana or Vietnamese),
  // so a term that folding or truncation changed is also searched as written.
  const combined = new Set(terms);
  const rawWords = stripPossessives(query)
    .normalize("NFC")
    .toLowerCase()
    .split(AS_WRITTEN_SPLIT_RE);
  for (const word of rawWords) {
    if (
      word &&
      !combined.has(word) &&
      tokenize(word).some((term) => terms.has(term))
    ) {
      combined.add(word);
    }
  }
  const quoted: string[] = [];
  for (const term of combined) {
    quoted.push(`"${term}"`);
  }
  return quoted.join(" OR ");
}

export function computeTermCoverage(
  queryTerms: string[],
  content: string,
  tags: string[],
): number {
  if (queryTerms.length === 0) {
    return 0;
  }
  const docTerms = new Set<string>();
  const addTerm = (token: string) => {
    docTerms.add(token);
  };
  collectTokens(content, addTerm);
  for (const tag of tags) {
    if (tag) {
      collectTokens(tag, addTerm);
    }
  }
  if (docTerms.size === 0) {
    return 0;
  }
  let matched = 0;
  for (const term of queryTerms) {
    if (docTerms.has(term)) {
      matched += 1;
      continue;
    }
    // Lightweight stem prefix fallback so FTS5 porter hits align with coverage
    if (term.length >= 4) {
      const stem = term.slice(0, Math.max(4, term.length - 2));
      if (hasPrefixMatch(docTerms, stem)) {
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
    const asOfMs =
      options.asOfMs !== undefined ? options.asOfMs : parseIsoMs(options.asOf);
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

  // A superseded memory with an end date still ahead is current until its
  // scheduled replacement starts; the date check below ends it.
  const awaitsReplacement =
    memory.status === "superseded" && memory.validUntil !== undefined;
  if (
    !options.includeHistorical &&
    !awaitsReplacement &&
    (memory.status !== "active" || !memory.isLatest)
  ) {
    return false;
  }
  if (
    !options.includeHistorical &&
    (memory.validFrom !== undefined || memory.validUntil !== undefined)
  ) {
    const nowMs =
      options.nowMs !== undefined ? options.nowMs : parseIsoMs(options.now);
    // A memory scheduled to take effect later is not current yet. `asOf` and
    // `includeHistorical` queries can still reach it.
    if (memory.validFrom !== undefined) {
      const validFromMs = parseIsoMs(memory.validFrom);
      if (
        nowMs !== undefined &&
        validFromMs !== undefined &&
        validFromMs > nowMs
      ) {
        return false;
      }
    }
    if (memory.validUntil !== undefined) {
      const validUntilMs = parseIsoMs(memory.validUntil);
      if (
        nowMs === undefined ||
        validUntilMs === undefined ||
        validUntilMs <= nowMs
      ) {
        return false;
      }
    }
  }
  return true;
}

export function isEdgeVisibleAtTime(
  edge: PprEdge,
  asOf?: string,
  asOfMs?: number,
): boolean {
  if (asOf === undefined) {
    return true;
  }
  const resolvedAsOfMs = asOfMs !== undefined ? asOfMs : parseIsoMs(asOf);
  if (resolvedAsOfMs === undefined) {
    return false;
  }
  const effectiveStartRaw = edge.validFrom ?? edge.createdAt;
  if (effectiveStartRaw !== undefined) {
    const effectiveStartMs = parseIsoMs(effectiveStartRaw);
    if (effectiveStartMs === undefined || effectiveStartMs > resolvedAsOfMs) {
      return false;
    }
  }
  if (edge.validUntil !== undefined) {
    const validUntilMs = parseIsoMs(edge.validUntil);
    if (validUntilMs === undefined || validUntilMs <= resolvedAsOfMs) {
      return false;
    }
  }
  return true;
}

/**
 * Bounded multi-hop HippoRAG-style Personalized PageRank over a local subgraph.
 * Uses a lazy random walk self-loop so power iterations propagate cleanly
 * across 1..N hops without bipartite parity oscillation. Backed by dense CSR
 * typed arrays for allocation-free inner iterations.
 */
export function runBoundedPpr(
  seedWeights: Map<string, number>,
  edges: PprEdge[],
  options: PprOptions = {},
): Map<string, number> {
  if (seedWeights.size === 0 || edges.length === 0) {
    return new Map();
  }

  const rawDamping = options.damping ?? DEFAULT_PPR_DAMPING;
  const damping = Number.isFinite(rawDamping)
    ? clamp01(rawDamping)
    : DEFAULT_PPR_DAMPING;
  const rawIterations = options.iterations ?? DEFAULT_PPR_ITERATIONS;
  const iterations = Number.isFinite(rawIterations)
    ? Math.max(1, Math.min(Math.trunc(rawIterations), 6))
    : DEFAULT_PPR_ITERATIONS;
  const rawSelfLoop = options.selfLoopWeight ?? DEFAULT_PPR_SELF_LOOP;
  const selfLoop = Number.isFinite(rawSelfLoop)
    ? Math.max(0, rawSelfLoop)
    : DEFAULT_PPR_SELF_LOOP;

  const nodeIndex = new Map<string, number>();
  const nodeIds: string[] = [];
  const internNode = (id: string): number => {
    const existing = nodeIndex.get(id);
    if (existing !== undefined) {
      return existing;
    }
    const nextId = nodeIds.length;
    nodeIndex.set(id, nextId);
    nodeIds.push(id);
    return nextId;
  };

  let seedTotal = 0;
  const positiveSeeds: Array<[number, number]> = [];
  for (const [id, weight] of seedWeights) {
    if (Number.isFinite(weight) && weight > 0) {
      positiveSeeds.push([internNode(id), weight]);
      seedTotal += weight;
    }
  }
  if (seedTotal <= 0) {
    return new Map();
  }

  // Pass 1: filter valid edges, intern endpoints, and count directed out-degrees.
  const validEdgeCount = edges.length;
  const edgeSrc = new Int32Array(validEdgeCount);
  const edgeDst = new Int32Array(validEdgeCount);
  const edgeFwd = new Float64Array(validEdgeCount);
  const edgeRev = new Float64Array(validEdgeCount);
  let keptEdges = 0;

  for (const edge of edges) {
    if (edge.sourceId === edge.targetId) {
      continue;
    }
    const baseWeight = Number.isFinite(edge.weight)
      ? Math.max(0.05, Math.min(1, edge.weight))
      : 0.05;
    const isBidirectional =
      edge.relationship === "shares_entity" ||
      edge.relationship === "relates_to";
    edgeSrc[keptEdges] = internNode(edge.sourceId);
    edgeDst[keptEdges] = internNode(edge.targetId);
    edgeFwd[keptEdges] = baseWeight;
    edgeRev[keptEdges] = isBidirectional ? baseWeight : baseWeight * 0.85;
    keptEdges += 1;
  }

  if (keptEdges === 0) {
    let maxPersonalization = 0;
    for (const [, weight] of positiveSeeds) {
      const p = weight / seedTotal;
      if (p > maxPersonalization) {
        maxPersonalization = p;
      }
    }
    if (maxPersonalization <= 0) {
      return new Map();
    }
    const normalized = new Map<string, number>();
    for (const [idx, weight] of positiveSeeds) {
      normalized.set(
        nodeIds[idx]!,
        clamp01(weight / seedTotal / maxPersonalization),
      );
    }
    return normalized;
  }

  const nodeCount = nodeIds.length;
  const outDegree = new Int32Array(nodeCount);
  for (let i = 0; i < keptEdges; i += 1) {
    outDegree[edgeSrc[i]!] += 1;
    outDegree[edgeDst[i]!] += 1;
  }

  // Build CSR adjacency and precompute outgoing total weight (including self-loop).
  const rowOffsets = new Int32Array(nodeCount + 1);
  for (let u = 0; u < nodeCount; u += 1) {
    rowOffsets[u + 1] = rowOffsets[u]! + outDegree[u]!;
  }
  const totalArcs = rowOffsets[nodeCount]!;
  const colTargets = new Int32Array(totalArcs);
  const arcWeights = new Float64Array(totalArcs);
  const outTotal = new Float64Array(nodeCount);
  const writeCursor = new Int32Array(rowOffsets);

  for (let i = 0; i < keptEdges; i += 1) {
    const u = edgeSrc[i]!;
    const v = edgeDst[i]!;
    const fwd = edgeFwd[i]!;
    const rev = edgeRev[i]!;

    const posU = writeCursor[u]!;
    writeCursor[u] = posU + 1;
    colTargets[posU] = v;
    arcWeights[posU] = fwd;
    outTotal[u] = outTotal[u]! + fwd;

    const posV = writeCursor[v]!;
    writeCursor[v] = posV + 1;
    colTargets[posV] = u;
    arcWeights[posV] = rev;
    outTotal[v] = outTotal[v]! + rev;
  }
  for (let u = 0; u < nodeCount; u += 1) {
    if (outDegree[u]! > 0) {
      outTotal[u] = outTotal[u]! + selfLoop;
    }
  }

  const personalization = new Float64Array(nodeCount);
  const baseRestart = new Float64Array(nodeCount);
  const teleportFactor = 1 - damping;
  for (const [idx, weight] of positiveSeeds) {
    const p = weight / seedTotal;
    personalization[idx] = p;
    baseRestart[idx] = teleportFactor * p;
  }

  let ranks = new Float64Array(personalization);
  let next = new Float64Array(nodeCount);

  for (let iter = 0; iter < iterations; iter += 1) {
    next.set(baseRestart);

    for (let u = 0; u < nodeCount; u += 1) {
      const mass = ranks[u]!;
      if (mass <= 0) {
        continue;
      }
      const start = rowOffsets[u]!;
      const end = rowOffsets[u + 1]!;
      if (start === end) {
        next[u] = next[u]! + damping * mass;
        continue;
      }

      const scaledMass = (damping * mass) / outTotal[u]!;
      next[u] = next[u]! + scaledMass * selfLoop;
      for (let e = start; e < end; e += 1) {
        const target = colTargets[e]!;
        next[target] = next[target]! + scaledMass * arcWeights[e]!;
      }
    }

    const prev = ranks;
    ranks = next;
    next = prev;
  }

  let maxRank = 0;
  for (let u = 0; u < nodeCount; u += 1) {
    const score = ranks[u]!;
    if (score > maxRank) {
      maxRank = score;
    }
  }
  if (maxRank <= 0) {
    return new Map();
  }

  const normalized = new Map<string, number>();
  for (let u = 0; u < nodeCount; u += 1) {
    const score = ranks[u]!;
    if (score > 0 || personalization[u]! > 0) {
      normalized.set(nodeIds[u]!, clamp01(score / maxRank));
    }
  }
  return normalized;
}

export function getFadeMemDecayRate(type: MemoryType): number {
  return FADEMEM_DECAY_RATES[type] ?? FADEMEM_DECAY_RATES.fact;
}

function resolveHalfLifeScale(decayHalfLifeDays: number | undefined): number {
  if (
    !Number.isFinite(decayHalfLifeDays) ||
    (decayHalfLifeDays as number) <= 0
  ) {
    return 1;
  }
  return DEFAULT_HALF_LIFE_DAYS / Math.max(7, decayHalfLifeDays as number);
}

function computeFadeMemFreshnessMs(
  type: MemoryType,
  anchorMs: number | undefined,
  nowMs: number | undefined,
  tuning?: Pick<SearchTuning, "decayModel" | "decayHalfLifeDays">,
): number {
  if (tuning?.decayModel === "none") {
    return 1;
  }
  const ageDays =
    computeAgeDaysFromMs(anchorMs, nowMs) *
    resolveHalfLifeScale(tuning?.decayHalfLifeDays);
  const decay =
    tuning?.decayModel === "act_r" ? 0.5 : getFadeMemDecayRate(type);
  return clamp01((1 + ageDays) ** -decay);
}

/** Age of the content itself. Access feeds activation only, not freshness. */
export function computeFadeMemFreshness(
  memory: Pick<MemoryRecord, "type" | "updatedAt" | "createdAt">,
  now: string,
  tuning?: Pick<SearchTuning, "decayModel" | "decayHalfLifeDays">,
  nowMs?: number,
): number {
  if (tuning?.decayModel === "none") {
    return 1;
  }
  const anchor = memory.updatedAt ?? memory.createdAt;
  const resolvedNowMs = nowMs !== undefined ? nowMs : parseIsoMs(now);
  return computeFadeMemFreshnessMs(
    memory.type,
    parseIsoMs(anchor),
    resolvedNowMs,
    tuning,
  );
}

function computeActrActivationMs(
  type: MemoryType,
  createdMs: number | undefined,
  lastAccessedMs: number | undefined,
  rawAccessCount: number | undefined,
  nowMs: number | undefined,
  tuning?: Pick<SearchTuning, "decayModel" | "decayHalfLifeDays">,
): number {
  if (tuning?.decayModel === "none") {
    return 1;
  }
  const decay =
    tuning?.decayModel === "act_r" ? 0.5 : getFadeMemDecayRate(type);
  const scale = resolveHalfLifeScale(tuning?.decayHalfLifeDays);
  const encodingAgeDays = computeAgeDaysFromMs(createdMs, nowMs) * scale;
  const accessCount = Number.isFinite(rawAccessCount)
    ? Math.max(0, rawAccessCount as number)
    : 0;

  const baseActivation = (1 + encodingAgeDays) ** -decay;
  let activationSum = baseActivation;
  if (accessCount > 0) {
    const lastAgeDays =
      lastAccessedMs === createdMs
        ? encodingAgeDays
        : computeAgeDaysFromMs(lastAccessedMs, nowMs) * scale;
    if (lastAgeDays === encodingAgeDays) {
      activationSum += baseActivation;
      if (accessCount > 1) {
        activationSum += (accessCount - 1) * baseActivation;
      }
    } else {
      const midAgeDays = (lastAgeDays + encodingAgeDays) / 2;
      activationSum += (1 + lastAgeDays) ** -decay;
      if (accessCount > 1) {
        activationSum += (accessCount - 1) * (1 + midAgeDays) ** -decay;
      }
    }
  }

  return clamp01(Math.log1p(activationSum) / LOG1P_12);
}

export function computeActrActivation(
  memory: Pick<
    MemoryRecord,
    "type" | "accessCount" | "lastAccessedAt" | "createdAt"
  >,
  now: string,
  tuning?: Pick<SearchTuning, "decayModel" | "decayHalfLifeDays">,
  nowMs?: number,
): number {
  if (tuning?.decayModel === "none") {
    return 1;
  }
  const resolvedNowMs = nowMs !== undefined ? nowMs : parseIsoMs(now);
  const createdMs = parseIsoMs(memory.createdAt);
  const lastAccessedMs =
    memory.lastAccessedAt === undefined ||
    memory.lastAccessedAt === memory.createdAt
      ? createdMs
      : parseIsoMs(memory.lastAccessedAt);
  return computeActrActivationMs(
    memory.type,
    createdMs,
    lastAccessedMs,
    memory.accessCount,
    resolvedNowMs,
    tuning,
  );
}

export function updateUtilityQ(
  currentQ: number,
  helpful: boolean,
  alpha = DEFAULT_MEMRL_ALPHA,
): number {
  const finiteAlpha = Number.isFinite(alpha) ? alpha : DEFAULT_MEMRL_ALPHA;
  const safeAlpha = Math.max(0.05, Math.min(1, finiteAlpha));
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

/**
 * Relevance from the query itself: vector similarity and BM25, in [0, 1].
 * Agreement between the two can only add to what either gives alone.
 */
export function computeDirectRelevance(
  vectorScore: number,
  bm25Score: number,
  tuning?: Pick<SearchTuning, "semanticWeight" | "keywordWeight">,
): number {
  const rawVector = clamp01(vectorScore);
  const rawBm25 = clamp01(bm25Score);
  if (
    tuning?.semanticWeight === undefined &&
    tuning?.keywordWeight === undefined
  ) {
    const combined =
      rawVector > 0 && rawBm25 > 0
        ? rawVector * 0.55 + rawBm25 * 0.55 + 0.12
        : 0;
    return clamp01(Math.max(combined, rawVector * 0.85, rawBm25 * 0.78));
  }

  const semWeight = Number.isFinite(tuning.semanticWeight)
    ? Math.max(0, tuning.semanticWeight as number)
    : 0.45;
  const kwWeight = Number.isFinite(tuning.keywordWeight)
    ? Math.max(0, tuning.keywordWeight as number)
    : 0.25;
  const total = semWeight + kwWeight;
  if (total <= 0) {
    return 0;
  }
  const semScale = semWeight / total / (0.45 / 0.7);
  const kwScale = kwWeight / total / (0.25 / 0.7);
  const vector = clamp01(rawVector * semScale);
  const bm25 = clamp01(rawBm25 * kwScale);
  const combined =
    vector > 0 && bm25 > 0 ? vector * 0.55 + bm25 * 0.55 + 0.12 : 0;
  return clamp01(Math.max(combined, vector * 0.85, bm25 * 0.78));
}

/**
 * Direct relevance, or the graph's when that is higher. PageRank scores are
 * normalized to their own maximum, so they are scaled by the best direct match
 * to stay comparable with it.
 */
export function computeRelevance(signals: {
  directRelevance: number;
  pprScore: number;
  topDirectRelevance: number;
  graphWeight?: number;
}): number {
  const graphScale =
    signals.graphWeight !== undefined && Number.isFinite(signals.graphWeight)
      ? Math.max(0, (signals.graphWeight / 0.3) * GRAPH_RELEVANCE_CAP)
      : GRAPH_RELEVANCE_CAP;
  const boundedCap = Math.min(GRAPH_RELEVANCE_CAP, graphScale);
  const graphRelevance =
    boundedCap *
    clamp01(signals.pprScore) ** 0.65 *
    clamp01(signals.topDirectRelevance);
  return Math.max(clamp01(signals.directRelevance), graphRelevance);
}

/**
 * Relevance scaled by a factor in [1 - PRIOR_INFLUENCE, 1]. Not rounded:
 * rounding could tie two memories on either side of the bound.
 */
export function computeHybridScore(signals: HybridScoreSignals): number {
  return computeHybridScoreWithBreakdown(signals).score;
}

export function computeHybridScoreWithBreakdown(
  signals: HybridScoreSignals,
): HybridScoreWithBreakdown {
  const { memory, relevance, now, isAsOfQuery, tuning } = signals;
  let freshness = 1;
  let activation = 1;
  if (tuning?.decayModel !== "none") {
    const nowMs = signals.nowMs !== undefined ? signals.nowMs : parseIsoMs(now);
    const createdMs = parseIsoMs(memory.createdAt);
    const updatedMs =
      memory.updatedAt === undefined || memory.updatedAt === memory.createdAt
        ? createdMs
        : parseIsoMs(memory.updatedAt);
    const lastAccessedMs =
      memory.lastAccessedAt === undefined ||
      memory.lastAccessedAt === memory.createdAt
        ? createdMs
        : memory.lastAccessedAt === memory.updatedAt
          ? updatedMs
          : parseIsoMs(memory.lastAccessedAt);
    freshness = computeFadeMemFreshnessMs(memory.type, updatedMs, nowMs, tuning);
    activation = computeActrActivationMs(
      memory.type,
      createdMs,
      lastAccessedMs,
      memory.accessCount,
      nowMs,
      tuning,
    );
  }
  const utilityQ = clamp01(memory.utilityQ ?? clamp01(memory.importance));
  const prior = isCurrentForQuery(memory, isAsOfQuery)
    ? computePriorFromParts(memory, freshness, activation, utilityQ)
    : 0;
  return {
    score: clamp01(relevance) * (1 - PRIOR_INFLUENCE * (1 - prior)),
    prior,
    freshness,
    activation,
    utilityQ,
  };
}

function computePriorFromParts(
  memory: MemoryRecord,
  freshness: number,
  activation: number,
  utilityQ: number,
): number {
  const importance = clamp01(memory.importance);
  return clamp01(
    PRIOR_WEIGHTS.utilityQ * utilityQ +
      PRIOR_WEIGHTS.freshness * freshness +
      PRIOR_WEIGHTS.importance * importance +
      PRIOR_WEIGHTS.confidence * clamp01(memory.confidence) +
      PRIOR_WEIGHTS.activation * activation,
  );
}

export function buildSearchBreakdown(parts: {
  vectorScore: number;
  bm25Score: number;
  pprScore: number;
  directRelevance: number;
  relevance: number;
  freshness: number;
  activation: number;
  utilityQ: number;
  prior: number;
}): SearchBreakdown {
  const round = (v: number) => Number(clamp01(v).toFixed(4));
  return {
    vector: round(parts.vectorScore),
    bm25: round(parts.bm25Score),
    ppr: round(parts.pprScore),
    directRelevance: round(parts.directRelevance),
    relevance: round(parts.relevance),
    freshness: round(parts.freshness),
    activation: round(parts.activation),
    utilityQ: round(parts.utilityQ),
    prior: round(parts.prior),
  };
}

/** An `asOf` query treats a version that was current back then as current. */
function isCurrentForQuery(
  memory: MemoryRecord,
  isAsOfQuery: boolean,
): boolean {
  if (memory.status === "forgotten") {
    return false;
  }
  return isAsOfQuery || (memory.status === "active" && memory.isLatest);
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

function computeAgeDaysFromMs(
  tsMs: number | undefined,
  nowMs: number | undefined,
): number {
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
