import { describe, expect, test } from "vitest";
import {
  advanceTimelineStep,
  buildLinkAdjacencyIndex,
  computeHighlightSetsFromIndex,
  formatShortDate,
  formatTimelineStamp,
  get2DLinkKey,
  getBrainColorLegend,
  getBrainNodeColor,
  getCompactMemoryText,
  resolveNeighborhoodRootId,
  resolveVisualization,
  truncateGraphLabel,
  type VisualizationSettings,
} from "./brain-graph-model";

function memory(
  type: string,
  overrides: { isLatest?: boolean; status?: string } = {},
) {
  return {
    isLatest: overrides.isLatest ?? true,
    status: overrides.status ?? "active",
    type,
  };
}

describe("getBrainNodeColor", () => {
  test("colors by type, with a fallback for an unknown type", () => {
    expect(getBrainNodeColor(memory("fact"), "type")).toBe("#2563eb");
    expect(getBrainNodeColor(memory("decision"), "type")).toBe("#7c3aed");
    expect(getBrainNodeColor(memory("episode"), "type")).toBe("#059669");
    expect(getBrainNodeColor(memory("unheard-of"), "type")).toBe("#2563eb");
  });

  test("falls back for a type named like an Object.prototype member", () => {
    for (const type of [
      "constructor",
      "toString",
      "hasOwnProperty",
      "__proto__",
    ]) {
      const color = getBrainNodeColor(memory(type), "type");
      expect(typeof color).toBe("string");
      expect(color).toBe("#2563eb");
    }
  });

  test("colors by region", () => {
    expect(getBrainNodeColor(memory("episode"), "region")).toBe("#0891b2");
    expect(getBrainNodeColor(memory("insight"), "region")).toBe("#0891b2");
    expect(getBrainNodeColor(memory("decision"), "region")).toBe("#f59e0b");
    expect(getBrainNodeColor(memory("procedure"), "region")).toBe("#f59e0b");
    expect(getBrainNodeColor(memory("fact"), "region")).toBe("#6366f1");
    expect(getBrainNodeColor(memory("unheard-of"), "region")).toBe("#6366f1");
  });

  test("colors by lifecycle", () => {
    expect(getBrainNodeColor(memory("fact"), "lifecycle")).toBe("#10b981");
    expect(
      getBrainNodeColor(memory("fact", { isLatest: false }), "lifecycle"),
    ).toBe("#f59e0b");
    expect(
      getBrainNodeColor(memory("fact", { status: "archived" }), "lifecycle"),
    ).toBe("#64748b");
    expect(
      getBrainNodeColor(memory("fact", { status: "forgotten" }), "lifecycle"),
    ).toBe("#f59e0b");
  });
});

describe("getBrainColorLegend", () => {
  test("every legend color is the color its nodes are drawn with", () => {
    const typesByColor = new Map(
      getBrainColorLegend("type").map((entry) => [entry.label, entry.color]),
    );
    expect(typesByColor).toEqual(
      new Map([
        ["Fact", getBrainNodeColor(memory("fact"), "type")],
        ["Decision", getBrainNodeColor(memory("decision"), "type")],
        ["Insight", getBrainNodeColor(memory("insight"), "type")],
        ["Preference", getBrainNodeColor(memory("preference"), "type")],
        ["Episode", getBrainNodeColor(memory("episode"), "type")],
        ["Profile", getBrainNodeColor(memory("profile"), "type")],
        ["Procedure", getBrainNodeColor(memory("procedure"), "type")],
      ]),
    );

    const regionsByColor = new Map(
      getBrainColorLegend("region").map((entry) => [entry.label, entry.color]),
    );
    expect(regionsByColor).toEqual(
      new Map([
        ["Episodic", getBrainNodeColor(memory("episode"), "region")],
        ["Semantic", getBrainNodeColor(memory("fact"), "region")],
        ["Procedural", getBrainNodeColor(memory("procedure"), "region")],
      ]),
    );

    const lifecycleByColor = new Map(
      getBrainColorLegend("lifecycle").map((entry) => [
        entry.label,
        entry.color,
      ]),
    );
    expect(lifecycleByColor).toEqual(
      new Map([
        ["Active", getBrainNodeColor(memory("fact"), "lifecycle")],
        [
          "Historical / Superseded",
          getBrainNodeColor(memory("fact", { isLatest: false }), "lifecycle"),
        ],
        [
          "Archived",
          getBrainNodeColor(
            memory("fact", { status: "archived" }),
            "lifecycle",
          ),
        ],
      ]),
    );
  });
});

describe("get2DLinkKey", () => {
  test("reads object and string endpoints", () => {
    expect(
      get2DLinkKey({
        relationship: "related_to",
        source: { id: "a" },
        target: { id: "b" },
      }),
    ).toBe("a:b:related_to");
    expect(
      get2DLinkKey({ relationship: "related_to", source: "a", target: "b" }),
    ).toBe("a:b:related_to");
  });

  test("falls back to an empty id when an endpoint has none", () => {
    expect(
      get2DLinkKey({ relationship: "related_to", source: {}, target: "b" }),
    ).toBe(":b:related_to");
    expect(
      get2DLinkKey({ relationship: "related_to", source: "a", target: null }),
    ).toBe("a::related_to");
  });
});

describe("label text", () => {
  test("truncateGraphLabel cuts past 16 characters", () => {
    expect(truncateGraphLabel("1234567890123456")).toBe("1234567890123456");
    expect(truncateGraphLabel("12345678901234567")).toBe("123456789012345...");
  });

  test("getCompactMemoryText collapses whitespace and cuts past 74 characters", () => {
    expect(getCompactMemoryText("  first \n\t second   ")).toBe("first second");
    expect(getCompactMemoryText("x".repeat(74))).toBe("x".repeat(74));
    expect(getCompactMemoryText("x".repeat(75))).toBe(`${"x".repeat(73)}...`);
  });
});

describe("date labels", () => {
  test("formats in UTC regardless of the host time zone", () => {
    expect(formatShortDate("2026-01-05T23:30:00.000Z")).toBe("Jan 5");
    expect(formatTimelineStamp("2026-01-05T23:30:00.000Z")).toMatch(
      /^Jan 5, 11:30 PM/,
    );
  });

  test("labels an unparseable date as unknown", () => {
    expect(formatShortDate("not a date")).toBe("Unknown");
    expect(formatTimelineStamp("")).toBe("Unknown");
  });
});

describe("resolveVisualization", () => {
  const base: VisualizationSettings = {
    defaultRenderer: "2d",
    colorBy: "type",
    nodeSizing: "degree",
    showEdgeLabels: false,
    showOrphans: true,
    linkParticles: true,
    repulsionStrength: 140,
    linkDistance: 75,
  };

  test("keeps an override while the field it was made against is unchanged", () => {
    expect(
      resolveVisualization(base, {
        nodeSizing: { base: "degree", value: "recency" },
        linkDistance: { base: 75, value: 120 },
      }),
    ).toEqual({ ...base, nodeSizing: "recency", linkDistance: 120 });
  });

  test("drops an override once a new preset changed its field", () => {
    const changed = { ...base, nodeSizing: "recency" as const };

    expect(
      resolveVisualization(changed, {
        nodeSizing: { base: "degree", value: "recency" },
        linkDistance: { base: 75, value: 120 },
      }),
    ).toEqual({ ...changed, linkDistance: 120 });
  });

  test("leaves the config alone without overrides", () => {
    expect(resolveVisualization(base, {})).toEqual(base);
  });
});

describe("buildLinkAdjacencyIndex & computeHighlightSetsFromIndex", () => {
  const links = [
    { relationship: "supports", source: { id: "a" }, target: { id: "b" } },
    { relationship: "derives", source: { id: "b" }, target: { id: "c" } },
    { relationship: "self", source: { id: "c" }, target: { id: "c" } },
  ];

  test("indexes incident nodes and directed link keys for O(deg) hover lookup", () => {
    const index = buildLinkAdjacencyIndex(links);
    const focusB = computeHighlightSetsFromIndex("b", index);
    expect(focusB.highlightedNodeIds).toEqual(new Set(["a", "b", "c"]));
    expect(focusB.highlightedLinkKeys).toEqual(
      new Set(["a:b:supports", "b:c:derives"]),
    );

    const focusC = computeHighlightSetsFromIndex("c", index);
    expect(focusC.highlightedNodeIds).toEqual(new Set(["b", "c"]));
    expect(focusC.highlightedLinkKeys).toEqual(
      new Set(["b:c:derives", "c:c:self"]),
    );
  });

  test("handles isolated nodes and null focus without allocations", () => {
    const index = buildLinkAdjacencyIndex(links);
    const isolated = computeHighlightSetsFromIndex("orphan", index);
    expect(isolated.highlightedNodeIds).toEqual(new Set(["orphan"]));
    expect(isolated.highlightedLinkKeys.size).toBe(0);

    const emptyA = computeHighlightSetsFromIndex(null, index);
    const emptyB = computeHighlightSetsFromIndex(null, index);
    expect(emptyA).toBe(emptyB);
    expect(emptyA.highlightedNodeIds.size).toBe(0);
    expect(emptyA.highlightedLinkKeys.size).toBe(0);
  });
});

describe("advanceTimelineStep", () => {
  test("steps through short timelines one memory at a time and stops at Live", () => {
    expect(advanceTimelineStep(1, 4)).toEqual({ playing: true, step: 2 });
    expect(advanceTimelineStep(3, 4)).toEqual({ playing: false, step: null });
    expect(advanceTimelineStep(null, 1)).toEqual({
      playing: false,
      step: null,
    });
  });

  test("scales stride for large graphs so playback finishes in ~36 ticks", () => {
    const first = advanceTimelineStep(1, 360);
    expect(first).toEqual({ playing: true, step: 11 });
    expect(advanceTimelineStep(355, 360)).toEqual({
      playing: false,
      step: null,
    });
  });
});

describe("legend filter values", () => {
  test("exposes memory type filter values only in type color mode", () => {
    expect(
      getBrainColorLegend("type").map((entry) => entry.filterValue),
    ).toEqual([
      "fact",
      "decision",
      "insight",
      "preference",
      "episode",
      "profile",
      "procedure",
    ]);
    expect(
      getBrainColorLegend("region").every(
        (entry) => entry.filterValue === undefined,
      ),
    ).toBe(true);
    expect(
      getBrainColorLegend("lifecycle").every(
        (entry) => entry.filterValue === undefined,
      ),
    ).toBe(true);
    expect(getBrainColorLegend("type")).toBe(getBrainColorLegend("type"));
    expect(getBrainColorLegend("region")).toBe(getBrainColorLegend("region"));
    expect(getBrainColorLegend("lifecycle")).toBe(
      getBrainColorLegend("lifecycle"),
    );
  });
});

describe("resolveNeighborhoodRootId", () => {
  test("returns null in All-hops mode so selection keeps graph topology stable", () => {
    expect(resolveNeighborhoodRootId("mem-1", 0)).toBeNull();
    expect(resolveNeighborhoodRootId(null, 0)).toBeNull();
  });

  test("returns selected memory id when neighborhood hop filter is active", () => {
    expect(resolveNeighborhoodRootId("mem-1", 1)).toBe("mem-1");
    expect(resolveNeighborhoodRootId("mem-2", 2)).toBe("mem-2");
    expect(resolveNeighborhoodRootId(null, 1)).toBeNull();
  });
});
