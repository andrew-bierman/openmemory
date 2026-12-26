import { Card } from "@openmemory/ui";
import { Activity, Brain, GitBranch, KeyRound } from "lucide-react";
import type { ReactNode } from "react";
import type { DashboardMetrics } from "../../dashboard-model";
import type { LoadState } from "../workspace/load-state";
import { AllMemoriesNote } from "../lenses/lens-controls";
import { PendingValue } from "../workspace/pending-value";

function KpiCard({
  detail,
  icon,
  label,
  state,
  value,
}: Readonly<{
  detail: ReactNode;
  icon: ReactNode;
  label: string;
  state: LoadState;
  value: number;
}>) {
  return (
    <Card className="min-w-0 p-3.5 sm:p-4">
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-xs font-medium text-muted-foreground">
          {label}
        </span>
        <span className="shrink-0 text-muted-foreground">{icon}</span>
      </div>
      <div className="mt-1.5 text-2xl font-bold tracking-tight text-foreground tabular-nums">
        <PendingValue className="w-12" state={state}>
          {value}
        </PendingValue>
      </div>
      <p className="mt-0.5 truncate text-xs text-muted-foreground tabular-nums">
        {detail}
      </p>
    </Card>
  );
}

export function MemoryMetricCards({
  metrics,
  oauthState,
  statsState,
}: Readonly<{
  metrics: DashboardMetrics;
  oauthState: LoadState;
  statsState: LoadState;
}>) {
  return (
    <section aria-label="Memory metrics" className="grid min-w-0 gap-1.5">
      <AllMemoriesNote />
      <div className="grid min-w-0 grid-cols-2 gap-3 lg:grid-cols-4">
        <KpiCard
          detail={
            <PendingValue className="w-24" state={statsState}>
              {`${metrics.totalMemories} total · ${metrics.historicalMemories} historical`}
            </PendingValue>
          }
          icon={<Activity aria-hidden="true" className="h-4 w-4" />}
          label="Active memories"
          state={statsState}
          value={metrics.activeMemories}
        />
        <KpiCard
          detail={
            <PendingValue className="w-12" state={statsState}>
              {`${metrics.relationshipCount} types`}
            </PendingValue>
          }
          icon={<GitBranch aria-hidden="true" className="h-4 w-4" />}
          label="Edges"
          state={statsState}
          value={metrics.totalEdges}
        />
        <KpiCard
          detail={
            <PendingValue className="w-12" state={statsState}>
              {`${metrics.tagCount} tags`}
            </PendingValue>
          }
          icon={<Brain aria-hidden="true" className="h-4 w-4" />}
          label="Entities"
          state={statsState}
          value={metrics.entityCount}
        />
        <KpiCard
          detail="OAuth connections"
          icon={<KeyRound aria-hidden="true" className="h-4 w-4" />}
          label="MCP clients"
          state={oauthState}
          value={metrics.oauthConnections}
        />
      </div>
    </section>
  );
}
