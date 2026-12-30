import type {
  KnowledgeGraph,
  KnowledgeLink,
  KnowledgeNode,
} from "./dashboard-model";

export const ORPHAN_CLUSTER_ID = "cluster:orphans";

export type BrainGraphCluster = {
  id: string;
  label: string;
  hubId: string;
  hubLabel: string;
  size: number;
  linkCount: number;
  density: number;
  dominantType: string;
  topTags: string[];
  memberIds: Set<string>;
};

export type BrainGraphHub = {
  id: string;
  label: string;
  type: string;
  degree: number;
  clusterId: string | null;
  clusterLabel: string | null;
};

export type BrainGraphClusterSummary = {
  clusters: BrainGraphCluster[];
  orphanCount: number;
  orphanIds: Set<string>;
  topHubs: BrainGraphHub[];
};

export type BrainNodeSortBy = "degree" | "newest" | "label";

/**
 * Discovers connected communities (size >= 2) in strict O(V + E), naming each
 * by its highest-frequency tags (falling back to the highest-degree hub's
 * label) and returning cluster densities, orphan IDs, and top degree hubs.
 */
export function computeBrainGraphClusters(
  nodes: readonly KnowledgeNode[],
  links: readonly KnowledgeLink[],
): BrainGraphClusterSummary {
  if (nodes.length === 0) {
    return {
      clusters: [],
      orphanCount: 0,
      orphanIds: new Set(),
      topHubs: [],
    };
  }

  const nodeById = new Map<string, KnowledgeNode>();
  const adjacency = new Map<string, Set<string>>();
  for (const node of nodes) {
    nodeById.set(node.id, node);
    adjacency.set(node.id, new Set());
  }

  const degreeById = new Map<string, number>();
  const validLinks: KnowledgeLink[] = [];
  for (const link of links) {
    const sourceId = link.source.id;
    const targetId = link.target.id;
    if (sourceId === targetId) continue;
    if (!nodeById.has(sourceId) || !nodeById.has(targetId)) continue;
    validLinks.push(link);
    adjacency.get(sourceId)?.add(targetId);
    adjacency.get(targetId)?.add(sourceId);
    degreeById.set(sourceId, (degreeById.get(sourceId) ?? 0) + 1);
    degreeById.set(targetId, (degreeById.get(targetId) ?? 0) + 1);
  }

  const visited = new Set<string>();
  const components: KnowledgeNode[][] = [];
  const componentIndexById = new Map<string, number>();
  const orphanIds = new Set<string>();

  for (const startNode of nodes) {
    if (visited.has(startNode.id)) continue;

    const component: KnowledgeNode[] = [];
    const queue: string[] = [startNode.id];
    visited.add(startNode.id);

    let head = 0;
    while (head < queue.length) {
      const currentId = queue[head];
      head += 1;
      if (!currentId) continue;
      const currentNode = nodeById.get(currentId);
      if (currentNode) {
        component.push(currentNode);
      }
      const neighbors = adjacency.get(currentId);
      if (!neighbors) continue;
      for (const nextId of neighbors) {
        if (!visited.has(nextId)) {
          visited.add(nextId);
          queue.push(nextId);
        }
      }
    }

    if (component.length < 2) {
      orphanIds.add(startNode.id);
      continue;
    }

    const compIdx = components.length;
    components.push(component);
    for (const node of component) {
      componentIndexById.set(node.id, compIdx);
    }
  }

  // Single O(E) pass to count internal links per connected component.
  const internalLinkCounts = new Array<number>(components.length).fill(0);
  for (const link of validLinks) {
    const srcIdx = componentIndexById.get(link.source.id);
    if (
      srcIdx !== undefined &&
      srcIdx === componentIndexById.get(link.target.id)
    ) {
      internalLinkCounts[srcIdx] = (internalLinkCounts[srcIdx] ?? 0) + 1;
    }
  }

  const clusters: BrainGraphCluster[] = [];
  const clusterMetaByNodeId = new Map<
    string,
    { clusterId: string; clusterLabel: string }
  >();

  components.forEach((component, compIdx) => {
    const memberIds = new Set(component.map((node) => node.id));
    let hub = component[0];
    let hubDegree = -1;
    let hubUpdated = Number.NEGATIVE_INFINITY;
    const tagCounts = new Map<string, number>();
    const typeCounts = new Map<string, number>();

    for (const node of component) {
      const degree = degreeById.get(node.id) ?? 0;
      const updated = Date.parse(node.memory.updatedAt);
      const safeUpdated = Number.isNaN(updated) ? 0 : updated;
      if (
        !hub ||
        degree > hubDegree ||
        (degree === hubDegree && safeUpdated > hubUpdated) ||
        (degree === hubDegree &&
          safeUpdated === hubUpdated &&
          node.id.localeCompare(hub.id) < 0)
      ) {
        hub = node;
        hubDegree = degree;
        hubUpdated = safeUpdated;
      }

      const memType = node.memory.type;
      typeCounts.set(memType, (typeCounts.get(memType) ?? 0) + 1);
      for (const rawTag of node.memory.tags) {
        const tag = rawTag.trim();
        if (!tag) continue;
        tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
      }
    }

    const internalLinkCount = internalLinkCounts[compIdx] ?? 0;
    const maxLinks = (component.length * (component.length - 1)) / 2;
    const density =
      maxLinks > 0
        ? Math.min(1, Math.round((internalLinkCount / maxLinks) * 1000) / 1000)
        : 0;

    const topTags = Array.from(tagCounts.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 3)
      .map(([tag]) => tag);

    const dominantType =
      Array.from(typeCounts.entries()).sort(
        (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
      )[0]?.[0] ?? "fact";

    const hubNode = hub ?? component[0]!;
    const label =
      topTags.length > 0 ? topTags.slice(0, 2).join(" · ") : hubNode.label;
    const clusterId = `cluster:${hubNode.id}`;

    for (const node of component) {
      clusterMetaByNodeId.set(node.id, { clusterId, clusterLabel: label });
    }

    clusters.push({
      id: clusterId,
      label,
      hubId: hubNode.id,
      hubLabel: hubNode.label,
      size: component.length,
      linkCount: internalLinkCount,
      density,
      dominantType,
      topTags,
      memberIds,
    });
  });

  clusters.sort(
    (left, right) =>
      right.size - left.size ||
      right.linkCount - left.linkCount ||
      left.hubId.localeCompare(right.hubId),
  );

  const topHubs: BrainGraphHub[] = nodes
    .filter((node) => (degreeById.get(node.id) ?? 0) > 0)
    .sort((left, right) => {
      const degDiff =
        (degreeById.get(right.id) ?? 0) - (degreeById.get(left.id) ?? 0);
      if (degDiff !== 0) return degDiff;
      return left.id.localeCompare(right.id);
    })
    .slice(0, 6)
    .map((node) => {
      const meta = clusterMetaByNodeId.get(node.id);
      return {
        clusterId: meta?.clusterId ?? null,
        clusterLabel: meta?.clusterLabel ?? null,
        degree: degreeById.get(node.id) ?? 0,
        id: node.id,
        label: node.label,
        type: node.memory.type,
      };
    });

  return {
    clusters,
    orphanCount: orphanIds.size,
    orphanIds,
    topHubs,
  };
}

export function filterGraphByCluster(
  graph: KnowledgeGraph,
  activeClusterId: string | null,
  clusters: readonly BrainGraphCluster[],
  orphanIds?: ReadonlySet<string>,
): KnowledgeGraph {
  if (!activeClusterId) return graph;
  if (activeClusterId === ORPHAN_CLUSTER_ID) {
    if (!orphanIds || orphanIds.size === 0) return graph;
    return {
      ...graph,
      links: [],
      nodes: graph.nodes.filter((node) => orphanIds.has(node.id)),
    };
  }

  const cluster = clusters.find((item) => item.id === activeClusterId);
  if (!cluster) return graph;

  const nodes = graph.nodes.filter((node) => cluster.memberIds.has(node.id));
  const links = graph.links.filter(
    (link) =>
      cluster.memberIds.has(link.source.id) &&
      cluster.memberIds.has(link.target.id),
  );
  return { ...graph, nodes, links };
}

export function sortGraphNodes(
  nodes: readonly KnowledgeNode[],
  degreeById: ReadonlyMap<string, number>,
  sortBy: BrainNodeSortBy,
): KnowledgeNode[] {
  const copy = [...nodes];
  if (sortBy === "degree") {
    copy.sort((left, right) => {
      const degDiff =
        (degreeById.get(right.id) ?? 0) - (degreeById.get(left.id) ?? 0);
      if (degDiff !== 0) return degDiff;
      return left.label.localeCompare(right.label);
    });
    return copy;
  }
  if (sortBy === "newest") {
    copy.sort((left, right) => {
      const leftMs = Date.parse(left.memory.updatedAt);
      const rightMs = Date.parse(right.memory.updatedAt);
      const diff =
        (Number.isNaN(rightMs) ? 0 : rightMs) -
        (Number.isNaN(leftMs) ? 0 : leftMs);
      if (diff !== 0) return diff;
      return left.label.localeCompare(right.label);
    });
    return copy;
  }
  copy.sort((left, right) => left.label.localeCompare(right.label));
  return copy;
}
