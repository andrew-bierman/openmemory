import type { LensHidden, Memory } from "@openmemory/client";

export type HiddenReason = LensHidden["items"][number]["reason"];
export type HiddenReasonFilter = "all" | HiddenReason;

export type LensComparisonSummary = {
  allRankById: Map<string, number>;
  lensRankById: Map<string, number>;
  onlyAllCount: number;
  onlyLensCount: number;
  overlapPercent: number;
  sharedCount: number;
};

/** Computes 1-indexed rank lookup maps and set-overlap statistics for a lens comparison. */
export function summarizeLensComparison(
  all: readonly Memory[],
  inLens: readonly Memory[],
): LensComparisonSummary {
  const allRankById = new Map<string, number>();
  for (const [index, memory] of all.entries()) {
    if (!allRankById.has(memory.id)) {
      allRankById.set(memory.id, index + 1);
    }
  }

  const lensRankById = new Map<string, number>();
  let sharedCount = 0;
  for (const [index, memory] of inLens.entries()) {
    if (!lensRankById.has(memory.id)) {
      lensRankById.set(memory.id, index + 1);
      if (allRankById.has(memory.id)) {
        sharedCount += 1;
      }
    }
  }

  const onlyAllCount = Math.max(0, allRankById.size - sharedCount);
  const onlyLensCount = Math.max(0, lensRankById.size - sharedCount);
  const union = allRankById.size + onlyLensCount;
  const overlapPercent =
    union > 0 ? Math.round((sharedCount / union) * 100) : 0;

  return {
    allRankById,
    lensRankById,
    onlyAllCount,
    onlyLensCount,
    overlapPercent,
    sharedCount,
  };
}

/**
 * Formats how much higher (`↑N`) or lower (`↓N`) a shared memory ranked in this
 * column relative to the opposite column, or `null` when unchanged or unique.
 */
export function getRankDeltaLabel(
  memoryId: string,
  ownRank: number,
  otherRankById: ReadonlyMap<string, number>,
): string | null {
  const otherRank = otherRankById.get(memoryId);
  if (otherRank === undefined) {
    return null;
  }
  const delta = otherRank - ownRank;
  if (delta > 0) {
    return `↑${delta}`;
  }
  if (delta < 0) {
    return `↓${Math.abs(delta)}`;
  }
  return null;
}

/** Counts hidden memories by reason while preserving first-seen order. */
export function countHiddenByReason(
  items: readonly LensHidden["items"][number][],
): Map<HiddenReason, number> {
  const counts = new Map<HiddenReason, number>();
  for (const item of items) {
    counts.set(item.reason, (counts.get(item.reason) ?? 0) + 1);
  }
  return counts;
}

/** Filters hidden lens entries by reason. */
export function filterHiddenItems(
  items: readonly LensHidden["items"][number][],
  reason: HiddenReasonFilter,
): LensHidden["items"][number][] {
  if (reason === "all") {
    return [...items];
  }
  return items.filter((item) => item.reason === reason);
}
