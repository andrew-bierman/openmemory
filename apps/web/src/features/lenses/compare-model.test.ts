import type { LensHidden, Memory } from "@openmemory/client";
import { describe, expect, test } from "vitest";
import {
  countHiddenByReason,
  filterHiddenItems,
  getRankDeltaLabel,
  summarizeLensComparison,
} from "./compare-model";

const NOW = "2026-12-20T00:00:00.000Z";

function memory(id: string, content = `Memory ${id}`): Memory {
  return {
    content,
    createdAt: NOW,
    entityIds: [],
    id,
    isLatest: true,
    status: "active",
    tags: [],
    type: "fact",
    updatedAt: NOW,
  };
}

describe("compare-model", () => {
  test("summarizeLensComparison computes rank maps, unique counts, and overlap percent", () => {
    const all = [memory("m1"), memory("m2"), memory("m3")];
    const inLens = [memory("m3"), memory("m1"), memory("m4")];

    const summary = summarizeLensComparison(all, inLens);
    expect(summary.sharedCount).toBe(2);
    expect(summary.onlyAllCount).toBe(1);
    expect(summary.onlyLensCount).toBe(1);
    expect(summary.overlapPercent).toBe(50);
    expect(summary.allRankById.get("m3")).toBe(3);
    expect(summary.lensRankById.get("m3")).toBe(1);
  });

  test("summarizeLensComparison handles empty results cleanly", () => {
    const summary = summarizeLensComparison([], []);
    expect(summary.sharedCount).toBe(0);
    expect(summary.onlyAllCount).toBe(0);
    expect(summary.onlyLensCount).toBe(0);
    expect(summary.overlapPercent).toBe(0);
  });

  test("getRankDeltaLabel formats higher, lower, unchanged, and unique ranks", () => {
    const otherRanks = new Map([
      ["m1", 1],
      ["m2", 4],
      ["m3", 2],
    ]);
    expect(getRankDeltaLabel("m2", 1, otherRanks)).toBe("↑3");
    expect(getRankDeltaLabel("m1", 3, otherRanks)).toBe("↓2");
    expect(getRankDeltaLabel("m3", 2, otherRanks)).toBeNull();
    expect(getRankDeltaLabel("missing", 1, otherRanks)).toBeNull();
  });

  test("countHiddenByReason and filterHiddenItems group and filter hidden rows", () => {
    const items: LensHidden["items"] = [
      { memory: memory("d1"), reason: "duplicate", standIn: memory("k1") },
      { memory: memory("o1"), reason: "outdated", standIn: memory("n1") },
      { memory: memory("d2"), reason: "duplicate", standIn: memory("k2") },
    ];
    expect(countHiddenByReason(items)).toEqual(
      new Map([
        ["duplicate", 2],
        ["outdated", 1],
      ]),
    );
    expect(filterHiddenItems(items, "all")).toHaveLength(3);
    expect(
      filterHiddenItems(items, "duplicate").map((item) => item.memory.id),
    ).toEqual(["d1", "d2"]);
    expect(
      filterHiddenItems(items, "outdated").map((item) => item.memory.id),
    ).toEqual(["o1"]);
  });
});
