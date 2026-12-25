import type { GraphEdge } from "@openmemory/client";

function edgeKey(edge: GraphEdge) {
  return `${edge.sourceId}:${edge.relationship}:${edge.targetId}`;
}

/**
 * Adds the neighbors `graphEdges` lacks. Returns `graphEdges` itself when
 * there are none: a new array identity rebuilds the graph and restarts the
 * force layout, which selecting an already drawn node must not do.
 */
export function mergeGraphEdges(
  graphEdges: GraphEdge[],
  neighbors: GraphEdge[],
): GraphEdge[] {
  if (graphEdges.length === 0) {
    return neighbors;
  }
  if (neighbors.length === 0) {
    return graphEdges;
  }
  const seen = new Set(graphEdges.map(edgeKey));
  const missing: GraphEdge[] = [];
  for (const edge of neighbors) {
    const key = edgeKey(edge);
    if (!seen.has(key)) {
      seen.add(key);
      missing.push(edge);
    }
  }
  return missing.length === 0 ? graphEdges : [...graphEdges, ...missing];
}
