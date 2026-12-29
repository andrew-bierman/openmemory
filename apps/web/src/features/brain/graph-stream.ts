import { useState } from "react";

/**
 * Whether streamed graph data should replace what the canvas shows. Every
 * replacement rebuilds the graph and restarts the force layout, so a large
 * graph commits its first page, then each doubling, then the final set:
 * 5,000 memories in 200-row pages redraw 6 times instead of 25.
 */
export function shouldCommitGraph(
  shownSize: number,
  nextSize: number,
  isStreaming: boolean,
) {
  if (!isStreaming) {
    return true;
  }
  if (nextSize <= 0) {
    return false;
  }
  return shownSize <= 0 || nextSize >= shownSize * 2;
}

type GraphSnapshot<Nodes, Edges> = {
  edges: Edges;
  memories: Nodes;
  scope: unknown;
};

/** Holds back intermediate pages per {@link shouldCommitGraph}. */
export function useCommittedGraph<
  Nodes extends readonly unknown[],
  Edges extends readonly unknown[],
>(
  memories: Nodes,
  edges: Edges,
  isStreaming: boolean,
  scope: unknown,
): { edges: Edges; memories: Nodes } {
  const [shown, setShown] = useState<GraphSnapshot<Nodes, Edges>>({
    edges,
    memories,
    scope,
  });
  const changed = shown.memories !== memories || shown.edges !== edges;
  // Another identity's or sandbox's graph must never stay on screen.
  const scopeChanged = shown.scope !== scope;
  if (
    scopeChanged ||
    (changed &&
      shouldCommitGraph(
        shown.memories.length + shown.edges.length,
        memories.length + edges.length,
        isStreaming,
      ))
  ) {
    const next = { edges, memories, scope };
    setShown(next);
    return next;
  }
  return shown;
}
