import type { GraphStats, ReadinessSnapshot } from "@openmemory/client";
import { Card } from "@openmemory/ui";
import { lazy, memo, type ReactNode, Suspense, useMemo } from "react";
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
import {
  isAnalyticsLifecycleActive,
  isAnalyticsTypeActive,
} from "./overview-filter";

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

const InsightCard = memo(function InsightCard({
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
});

const DistributionRow = memo(function DistributionRow({
  isActive,
  onSelect,
  point,
}: Readonly<{
  isActive?: boolean;
  onSelect?: (label: string) => void;
  point: DistributionPoint;
}>) {
  const barStyle = { inlineSize: `${Math.max(8, point.percent)}%` };
  if (onSelect) {
    return (
      <li className="min-w-0">
        <button
          aria-pressed={Boolean(isActive)}
          className={
            isActive
              ? "grid w-full min-w-0 cursor-pointer grid-cols-[minmax(58px,0.9fr)_minmax(48px,1fr)_auto] items-center gap-2 rounded-md bg-primary/10 px-1.5 py-0.5 text-left text-xs ring-1 ring-primary/30 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              : "grid w-full min-w-0 cursor-pointer grid-cols-[minmax(58px,0.9fr)_minmax(48px,1fr)_auto] items-center gap-2 rounded-md px-1.5 py-0.5 text-left text-xs transition-colors hover:bg-muted/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          }
          onClick={() => onSelect(point.label)}
          title={
            isActive
              ? `Reset ${point.label} filter`
              : `Filter memories by ${point.label}`
          }
          type="button"
        >
          <span className="min-w-0 truncate font-medium text-foreground">
            {point.label}
          </span>
          <div
            aria-hidden="true"
            className="h-1.5 overflow-hidden rounded-full bg-muted"
          >
            <i
              className="block h-full rounded-full bg-primary"
              style={barStyle}
            />
          </div>
          <strong className="text-xs font-semibold text-muted-foreground tabular-nums">
            {point.count}
          </strong>
        </button>
      </li>
    );
  }
  return (
    <li className="grid min-w-0 grid-cols-[minmax(58px,0.9fr)_minmax(48px,1fr)_auto] items-center gap-2 text-xs">
      <span className="min-w-0 truncate font-medium text-foreground">
        {point.label}
      </span>
      <div
        aria-hidden="true"
        className="h-1.5 overflow-hidden rounded-full bg-muted"
      >
        <i className="block h-full rounded-full bg-primary" style={barStyle} />
      </div>
      <strong className="text-xs font-semibold text-muted-foreground tabular-nums">
        {point.count}
      </strong>
    </li>
  );
});

/** Ranking rows, or same-height placeholders while they load. */
const DistributionList = memo(function DistributionList({
  activeLabel,
  isRowActive,
  label,
  onSelect,
  placeholderCount,
  points,
  state,
}: Readonly<{
  activeLabel?: string;
  isRowActive?: (activeValue: string | undefined, rowLabel: string) => boolean;
  label: string;
  onSelect?: (value: string) => void;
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
    <ul aria-label={label} className="mt-2 mb-0 grid list-none gap-1 p-0">
      {points.map((point) => (
        <DistributionRow
          isActive={isRowActive ? isRowActive(activeLabel, point.label) : false}
          key={point.label}
          onSelect={onSelect}
          point={point}
        />
      ))}
    </ul>
  );
});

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

const ActivityCard = memo(function ActivityCard({
  activity,
  state,
}: Readonly<{ activity: ActivityPoint[]; state: LoadState }>) {
  const summary = useMemo(() => getActivitySummary(activity), [activity]);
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
});

const TypeMixCard = memo(function TypeMixCard({
  activeTypeFilter,
  distribution,
  onSelectType,
  state,
}: Readonly<{
  activeTypeFilter?: string;
  distribution: DistributionPoint[];
  onSelectType?: (type: string) => void;
  state: LoadState;
}>) {
  const summary = useMemo(
    () => getTypeDistributionSummary(distribution),
    [distribution],
  );
  const topDistribution = useMemo(
    () => distribution.slice(0, 4),
    [distribution],
  );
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
            activeLabel={activeTypeFilter}
            isRowActive={isAnalyticsTypeActive}
            label="Memory type ranking"
            onSelect={onSelectType}
            placeholderCount={4}
            points={topDistribution}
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
});

const LifecycleCard = memo(function LifecycleCard({
  activeLifecycleFilter,
  distribution,
  index,
  indexState,
  onSelectLifecycle,
  state,
}: Readonly<{
  activeLifecycleFilter?: string;
  distribution: DistributionPoint[];
  index: ReturnType<typeof getIndexReadinessSummary>;
  indexState: LoadState;
  onSelectLifecycle?: (status: string) => void;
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
            activeLabel={activeLifecycleFilter}
            isRowActive={isAnalyticsLifecycleActive}
            label="Memory lifecycle ranking"
            onSelect={onSelectLifecycle}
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
});

/** Analytics cards; the bar charts stream in from a lazily loaded chunk. */
export const DashboardOverview = memo(function DashboardOverview({
  activeLifecycleFilter,
  activeTypeFilter,
  graphStats,
  lifecycleDistribution,
  metrics,
  onSelectLifecycle,
  onSelectType,
  readiness,
  readinessState,
  recentActivity,
  recentState,
  statsState,
  typeDistribution,
  typesState,
}: Readonly<{
  activeLifecycleFilter?: string;
  activeTypeFilter?: string;
  graphStats: GraphStats | null;
  lifecycleDistribution: DistributionPoint[];
  metrics: DashboardMetrics;
  onSelectLifecycle?: (status: string) => void;
  onSelectType?: (type: string) => void;
  readiness: ReadinessSnapshot | null;
  readinessState: LoadState;
  recentActivity: ActivityPoint[];
  recentState: LoadState;
  statsState: LoadState;
  typeDistribution: DistributionPoint[];
  typesState: LoadState;
}>) {
  const graphHealth = useMemo(() => getGraphHealthSummary(metrics), [metrics]);
  const indexReadiness = useMemo(
    () => getIndexReadinessSummary(graphStats, readiness),
    [graphStats, readiness],
  );
  const indexState = withFallbackState(readinessState, statsState);
  const relationshipReadiness = useMemo(
    () => getRelationshipReadinessSummary(metrics),
    [metrics],
  );
  const graphHealthRows = useMemo<
    ReadonlyArray<readonly [string, number | string]>
  >(
    () => [
      ["Edge density", graphHealth.edgeDensity],
      ["Signal coverage", `${graphHealth.signalCoverage}%`],
      ["Active nodes", metrics.activeMemories],
    ],
    [
      graphHealth.edgeDensity,
      graphHealth.signalCoverage,
      metrics.activeMemories,
    ],
  );
  const relationshipRows = useMemo<
    ReadonlyArray<readonly [string, number | string]>
  >(
    () => [
      [
        "Relationship diversity",
        `${relationshipReadiness.relationshipDiversity}%`,
      ],
      ["Types indexed", metrics.relationshipCount],
      ["Total edges", metrics.totalEdges],
    ],
    [
      metrics.relationshipCount,
      metrics.totalEdges,
      relationshipReadiness.relationshipDiversity,
    ],
  );
  const indexRows = useMemo<ReadonlyArray<readonly [string, number | string]>>(
    () => [
      ["Current share", `${indexReadiness.currentShare}%`],
      ["Current records", indexReadiness.currentMemories],
      ["Stale records", indexReadiness.staleMemories],
    ],
    [
      indexReadiness.currentMemories,
      indexReadiness.currentShare,
      indexReadiness.staleMemories,
    ],
  );

  return (
    <section
      aria-label="Memory analytics and graph health"
      className="grid min-w-0 grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4"
    >
      <ActivityCard activity={recentActivity} state={recentState} />
      <InsightCard
        label="Graph health"
        rows={graphHealthRows}
        state={statsState}
        status={graphHealth.status}
      />
      <TypeMixCard
        activeTypeFilter={activeTypeFilter}
        distribution={typeDistribution}
        onSelectType={onSelectType}
        state={typesState}
      />
      <InsightCard
        label="Relationship readiness"
        rows={relationshipRows}
        state={statsState}
        status={relationshipReadiness.status}
      />
      <LifecycleCard
        activeLifecycleFilter={activeLifecycleFilter}
        distribution={lifecycleDistribution}
        index={indexReadiness}
        indexState={indexState}
        onSelectLifecycle={onSelectLifecycle}
        state={statsState}
      />
      <InsightCard
        label="Index readiness"
        rows={indexRows}
        state={indexState}
        status={indexReadiness.status}
      />
    </section>
  );
});
