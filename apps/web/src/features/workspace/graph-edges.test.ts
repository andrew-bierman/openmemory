import type { GraphEdge } from "@openmemory/client";
import { describe, expect, test } from "vitest";
import { mergeGraphEdges } from "./graph-edges";

function edge(
  source: string,
  target: string,
  relationship = "supports",
): GraphEdge {
  return {
    createdAt: "2026-01-01T00:00:00.000Z",
    metadata: {},
    relationship,
    sourceId: source,
    targetId: target,
    weight: 0.5,
  };
}

describe("mergeGraphEdges", () => {
  const hubEdges = Array.from({ length: 5000 }, (_, index) =>
    edge("hub", `leaf-${index}`),
  );

  test("selecting a node whose edges are loaded keeps the same array", () => {
    // The API returns fresh objects, so only their keys can match.
    const neighbors = hubEdges.slice(0, 1500).map((item) => ({ ...item }));
    expect(mergeGraphEdges(hubEdges, neighbors)).toBe(hubEdges);
    expect(mergeGraphEdges(hubEdges, [])).toBe(hubEdges);
  });

  test("appends each missing neighbor once", () => {
    const reversed = edge("leaf-0", "hub");
    const otherType = edge("hub", "leaf-0", "contradicts");
    const merged = mergeGraphEdges(hubEdges, [
      { ...hubEdges[0] },
      reversed,
      otherType,
      { ...reversed },
    ]);
    expect(merged).toHaveLength(5002);
    expect(merged.slice(0, 5000)).toEqual(hubEdges);
    expect(merged.slice(5000)).toEqual([reversed, otherType]);
    expect(hubEdges).toHaveLength(5000);
  });

  test("shows the neighbors while no graph page has loaded", () => {
    const neighbors = [edge("a", "b")];
    expect(mergeGraphEdges([], neighbors)).toBe(neighbors);
  });
});
