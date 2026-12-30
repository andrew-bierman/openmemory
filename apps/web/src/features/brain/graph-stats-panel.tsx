import type { GraphStats } from "@openmemory/client";
import { Badge, Skeleton } from "@openmemory/ui";
import {
  type DashboardMetrics,
  getGraphOperationsSummary,
} from "../../dashboard-model";
import {
  type ConnectivityTier,
  summarizeGraphStats,
} from "./graph-stats-model";

const TIER_BADGE_VARIANT: Record<
  ConnectivityTier,
  "default" | "outline" | "secondary"
> = {
  balanced: "default",
  dense: "secondary",
  empty: "outline",
  sparse: "outline",
};

function Stat({
  detail,
  label,
  value,
}: Readonly<{ detail?: string; label: string; value: number }>) {
  return (
    <div className="min-w-0 rounded-lg border border-border bg-card p-3 shadow-xs">
      <span className="block text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
        {label}
      </span>
      <strong className="mt-1 block text-xl font-bold text-foreground tabular-nums">
        {value.toLocaleString("en-US")}
      </strong>
      {detail ? (
        <small className="mt-0.5 block truncate text-[11px] text-muted-foreground tabular-nums">
          {detail}
        </small>
      ) : null}
    </div>
  );
}

export function GraphStatsPanel({
  isLoading = false,
  stats,
}: Readonly<{ isLoading?: boolean; stats: GraphStats | null }>) {
  if (isLoading) {
    return (
      <div
        aria-busy="true"
        className="grid min-w-0 grid-cols-2 gap-2 sm:grid-cols-4"
      >
        <span className="sr-only">Loading graph stats</span>
        {["active", "historical", "edges", "entities"].map((key) => (
          <Skeleton className="h-[74px]" key={key} />
        ))}
      </div>
    );
  }
  if (!stats) {
    return (
      <p className="m-0 text-xs text-muted-foreground">
        Graph stats unavailable.
      </p>
    );
  }

  const insight = summarizeGraphStats(stats);

  return (
    <div className="grid min-w-0 gap-2.5">
      <div className="grid min-w-0 grid-cols-2 gap-2 sm:grid-cols-4">
        <Stat
          detail={`${insight.activeRatioPercent}% of ${stats.totalMemories.toLocaleString("en-US")}`}
          label="Active"
          value={stats.activeMemories}
        />
        <Stat
          detail={`${insight.historicalRatioPercent}% · ${stats.forgottenMemories} forgotten`}
          label="Historical"
          value={stats.historicalMemories}
        />
        <Stat
          detail={`${insight.averageDegree.toFixed(1)} avg deg`}
          label="Edges"
          value={stats.totalEdges}
        />
        <Stat
          detail={`${stats.tagCount.toLocaleString("en-US")} tags`}
          label="Entities"
          value={stats.entityCount}
        />
      </div>
      <div className="grid min-w-0 grid-cols-1 gap-2 lg:grid-cols-[minmax(200px,0.32fr)_minmax(0,1fr)]">
        <div className="grid min-w-0 content-start gap-1.5 rounded-lg border border-border bg-muted/40 p-3">
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
              Graph density
            </span>
            <Badge variant={TIER_BADGE_VARIANT[insight.connectivityTier]}>
              {insight.connectivityLabel}
            </Badge>
          </div>
          <strong className="text-xl font-bold text-foreground tabular-nums">
            {stats.graphDensity.toFixed(3)}
          </strong>
          <div
            aria-hidden="true"
            className="h-1.5 w-full overflow-hidden rounded-full bg-border"
          >
            <i
              className="block h-full rounded-full bg-primary"
              style={{ inlineSize: `${insight.densityPercent}%` }}
            />
          </div>
          <small className="text-xs text-muted-foreground">
            {stats.relationshipCount} relationship classes ·{" "}
            {insight.connectivityHint}
          </small>
        </div>

        <div className="grid min-w-0 content-start gap-2">
          <ul
            aria-label="Top graph relationships"
            className="m-0 grid list-none grid-cols-2 gap-2 p-0 sm:grid-cols-3"
          >
            {insight.topRelationships.map((relationship) => (
              <li
                className="grid min-w-0 gap-1 rounded-lg border border-border bg-muted/40 p-3"
                key={relationship.relationship}
              >
                <div className="flex items-center justify-between gap-1.5">
                  <span className="truncate text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                    {relationship.label}
                  </span>
                  <span className="shrink-0 text-[11px] font-medium text-muted-foreground tabular-nums">
                    {relationship.sharePercent}%
                  </span>
                </div>
                <strong className="text-base font-bold text-foreground tabular-nums">
                  {relationship.count.toLocaleString("en-US")}
                </strong>
                <div
                  aria-hidden="true"
                  className="h-1 w-full overflow-hidden rounded-full bg-border"
                >
                  <i
                    className="block h-full rounded-full bg-primary"
                    style={{ inlineSize: `${relationship.barPercent}%` }}
                  />
                </div>
                <small className="truncate text-[11px] text-muted-foreground tabular-nums">
                  {relationship.category} · avg w{" "}
                  {relationship.averageWeight.toFixed(2)}
                </small>
              </li>
            ))}
          </ul>

          {insight.categoryTotals.length > 1 ? (
            <div
              aria-label="Relationship category share"
              className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground"
            >
              {insight.categoryTotals.map((cat) => (
                <Badge key={cat.category} variant="outline">
                  {cat.category} {cat.sharePercent}%
                </Badge>
              ))}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function OperationsTile({
  detail,
  label,
  value,
}: Readonly<{ detail: string; label: string; value: string | number }>) {
  return (
    <div className="min-w-0 rounded-lg border border-border bg-muted/40 p-3">
      <span className="block text-xs text-muted-foreground">{label}</span>
      <strong className="my-1 block text-base font-bold text-foreground tabular-nums">
        {value}
      </strong>
      <small className="block text-xs text-muted-foreground">{detail}</small>
    </div>
  );
}

export function GraphOperationsPanel({
  metrics,
}: Readonly<{ metrics: DashboardMetrics }>) {
  const summary = getGraphOperationsSummary(metrics);
  return (
    <section
      aria-label="Graph operations dashboard"
      className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-3"
    >
      <OperationsTile
        detail={summary.traversalBudget}
        label="Benchmark status"
        value={summary.status}
      />
      <OperationsTile
        detail={`${summary.relationshipTypes} relationship types`}
        label="Average degree"
        value={summary.averageDegree}
      />
      <OperationsTile
        detail="active graph nodes"
        label="Fixture size"
        value={summary.benchmarkSize}
      />
    </section>
  );
}
