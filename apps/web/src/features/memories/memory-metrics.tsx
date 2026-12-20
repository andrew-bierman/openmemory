import { Card } from "@openmemory/ui";
import { Activity, Brain, GitBranch, KeyRound } from "lucide-react";
import type { ReactNode } from "react";
import type { DashboardMetrics } from "../../dashboard-model";

function KpiCard({
  detail,
  icon,
  label,
  value,
}: Readonly<{
  detail: string;
  icon: ReactNode;
  label: string;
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
        {value}
      </div>
      <p className="mt-0.5 truncate text-xs text-muted-foreground tabular-nums">
        {detail}
      </p>
    </Card>
  );
}

export function MemoryMetricCards({
  metrics,
}: Readonly<{ metrics: DashboardMetrics }>) {
  return (
    <section
      aria-label="Memory metrics"
      className="grid min-w-0 grid-cols-2 gap-3 lg:grid-cols-4"
    >
      <KpiCard
        detail={`${metrics.totalMemories} total · ${metrics.historicalMemories} historical`}
        icon={<Activity aria-hidden="true" className="h-4 w-4" />}
        label="Active memories"
        value={metrics.activeMemories}
      />
      <KpiCard
        detail={`${metrics.relationshipCount} types`}
        icon={<GitBranch aria-hidden="true" className="h-4 w-4" />}
        label="Edges"
        value={metrics.totalEdges}
      />
      <KpiCard
        detail={`${metrics.tagCount} tags`}
        icon={<Brain aria-hidden="true" className="h-4 w-4" />}
        label="Entities"
        value={metrics.entityCount}
      />
      <KpiCard
        detail="OAuth connections"
        icon={<KeyRound aria-hidden="true" className="h-4 w-4" />}
        label="MCP clients"
        value={metrics.oauthConnections}
      />
    </section>
  );
}
