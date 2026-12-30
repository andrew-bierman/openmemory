import { describe, expect, test } from "bun:test";
import type { Memory } from "@openmemory/client";
import {
  computeBrainGraphClusters,
  filterGraphByCluster,
  ORPHAN_CLUSTER_ID,
  sortGraphNodes,
} from "./brain-graph-clusters";
import type { KnowledgeGraph, KnowledgeNode } from "./dashboard-model";

function makeNode(
  id: string,
  options: {
    label?: string;
    tags?: string[];
    type?: Memory["type"];
    updatedAt?: string;
  } = {},
): KnowledgeNode {
  const updatedAt = options.updatedAt ?? "2026-12-01T00:00:00Z";
  return {
    id,
    label: options.label ?? `Memory ${id}`,
    title: options.label ?? `Memory ${id}`,
    size: 1,
    isSelected: false,
    memory: {
      id,
      content: options.label ?? `Content for ${id}`,
      type: options.type ?? "fact",
      tags: options.tags ?? [],
      entityIds: [],
      status: "active",
      isLatest: true,
      accessCount: 1,
      utilityQ: 0.5,
      createdAt: updatedAt,
      updatedAt,
    } as unknown as Memory,
  };
}

describe("computeBrainGraphClusters", () => {
  test("discovers connected clusters sorted by size, picks hub, and counts orphans", () => {
    const a = makeNode("a", {
      tags: ["cloudflare", "workers"],
      type: "fact",
    });
    const b = makeNode("b", {
      tags: ["cloudflare", "d1"],
      type: "fact",
    });
    const c = makeNode("c", {
      tags: ["cloudflare", "workers"],
      type: "decision",
    });
    const d = makeNode("d", {
      tags: ["bun", "tooling"],
      type: "preference",
    });
    const e = makeNode("e", {
      tags: ["bun", "tooling"],
      type: "preference",
    });
    const orphan = makeNode("orphan", { tags: ["solo"] });

    const links = [
      { source: a, target: b, relationship: "supports" },
      { source: a, target: c, relationship: "relates_to" },
      { source: d, target: e, relationship: "relates_to" },
    ];

    const result = computeBrainGraphClusters([a, b, c, d, e, orphan], links);
    expect(result.orphanCount).toBe(1);
    expect(result.clusters).toHaveLength(2);

    const first = result.clusters[0]!;
    expect(first.size).toBe(3);
    expect(first.hubId).toBe("a");
    expect(first.id).toBe("cluster:a");
    expect(first.linkCount).toBe(2);
    expect(first.density).toBeCloseTo(0.667, 3);
    expect(first.dominantType).toBe("fact");
    expect(first.label).toBe("cloudflare · workers");
    expect(result.orphanIds.has("orphan")).toBe(true);
    expect(result.topHubs[0]).toMatchObject({
      clusterId: "cluster:a",
      degree: 2,
      id: "a",
    });

    const second = result.clusters[1]!;
    expect(second.size).toBe(2);
    expect(second.density).toBe(1);
    expect(second.label).toBe("bun · tooling");
    expect(second.dominantType).toBe("preference");
  });

  test("falls back to hub label when cluster memories are untagged", () => {
    const x = makeNode("x", { label: "Core architecture hub" });
    const y = makeNode("y", { label: "Secondary note" });
    const result = computeBrainGraphClusters(
      [x, y],
      [{ source: x, target: y, relationship: "relates_to" }],
    );
    expect(result.clusters).toHaveLength(1);
    expect(result.clusters[0]?.label).toBe("Core architecture hub");
  });
});

describe("filterGraphByCluster", () => {
  test("isolates nodes and internal links for the selected cluster", () => {
    const a = makeNode("a", { tags: ["infra"] });
    const b = makeNode("b", { tags: ["infra"] });
    const c = makeNode("c", { tags: ["ml"] });
    const d = makeNode("d", { tags: ["ml"] });
    const graph: KnowledgeGraph = {
      nodes: [a, b, c, d],
      links: [
        { source: a, target: b, relationship: "supports" },
        { source: c, target: d, relationship: "relates_to" },
      ],
    };

    const { clusters } = computeBrainGraphClusters(graph.nodes, graph.links);
    const mlCluster = clusters.find((item) => item.memberIds.has("c"))!;

    const filtered = filterGraphByCluster(graph, mlCluster.id, clusters);
    expect(filtered.nodes.map((node) => node.id)).toEqual(["c", "d"]);
    expect(filtered.links).toHaveLength(1);

    // Unknown or null cluster leaves graph unchanged
    expect(filterGraphByCluster(graph, null, clusters)).toBe(graph);
    expect(filterGraphByCluster(graph, "cluster:missing", clusters)).toBe(
      graph,
    );
  });

  test("isolates unlinked orphans when ORPHAN_CLUSTER_ID is selected", () => {
    const a = makeNode("a");
    const b = makeNode("b");
    const solo = makeNode("solo");
    const graph: KnowledgeGraph = {
      links: [{ relationship: "relates_to", source: a, target: b }],
      nodes: [a, b, solo],
    };
    const summary = computeBrainGraphClusters(graph.nodes, graph.links);
    const filtered = filterGraphByCluster(
      graph,
      ORPHAN_CLUSTER_ID,
      summary.clusters,
      summary.orphanIds,
    );
    expect(filtered.nodes.map((node) => node.id)).toEqual(["solo"]);
    expect(filtered.links).toHaveLength(0);
  });
});

describe("sortGraphNodes", () => {
  test("sorts visible nodes by degree, recency, or label", () => {
    const alpha = makeNode("a", {
      label: "Alpha",
      updatedAt: "2026-10-01T00:00:00Z",
    });
    const beta = makeNode("b", {
      label: "Beta",
      updatedAt: "2026-12-20T00:00:00Z",
    });
    const gamma = makeNode("c", {
      label: "Gamma",
      updatedAt: "2026-11-10T00:00:00Z",
    });
    const degrees = new Map([
      ["a", 1],
      ["b", 0],
      ["c", 4],
    ]);

    expect(
      sortGraphNodes([alpha, beta, gamma], degrees, "degree").map((n) => n.id),
    ).toEqual(["c", "a", "b"]);
    expect(
      sortGraphNodes([alpha, beta, gamma], degrees, "newest").map((n) => n.id),
    ).toEqual(["b", "c", "a"]);
    expect(
      sortGraphNodes([gamma, beta, alpha], degrees, "label").map((n) => n.id),
    ).toEqual(["a", "b", "c"]);
  });
});
