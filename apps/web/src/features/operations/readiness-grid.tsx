import type { GraphStats, ReadinessSnapshot } from "@openmemory/client";
import { StatusDot } from "@openmemory/ui";
import {
  AlertTriangle,
  CheckCircle2,
  Database,
  GitBranch,
  Plug,
  ServerCog,
  Sparkles,
} from "lucide-react";
import type { ReactNode } from "react";
import type { getReadinessSummary } from "../../dashboard-model";
import {
  formatRerankCardValue,
  formatSemanticIndexStatus,
} from "./readiness-format";

export type ReadinessSummary = ReturnType<typeof getReadinessSummary>;

function ReadinessCard({
  icon,
  label,
  status,
  good,
  value,
}: Readonly<{
  good: boolean;
  icon: ReactNode;
  label: string;
  status: string;
  value: string;
}>) {
  return (
    <div className="grid min-w-0 gap-1.5 rounded-lg border border-border bg-card p-3 shadow-xs">
      <div className="flex items-center justify-between gap-2 text-muted-foreground">
        {icon}
        <StatusDot
          label={good ? "Healthy" : "Needs attention"}
          tone={good ? "ok" : "warn"}
        />
      </div>
      <span className="truncate text-xs text-muted-foreground">{label}</span>
      <strong className="break-words text-lg font-bold leading-tight text-foreground tabular-nums">
        {status}
      </strong>
      <small className="truncate text-[11px] text-muted-foreground">
        {value}
      </small>
    </div>
  );
}

const ICON_CLASS = "h-4 w-4";

export function ReadinessGrid({
  graphStats,
  readiness,
  summary,
}: Readonly<{
  graphStats: GraphStats | null;
  readiness: ReadinessSnapshot | null;
  summary: ReadinessSummary;
}>) {
  const semanticIndex = readiness?.semanticIndex;
  const totalEdges = readiness?.graph.totalEdges ?? graphStats?.totalEdges ?? 0;
  const warningsClear = summary.warningCount === 0;
  return (
    <div className="grid min-w-0 grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
      <ReadinessCard
        good={summary.configuredBindings === summary.totalBindings}
        icon={<ServerCog aria-hidden="true" className={ICON_CLASS} />}
        label="Bindings"
        status={`${summary.configuredBindings}/${summary.totalBindings}`}
        value="Cloudflare services"
      />
      <ReadinessCard
        good={summary.graphStatus === "Typed graph"}
        icon={<GitBranch aria-hidden="true" className={ICON_CLASS} />}
        label="Graph"
        status={summary.graphStatus}
        value={`${totalEdges} edges`}
      />
      <ReadinessCard
        good={summary.mcpStatus === "Discoverable"}
        icon={<Plug aria-hidden="true" className={ICON_CLASS} />}
        label="MCP"
        status={summary.mcpStatus}
        value={`${readiness?.mcp.tools.length ?? 0} tools`}
      />
      <ReadinessCard
        good={
          semanticIndex?.status === "current" ||
          semanticIndex?.status === undefined
        }
        icon={<Database aria-hidden="true" className={ICON_CLASS} />}
        label="Semantic index"
        status={formatSemanticIndexStatus(semanticIndex?.status)}
        value={`${semanticIndex?.expectedVectors ?? 0} current · ${semanticIndex?.staleVectorCandidates ?? 0} stale`}
      />
      <ReadinessCard
        good={summary.rerankStatus !== "Needs AI"}
        icon={<Sparkles aria-hidden="true" className={ICON_CLASS} />}
        label="Rerank"
        status={summary.rerankStatus}
        value={formatRerankCardValue(readiness?.rerank ?? null)}
      />
      <ReadinessCard
        good={warningsClear}
        icon={
          warningsClear ? (
            <CheckCircle2 aria-hidden="true" className={ICON_CLASS} />
          ) : (
            <AlertTriangle aria-hidden="true" className={ICON_CLASS} />
          )
        }
        label="Warnings"
        status={String(summary.warningCount)}
        value={summary.productionReady ? "Ready" : "Needs review"}
      />
    </div>
  );
}
