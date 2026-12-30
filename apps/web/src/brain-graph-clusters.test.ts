import { describe, expect, test } from "bun:test";
import type { Memory } from "@openmemory/client";
import {
  computeBrainGraphClusters,
  filterGraphByCluster,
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
    expect(first.dominantType).toBe("fact");
    expect(first.label).toBe("cloudflare · workers");

    const second = result.clusters[1]!;
    expect(second.size).toBe(2);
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
});
