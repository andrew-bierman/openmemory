/**
 * Decides whether a 2D node gets a text label. Small graphs label everything;
 * dense ones label the selected/hovered/focused nodes plus a share of the
 * best-connected nodes that grows as the user zooms in.
 */
export function shouldDrawBrainLabel({
  globalScale,
  isEmphasized,
  nodeCount,
  rank,
}: {
  globalScale: number;
  isEmphasized: boolean;
  nodeCount: number;
  rank: number;
}): boolean {
  if (isEmphasized || nodeCount <= 30) {
    return true;
  }
  // ~8% of nodes at the default zoom, all of them by ~4x zoom.
  const visibleShare = Math.min(1, 0.08 + Math.max(0, globalScale - 1) * 0.31);
  return rank < Math.ceil(nodeCount * visibleShare);
}
