import type { KnowledgeNode } from "./dashboard-model";

export type PathAdjacencyEdge = {
  direction: "incoming" | "outgoing";
  linkKey: string;
  neighborId: string;
  relationship: string;
};

export type GraphPathStep = {
  direction: "incoming" | "outgoing";
  fromId: string;
  linkKey: string;
  relationship: string;
  toId: string;
};

export type GraphShortestPath = {
  found: boolean;
  hops: number;
  linkKeys: ReadonlySet<string>;
  nodeIds: readonly string[];
  nodeIdSet: ReadonlySet<string>;
  startId: string;
  steps: readonly GraphPathStep[];
  targetId: string;
};

const EMPTY_STRING_SET: ReadonlySet<string> = new Set();

/**
 * Builds an undirected adjacency map that preserves each edge's canonical
 * `source:target:relationship` key and traversal direction for shortest-path search.
 */
export function buildPathAdjacency(
  links: ReadonlyArray<{
    relationship: string;
    source: { id: string };
    target: { id: string };
  }>,
): Map<string, PathAdjacencyEdge[]> {
  const adjacency = new Map<string, PathAdjacencyEdge[]>();

  const pushEdge = (nodeId: string, edge: PathAdjacencyEdge) => {
    const existing = adjacency.get(nodeId);
    if (existing) {
      existing.push(edge);
      return;
    }
    adjacency.set(nodeId, [edge]);
  };

  for (const link of links) {
    const sourceId = link.source.id;
    const targetId = link.target.id;
    if (sourceId === targetId) {
      continue;
    }
    const linkKey = `${sourceId}:${targetId}:${link.relationship}`;
    pushEdge(sourceId, {
      direction: "outgoing",
      linkKey,
      neighborId: targetId,
      relationship: link.relationship,
    });
    pushEdge(targetId, {
      direction: "incoming",
      linkKey,
      neighborId: sourceId,
      relationship: link.relationship,
    });
  }

  return adjacency;
}

/**
 * Finds the shortest unweighted path between two nodes in O(V + E) time using
 * index-pointer BFS. Returns `null` when either endpoint is missing or equal.
 */
export function findShortestPath(
  startId: string | null,
  targetId: string | null,
  adjacency: ReadonlyMap<string, readonly PathAdjacencyEdge[]>,
): GraphShortestPath | null {
  if (!startId || !targetId || startId === targetId) {
    return null;
  }

  const visited = new Set<string>([startId]);
  const parentById = new Map<
    string,
    { edge: PathAdjacencyEdge; previousId: string }
  >();
  const queue: string[] = [startId];
  let head = 0;

  while (head < queue.length) {
    const currentId = queue[head];
    head += 1;
    if (!currentId) {
      continue;
    }

    const edges = adjacency.get(currentId);
    if (!edges) {
      continue;
    }

    for (const edge of edges) {
      if (visited.has(edge.neighborId)) {
        continue;
      }
      visited.add(edge.neighborId);
      parentById.set(edge.neighborId, { edge, previousId: currentId });

      if (edge.neighborId === targetId) {
        const steps: GraphPathStep[] = [];
        const nodeIds: string[] = [targetId];
        const linkKeys = new Set<string>();
        let cursor = targetId;

        while (cursor !== startId) {
          const parent = parentById.get(cursor);
          if (!parent) {
            break;
          }
          steps.push({
            direction: parent.edge.direction,
            fromId: parent.previousId,
            linkKey: parent.edge.linkKey,
            relationship: parent.edge.relationship,
            toId: cursor,
          });
          linkKeys.add(parent.edge.linkKey);
          nodeIds.push(parent.previousId);
          cursor = parent.previousId;
        }

        steps.reverse();
        nodeIds.reverse();
        return {
          found: true,
          hops: steps.length,
          linkKeys,
          nodeIds,
          nodeIdSet: new Set(nodeIds),
          startId,
          steps,
          targetId,
        };
      }

      queue.push(edge.neighborId);
    }
  }

  return {
    found: false,
    hops: 0,
    linkKeys: EMPTY_STRING_SET,
    nodeIds: [],
    nodeIdSet: EMPTY_STRING_SET,
    startId,
    steps: [],
    targetId,
  };
}

/** Filters visible nodes as candidate targets for shortest-path exploration. */
export function filterPathTargetCandidates(
  nodes: readonly KnowledgeNode[],
  excludeId: string | null,
  query: string,
  limit = 6,
): KnowledgeNode[] {
  const needle = query.trim().toLowerCase();
  const results: KnowledgeNode[] = [];
  for (const node of nodes) {
    if (node.id === excludeId) {
      continue;
    }
    if (needle) {
      const matches =
        node.label.toLowerCase().includes(needle) ||
        node.memory.content.toLowerCase().includes(needle) ||
        node.memory.type.toLowerCase().includes(needle) ||
        node.memory.tags.some((tag) => tag.toLowerCase().includes(needle));
      if (!matches) {
        continue;
      }
    }
    results.push(node);
    if (results.length >= limit) {
      break;
    }
  }
  return results;
}
