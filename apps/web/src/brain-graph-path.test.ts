import type { Memory } from "@openmemory/client";
import { describe, expect, test } from "vitest";
import {
  buildPathAdjacency,
  filterPathTargetCandidates,
  findShortestPath,
} from "./brain-graph-path";
import type { KnowledgeNode } from "./dashboard-model";

function link(sourceId: string, targetId: string, relationship = "related_to") {
  return {
    relationship,
    source: { id: sourceId },
    target: { id: targetId },
  };
}

function node(
  id: string,
  content: string,
  type = "fact",
  tags: string[] = [],
): KnowledgeNode {
  const now = "2026-06-30T10:00:00.000Z";
  const memory: Memory = {
    content,
    createdAt: now,
    entityIds: [],
    id,
    isLatest: true,
    status: "active",
    tags,
    type,
    updatedAt: now,
  };
  return {
    id,
    isSelected: false,
    label: content.slice(0, 24),
    memory,
    size: 8,
    title: content,
    x: 0,
    y: 0,
  };
}

describe("brain-graph-path", () => {
  test("returns null when endpoints are missing or identical", () => {
    const adjacency = buildPathAdjacency([link("a", "b")]);
    expect(findShortestPath(null, "b", adjacency)).toBeNull();
    expect(findShortestPath("a", null, adjacency)).toBeNull();
    expect(findShortestPath("a", "a", adjacency)).toBeNull();
  });

  test("finds direct outgoing and incoming paths with canonical link keys", () => {
    const adjacency = buildPathAdjacency([link("a", "b", "supports")]);

    const forward = findShortestPath("a", "b", adjacency);
    expect(forward?.found).toBe(true);
    expect(forward?.hops).toBe(1);
    expect(forward?.nodeIds).toEqual(["a", "b"]);
    expect(forward?.linkKeys).toEqual(new Set(["a:b:supports"]));
    expect(forward?.steps[0]?.direction).toBe("outgoing");

    const reverse = findShortestPath("b", "a", adjacency);
    expect(reverse?.found).toBe(true);
    expect(reverse?.hops).toBe(1);
    expect(reverse?.nodeIds).toEqual(["b", "a"]);
    expect(reverse?.linkKeys).toEqual(new Set(["a:b:supports"]));
    expect(reverse?.steps[0]?.direction).toBe("incoming");
  });

  test("chooses the shortest hop path over longer detours", () => {
    const adjacency = buildPathAdjacency([
      link("a", "b", "derives"),
      link("b", "c", "supports"),
      link("c", "d", "related_to"),
      link("a", "x", "related_to"),
      link("x", "d", "depends_on"),
    ]);

    const path = findShortestPath("a", "d", adjacency);
    expect(path?.found).toBe(true);
    expect(path?.hops).toBe(2);
    expect(path?.nodeIds).toEqual(["a", "x", "d"]);
    expect(path?.linkKeys).toEqual(
      new Set(["a:x:related_to", "x:d:depends_on"]),
    );
  });

  test("reports disconnected pairs cleanly without throwing", () => {
    const adjacency = buildPathAdjacency([
      link("a", "b"),
      link("c", "d"),
      link("a", "a", "self"),
    ]);

    const path = findShortestPath("a", "d", adjacency);
    expect(path).not.toBeNull();
    expect(path?.found).toBe(false);
    expect(path?.hops).toBe(0);
    expect(path?.nodeIds).toEqual([]);
    expect(path?.linkKeys.size).toBe(0);
  });

  test("handles a 1,500-node chain in linear time", () => {
    const links = Array.from({ length: 1_500 }, (_, i) =>
      link(`n-${i}`, `n-${i + 1}`, "related_to"),
    );
    const adjacency = buildPathAdjacency(links);
    const path = findShortestPath("n-0", "n-1500", adjacency);
    expect(path?.found).toBe(true);
    expect(path?.hops).toBe(1_500);
    expect(path?.nodeIds[0]).toBe("n-0");
    expect(path?.nodeIds.at(-1)).toBe("n-1500");
  });

  test("filterPathTargetCandidates excludes origin, matches content/type/tags, and caps count", () => {
    const nodes = [
      node("m1", "Cloudflare Durable Objects architecture", "decision", [
        "cloudflare",
      ]),
      node("m2", "Use bun test for fast unit runs", "procedure", ["tooling"]),
      node("m3", "Vectorize index uses 768 dims", "fact", ["search", "ml"]),
      node("m4", "Deploy checklist for production", "procedure", ["release"]),
    ];

    expect(
      filterPathTargetCandidates(nodes, "m1", "", 2).map((item) => item.id),
    ).toEqual(["m2", "m3"]);
    expect(
      filterPathTargetCandidates(nodes, "m1", "procedure").map(
        (item) => item.id,
      ),
    ).toEqual(["m2", "m4"]);
    expect(
      filterPathTargetCandidates(nodes, "m1", "ml").map((item) => item.id),
    ).toEqual(["m3"]);
    expect(
      filterPathTargetCandidates(nodes, "m1", "cloudflare").map(
        (item) => item.id,
      ),
    ).toEqual([]);
  });
});
