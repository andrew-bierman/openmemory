import type { Memory, ReadinessSnapshot } from "@openmemory/client";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@openmemory/ui";
import { BarChart3, ChevronDown } from "lucide-react";
import { useMemo, useState } from "react";
import {
  type DashboardMetrics,
  getLifecycleDistribution,
  getRecentActivity,
  getTypeDistribution,
} from "../../dashboard-model";
import { useMinuteClock } from "../../lib/clock";
import { DashboardOverview } from "./dashboard-overview";

export function AnalyticsPanel({
  memories,
  metrics,
  readiness,
}: Readonly<{
  memories: Memory[];
  metrics: DashboardMetrics;
  readiness: ReadinessSnapshot | null;
}>) {
  const [open, setOpen] = useState(false);
  const now = useMinuteClock();
  const recentActivity = useMemo(
    () => getRecentActivity(memories, now),
    [memories, now],
  );
  const recentCaptureCount = recentActivity.reduce(
    (sum, point) => sum + point.count,
    0,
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
              className="h-4 w-4 text-muted-foreground"
            />
            <span>Analytics &amp; graph health</span>
            <span className="text-xs font-normal text-muted-foreground tabular-nums">
              {recentCaptureCount} captures (7d)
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
          memories={memories}
          metrics={metrics}
          readiness={readiness}
          recentActivity={recentActivity}
        />
      </CollapsibleContent>
    </Collapsible>
  );
}

function AnalyticsContent({
  memories,
  metrics,
  readiness,
  recentActivity,
}: Readonly<{
  memories: Memory[];
  metrics: DashboardMetrics;
  readiness: ReadinessSnapshot | null;
  recentActivity: ReturnType<typeof getRecentActivity>;
}>) {
  const typeDistribution = useMemo(
    () => getTypeDistribution(memories),
    [memories],
  );
  const lifecycleDistribution = useMemo(
    () => getLifecycleDistribution(memories),
    [memories],
  );
  return (
    <DashboardOverview
      lifecycleDistribution={lifecycleDistribution}
      memories={memories}
      metrics={metrics}
      readiness={readiness}
      recentActivity={recentActivity}
      typeDistribution={typeDistribution}
    />
  );
}
