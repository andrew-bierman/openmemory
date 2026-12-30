import type {
  KnowledgeGraph,
  KnowledgeLink,
  KnowledgeNode,
} from "./dashboard-model";

export type BrainGraphCluster = {
  id: string;
  label: string;
  hubId: string;
  hubLabel: string;
  size: number;
  linkCount: number;
  dominantType: string;
  topTags: string[];
  memberIds: Set<string>;
};

export type BrainGraphClusterSummary = {
  clusters: BrainGraphCluster[];
  orphanCount: number;
};

/**
 * Discovers connected communities (size >= 2) in O(V + E), naming each by its
 * highest-frequency tags (falling back to the highest-degree hub's label).
 */
export function computeBrainGraphClusters(
  nodes: readonly KnowledgeNode[],
  links: readonly KnowledgeLink[],
): BrainGraphClusterSummary {
  if (nodes.length === 0) {
    return { clusters: [], orphanCount: 0 };
  }

  const nodeById = new Map<string, KnowledgeNode>();
  const adjacency = new Map<string, Set<string>>();
  for (const node of nodes) {
    nodeById.set(node.id, node);
    adjacency.set(node.id, new Set());
  }

  const degreeById = new Map<string, number>();
  for (const link of links) {
    const sourceId = link.source.id;
    const targetId = link.target.id;
    if (sourceId === targetId) continue;
    if (!nodeById.has(sourceId) || !nodeById.has(targetId)) continue;
    adjacency.get(sourceId)?.add(targetId);
    adjacency.get(targetId)?.add(sourceId);
    degreeById.set(sourceId, (degreeById.get(sourceId) ?? 0) + 1);
    degreeById.set(targetId, (degreeById.get(targetId) ?? 0) + 1);
  }

  const visited = new Set<string>();
  const clusters: BrainGraphCluster[] = [];
  let orphanCount = 0;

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
      orphanCount += 1;
      continue;
    }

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

    let internalLinkCount = 0;
    for (const link of links) {
      if (memberIds.has(link.source.id) && memberIds.has(link.target.id)) {
        internalLinkCount += 1;
      }
    }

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

    clusters.push({
      id: `cluster:${hubNode.id}`,
      label,
      hubId: hubNode.id,
      hubLabel: hubNode.label,
      size: component.length,
      linkCount: internalLinkCount,
      dominantType,
      topTags,
      memberIds,
    });
  }

  clusters.sort(
    (left, right) =>
      right.size - left.size ||
      right.linkCount - left.linkCount ||
      left.hubId.localeCompare(right.hubId),
  );

  return { clusters, orphanCount };
}

export function filterGraphByCluster(
  graph: KnowledgeGraph,
  activeClusterId: string | null,
  clusters: readonly BrainGraphCluster[],
): KnowledgeGraph {
  if (!activeClusterId) return graph;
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
