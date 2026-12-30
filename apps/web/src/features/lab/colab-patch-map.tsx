import { Badge, Button, Input } from "@openmemory/ui";
import {
  BarChart3,
  ExternalLink,
  GitBranch,
  Map as MapIcon,
  Search,
} from "lucide-react";
import { useMemo, useState } from "react";
import {
  buildFocusedPointNeighborhood,
  type FocusedMapNeighborhood,
} from "./colab-patch-diagnostics";
import {
  buildMemoryLabConfigFromLeaderboard,
  buildSemanticMapPoints,
  CLUSTER_MAP_PALETTE,
  type ColabAgeBuckets,
  type ColabClusterSummary,
  type ColabEdgeInput,
  type ColabLeaderboardEntry,
  type ParsedColabPatch,
  type SemanticMapPoint,
} from "./colab-patch-model";

const MAP_WIDTH = 400;
const MAP_HEIGHT = 220;

function ScatterMapClusterPills({
  clusters,
  effectiveClusterId,
  onSelectCluster,
}: Readonly<{
  clusters: ColabClusterSummary[];
  effectiveClusterId: string | null;
  onSelectCluster: (clusterId: string | null) => void;
}>) {
  if (clusters.length === 0) return null;

  return (
    <div
      aria-label="Filter 2D map by cluster"
      className="flex flex-wrap items-center gap-1.5"
      role="group"
    >
      <button
        aria-pressed={effectiveClusterId === null}
        className={
          effectiveClusterId === null
            ? "inline-flex cursor-pointer items-center gap-1 rounded-full border border-primary bg-background px-2 py-0.5 text-[11px] font-semibold text-foreground"
            : "inline-flex cursor-pointer items-center gap-1 rounded-full border border-border bg-card px-2 py-0.5 text-[11px] font-medium text-muted-foreground hover:text-foreground"
        }
        onClick={() => onSelectCluster(null)}
        type="button"
      >
        All clusters
      </button>
      {clusters.slice(0, 8).map((cluster, idx) => {
        const color =
          CLUSTER_MAP_PALETTE[idx % CLUSTER_MAP_PALETTE.length] ?? "#2563eb";
        const isActive = effectiveClusterId === cluster.clusterId;
        return (
          <button
            aria-pressed={isActive}
            className={
              isActive
                ? "inline-flex max-w-[200px] cursor-pointer items-center gap-1.5 rounded-full border border-primary bg-background px-2 py-0.5 text-[11px] font-semibold text-foreground"
                : "inline-flex max-w-[200px] cursor-pointer items-center gap-1.5 rounded-full border border-border bg-card px-2 py-0.5 text-[11px] font-medium text-muted-foreground hover:text-foreground"
            }
            key={cluster.clusterId}
            onClick={() => onSelectCluster(isActive ? null : cluster.clusterId)}
            type="button"
          >
            <i
              aria-hidden="true"
              className="inline-block h-2 w-2 shrink-0 rounded-full"
              style={{ backgroundColor: color }}
            />
            <span className="truncate">{cluster.label}</span>
          </button>
        );
      })}
    </div>
  );
}

function ScatterMapFocusStrip({
  focusedPoint,
  neighborhood,
  onFocusPoint,
  onInspect,
}: Readonly<{
  focusedPoint: SemanticMapPoint;
  neighborhood: FocusedMapNeighborhood | null;
  onFocusPoint: (memoryId: string) => void;
  onInspect: (memoryId: string) => void;
}>) {
  return (
    <div className="grid gap-1.5 rounded-md border border-border/80 bg-card px-2.5 py-2 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="font-mono font-semibold text-foreground">
            {focusedPoint.id}
          </span>
          <Badge variant="outline">{focusedPoint.clusterLabel}</Badge>
          {focusedPoint.isMedoid ? (
            <Badge variant="secondary">Medoid</Badge>
          ) : null}
          {neighborhood ? (
            <span className="text-[11px] text-muted-foreground tabular-nums">
              {neighborhood.degree} link(s)
              {neighborhood.bridgeCount > 0
                ? ` · ${neighborhood.bridgeCount} bridge(s)`
                : ""}
            </span>
          ) : null}
        </div>
        <Button
          onClick={() => onInspect(focusedPoint.id)}
          size="sm"
          type="button"
          variant="ghost"
        >
          <ExternalLink aria-hidden="true" className="h-3 w-3 shrink-0" />
          Inspect
        </Button>
      </div>
      {neighborhood && neighborhood.neighbors.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1">
          <span className="text-[11px] text-muted-foreground">Neighbors:</span>
          {neighborhood.neighbors.slice(0, 5).map((neighbor) => (
            <button
              className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-border bg-muted/40 px-2 py-0.5 font-mono text-[10px] text-foreground hover:border-primary"
              key={neighbor.id}
              onClick={() => onFocusPoint(neighbor.id)}
              title={`${neighbor.relationship} (${neighbor.weight.toFixed(2)}) · ${neighbor.clusterLabel}`}
              type="button"
            >
              <span>{neighbor.id}</span>
              <span className="text-muted-foreground tabular-nums">
                {neighbor.weight.toFixed(2)}
              </span>
              {neighbor.isBridge ? (
                <span className="font-sans text-[9px] font-semibold text-amber-600 dark:text-amber-400">
                  bridge
                </span>
              ) : null}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function ColabSemanticScatterMap({
  activeClusterId: controlledClusterId,
  clusters,
  filteredEdges,
  onActiveClusterChange,
  onInspect,
  projections,
}: Readonly<{
  activeClusterId?: string | null;
  clusters: ColabClusterSummary[];
  filteredEdges: ColabEdgeInput[];
  onActiveClusterChange?: (clusterId: string | null) => void;
  onInspect: (memoryId: string) => void;
  projections: ParsedColabPatch["projections"];
}>) {
  const [internalClusterId, setInternalClusterId] = useState<string | null>(
    null,
  );
  const [focusedPointId, setFocusedPointId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [bridgesOnly, setBridgesOnly] = useState(false);

  const activeClusterId =
    controlledClusterId !== undefined ? controlledClusterId : internalClusterId;
  const setActiveClusterId = onActiveClusterChange ?? setInternalClusterId;

  const points = useMemo(
    () =>
      buildSemanticMapPoints(
        { clusterSummaries: clusters, projections },
        MAP_WIDTH,
        MAP_HEIGHT,
      ),
    [clusters, projections],
  );

  const pointById = useMemo(
    () => new Map(points.map((pt) => [pt.id, pt])),
    [points],
  );

  const effectiveClusterId =
    activeClusterId &&
    clusters.some((cluster) => cluster.clusterId === activeClusterId)
      ? activeClusterId
      : null;

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const matchingPointIds = useMemo(() => {
    if (!normalizedQuery) return null;
    const matches = new Set<string>();
    for (const pt of points) {
      if (
        pt.id.toLowerCase().includes(normalizedQuery) ||
        pt.clusterLabel.toLowerCase().includes(normalizedQuery)
      ) {
        matches.add(pt.id);
      }
    }
    return matches;
  }, [normalizedQuery, points]);

  const focusedPoint = focusedPointId ? pointById.get(focusedPointId) : null;
  const focusedNeighborhood = useMemo(
    () =>
      buildFocusedPointNeighborhood(focusedPointId, filteredEdges, pointById),
    [filteredEdges, focusedPointId, pointById],
  );

  if (points.length === 0) return null;

  const visibleEdges = filteredEdges
    .map((edge) => {
      const source = pointById.get(edge.sourceId);
      const target = pointById.get(edge.targetId);
      if (!source || !target) return null;
      const isBridge =
        source.clusterId !== null &&
        target.clusterId !== null &&
        source.clusterId !== target.clusterId;
      if (bridgesOnly && !isBridge) return null;
      const dimmed =
        effectiveClusterId !== null &&
        source.clusterId !== effectiveClusterId &&
        target.clusterId !== effectiveClusterId;
      return { dimmed, edge, isBridge, source, target };
    })
    .filter((item): item is NonNullable<typeof item> => item !== null);

  return (
    <div className="grid min-w-0 gap-2.5 rounded-lg border border-border bg-muted/20 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <MapIcon
            aria-hidden="true"
            className="h-3.5 w-3.5 shrink-0 text-muted-foreground"
          />
          <h4 className="m-0 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            2D Semantic Cluster Map ({points.length} memories)
          </h4>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <div className="relative min-w-0">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 left-2 h-3 w-3 shrink-0 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              aria-label="Search 2D semantic map by memory ID or cluster"
              className="h-7 w-40 pl-6 text-xs"
              onChange={(event) => setSearchQuery(event.target.value)}
              placeholder="Find ID / cluster..."
              value={searchQuery}
            />
          </div>
          <Button
            aria-pressed={bridgesOnly}
            onClick={() => setBridgesOnly((prev) => !prev)}
            size="sm"
            type="button"
            variant={bridgesOnly ? "default" : "outline"}
          >
            <GitBranch aria-hidden="true" className="h-3 w-3 shrink-0" />
            Bridges only
          </Button>
        </div>
      </div>

      <ScatterMapClusterPills
        clusters={clusters}
        effectiveClusterId={effectiveClusterId}
        onSelectCluster={setActiveClusterId}
      />

      {focusedPoint ? (
        <ScatterMapFocusStrip
          focusedPoint={focusedPoint}
          neighborhood={focusedNeighborhood}
          onFocusPoint={setFocusedPointId}
          onInspect={onInspect}
        />
      ) : (
        <span className="text-[11px] text-muted-foreground">
          Click any memory node to inspect neighbors · rings mark cluster
          medoids · dashed amber lines show cross-cluster bridges
        </span>
      )}

      <div className="overflow-hidden rounded-md border border-border bg-card">
        <svg
          aria-label="2D projected semantic cluster scatter map"
          className="block h-[220px] w-full"
          role="img"
          viewBox={`0 0 ${MAP_WIDTH} ${MAP_HEIGHT}`}
        >
          <line
            stroke="currentColor"
            strokeDasharray="3 3"
            strokeOpacity={0.12}
            x1={MAP_WIDTH / 2}
            x2={MAP_WIDTH / 2}
            y1={8}
            y2={MAP_HEIGHT - 8}
          />
          <line
            stroke="currentColor"
            strokeDasharray="3 3"
            strokeOpacity={0.12}
            x1={8}
            x2={MAP_WIDTH - 8}
            y1={MAP_HEIGHT / 2}
            y2={MAP_HEIGHT / 2}
          />
          {visibleEdges.map(({ dimmed, edge, isBridge, source, target }) => (
            <line
              key={`${edge.sourceId}:${edge.relationship}:${edge.targetId}`}
              stroke={isBridge ? "#d97706" : "currentColor"}
              strokeDasharray={isBridge ? "4 2" : undefined}
              strokeOpacity={dimmed ? 0.08 : isBridge ? 0.65 : 0.32}
              strokeWidth={Math.max(1, (edge.weight ?? 0.7) * 2)}
              x1={source.svgX}
              x2={target.svgX}
              y1={source.svgY}
              y2={target.svgY}
            />
          ))}
          {points.map((pt) => {
            const dimmedByCluster =
              effectiveClusterId !== null &&
              pt.clusterId !== effectiveClusterId;
            const dimmedBySearch =
              matchingPointIds !== null && !matchingPointIds.has(pt.id);
            const isDimmed = dimmedByCluster || dimmedBySearch;
            const isFocused = focusedPointId === pt.id;
            return (
              <g
                className="cursor-pointer"
                key={pt.id}
                onClick={() => setFocusedPointId(pt.id)}
              >
                {pt.isMedoid || isFocused ? (
                  <circle
                    cx={pt.svgX}
                    cy={pt.svgY}
                    fill="none"
                    opacity={isDimmed ? 0.16 : 0.92}
                    r={isFocused ? 9.5 : 8}
                    stroke={pt.color}
                    strokeWidth={isFocused ? 2 : 1.5}
                  />
                ) : null}
                <circle
                  cx={pt.svgX}
                  cy={pt.svgY}
                  fill={pt.color}
                  opacity={isDimmed ? 0.16 : 0.92}
                  r={pt.isMedoid ? 5.5 : 4.2}
                >
                  <title>{`${pt.id} (${pt.clusterLabel})`}</title>
                </circle>
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
}

function AgeBucketBar({
  ageBuckets,
}: Readonly<{ ageBuckets: ColabAgeBuckets }>) {
  const total =
    ageBuckets.recent_0_7d +
    ageBuckets.mid_8_30d +
    ageBuckets.aged_31d_plus +
    ageBuckets.unknown;
  if (total === 0) return null;

  const segments = [
    {
      color: "bg-emerald-500",
      count: ageBuckets.recent_0_7d,
      label: "0–7d",
    },
    {
      color: "bg-sky-500",
      count: ageBuckets.mid_8_30d,
      label: "8–30d",
    },
    {
      color: "bg-amber-500",
      count: ageBuckets.aged_31d_plus,
      label: "31d+",
    },
  ];

  return (
    <div className="grid gap-1.5">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
        <span className="font-medium text-foreground">
          Corpus freshness distribution
        </span>
        <span className="tabular-nums">
          {segments.map((s) => `${s.label}: ${s.count}`).join(" · ")}
        </span>
      </div>
      <div className="flex h-2 w-full overflow-hidden rounded-full bg-muted">
        {segments.map((segment) =>
          segment.count > 0 ? (
            <div
              className={segment.color}
              key={segment.label}
              style={{ width: `${(segment.count / total) * 100}%` }}
              title={`${segment.label}: ${segment.count}`}
            />
          ) : null,
        )}
      </div>
    </div>
  );
}

export function ColabEvalLeaderboardPanel({
  ageBuckets,
  leaderboard,
  onApplyConfigJson,
}: Readonly<{
  ageBuckets?: ColabAgeBuckets;
  leaderboard: ColabLeaderboardEntry[];
  onApplyConfigJson: (configObj: Record<string, unknown>, label: string) => void;
}>) {
  if (leaderboard.length === 0 && !ageBuckets) return null;

  return (
    <div className="grid min-w-0 gap-2.5 rounded-lg border border-border bg-muted/20 p-3">
      <div className="flex min-w-0 items-center gap-1.5">
        <BarChart3
          aria-hidden="true"
          className="h-3.5 w-3.5 shrink-0 text-muted-foreground"
        />
        <h4 className="m-0 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          Retrieval &amp; Temporal-Decay Leaderboard
        </h4>
      </div>

      {ageBuckets ? <AgeBucketBar ageBuckets={ageBuckets} /> : null}

      {leaderboard.length > 0 ? (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-border text-[11px] text-muted-foreground">
                <th className="py-1.5 pr-2 font-medium">Weights (S/K/G)</th>
                <th className="px-2 py-1.5 font-medium">Hops</th>
                <th className="px-2 py-1.5 font-medium">Decay</th>
                <th className="px-2 py-1.5 text-right font-medium">MRR</th>
                <th className="px-2 py-1.5 text-right font-medium">NDCG@10</th>
                <th className="px-2 py-1.5 text-right font-medium">Recall@5</th>
                <th className="py-1.5 pl-2 text-right font-medium">Action</th>
              </tr>
            </thead>
            <tbody>
              {leaderboard.slice(0, 5).map((row, idx) => {
                const rowKey = `${row.semanticWeight}-${row.keywordWeight}-${row.graphWeight}-${row.hopDepth}-${row.decayModel}-${row.decayHalfLifeDays}`;
                const weights = `${row.semanticWeight.toFixed(2)}/${row.keywordWeight.toFixed(2)}/${row.graphWeight.toFixed(2)}`;
                return (
                  <tr
                    className="border-b border-border/60 last:border-b-0"
                    key={rowKey}
                  >
                    <td className="py-1.5 pr-2 font-mono tabular-nums">
                      {idx === 0 ? (
                        <Badge className="mr-1.5" variant="secondary">
                          #1
                        </Badge>
                      ) : null}
                      {weights}
                    </td>
                    <td className="px-2 py-1.5 tabular-nums">{row.hopDepth}</td>
                    <td className="px-2 py-1.5 font-mono">
                      {row.decayModel} ({row.decayHalfLifeDays}d)
                    </td>
                    <td className="px-2 py-1.5 text-right font-semibold tabular-nums">
                      {row.mrr.toFixed(3)}
                    </td>
                    <td className="px-2 py-1.5 text-right tabular-nums">
                      {row.ndcgAt10.toFixed(3)}
                    </td>
                    <td className="px-2 py-1.5 text-right tabular-nums">
                      {row.recallAt5.toFixed(3)}
                    </td>
                    <td className="py-1.5 pl-2 text-right">
                      <Button
                        onClick={() =>
                          onApplyConfigJson(
                            buildMemoryLabConfigFromLeaderboard(row),
                            `#${idx + 1} (${row.decayModel} ${row.decayHalfLifeDays}d)`,
                          )
                        }
                        size="sm"
                        type="button"
                        variant="outline"
                      >
                        Use
                      </Button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
}
