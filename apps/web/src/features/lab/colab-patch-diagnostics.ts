import type {
  ColabEdgeInput,
  ColabPatchDiffSummary,
  ColabPatchQualityAudit,
  ParsedColabPatch,
  SemanticMapPoint,
} from "./colab-patch-model";

export type EdgeWeightHistogramBin = {
  id: string;
  min: number;
  max: number;
  label: string;
  count: number;
  retainedCount: number;
  prunedCount: number;
  heightPct: number;
  thresholdTarget: number;
};

export type EdgeWeightHistogram = {
  bins: EdgeWeightHistogramBin[];
  maxCount: number;
  totalEdges: number;
  retainedEdges: number;
  prunedEdges: number;
  thresholdPct: number;
};

export type FocusedMapNeighbor = {
  id: string;
  relationship: string;
  weight: number;
  clusterLabel: string;
  isBridge: boolean;
};

export type FocusedMapNeighborhood = {
  degree: number;
  bridgeCount: number;
  neighbors: FocusedMapNeighbor[];
};

const HISTOGRAM_MIN = 0.5;
const HISTOGRAM_MAX = 1;
const HISTOGRAM_BIN_COUNT = 10;

export function buildEdgeWeightHistogram(
  edges: readonly ColabEdgeInput[],
  minEdgeWeight: number,
): EdgeWeightHistogram {
  const step = (HISTOGRAM_MAX - HISTOGRAM_MIN) / HISTOGRAM_BIN_COUNT;
  const bins: EdgeWeightHistogramBin[] = Array.from(
    { length: HISTOGRAM_BIN_COUNT },
    (_, idx) => {
      const min = Math.round((HISTOGRAM_MIN + idx * step) * 100) / 100;
      const max = Math.round((min + step) * 100) / 100;
      return {
        count: 0,
        heightPct: 0,
        id: `bin-${min.toFixed(2)}`,
        label: `${min.toFixed(2)}–${max.toFixed(2)}`,
        max,
        min,
        prunedCount: 0,
        retainedCount: 0,
        thresholdTarget: Math.min(0.95, min),
      };
    },
  );

  let underflowCount = 0;
  let underflowRetained = 0;
  let retainedEdges = 0;
  let prunedEdges = 0;

  for (const edge of edges) {
    const rawWeight = edge.weight ?? 1;
    const isRetained = rawWeight >= minEdgeWeight;
    if (isRetained) {
      retainedEdges += 1;
    } else {
      prunedEdges += 1;
    }

    if (rawWeight < HISTOGRAM_MIN) {
      underflowCount += 1;
      if (isRetained) underflowRetained += 1;
      continue;
    }

    const clamped = Math.min(HISTOGRAM_MAX, rawWeight);
    const rawIdx = Math.floor((clamped - HISTOGRAM_MIN) / step);
    const binIdx = Math.max(0, Math.min(HISTOGRAM_BIN_COUNT - 1, rawIdx));
    const bin = bins[binIdx];
    if (!bin) continue;
    bin.count += 1;
    if (isRetained) {
      bin.retainedCount += 1;
    } else {
      bin.prunedCount += 1;
    }
  }

  const finalBins: EdgeWeightHistogramBin[] =
    underflowCount > 0
      ? [
          {
            count: underflowCount,
            heightPct: 0,
            id: "bin-underflow",
            label: `<${HISTOGRAM_MIN.toFixed(2)}`,
            max: HISTOGRAM_MIN,
            min: 0,
            prunedCount: underflowCount - underflowRetained,
            retainedCount: underflowRetained,
            thresholdTarget: HISTOGRAM_MIN,
          },
          ...bins,
        ]
      : bins;

  const maxCount = finalBins.reduce((acc, bin) => Math.max(acc, bin.count), 0);
  for (const bin of finalBins) {
    bin.heightPct =
      maxCount > 0 ? Math.round((bin.count / maxCount) * 1000) / 10 : 0;
  }

  const clampedThreshold = Math.max(
    HISTOGRAM_MIN,
    Math.min(HISTOGRAM_MAX, minEdgeWeight),
  );
  const offsetBins = underflowCount > 0 ? 1 : 0;
  const totalBinSlots = finalBins.length;
  const fractionInMain =
    (clampedThreshold - HISTOGRAM_MIN) / (HISTOGRAM_MAX - HISTOGRAM_MIN);
  const thresholdPct =
    Math.round(
      ((offsetBins + fractionInMain * HISTOGRAM_BIN_COUNT) / totalBinSlots) *
        1000,
    ) / 10;

  return {
    bins: finalBins,
    maxCount,
    prunedEdges,
    retainedEdges,
    thresholdPct,
    totalEdges: edges.length,
  };
}

export function buildFocusedPointNeighborhood(
  focusedPointId: string | null,
  edges: readonly ColabEdgeInput[],
  pointById: ReadonlyMap<string, SemanticMapPoint>,
): FocusedMapNeighborhood | null {
  if (!focusedPointId) return null;
  const focused = pointById.get(focusedPointId);
  if (!focused) return null;

  const neighborMap = new Map<string, FocusedMapNeighbor>();
  for (const edge of edges) {
    let otherId: string | null = null;
    if (edge.sourceId === focusedPointId) {
      otherId = edge.targetId;
    } else if (edge.targetId === focusedPointId) {
      otherId = edge.sourceId;
    }
    if (!otherId || otherId === focusedPointId) continue;

    const otherPoint = pointById.get(otherId);
    const weight = edge.weight ?? 0.7;
    const isBridge =
      focused.clusterId !== null &&
      otherPoint?.clusterId !== null &&
      otherPoint?.clusterId !== undefined &&
      focused.clusterId !== otherPoint.clusterId;

    const existing = neighborMap.get(otherId);
    if (!existing || weight > existing.weight) {
      neighborMap.set(otherId, {
        clusterLabel: otherPoint?.clusterLabel ?? "Unclustered",
        id: otherId,
        isBridge,
        relationship: edge.relationship,
        weight,
      });
    }
  }

  const neighbors = [...neighborMap.values()].sort(
    (a, b) => b.weight - a.weight || a.id.localeCompare(b.id),
  );
  const bridgeCount = neighbors.filter((item) => item.isBridge).length;

  return {
    bridgeCount,
    degree: neighbors.length,
    neighbors,
  };
}

function formatSigned(value: number, digits = 3): string {
  const formatted = value.toFixed(digits);
  return value > 0 ? `+${formatted}` : formatted;
}

export function buildColabPatchMarkdownReport(
  patch: ParsedColabPatch,
  audit: ColabPatchQualityAudit,
  diff: ColabPatchDiffSummary | null,
  options: Readonly<{
    baselineLabel?: string | null;
    dismissedIds: ReadonlySet<string>;
    minEdgeWeight: number;
  }>,
): string {
  const mrr = patch.evalReport?.bestMrr ?? patch.bestMrr;
  const activeMerges = patch.mergeCandidates.filter(
    (item) =>
      !options.dismissedIds.has(`merge:${item.sourceId}:${item.targetId}`),
  );
  const activeContras = patch.contradictionCandidates.filter(
    (item) =>
      !options.dismissedIds.has(`contra:${item.sourceId}:${item.targetId}`),
  );

  const lines: string[] = [
    "# OpenMemory Colab ML Patch Diagnostic Report",
    "",
    `- **Generated at**: ${patch.generatedAt ?? "unspecified"}`,
    `- **Min edge weight filter**: \`${options.minEdgeWeight.toFixed(2)}\` (${audit.totalEdges} of ${patch.edges.length} latent edges selected)`,
    `- **Hygiene status**: \`${audit.hygieneStatus}\` (${audit.validEdgeCount}/${audit.totalEdges} valid, ${audit.crossClusterBridgeCount} cross-cluster bridges, mean weight \`${audit.meanEdgeWeight.toFixed(2)}\`)`,
    `- **Semantic clusters**: ${patch.clusterSummaries.length || patch.communities?.length || 0}${typeof patch.summary?.modularity === "number" ? ` (modularity Q=\`${patch.summary.modularity.toFixed(3)}\`)` : ""}`,
    `- **Active review queue**: ${activeMerges.length} merge(s), ${activeContras.length} contradiction(s) (${options.dismissedIds.size} dismissed)`,
  ];

  if (typeof mrr === "number") {
    const deltaPart =
      typeof patch.evalReport?.mrrDelta === "number"
        ? ` (${formatSigned(patch.evalReport.mrrDelta)} vs baseline)`
        : "";
    lines.push(`- **Best Retrieval MRR**: \`${mrr.toFixed(3)}\`${deltaPart}`);
  }

  if (audit.issues.length > 0) {
    lines.push("", "## Edge Hygiene Warnings", "");
    for (const issue of audit.issues) {
      lines.push(`- ${issue}`);
    }
  }

  if (diff) {
    lines.push(
      "",
      `## Snapshot Diff${options.baselineLabel ? ` (vs ${options.baselineLabel})` : ""}`,
      "",
      `- **Latent edges**: +${diff.addedEdges.length} added, -${diff.removedEdges.length} removed (${diff.retainedEdgeCount} retained)`,
      `- **Queue churn**: -${diff.resolvedMergeCount + diff.resolvedContradictionCount} resolved, +${diff.newMergeCount + diff.newContradictionCount} new`,
    );
    if (diff.modularityDelta !== null) {
      lines.push(
        `- **Modularity ΔQ**: \`${formatSigned(diff.modularityDelta)}\``,
      );
    }
    if (diff.mrrDelta !== null) {
      lines.push(`- **Retrieval ΔMRR**: \`${formatSigned(diff.mrrDelta)}\``);
    }
  }

  if (patch.clusterSummaries.length > 0) {
    lines.push(
      "",
      "## Semantic Clusters",
      "",
      "| Cluster | Size | Cohesion | Type | Medoid |",
      "| --- | ---: | ---: | --- | --- |",
    );
    for (const cluster of patch.clusterSummaries.slice(0, 10)) {
      lines.push(
        `| ${cluster.label} | ${cluster.size} | ${cluster.cohesion.toFixed(2)} | \`${cluster.dominantType}\` | \`${cluster.medoidId}\` |`,
      );
    }
  }

  if (patch.evalReport && patch.evalReport.leaderboard.length > 0) {
    lines.push(
      "",
      "## Retrieval Leaderboard (Top 5)",
      "",
      "| Weights (S/K/G) | Hops | Decay | MRR | NDCG@10 | Recall@5 |",
      "| --- | ---: | --- | ---: | ---: | ---: |",
    );
    for (const row of patch.evalReport.leaderboard.slice(0, 5)) {
      const weights = `${row.semanticWeight.toFixed(2)}/${row.keywordWeight.toFixed(2)}/${row.graphWeight.toFixed(2)}`;
      lines.push(
        `| \`${weights}\` | ${row.hopDepth} | \`${row.decayModel} (${row.decayHalfLifeDays}d)\` | ${row.mrr.toFixed(3)} | ${row.ndcgAt10.toFixed(3)} | ${row.recallAt5.toFixed(3)} |`,
      );
    }
  }

  if (activeMerges.length > 0 || activeContras.length > 0) {
    lines.push("", "## Active Review Queue", "");
    for (const item of activeMerges.slice(0, 8)) {
      lines.push(
        `- **[Merge]** \`${item.sourceId}\` ↔ \`${item.targetId}\` (sim \`${item.similarity.toFixed(2)}\`${item.reason ? ` — ${item.reason}` : ""})`,
      );
    }
    for (const item of activeContras.slice(0, 8)) {
      lines.push(
        `- **[Contradiction]** \`${item.sourceId}\` ↔ \`${item.targetId}\` (sim \`${item.similarity.toFixed(2)}\`${item.reason ? ` — ${item.reason}` : ""})`,
      );
    }
  }

  return `${lines.join("\n")}\n`;
}
