import type { Memory } from "@openmemory/client";

/**
 * Fast, allocation-light fuzzy search over memories.
 *
 * The command palette searches on every keystroke, so the hot path is a
 * linear scan over a pre-built index: the lowercased fields are computed
 * once per dataset instead of once per keystroke, and the substring probes
 * use the engine's native `indexOf` instead of a regular expression.
 */

/** A half-open `[start, end)` range in the original (mixed case) text. */
export type MatchRange = readonly [start: number, end: number];

/** One searchable memory, with its lowercased fields precomputed. */
export type MemorySearchEntry = {
  content: string;
  contentLower: string;
  memory: Memory;
  tagsLower: readonly string[];
  typeLower: string;
};

export type MemoryFuzzyMatch = {
  memory: Memory;
  score: number;
  /** Ranges to highlight inside `memory.content`. */
  ranges: readonly MatchRange[];
};

/** A piece of text, flagged when it matched the query. */
export type HighlightSegment = {
  match: boolean;
  /** Offset of the segment in the original text, for stable keys. */
  start: number;
  text: string;
};

/** Scores for the different fields a term can match in. */
const CONTENT_EXACT_SCORE = 1000;
const CONTENT_WORD_START_BONUS = 200;
const CONTENT_PREFIX_BONUS = 100;
const CONTENT_FUZZY_BASE_SCORE = 500;
const TAG_EXACT_SCORE = 700;
const TAG_PREFIX_SCORE = 650;
const TAG_CONTAINS_SCORE = 600;
const TYPE_EXACT_SCORE = 400;
const TYPE_PREFIX_SCORE = 350;
const TYPE_CONTAINS_SCORE = 300;
/** Deeper matches are worth less, but only up to this many characters. */
const MAX_POSITION_PENALTY = 200;

function isAlphanumeric(code: number) {
  return (
    (code >= 48 && code <= 57) ||
    (code >= 97 && code <= 122) ||
    (code >= 65 && code <= 90)
  );
}

/** True when the character at `index` starts a word. */
function isWordStart(text: string, index: number) {
  if (index <= 0) {
    return true;
  }
  const previous = text.charCodeAt(index - 1);
  const current = text.charCodeAt(index);
  return !isAlphanumeric(previous) && isAlphanumeric(current);
}

function mergeRanges(ranges: readonly MatchRange[]): MatchRange[] {
  if (ranges.length === 0) {
    return [];
  }
  const sorted = [...ranges].sort((a, b) => a[0] - b[0]);
  const merged: MatchRange[] = [sorted[0]!];
  for (const range of sorted.slice(1)) {
    const last = merged.at(-1)!;
    if (range[0] <= last[1]) {
      merged[merged.length - 1] = [last[0], Math.max(last[1], range[1])];
    } else {
      merged.push(range);
    }
  }
  return merged;
}

type SubsequenceMatch = {
  first: number;
  gaps: number;
  ranges: MatchRange[];
};

/**
 * Greedy leftmost subsequence match ("nsl" in "needle-signal"). Returns the
 * gap count so loosely spaced matches score below tight ones.
 */
function matchSubsequence(text: string, term: string): SubsequenceMatch | null {
  const positions: number[] = [];
  let termIndex = 0;
  let first = -1;
  let previous = -1;
  let gaps = 0;
  for (let index = 0; index < text.length && termIndex < term.length; index++) {
    if (text[index] === term[termIndex]) {
      if (first < 0) {
        first = index;
      }
      if (previous >= 0) {
        gaps += index - previous - 1;
      }
      positions.push(index);
      previous = index;
      termIndex += 1;
    }
  }
  if (termIndex < term.length) {
    return null;
  }
  return {
    first,
    gaps,
    ranges: mergeRanges(positions.map((position) => [position, position + 1])),
  };
}

type TermScore = {
  ranges: MatchRange[];
  score: number;
};

function scoreContent(
  entry: MemorySearchEntry,
  term: string,
): TermScore | null {
  const index = entry.contentLower.indexOf(term);
  if (index >= 0) {
    let score = CONTENT_EXACT_SCORE - Math.min(index, MAX_POSITION_PENALTY);
    if (isWordStart(entry.content, index)) {
      score += CONTENT_WORD_START_BONUS;
    }
    if (index === 0) {
      score += CONTENT_PREFIX_BONUS;
    }
    return { ranges: [[index, index + term.length]], score };
  }
  const fuzzy = matchSubsequence(entry.contentLower, term);
  if (!fuzzy) {
    return null;
  }
  const score =
    CONTENT_FUZZY_BASE_SCORE -
    fuzzy.gaps -
    Math.min(fuzzy.first, MAX_POSITION_PENALTY);
  return { ranges: fuzzy.ranges, score };
}

function scoreTags(entry: MemorySearchEntry, term: string): number | null {
  let best: number | null = null;
  for (const tag of entry.tagsLower) {
    let score: number | null = null;
    if (tag === term) {
      score = TAG_EXACT_SCORE;
    } else if (tag.startsWith(term)) {
      score = TAG_PREFIX_SCORE;
    } else if (tag.includes(term)) {
      score = TAG_CONTAINS_SCORE;
    }
    if (score !== null && (best === null || score > best)) {
      best = score;
    }
  }
  return best;
}

function scoreType(entry: MemorySearchEntry, term: string): number | null {
  if (entry.typeLower === term) {
    return TYPE_EXACT_SCORE;
  }
  if (entry.typeLower.startsWith(term)) {
    return TYPE_PREFIX_SCORE;
  }
  if (entry.typeLower.includes(term)) {
    return TYPE_CONTAINS_SCORE;
  }
  return null;
}

/**
 * Best score for one term: content wins over tags, which win over type.
 * Content ranges are kept so the caller can highlight them.
 */
function scoreTerm(entry: MemorySearchEntry, term: string): TermScore | null {
  const content = scoreContent(entry, term);
  const tagScore = scoreTags(entry, term);
  const typeScore = scoreType(entry, term);
  const best = Math.max(
    content?.score ?? Number.NEGATIVE_INFINITY,
    tagScore ?? Number.NEGATIVE_INFINITY,
    typeScore ?? Number.NEGATIVE_INFINITY,
  );
  if (!Number.isFinite(best)) {
    return null;
  }
  return { ranges: content?.ranges ?? [], score: best };
}

/**
 * Precomputes the lowercased fields of every memory. Rebuild the index only
 * when the dataset changes; searching then costs one linear scan.
 */
export function buildMemorySearchIndex(
  memories: readonly Memory[],
): MemorySearchEntry[] {
  return memories.map((memory) => ({
    content: memory.content,
    contentLower: memory.content.toLowerCase(),
    memory,
    tagsLower: memory.tags.map((tag) => tag.toLowerCase()),
    typeLower: memory.type.toLowerCase(),
  }));
}

/** Splits a query into the terms that all have to match (AND semantics). */
export function parseSearchTerms(query: string): string[] {
  return query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((term) => term.length > 0);
}

/**
 * Ranks the index against the query. Every term has to match somewhere, so
 * "needle signal" only keeps memories that match both words.
 */
export function searchMemoryIndex(
  index: readonly MemorySearchEntry[],
  query: string,
  limit = 20,
): MemoryFuzzyMatch[] {
  const terms = parseSearchTerms(query);
  if (terms.length === 0 || limit <= 0) {
    return [];
  }
  const matches: MemoryFuzzyMatch[] = [];
  for (const entry of index) {
    let total = 0;
    const ranges: MatchRange[] = [];
    let matchedAll = true;
    for (const term of terms) {
      const scored = scoreTerm(entry, term);
      if (!scored) {
        matchedAll = false;
        break;
      }
      total += scored.score;
      ranges.push(...scored.ranges);
    }
    if (matchedAll) {
      matches.push({
        memory: entry.memory,
        ranges: mergeRanges(ranges),
        score: total,
      });
    }
  }
  matches.sort((a, b) => {
    if (a.score !== b.score) {
      return b.score - a.score;
    }
    // Same relevance: the fresher memory wins.
    return b.memory.updatedAt.localeCompare(a.memory.updatedAt);
  });
  return matches.slice(0, limit);
}

/**
 * Splits text into matched and unmatched segments so the caller can wrap the
 * matched ones in a highlight.
 */
export function highlightSegments(
  text: string,
  ranges: readonly MatchRange[],
): HighlightSegment[] {
  if (ranges.length === 0) {
    return text ? [{ match: false, start: 0, text }] : [];
  }
  const segments: HighlightSegment[] = [];
  let cursor = 0;
  for (const [start, end] of ranges) {
    const from = Math.max(cursor, Math.min(start, text.length));
    const to = Math.max(from, Math.min(end, text.length));
    if (from > cursor) {
      segments.push({
        match: false,
        start: cursor,
        text: text.slice(cursor, from),
      });
    }
    if (to > from) {
      segments.push({ match: true, start: from, text: text.slice(from, to) });
    }
    cursor = to;
  }
  if (cursor < text.length) {
    segments.push({
      match: false,
      start: cursor,
      text: text.slice(cursor),
    });
  }
  return segments;
}
