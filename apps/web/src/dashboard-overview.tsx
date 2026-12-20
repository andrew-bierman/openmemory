import type { Memory, ReadinessSnapshot } from "@openmemory/client";
import { Card } from "@openmemory/ui";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  type ActivityPoint,
  type DashboardMetrics,
  type DistributionPoint,
  getActivitySummary,
  getGraphHealthSummary,
  getIndexReadinessSummary,
  getRelationshipReadinessSummary,
  getTypeDistributionSummary,
} from "./dashboard-model";
import { useTheme } from "./lib/theme";

export function DashboardOverview({
  lifecycleDistribution,
  memories,
  metrics,
  readiness,
  recentActivity,
  typeDistribution,
}: Readonly<{
  lifecycleDistribution: DistributionPoint[];
  memories: Memory[];
  metrics: DashboardMetrics;
  readiness: ReadinessSnapshot | null;
  recentActivity: ActivityPoint[];
  typeDistribution: DistributionPoint[];
}>) {
  const { resolvedTheme } = useTheme();
  const isDark = resolvedTheme === "dark";
  const gridStroke = isDark ? "#27272a" : "#e4e4e7";
  const tickColor = isDark ? "#a1a1aa" : "#52525b";
  const primaryBar = isDark ? "#fafafa" : "#18181b";
  const secondaryBar = isDark ? "#a1a1aa" : "#52525b";
  const cursorFill = isDark
    ? "rgba(250, 250, 250, 0.06)"
    : "rgba(24, 24, 27, 0.05)";
  const tooltipStyle = {
    backgroundColor: isDark ? "#18181b" : "#ffffff",
    borderColor: isDark ? "#27272a" : "#e4e4e7",
    borderRadius: "8px",
    color: isDark ? "#fafafa" : "#09090b",
    fontSize: "12px",
  };

  const activitySummary = getActivitySummary(recentActivity);
  const graphHealth = getGraphHealthSummary(metrics);
  const indexReadiness = getIndexReadinessSummary(memories, readiness);
  const relationshipReadiness = getRelationshipReadinessSummary(metrics);
  const typeSummary = getTypeDistributionSummary(typeDistribution);

  return (
    <section
      aria-label="Memory analytics and graph health"
      className="grid min-w-0 grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4"
    >
      <Card className="min-w-0 p-4 md:col-span-2 xl:col-span-3">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
            Capture cadence
          </span>
          <strong className="text-xs font-semibold text-foreground">
            Last 7 days
          </strong>
        </div>
        <div className="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-[minmax(150px,0.4fr)_minmax(0,1fr)]">
          <div className="flex min-w-0 flex-col justify-center gap-1 border-b border-border pb-3 lg:border-r lg:border-b-0 lg:pr-4 lg:pb-0">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
              Total captures
            </span>
            <strong className="text-2xl font-bold tracking-tight text-foreground tabular-nums">
              {activitySummary.total}
            </strong>
            <small className="text-xs text-muted-foreground">
              {activitySummary.activeDays} active days · peak{" "}
              {activitySummary.peakLabel} ({activitySummary.peakCount})
            </small>
          </div>
          <div
            aria-label="Memory capture activity"
            className="h-[150px] min-w-0 overflow-hidden"
            role="img"
          >
            <ResponsiveContainer height={150} width="100%">
              <BarChart data={recentActivity} margin={{ left: 0, right: 6 }}>
                <CartesianGrid stroke={gridStroke} vertical={false} />
                <XAxis
                  axisLine={false}
                  dataKey="label"
                  tick={{ fill: tickColor, fontSize: 11 }}
                  tickLine={false}
                  tickMargin={8}
                />
                <YAxis
                  allowDecimals={false}
                  axisLine={false}
                  tick={{ fill: tickColor, fontSize: 11 }}
                  tickLine={false}
                />
                <Tooltip
                  contentStyle={tooltipStyle}
                  cursor={{ fill: cursorFill }}
                  formatter={(value) => [value, "Memories"]}
                />
                <Bar dataKey="count" fill={primaryBar} radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </Card>

      <Card className="min-w-0 p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
            Graph health
          </span>
          <strong className="text-xs font-semibold text-foreground">
            {graphHealth.status}
          </strong>
        </div>
        <ul
          aria-label="Graph health signals"
          className="m-0 grid list-none divide-y divide-border p-0"
        >
          <InsightRow label="Edge density" value={graphHealth.edgeDensity} />
          <InsightRow
            label="Signal coverage"
            value={`${graphHealth.signalCoverage}%`}
          />
          <InsightRow label="Active nodes" value={metrics.activeMemories} />
        </ul>
      </Card>

      <Card className="min-w-0 p-4 md:col-span-2 xl:col-span-3">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
            Memory mix
          </span>
          <strong className="text-xs font-semibold text-foreground tabular-nums">
            {typeDistribution.length} types
          </strong>
        </div>
        <div className="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-[minmax(150px,0.4fr)_minmax(0,1fr)]">
          <div className="flex min-w-0 flex-col justify-center gap-1 border-b border-border pb-3 lg:border-r lg:border-b-0 lg:pr-4 lg:pb-0">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
              Leading type
            </span>
            <strong className="text-xl font-bold tracking-tight text-foreground">
              {typeSummary.leadingLabel}
            </strong>
            <small className="text-xs text-muted-foreground tabular-nums">
              {typeSummary.leadingCount} of {typeSummary.total} ·{" "}
              {typeSummary.leadingShare}%
            </small>
            <ul
              aria-label="Memory type ranking"
              className="mt-2 mb-0 grid list-none gap-1.5 p-0"
            >
              {typeDistribution.slice(0, 4).map((point) => (
                <DistributionRow key={point.label} point={point} />
              ))}
            </ul>
          </div>
          <div className="h-[150px] min-w-0 overflow-hidden">
            {typeDistribution.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                No typed memories yet.
              </p>
            ) : (
              <ResponsiveContainer height={150} width="100%">
                <BarChart
                  data={typeDistribution}
                  layout="vertical"
                  margin={{ bottom: 0, left: 10, right: 12, top: 0 }}
                >
                  <CartesianGrid horizontal={false} stroke={gridStroke} />
                  <XAxis
                    allowDecimals={false}
                    axisLine={false}
                    tick={{ fill: tickColor, fontSize: 11 }}
                    type="number"
                  />
                  <YAxis
                    axisLine={false}
                    dataKey="label"
                    tick={{ fill: tickColor, fontSize: 11 }}
                    tickLine={false}
                    type="category"
                    width={84}
                  />
                  <Tooltip
                    contentStyle={tooltipStyle}
                    cursor={{ fill: cursorFill }}
                    formatter={(value) => [value, "Memories"]}
                  />
                  <Bar dataKey="count" radius={[0, 4, 4, 0]}>
                    {typeDistribution.map((point, index) => (
                      <Cell
                        fill={index % 2 === 0 ? primaryBar : secondaryBar}
                        key={point.label}
                      />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            )}
          </div>
        </div>
      </Card>

      <Card className="min-w-0 p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
            Relationship readiness
          </span>
          <strong className="text-xs font-semibold text-foreground">
            {relationshipReadiness.status}
          </strong>
        </div>
        <ul
          aria-label="Relationship readiness signals"
          className="m-0 grid list-none divide-y divide-border p-0"
        >
          <InsightRow
            label="Relationship diversity"
            value={`${relationshipReadiness.relationshipDiversity}%`}
          />
          <InsightRow label="Types indexed" value={metrics.relationshipCount} />
          <InsightRow label="Total edges" value={metrics.totalEdges} />
        </ul>
      </Card>

      <Card className="min-w-0 p-4 md:col-span-2 xl:col-span-3">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
            Memory lifecycle
          </span>
          <strong className="text-xs font-semibold text-foreground tabular-nums">
            {indexReadiness.currentShare}% current
          </strong>
        </div>
        <div className="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-[minmax(150px,0.4fr)_minmax(0,1fr)]">
          <div className="flex min-w-0 flex-col justify-center gap-1 border-b border-border pb-3 lg:border-r lg:border-b-0 lg:pr-4 lg:pb-0">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
              Current index
            </span>
            <strong className="text-2xl font-bold tracking-tight text-foreground tabular-nums">
              {indexReadiness.currentMemories}
            </strong>
            <small className="text-xs text-muted-foreground tabular-nums">
              {indexReadiness.staleMemories} stale · {indexReadiness.status}
            </small>
            <ul
              aria-label="Memory lifecycle ranking"
              className="mt-2 mb-0 grid list-none gap-1.5 p-0"
            >
              {lifecycleDistribution.map((point) => (
                <DistributionRow key={point.label} point={point} />
              ))}
            </ul>
          </div>
          <div
            aria-label="Memory lifecycle status"
            className="h-[150px] min-w-0 overflow-hidden"
            role="img"
          >
            <ResponsiveContainer height={150} width="100%">
              <BarChart
                data={lifecycleDistribution}
                margin={{ bottom: 0, left: 0, right: 12, top: 4 }}
              >
                <CartesianGrid stroke={gridStroke} vertical={false} />
                <XAxis
                  axisLine={false}
                  dataKey="label"
                  tick={{ fill: tickColor, fontSize: 11 }}
                  tickLine={false}
                  tickMargin={8}
                />
                <YAxis
                  allowDecimals={false}
                  axisLine={false}
                  tick={{ fill: tickColor, fontSize: 11 }}
                  tickLine={false}
                />
                <Tooltip
                  contentStyle={tooltipStyle}
                  cursor={{ fill: cursorFill }}
                  formatter={(value) => [value, "Memories"]}
                />
                <Bar dataKey="count" radius={[4, 4, 0, 0]}>
                  {lifecycleDistribution.map((point) => (
                    <Cell
                      fill={
                        point.label === "forgotten"
                          ? "#71717a"
                          : point.label === "historical"
                            ? "#d97706"
                            : primaryBar
                      }
                      key={point.label}
                    />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </Card>

      <Card className="min-w-0 p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
            Index readiness
          </span>
          <strong className="text-xs font-semibold text-foreground">
            {indexReadiness.status}
          </strong>
        </div>
        <ul
          aria-label="Index readiness signals"
          className="m-0 grid list-none divide-y divide-border p-0"
        >
          <InsightRow
            label="Current share"
            value={`${indexReadiness.currentShare}%`}
          />
          <InsightRow
            label="Current records"
            value={indexReadiness.currentMemories}
          />
          <InsightRow
            label="Stale records"
            value={indexReadiness.staleMemories}
          />
        </ul>
      </Card>
    </section>
  );
}

function InsightRow({
  label,
  value,
}: Readonly<{ label: string; value: number | string }>) {
  return (
    <li className="flex min-w-0 items-baseline justify-between gap-2 py-2.5 first:pt-1 last:pb-0">
      <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
        {label}
      </span>
      <strong className="text-base font-bold text-foreground tabular-nums">
        {value}
      </strong>
    </li>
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
          style={{
            inlineSize: `${Math.max(8, point.percent)}%`,
          }}
        />
      </div>
      <strong className="text-xs font-semibold text-muted-foreground tabular-nums">
        {point.count}
      </strong>
    </li>
  );
}
