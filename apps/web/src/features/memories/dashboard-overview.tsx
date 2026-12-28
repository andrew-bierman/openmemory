import type { GraphStats, ReadinessSnapshot } from "@openmemory/client";
import { Card } from "@openmemory/ui";
import { lazy, type ReactNode, Suspense } from "react";
import {
  type ActivityPoint,
  type DashboardMetrics,
  type DistributionPoint,
  getActivitySummary,
  getGraphHealthSummary,
  getIndexReadinessSummary,
  getRelationshipReadinessSummary,
  getTypeDistributionSummary,
} from "../../dashboard-model";
import { type LoadState, withFallbackState } from "../workspace/load-state";
import { PendingBlock, PendingValue } from "../workspace/pending-value";

const ActivityChart = lazy(() =>
  import("./overview-charts").then((module) => ({
    default: module.ActivityChart,
  })),
);
const TypeDistributionChart = lazy(() =>
  import("./overview-charts").then((module) => ({
    default: module.TypeDistributionChart,
  })),
);
const LifecycleChart = lazy(() =>
  import("./overview-charts").then((module) => ({
    default: module.LifecycleChart,
  })),
);

const SECTION_LABEL =
  "text-[11px] font-semibold uppercase tracking-wide text-muted-foreground";

function ChartSlot({
  children,
  label,
  state,
}: Readonly<{ children: ReactNode; label?: string; state: LoadState }>) {
  if (state === "loading") {
    return <PendingBlock className="h-[150px]" label="Loading chart" />;
  }
  if (state !== "ready") {
    return (
      <p className="h-[150px] text-xs text-muted-foreground">
        Chart unavailable.
      </p>
    );
  }
  return (
    <div
      aria-label={label}
      className="h-[150px] min-w-0 overflow-hidden"
      role={label ? "img" : undefined}
    >
      <Suspense
        fallback={
          <div className="h-full w-full animate-pulse rounded-md bg-muted" />
        }
      >
        {children}
      </Suspense>
    </div>
  );
}

function CardTitleRow({
  label,
  value,
}: Readonly<{ label: string; value: ReactNode }>) {
  return (
    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
      <span className={SECTION_LABEL}>{label}</span>
      <strong className="text-xs font-semibold text-foreground tabular-nums">
        {value}
      </strong>
    </div>
  );
}

function InsightRow({
  label,
  value,
}: Readonly<{ label: string; value: ReactNode }>) {
  return (
    <li className="flex min-w-0 items-baseline justify-between gap-2 py-2.5 first:pt-1 last:pb-0">
      <span className={SECTION_LABEL}>{label}</span>
      <strong className="text-base font-bold text-foreground tabular-nums">
        {value}
      </strong>
    </li>
  );
}

function InsightCard({
  label,
  rows,
  state,
  status,
}: Readonly<{
  label: string;
  rows: ReadonlyArray<readonly [string, number | string]>;
  state: LoadState;
  status: string;
}>) {
  return (
    <Card className="min-w-0 p-4">
      <CardTitleRow
        label={label}
        value={
          <PendingValue className="w-16" state={state}>
            {status}
          </PendingValue>
        }
      />
      <ul
        aria-label={`${label} signals`}
        className="m-0 grid list-none divide-y divide-border p-0"
      >
        {rows.map(([rowLabel, value]) => (
          <InsightRow
            key={rowLabel}
            label={rowLabel}
            value={<PendingValue state={state}>{value}</PendingValue>}
          />
        ))}
      </ul>
    </Card>
  );
}

function DistributionRow({ point }: Readonly<{ point: DistributionPoint }>) {
  return (
    <li className="grid min-w-0 grid-cols-[minmax(58px,0.9fr)_minmax(48px,1fr)_auto] items-center gap-2 text-xs">
      <span className="min-w-0 truncate font-medium text-foreground">
        {point.label}
      </span>
      <div
        aria-hidden="true"
        className="h-1.5 overflow-hidden rounded-full bg-muted"
      >
        <i
          className="block h-full rounded-full bg-primary"
          style={{ inlineSize: `${Math.max(8, point.percent)}%` }}
        />
      </div>
      <strong className="text-xs font-semibold text-muted-foreground tabular-nums">
        {point.count}
      </strong>
    </li>
  );
}

/** Ranking rows, or same-height placeholders while they load. */
function DistributionList({
  label,
  placeholderCount,
  points,
  state,
}: Readonly<{
  label: string;
  placeholderCount: number;
  points: DistributionPoint[];
  state: LoadState;
}>) {
  if (state === "loading") {
    return (
      <div className="mt-2">
        <PendingBlock
          className="h-3"
          count={placeholderCount}
          label={`Loading ${label.toLowerCase()}`}
        />
      </div>
    );
  }
  if (state !== "ready") {
    return null;
  }
  return (
    <ul aria-label={label} className="mt-2 mb-0 grid list-none gap-1.5 p-0">
      {points.map((point) => (
        <DistributionRow key={point.label} point={point} />
      ))}
    </ul>
  );
}

function ChartCard({
  chart,
  label,
  summary,
  value,
}: Readonly<{
  chart: ReactNode;
  label: string;
  summary: ReactNode;
  value: ReactNode;
}>) {
  return (
    <Card className="min-w-0 p-4 md:col-span-2 xl:col-span-3">
      <CardTitleRow label={label} value={value} />
      <div className="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-[minmax(150px,0.4fr)_minmax(0,1fr)]">
        <div className="flex min-w-0 flex-col justify-center gap-1 border-b border-border pb-3 lg:border-r lg:border-b-0 lg:pr-4 lg:pb-0">
          {summary}
        </div>
        {chart}
      </div>
    </Card>
  );
}

function ActivityCard({
  activity,
  state,
}: Readonly<{ activity: ActivityPoint[]; state: LoadState }>) {
  const summary = getActivitySummary(activity);
  return (
    <ChartCard
      chart={
        <ChartSlot label="Memory capture activity" state={state}>
          <ActivityChart data={activity} />
        </ChartSlot>
      }
      label="Capture cadence"
      summary={
        <>
          <span className={SECTION_LABEL}>Total captures</span>
          <strong className="text-2xl font-bold tracking-tight text-foreground tabular-nums">
            <PendingValue state={state}>{summary.total}</PendingValue>
          </strong>
          <small className="text-xs text-muted-foreground">
            <PendingValue className="w-32" state={state}>
              {summary.activeDays} active days · peak {summary.peakLabel} (
              {summary.peakCount})
            </PendingValue>
          </small>
        </>
      }
      value="Last 7 days"
    />
  );
}

function TypeMixCard({
  distribution,
  state,
}: Readonly<{ distribution: DistributionPoint[]; state: LoadState }>) {
  const summary = getTypeDistributionSummary(distribution);
  return (
    <ChartCard
      chart={
        state === "ready" && distribution.length === 0 ? (
          <p className="h-[150px] text-xs text-muted-foreground">
            No typed memories yet.
          </p>
        ) : (
          <ChartSlot state={state}>
            <TypeDistributionChart data={distribution} />
          </ChartSlot>
        )
      }
      label="Memory mix"
      summary={
        <>
          <span className={SECTION_LABEL}>Leading type</span>
          <strong className="text-xl font-bold tracking-tight text-foreground">
            <PendingValue className="w-20" state={state}>
              {summary.leadingLabel}
            </PendingValue>
          </strong>
          <small className="text-xs text-muted-foreground tabular-nums">
            <PendingValue className="w-24" state={state}>
              {summary.leadingCount} of {summary.total} · {summary.leadingShare}
              %
            </PendingValue>
          </small>
          <DistributionList
            label="Memory type ranking"
            placeholderCount={4}
            points={distribution.slice(0, 4)}
            state={state}
          />
        </>
      }
      value={
        <PendingValue className="w-12" state={state}>
          {`${distribution.length} types`}
        </PendingValue>
      }
    />
  );
}

function LifecycleCard({
  distribution,
  index,
  indexState,
  state,
}: Readonly<{
  distribution: DistributionPoint[];
  index: ReturnType<typeof getIndexReadinessSummary>;
  indexState: LoadState;
  state: LoadState;
}>) {
  return (
    <ChartCard
      chart={
        <ChartSlot label="Memory lifecycle status" state={state}>
          <LifecycleChart data={distribution} />
        </ChartSlot>
      }
      label="Memory lifecycle"
      summary={
        <>
          <span className={SECTION_LABEL}>Current index</span>
          <strong className="text-2xl font-bold tracking-tight text-foreground tabular-nums">
            <PendingValue state={indexState}>
              {index.currentMemories}
            </PendingValue>
          </strong>
          <small className="text-xs text-muted-foreground tabular-nums">
            <PendingValue className="w-24" state={indexState}>
              {index.staleMemories} stale · {index.status}
            </PendingValue>
          </small>
          <DistributionList
            label="Memory lifecycle ranking"
            placeholderCount={3}
            points={distribution}
            state={state}
          />
        </>
      }
      value={
        <PendingValue className="w-16" state={indexState}>
          {`${index.currentShare}% current`}
        </PendingValue>
      }
    />
  );
}

/** Analytics cards; the bar charts stream in from a lazily loaded chunk. */
export function DashboardOverview({
  graphStats,
  lifecycleDistribution,
  metrics,
  readiness,
  readinessState,
  recentActivity,
  recentState,
  statsState,
  typeDistribution,
  typesState,
}: Readonly<{
  graphStats: GraphStats | null;
  lifecycleDistribution: DistributionPoint[];
  metrics: DashboardMetrics;
  readiness: ReadinessSnapshot | null;
  readinessState: LoadState;
  recentActivity: ActivityPoint[];
  recentState: LoadState;
  statsState: LoadState;
  typeDistribution: DistributionPoint[];
  typesState: LoadState;
}>) {
  const graphHealth = getGraphHealthSummary(metrics);
  const indexReadiness = getIndexReadinessSummary(graphStats, readiness);
  const indexState = withFallbackState(readinessState, statsState);
  const relationshipReadiness = getRelationshipReadinessSummary(metrics);

  return (
    <section
      aria-label="Memory analytics and graph health"
      className="grid min-w-0 grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4"
    >
      <ActivityCard activity={recentActivity} state={recentState} />
      <InsightCard
        label="Graph health"
        rows={[
          ["Edge density", graphHealth.edgeDensity],
          ["Signal coverage", `${graphHealth.signalCoverage}%`],
          ["Active nodes", metrics.activeMemories],
        ]}
        state={statsState}
        status={graphHealth.status}
      />
      <TypeMixCard distribution={typeDistribution} state={typesState} />
      <InsightCard
        label="Relationship readiness"
        rows={[
          [
            "Relationship diversity",
            `${relationshipReadiness.relationshipDiversity}%`,
          ],
          ["Types indexed", metrics.relationshipCount],
          ["Total edges", metrics.totalEdges],
        ]}
        state={statsState}
        status={relationshipReadiness.status}
      />
      <LifecycleCard
        distribution={lifecycleDistribution}
        index={indexReadiness}
        indexState={indexState}
        state={statsState}
      />
      <InsightCard
        label="Index readiness"
        rows={[
          ["Current share", `${indexReadiness.currentShare}%`],
          ["Current records", indexReadiness.currentMemories],
          ["Stale records", indexReadiness.staleMemories],
        ]}
        state={indexState}
        status={indexReadiness.status}
      />
    </section>
  );
}
