import type { GraphStats, ReadinessSnapshot } from "@openmemory/client";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@openmemory/ui";
import { BarChart3, ChevronDown } from "lucide-react";
import { memo, useMemo, useState } from "react";
import {
  type DashboardMetrics,
  getLifecycleDistributionFromStats,
  getRecentActivity,
  getTypeDistributionFromCounts,
} from "../../dashboard-model";
import { useMinuteClock } from "../../lib/clock";
import type { LoadState } from "../workspace/load-state";
import { AllMemoriesNote } from "../lenses/lens-controls";
import { PendingValue } from "../workspace/pending-value";
import { EMPTY_MEMORIES } from "../workspace/query-keys";
import {
  useMemoryTypeCountsQuery,
  useRecentMemoriesQuery,
} from "../workspace/queries";
import { useTenantLoadState } from "../workspace/use-load-state";
import { DashboardOverview } from "./dashboard-overview";

/**
 * Charts read server counts (graph stats, per-type `totalEstimate`) and only
 * the last seven days of captures, never the whole graph.
 */
export const AnalyticsPanel = memo(function AnalyticsPanel({
  activeLifecycleFilter,
  activeTypeFilter,
  graphStats,
  metrics,
  onSelectLifecycle,
  onSelectType,
  readiness,
  readinessState,
  statsState,
}: Readonly<{
  activeLifecycleFilter?: string;
  activeTypeFilter?: string;
  graphStats: GraphStats | null;
  metrics: DashboardMetrics;
  onSelectLifecycle?: (status: string) => void;
  onSelectType?: (type: string) => void;
  readiness: ReadinessSnapshot | null;
  readinessState: LoadState;
  statsState: LoadState;
}>) {
  const [open, setOpen] = useState(false);
  const now = useMinuteClock();
  const sinceDay = useMemo(
    () => getRecentActivity(EMPTY_MEMORIES, now)[0]?.key ?? "",
    [now],
  );
  const loadState = useTenantLoadState();
  const recentQuery = useRecentMemoriesQuery(sinceDay);
  const recentState = loadState(recentQuery);
  const recentMemories = recentQuery.data ?? EMPTY_MEMORIES;
  const recentActivity = useMemo(
    () => getRecentActivity(recentMemories, now),
    [recentMemories, now],
  );
  const recentCaptureCount = useMemo(
    () => recentActivity.reduce((sum, point) => sum + point.count, 0),
    [recentActivity],
  );
  return (
    <Collapsible
      className="min-w-0 overflow-hidden rounded-xl border border-border bg-card shadow-xs"
      onOpenChange={setOpen}
      open={open}
    >
      <CollapsibleTrigger asChild>
        <button
          className="flex min-h-11 w-full items-center justify-between gap-3 px-4 py-2 text-left text-sm font-medium text-foreground transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          type="button"
        >
          <span className="flex min-w-0 flex-wrap items-center gap-2">
            <BarChart3
              aria-hidden="true"
              className="h-4 w-4 shrink-0 text-muted-foreground"
            />
            <span>Analytics &amp; graph health</span>
            <AllMemoriesNote />
            <span className="text-xs font-normal text-muted-foreground tabular-nums">
              <PendingValue className="w-4" state={recentState}>
                {recentCaptureCount}
              </PendingValue>{" "}
              captures (7d)
            </span>
          </span>
          <ChevronDown
            aria-hidden="true"
            className={
              open
                ? "h-4 w-4 shrink-0 rotate-180 text-muted-foreground transition-transform"
                : "h-4 w-4 shrink-0 text-muted-foreground transition-transform"
            }
          />
        </button>
      </CollapsibleTrigger>
      <CollapsibleContent className="min-w-0 border-t border-border bg-muted/30 p-3.5">
        <AnalyticsContent
          activeLifecycleFilter={activeLifecycleFilter}
          activeTypeFilter={activeTypeFilter}
          graphStats={graphStats}
          metrics={metrics}
          onSelectLifecycle={onSelectLifecycle}
          onSelectType={onSelectType}
          readiness={readiness}
          readinessState={readinessState}
          recentActivity={recentActivity}
          recentState={recentState}
          statsState={statsState}
        />
      </CollapsibleContent>
    </Collapsible>
  );
});

/** Mounted only while the panel is open, so type counts load on demand. */
function AnalyticsContent({
  activeLifecycleFilter,
  activeTypeFilter,
  graphStats,
  metrics,
  onSelectLifecycle,
  onSelectType,
  readiness,
  readinessState,
  recentActivity,
  recentState,
  statsState,
}: Readonly<{
  activeLifecycleFilter?: string;
  activeTypeFilter?: string;
  graphStats: GraphStats | null;
  metrics: DashboardMetrics;
  onSelectLifecycle?: (status: string) => void;
  onSelectType?: (type: string) => void;
  readiness: ReadinessSnapshot | null;
  readinessState: LoadState;
  recentActivity: ReturnType<typeof getRecentActivity>;
  recentState: LoadState;
  statsState: LoadState;
}>) {
  const typeCountsQuery = useMemoryTypeCountsQuery("historical");
  const typesState = useTenantLoadState()(typeCountsQuery);
  const typeCounts = typeCountsQuery.data;
  const typeDistribution = useMemo(
    () => getTypeDistributionFromCounts(typeCounts ?? []),
    [typeCounts],
  );
  const lifecycleDistribution = useMemo(
    () => getLifecycleDistributionFromStats(graphStats),
    [graphStats],
  );
  return (
    <DashboardOverview
      activeLifecycleFilter={activeLifecycleFilter}
      activeTypeFilter={activeTypeFilter}
      graphStats={graphStats}
      lifecycleDistribution={lifecycleDistribution}
      metrics={metrics}
      onSelectLifecycle={onSelectLifecycle}
      onSelectType={onSelectType}
      readiness={readiness}
      readinessState={readinessState}
      recentActivity={recentActivity}
      recentState={recentState}
      statsState={statsState}
      typeDistribution={typeDistribution}
      typesState={typesState}
    />
  );
}
