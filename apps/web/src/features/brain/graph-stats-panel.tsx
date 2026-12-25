import type { GraphStats } from "@openmemory/client";
import { Skeleton } from "@openmemory/ui";
import {
  type DashboardMetrics,
  getGraphOperationsSummary,
} from "../../dashboard-model";

function Stat({ label, value }: Readonly<{ label: string; value: number }>) {
  return (
    <div className="min-w-0 rounded-lg border border-border bg-card p-3 shadow-xs">
      <span className="block text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
        {label}
      </span>
      <strong className="mt-1 block text-xl font-bold text-foreground tabular-nums">
        {value}
      </strong>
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
  return (
    <div className="grid min-w-0 gap-2.5">
      <div className="grid min-w-0 grid-cols-2 gap-2 sm:grid-cols-4">
        <Stat label="Active" value={stats.activeMemories} />
        <Stat label="Historical" value={stats.historicalMemories} />
        <Stat label="Edges" value={stats.totalEdges} />
        <Stat label="Entities" value={stats.entityCount} />
      </div>
      <div className="grid min-w-0 grid-cols-1 gap-2 lg:grid-cols-[minmax(180px,0.28fr)_minmax(0,1fr)]">
        <div className="grid min-w-0 gap-1 rounded-lg border border-border bg-muted/40 p-3">
          <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
            Graph density
          </span>
          <strong className="text-xl font-bold text-foreground tabular-nums">
            {stats.graphDensity.toFixed(3)}
          </strong>
          <small className="text-xs text-muted-foreground">
            {stats.relationshipCount} relationship classes
          </small>
        </div>
        <ul
          aria-label="Top graph relationships"
          className="m-0 grid list-none grid-cols-2 gap-2 p-0 sm:grid-cols-4"
        >
          {stats.relationshipDistribution.slice(0, 4).map((relationship) => (
            <li
              className="grid min-w-0 gap-0.5 rounded-lg border border-border bg-muted/40 p-3"
              key={relationship.relationship}
            >
              <span className="truncate text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                {relationship.label}
              </span>
              <strong className="text-base font-bold text-foreground tabular-nums">
                {relationship.count}
              </strong>
              <small className="truncate text-xs text-muted-foreground">
                {relationship.category}
              </small>
            </li>
          ))}
        </ul>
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
