import type { GraphStats } from "@openmemory/client";

export type ConnectivityTier = "empty" | "sparse" | "balanced" | "dense";

export type RelationshipBreakdownRow = {
  relationship: string;
  label: string;
  category: string;
  count: number;
  averageWeight: number;
  sharePercent: number;
  barPercent: number;
};

export type CategoryBreakdownRow = {
  category: string;
  count: number;
  sharePercent: number;
};

export type GraphStatsInsight = {
  activeRatioPercent: number;
  historicalRatioPercent: number;
  averageDegree: number;
  connectivityTier: ConnectivityTier;
  connectivityLabel: string;
  connectivityHint: string;
  densityPercent: number;
  topRelationships: RelationshipBreakdownRow[];
  categoryTotals: CategoryBreakdownRow[];
};

export function summarizeGraphStats(stats: GraphStats): GraphStatsInsight {
  const totalBase = Math.max(
    stats.totalMemories,
    stats.activeMemories + stats.historicalMemories,
  );
  const activeRatioPercent =
    totalBase > 0 ? Math.round((stats.activeMemories / totalBase) * 100) : 0;
  const historicalRatioPercent =
    totalBase > 0
      ? Math.round((stats.historicalMemories / totalBase) * 100)
      : 0;
  const averageDegree =
    stats.activeMemories > 0
      ? (2 * stats.totalEdges) / stats.activeMemories
      : 0;

  let connectivityTier: ConnectivityTier;
  let connectivityLabel: string;
  let connectivityHint: string;

  if (stats.activeMemories === 0) {
    connectivityTier = "empty";
    connectivityLabel = "Empty";
    connectivityHint = "Add memories to build a traversable knowledge graph.";
  } else if (averageDegree < 1.2) {
    connectivityTier = "sparse";
    connectivityLabel = "Sparse";
    connectivityHint =
      "Run Dreaming or import Colab ML latent edges to bridge isolated memories.";
  } else if (averageDegree < 4) {
    connectivityTier = "balanced";
    connectivityLabel = "Balanced";
    connectivityHint =
      "Healthy multi-hop connectivity for 2-hop PPR recall and clustering.";
  } else {
    connectivityTier = "dense";
    connectivityLabel = "Dense";
    connectivityHint =
      "Strong cross-memory reinforcement; use relationship filters to focus.";
  }

  const totalEdges = Math.max(
    stats.totalEdges,
    stats.relationshipDistribution.reduce((sum, item) => sum + item.count, 0),
  );
  const sortedRels = [...stats.relationshipDistribution].sort(
    (left, right) =>
      right.count - left.count || left.label.localeCompare(right.label),
  );
  const maxRelCount = Math.max(1, sortedRels[0]?.count ?? 1);

  const topRelationships: RelationshipBreakdownRow[] = sortedRels
    .slice(0, 6)
    .map((item) => ({
      relationship: item.relationship,
      label: item.label,
      category: item.category,
      count: item.count,
      averageWeight: item.averageWeight,
      sharePercent:
        totalEdges > 0 ? Math.round((item.count / totalEdges) * 100) : 0,
      barPercent: Math.max(8, Math.round((item.count / maxRelCount) * 100)),
    }));

  const byCategory = new Map<string, number>();
  for (const item of stats.relationshipDistribution) {
    byCategory.set(
      item.category,
      (byCategory.get(item.category) ?? 0) + item.count,
    );
  }
  const categoryTotals: CategoryBreakdownRow[] = Array.from(
    byCategory.entries(),
    ([category, count]) => ({
      category,
      count,
      sharePercent: totalEdges > 0 ? Math.round((count / totalEdges) * 100) : 0,
    }),
  ).sort(
    (left, right) =>
      right.count - left.count || left.category.localeCompare(right.category),
  );

  const densityPercent =
    stats.graphDensity <= 0
      ? 0
      : Math.min(100, Math.max(4, Math.round(stats.graphDensity * 100)));

  return {
    activeRatioPercent,
    historicalRatioPercent,
    averageDegree,
    connectivityTier,
    connectivityLabel,
    connectivityHint,
    densityPercent,
    topRelationships,
    categoryTotals,
  };
}

export function formatExportBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  return `${(kb / 1024).toFixed(2)} MB`;
}
