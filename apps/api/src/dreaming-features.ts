import {
  createDreamProposalId,
  type DreamProposal,
  DreamProposalSchema,
  type GraphRelationship,
  type MemoryRecord,
} from "@openmemory/core";
import { parseIsoMs, tokenize } from "./frontier-ranking";
import { mergeUnique } from "./memory-signals";

export const DUPLICATE_JACCARD_THRESHOLD = 0.72;
export const STALE_SUPERSEDE_GAP_MS = 30 * 86_400_000;
/** The longest tag a memory may have. */
export const MAX_TAG_LENGTH = 80;
/**
 * Entity ids run to 160 characters and memory ids to 200, but a proposal has
 * 500 for its summary and 500 for its rationale. Both leave room for `...`.
 */
export const MAX_SIGNAL_LABEL = 80;
export const MAX_LINK_SUMMARY = 497;

const ANCHOR_TYPES = new Set(["decision", "procedure", "preference"]);
const EVIDENCE_TYPES = new Set(["fact", "insight", "episode"]);
const SUPERSEDE_STALE_TYPES = new Set([
  "fact",
  "preference",
  "decision",
  "episode",
]);

const DREAM_STOP_WORDS = new Set([
  "a",
  "about",
  "after",
  "all",
  "also",
  "an",
  "and",
  "any",
  "are",
  "as",
  "at",
  "be",
  "because",
  "been",
  "before",
  "between",
  "both",
  "but",
  "by",
  "can",
  "could",
  "did",
  "do",
  "does",
  "each",
  "for",
  "from",
  "had",
  "has",
  "have",
  "here",
  "how",
  "if",
  "in",
  "into",
  "is",
  "it",
  "its",
  "just",
  "like",
  "may",
  "more",
  "most",
  "must",
  "new",
  "no",
  "not",
  "now",
  "of",
  "on",
  "one",
  "only",
  "or",
  "other",
  "our",
  "out",
  "over",
  "same",
  "should",
  "so",
  "some",
  "such",
  "than",
  "that",
  "the",
  "their",
  "them",
  "then",
  "there",
  "these",
  "they",
  "this",
  "those",
  "through",
  "to",
  "too",
  "under",
  "up",
  "use",
  "used",
  "using",
  "very",
  "was",
  "we",
  "were",
  "what",
  "when",
  "where",
  "which",
  "while",
  "who",
  "why",
  "will",
  "with",
  "would",
  "you",
  "your",
]);

const GENERIC_CLUSTER_TAGS = new Set([
  "api",
  "conversation",
  "distractor",
  "episode",
  "fact",
  "insight",
  "memory",
  "note",
  "procedure",
]);

const NEGATION_PATTERN =
  /\b(?:no longer|never|avoid|disabled?|stopped?|deprecated|don't|do not|cannot|can't|won't|removed|dropped|not using|not allowed|instead of)\b/i;

/**
 * Any negating word. Too broad to call two related memories contradictory, but
 * two that otherwise read alike are not duplicates when only one has it.
 */
const NEGATING_WORD_PATTERN = /\b(?:no|not|never|cannot|without)\b|n['’]t\b/i;

const TRANSITION_PATTERN =
  /\b(?:switched to|migrated to|moved to|replaced|now uses|new default|instead of|updated to|supersedes|changed to|shifted to)\b/i;

const DEPENDS_PATTERN =
  /\b(?:depends on|requires|needs|prerequisite|blocked by)\b/i;

const USES_PATTERN = /\b(?:uses|calls|runs on|built with|powered by)\b/i;
const NON_ALNUM_SPACE_RE = /[^\p{L}\p{N}\s]+/gu;
const WHITESPACE_RUN_RE = /\s+/g;

function isPureAscii(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    if (value.charCodeAt(i) > 0x7f) {
      return false;
    }
  }
  return true;
}

export type MemoryFeatures = {
  normalizedContent: string;
  negated: boolean;
  strictNegated: boolean;
  hasTransitionCue: boolean;
  createdOrUpdatedMs: number | undefined;
  contentTokens: Set<string>;
  domainTokens: Set<string>;
  tags: Set<string>;
  entities: Set<string>;
  signals: Set<string>;
};

export function extractFeatures(memory: MemoryRecord): MemoryFeatures {
  const tokens = tokenize(memory.content);
  const contentTokens = new Set<string>();
  const domainTokens = new Set<string>();
  let hasMaxLenToken = false;
  for (const token of tokens) {
    if (token.length >= 64) {
      hasMaxLenToken = true;
    }
    if (token.length >= 2 && !DREAM_STOP_WORDS.has(token)) {
      contentTokens.add(token);
      if (token.length >= 4) {
        domainTokens.add(token);
      }
    }
  }
  const tags = new Set<string>();
  for (const rawTag of memory.tags) {
    const tag = rawTag.trim().toLowerCase();
    if (tag.length >= 2) {
      tags.add(tag);
    }
  }
  const entities = new Set<string>();
  for (const rawEntity of memory.entityIds) {
    const entity = rawEntity.trim().toLowerCase();
    if (entity.length >= 2) {
      entities.add(entity);
    }
  }
  const signals = new Set<string>();
  for (const entity of entities) signals.add(entity);
  for (const tag of tags) {
    if (!GENERIC_CLUSTER_TAGS.has(tag)) {
      signals.add(tag);
    }
  }
  for (const token of domainTokens) signals.add(token);

  const strictNegated = NEGATION_PATTERN.test(memory.content);
  const normalizedContent =
    !hasMaxLenToken && isPureAscii(memory.content)
      ? tokens.join(" ")
      : memory.content
          .toLowerCase()
          .replace(NON_ALNUM_SPACE_RE, " ")
          .replace(WHITESPACE_RUN_RE, " ")
          .trim();
  return {
    normalizedContent,
    negated: strictNegated || NEGATING_WORD_PATTERN.test(memory.content),
    strictNegated,
    hasTransitionCue: TRANSITION_PATTERN.test(memory.content),
    createdOrUpdatedMs:
      parseIsoMs(memory.createdAt) ?? parseIsoMs(memory.updatedAt),
    contentTokens,
    domainTokens,
    tags,
    entities,
    signals,
  };
}

function addPosting(map: Map<string, number[]>, key: string, index: number) {
  let list = map.get(key);
  if (!list) {
    list = [];
    map.set(key, list);
  }
  list.push(index);
}

/**
 * Inverted-index candidate generator for deterministic dream passes.
 * Guarantees ascending index traversal (`j > i`) with zero false negatives
 * compared to brute-force pairwise evaluation while pruning disjoint pairs.
 */
export type DreamCandidateIndex = {
  collectDuplicateCandidates(i: number): number[];
  collectSupersessionCandidates(i: number): number[];
  collectLinkCandidates(i: number): number[];
};

export function buildDreamCandidateIndex(
  features: readonly MemoryFeatures[],
): DreamCandidateIndex {
  const n = features.length;
  const byExactContent = new Map<string, number[]>();
  const byContentToken = new Map<string, number[]>();
  const byEntity = new Map<string, number[]>();
  const byDomainToken = new Map<string, number[]>();
  const bySignal = new Map<string, number[]>();
  // Memories eligible for the >=24-char substring duplicate check with <3 content
  // tokens (e.g. single long token or stop-word-only strings) stay in a tiny fallback list.
  const substringFallback: number[] = [];

  for (let i = 0; i < n; i += 1) {
    const feat = features[i];
    if (!feat) continue;
    if (feat.normalizedContent.length > 0) {
      addPosting(byExactContent, feat.normalizedContent, i);
    }
    if (feat.contentTokens.size < 3 && feat.normalizedContent.length >= 24) {
      substringFallback.push(i);
    }
    for (const token of feat.contentTokens) {
      addPosting(byContentToken, token, i);
    }
    for (const entity of feat.entities) {
      addPosting(byEntity, entity, i);
    }
    for (const token of feat.domainTokens) {
      addPosting(byDomainToken, token, i);
    }
    for (const signal of feat.signals) {
      addPosting(bySignal, signal, i);
    }
  }

  // Reusable flat scratch buffers avoid per-row Set/Map allocations.
  const stamp = new Int32Array(n);
  const counts = new Int32Array(n);
  let currentStamp = 0;

  function nextStamp(): number {
    currentStamp += 1;
    if (currentStamp >= 0x7fffffff) {
      stamp.fill(0);
      currentStamp = 1;
    }
    return currentStamp;
  }

  function collectDuplicateCandidates(i: number): number[] {
    const feat = features[i];
    if (!feat) return [];
    const s = nextStamp();
    const out: number[] = [];

    const mark = (j: number) => {
      if (j > i && stamp[j] !== s) {
        stamp[j] = s;
        out.push(j);
      }
    };

    if (feat.normalizedContent.length > 0) {
      const exact = byExactContent.get(feat.normalizedContent);
      if (exact) {
        for (const j of exact) mark(j);
      }
    }
    for (const token of feat.contentTokens) {
      const list = byContentToken.get(token);
      if (list) {
        for (const j of list) mark(j);
      }
    }
    if (feat.normalizedContent.length >= 24) {
      if (feat.contentTokens.size < 3) {
        // Fallback: rare <3-token >=24-char memory could substring-match any j > i.
        for (let j = i + 1; j < n; j += 1) mark(j);
      } else {
        for (const j of substringFallback) mark(j);
      }
    }

    out.sort((a, b) => a - b);
    return out;
  }

  function collectSupersessionCandidates(i: number): number[] {
    const feat = features[i];
    if (!feat || feat.createdOrUpdatedMs === undefined) return [];
    const s = nextStamp();
    const touched: number[] = [];
    const out: number[] = [];

    // Any shared entity qualifies (subject check requires >=1 entity + >=1 domain/tag).
    for (const entity of feat.entities) {
      const list = byEntity.get(entity);
      if (!list) continue;
      for (const j of list) {
        if (j > i && stamp[j] !== s) {
          stamp[j] = s;
          counts[j] = 2; // immediately eligible
          touched.push(j);
          out.push(j);
        }
      }
    }

    // Without a shared entity, supersession requires >=2 shared domain tokens.
    for (const token of feat.domainTokens) {
      const list = byDomainToken.get(token);
      if (!list) continue;
      for (const j of list) {
        if (j <= i) continue;
        if (stamp[j] !== s) {
          stamp[j] = s;
          counts[j] = 1;
          touched.push(j);
        } else {
          const next = counts[j] + 1;
          counts[j] = next;
          if (next === 2) {
            out.push(j);
          }
        }
      }
    }

    for (const j of touched) {
      counts[j] = 0;
    }
    out.sort((a, b) => a - b);
    return out;
  }

  function collectLinkCandidates(i: number): number[] {
    const feat = features[i];
    if (!feat || feat.signals.size < 2) return [];
    const s = nextStamp();
    const touched: number[] = [];
    const out: number[] = [];

    for (const signal of feat.signals) {
      const list = bySignal.get(signal);
      if (!list) continue;
      for (const j of list) {
        if (j <= i) continue;
        if (stamp[j] !== s) {
          stamp[j] = s;
          counts[j] = 1;
          touched.push(j);
        } else {
          const next = counts[j] + 1;
          counts[j] = next;
          if (next === 2) {
            out.push(j);
          }
        }
      }
    }

    for (const j of touched) {
      counts[j] = 0;
    }
    out.sort((a, b) => a - b);
    return out;
  }

  return {
    collectDuplicateCandidates,
    collectSupersessionCandidates,
    collectLinkCandidates,
  };
}

export function computeDuplicateSimilarity(
  left: MemoryFeatures,
  right: MemoryFeatures,
): number {
  if (
    left.normalizedContent.length > 0 &&
    left.normalizedContent === right.normalizedContent
  ) {
    return 1;
  }
  // The token sets below leave out "not", so opposites would look identical.
  if (left.negated !== right.negated) {
    return 0;
  }

  const shorterLen = Math.min(
    left.normalizedContent.length,
    right.normalizedContent.length,
  );
  const longerLen = Math.max(
    left.normalizedContent.length,
    right.normalizedContent.length,
  );
  if (
    shorterLen >= 24 &&
    shorterLen / longerLen >= 0.85 &&
    (left.normalizedContent.includes(right.normalizedContent) ||
      right.normalizedContent.includes(left.normalizedContent))
  ) {
    return Number((shorterLen / longerLen).toFixed(3));
  }

  if (left.contentTokens.size < 3 || right.contentTokens.size < 3) {
    return 0;
  }

  return jaccardSimilarity(left.contentTokens, right.contentTokens);
}

export function jaccardSimilarity(
  left: Set<string>,
  right: Set<string>,
): number {
  if (left.size === 0 || right.size === 0) {
    return 0;
  }
  const [smaller, larger] = left.size <= right.size ? [left, right] : [right, left];
  let intersection = 0;
  for (const token of smaller) {
    if (larger.has(token)) {
      intersection += 1;
    }
  }
  const union = left.size + right.size - intersection;
  return union > 0 ? intersection / union : 0;
}

export function chooseKeptDuplicate(
  left: MemoryRecord,
  right: MemoryRecord,
): [MemoryRecord, MemoryRecord] {
  const leftRichness =
    left.content.trim().length +
    (left.tags.length + left.entityIds.length) * 12;
  const rightRichness =
    right.content.trim().length +
    (right.tags.length + right.entityIds.length) * 12;
  if (Math.abs(leftRichness - rightRichness) >= 15) {
    return leftRichness >= rightRichness ? [left, right] : [right, left];
  }
  return compareMemoriesNewestFirst(left, right) <= 0
    ? [left, right]
    : [right, left];
}

export function detectSupersessionCandidate(
  left: MemoryRecord,
  right: MemoryRecord,
  leftFeat: MemoryFeatures,
  rightFeat: MemoryFeatures,
):
  | {
      newer: MemoryRecord;
      outdated: MemoryRecord;
      confidence: number;
      rationale: string;
    }
  | undefined {
  const leftMs = leftFeat.createdOrUpdatedMs;
  const rightMs = rightFeat.createdOrUpdatedMs;
  if (leftMs === undefined || rightMs === undefined || leftMs === rightMs) {
    return undefined;
  }

  const newer = leftMs > rightMs ? left : right;
  const outdated = leftMs > rightMs ? right : left;
  const newerFeat = leftMs > rightMs ? leftFeat : rightFeat;
  const outdatedFeat = leftMs > rightMs ? rightFeat : leftFeat;

  const hasPolarityConflict =
    newerFeat.strictNegated !== outdatedFeat.strictNegated;
  const hasTransitionCue = newerFeat.hasTransitionCue;
  const ageGapMs = Math.abs(leftMs - rightMs);
  const canBeStaleOutdated =
    ageGapMs >= STALE_SUPERSEDE_GAP_MS &&
    newer.type === outdated.type &&
    SUPERSEDE_STALE_TYPES.has(outdated.type);

  // Bail in O(1) before computing any set intersections when no trigger holds.
  if (!hasPolarityConflict && !hasTransitionCue && !canBeStaleOutdated) {
    return undefined;
  }

  const sharedEntities = intersectSets(
    newerFeat.entities,
    outdatedFeat.entities,
  );
  const sharedDomainTokens = intersectSets(
    newerFeat.domainTokens,
    outdatedFeat.domainTokens,
  );
  const sharedTags = intersectSets(newerFeat.tags, outdatedFeat.tags);
  const minDomainSize = Math.max(
    1,
    Math.min(newerFeat.domainTokens.size, outdatedFeat.domainTokens.size),
  );
  const domainOverlap = sharedDomainTokens.length / minDomainSize;

  const hasSharedSubject =
    (sharedEntities.length >= 1 &&
      (sharedDomainTokens.length >= 1 || sharedTags.length >= 1)) ||
    (sharedDomainTokens.length >= 2 && domainOverlap >= 0.35);

  if (!hasSharedSubject) {
    return undefined;
  }

  const isStaleOutdated =
    canBeStaleOutdated &&
    domainOverlap >= 0.45 &&
    (sharedEntities.length >= 1 || sharedTags.length >= 1);

  if (!hasPolarityConflict && !hasTransitionCue && !isStaleOutdated) {
    return undefined;
  }

  const subjectLabel =
    sharedEntities[0] ??
    sharedTags[0] ??
    sharedDomainTokens.slice(0, 2).join(", ");
  const reasonParts: string[] = [];
  if (hasPolarityConflict) reasonParts.push("conflicting polarity");
  if (hasTransitionCue) reasonParts.push("explicit replacement wording");
  if (isStaleOutdated) {
    reasonParts.push(
      `outdated by ${Math.round(ageGapMs / 86_400_000)} days on the same subject`,
    );
  }

  const confidence = Number(
    Math.min(
      0.92,
      (hasPolarityConflict ? 0.84 : 0) +
        (hasTransitionCue ? 0.86 : 0) +
        (isStaleOutdated ? 0.76 : 0) >
        1
        ? 0.9
        : Math.max(
            hasPolarityConflict ? 0.84 : 0,
            hasTransitionCue ? 0.86 : 0,
            isStaleOutdated ? 0.76 : 0,
          ),
    ).toFixed(3),
  );

  return {
    newer,
    outdated,
    confidence,
    rationale: `Newer memory supersedes older record on "${subjectLabel}" (${reasonParts.join(" + ")}).`,
  };
}

export function detectDistillableEpisodeClusters(
  active: MemoryRecord[],
  features: Map<string, MemoryFeatures>,
  supersededIds: Set<string>,
  derivedTargetsByProcedure: Map<string, Set<string>>,
  runId: string,
  now: string,
  maxProposals: number,
): DreamProposal[] {
  if (maxProposals <= 0) {
    return [];
  }
  const episodes = active.filter(
    (memory) => memory.type === "episode" && !supersededIds.has(memory.id),
  );
  if (episodes.length < 3) {
    return [];
  }

  const existingProcedures = active.filter(
    (memory) => memory.type === "procedure" && !supersededIds.has(memory.id),
  );

  const buckets = new Map<
    string,
    {
      label: string;
      priority: number;
      episodes: MemoryRecord[];
      seenIds: Set<string>;
    }
  >();
  const addToBucket = (
    key: string,
    label: string,
    priority: number,
    episode: MemoryRecord,
  ) => {
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { label, priority, episodes: [], seenIds: new Set() };
      buckets.set(key, bucket);
    }
    if (!bucket.seenIds.has(episode.id)) {
      bucket.seenIds.add(episode.id);
      bucket.episodes.push(episode);
    }
  };

  for (const episode of episodes) {
    const feat = features.get(episode.id);
    if (!feat) continue;
    for (const entity of feat.entities) {
      addToBucket(`entity:${entity}`, entity, 3, episode);
    }
    for (const tag of feat.tags) {
      if (!GENERIC_CLUSTER_TAGS.has(tag)) {
        addToBucket(`tag:${tag}`, tag, 2, episode);
      }
    }
    for (const token of feat.domainTokens) {
      addToBucket(`token:${token}`, token, 1, episode);
    }
  }

  const rankedBuckets = [...buckets.values()]
    .filter((bucket) => bucket.episodes.length >= 3)
    .sort((a, b) => {
      if (b.episodes.length !== a.episodes.length) {
        return b.episodes.length - a.episodes.length;
      }
      if (b.priority !== a.priority) {
        return b.priority - a.priority;
      }
      return a.label.localeCompare(b.label);
    });

  const usedEpisodeIds = new Set<string>();
  const proposals: DreamProposal[] = [];

  for (const bucket of rankedBuckets) {
    if (proposals.length >= Math.min(3, maxProposals)) {
      break;
    }
    const cluster = bucket.episodes.filter(
      (episode) => !usedEpisodeIds.has(episode.id),
    );
    if (cluster.length < 3) {
      continue;
    }
    const selected = cluster.slice(0, 6);
    const sourceIds = selected.map((episode) => episode.id);

    const alreadyDistilled = existingProcedures.some((procedure) => {
      const derivedTargets = derivedTargetsByProcedure.get(procedure.id);
      if (!derivedTargets) return false;
      let overlapCount = 0;
      for (const id of sourceIds) {
        if (derivedTargets.has(id)) {
          overlapCount += 1;
          if (overlapCount >= 2) return true;
        }
      }
      return false;
    });
    if (alreadyDistilled) {
      continue;
    }

    const stepLines = selected
      .slice()
      .reverse()
      .map(
        (episode, index) =>
          `${index + 1}. ${truncate(episode.content.replace(WHITESPACE_RUN_RE, " ").trim(), 180)}`,
      );
    const content = `Procedure (${bucket.label}): Recurring workflow distilled from ${selected.length} episodes.\n${stepLines.join("\n")}`;
    const tags = mergeUnique([
      // An entity id may be longer than a tag, and half of one names nothing.
      ...(bucket.label.length <= MAX_TAG_LENGTH ? [bucket.label] : []),
      ...selected.flatMap((episode) => episode.tags),
    ]).slice(0, 12);

    for (const episode of selected) {
      usedEpisodeIds.add(episode.id);
    }

    proposals.push(
      DreamProposalSchema.parse({
        id: createDreamProposalId(),
        runId,
        kind: "distill_procedure",
        status: "pending",
        origin: "deterministic",
        confidence: Number(
          Math.min(0.9, 0.72 + Math.min(selected.length, 5) * 0.03).toFixed(3),
        ),
        summary: `Distill reusable procedure for "${bucket.label}" from ${selected.length} related episodes.`,
        payload: {
          sourceIds,
          content,
          tags,
          importance: 0.84,
          confidence: 0.82,
          rationale: `Cluster of ${selected.length} active episodes shares "${bucket.label}" and can be consolidated into procedural memory.`,
        },
        createdAt: now,
      }),
    );
  }

  return proposals;
}

export function computeSharedDomainSignals(
  left: MemoryFeatures,
  right: MemoryFeatures,
): string[] {
  return intersectSets(left.signals, right.signals);
}

export function inferWeaveRelationship(
  left: MemoryRecord,
  right: MemoryRecord,
): {
  source: MemoryRecord;
  target: MemoryRecord;
  relationship: GraphRelationship;
} {
  if (DEPENDS_PATTERN.test(left.content)) {
    return { source: left, target: right, relationship: "depends_on" };
  }
  if (DEPENDS_PATTERN.test(right.content)) {
    return { source: right, target: left, relationship: "depends_on" };
  }
  if (USES_PATTERN.test(left.content)) {
    return { source: left, target: right, relationship: "uses" };
  }
  if (USES_PATTERN.test(right.content)) {
    return { source: right, target: left, relationship: "uses" };
  }
  if (ANCHOR_TYPES.has(left.type) && EVIDENCE_TYPES.has(right.type)) {
    return { source: right, target: left, relationship: "supports" };
  }
  if (ANCHOR_TYPES.has(right.type) && EVIDENCE_TYPES.has(left.type)) {
    return { source: left, target: right, relationship: "supports" };
  }
  return { source: left, target: right, relationship: "relates_to" };
}

export function intersectSets(left: Set<string>, right: Set<string>): string[] {
  const [smaller, larger] = left.size <= right.size ? [left, right] : [right, left];
  const result: string[] = [];
  for (const item of smaller) {
    if (larger.has(item)) {
      result.push(item);
    }
  }
  return result.sort();
}

export function compareMemoriesNewestFirst(
  a: MemoryRecord,
  b: MemoryRecord,
): number {
  const aMs = parseIsoMs(a.updatedAt) ?? parseIsoMs(a.createdAt) ?? 0;
  const bMs = parseIsoMs(b.updatedAt) ?? parseIsoMs(b.createdAt) ?? 0;
  if (bMs !== aMs) {
    return bMs - aMs;
  }
  return a.id.localeCompare(b.id);
}

/**
 * Sorts memories newest-first with O(N) timestamp parsing instead of O(N log N)
 * `Date.parse()` calls inside the comparator.
 */
export function sortMemoriesNewestFirst(
  memories: readonly MemoryRecord[],
): MemoryRecord[] {
  const keyed = memories.map((memory) => ({
    memory,
    ms: parseIsoMs(memory.updatedAt) ?? parseIsoMs(memory.createdAt) ?? 0,
  }));
  keyed.sort((a, b) =>
    b.ms !== a.ms ? b.ms - a.ms : a.memory.id.localeCompare(b.memory.id),
  );
  return keyed.map((entry) => entry.memory);
}

export function undirectedPairKey(a: string, b: string): string {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

export function proposalDedupeKey(proposal: DreamProposal): string {
  switch (proposal.kind) {
    case "link_memories":
      return `link:${undirectedPairKey(proposal.payload.sourceId, proposal.payload.targetId)}`;
    case "merge_duplicate":
      return `merge:${undirectedPairKey(proposal.payload.keepId, proposal.payload.duplicateId)}`;
    case "supersede_outdated":
      return `supersede:${undirectedPairKey(proposal.payload.newerId, proposal.payload.outdatedId)}`;
    case "distill_procedure":
      return `distill:${[...proposal.payload.sourceIds].sort().join(",")}`;
  }
}

/** Cuts `value` to `maxLength` characters, plus an ellipsis. */
export function truncate(value: string, maxLength: number): string {
  return value.length > maxLength ? `${value.slice(0, maxLength)}...` : value;
}
