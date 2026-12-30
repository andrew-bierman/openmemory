import type { GraphStats, ReadinessSnapshot } from "@openmemory/client";
import { StatusDot } from "@openmemory/ui";
import {
  AlertTriangle,
  CheckCircle2,
  CircleDashed,
  Database,
  GitBranch,
  Plug,
  ServerCog,
  Sparkles,
} from "lucide-react";
import { memo, type ReactNode } from "react";
import type { getReadinessSummary } from "../../dashboard-model";
import { type LoadState, withFallbackState } from "../workspace/load-state";
import { PendingValue } from "../workspace/pending-value";
import {
  formatRerankCardValue,
  formatSemanticIndexStatus,
} from "./readiness-format";

export type ReadinessSummary = ReturnType<typeof getReadinessSummary>;

function ReadinessCard({
  icon,
  label,
  state,
  status,
  good,
  value,
}: Readonly<{
  good: boolean;
  icon: ReactNode;
  label: string;
  state: LoadState;
  status: string;
  value: ReactNode;
}>) {
  return (
    <div className="grid min-w-0 gap-1.5 rounded-lg border border-border bg-card p-3 shadow-xs">
      <div className="flex items-center justify-between gap-2 text-muted-foreground">
        {icon}
        {state === "ready" ? (
          <StatusDot
            label={good ? "Healthy" : "Needs attention"}
            tone={good ? "ok" : "warn"}
          />
        ) : (
          <StatusDot tone="idle" />
        )}
      </div>
      <span className="truncate text-xs text-muted-foreground">{label}</span>
      <strong className="break-words text-lg font-bold leading-tight text-foreground tabular-nums">
        <PendingValue className="w-16" state={state}>
          {status}
        </PendingValue>
      </strong>
      <small className="truncate text-[11px] text-muted-foreground">
        {value}
      </small>
    </div>
  );
}

const ICON_CLASS = "h-4 w-4 shrink-0";

export const ReadinessGrid = memo(function ReadinessGrid({
  graphStats,
  graphStatsState = graphStats ? "ready" : "loading",
  readiness,
  readinessState = readiness ? "ready" : "loading",
  summary,
}: Readonly<{
  graphStats: GraphStats | null;
  graphStatsState?: LoadState;
  readiness: ReadinessSnapshot | null;
  readinessState?: LoadState;
  summary: ReadinessSummary;
}>) {
  const semanticIndex = readiness?.semanticIndex;
  const totalEdges = readiness?.graph.totalEdges ?? graphStats?.totalEdges ?? 0;
  const edgesState = withFallbackState(readinessState, graphStatsState);
  const detail = (value: string, state = readinessState) => (
    <PendingValue className="w-16" state={state}>
      {value}
    </PendingValue>
  );
  const warningsClear = summary.warningCount === 0;
  return (
    <div className="grid min-w-0 grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
      <ReadinessCard
        good={summary.configuredBindings === summary.totalBindings}
        icon={<ServerCog aria-hidden="true" className={ICON_CLASS} />}
        label="Bindings"
        state={readinessState}
        status={`${summary.configuredBindings}/${summary.totalBindings}`}
        value="Cloudflare services"
      />
      <ReadinessCard
        good={summary.graphStatus === "Typed graph"}
        icon={<GitBranch aria-hidden="true" className={ICON_CLASS} />}
        label="Graph"
        state={readinessState}
        status={summary.graphStatus}
        value={detail(`${totalEdges} edges`, edgesState)}
      />
      <ReadinessCard
        good={summary.mcpStatus === "Discoverable"}
        icon={<Plug aria-hidden="true" className={ICON_CLASS} />}
        label="MCP"
        state={readinessState}
        status={summary.mcpStatus}
        value={detail(`${readiness?.mcp.tools.length ?? 0} tools`)}
      />
      <ReadinessCard
        good={
          semanticIndex?.status === "current" ||
          semanticIndex?.status === undefined
        }
        icon={<Database aria-hidden="true" className={ICON_CLASS} />}
        label="Semantic index"
        state={readinessState}
        status={formatSemanticIndexStatus(semanticIndex?.status)}
        value={detail(
          `${semanticIndex?.expectedVectors ?? 0} current · ${semanticIndex?.staleVectorCandidates ?? 0} stale`,
        )}
      />
      <ReadinessCard
        good={summary.rerankStatus !== "Needs AI"}
        icon={<Sparkles aria-hidden="true" className={ICON_CLASS} />}
        label="Rerank"
        state={readinessState}
        status={summary.rerankStatus}
        value={detail(formatRerankCardValue(readiness?.rerank ?? null))}
      />
      <ReadinessCard
        good={warningsClear}
        icon={
          readinessState !== "ready" ? (
            <CircleDashed aria-hidden="true" className={ICON_CLASS} />
          ) : warningsClear ? (
            <CheckCircle2 aria-hidden="true" className={ICON_CLASS} />
          ) : (
            <AlertTriangle aria-hidden="true" className={ICON_CLASS} />
          )
        }
        label="Warnings"
        state={readinessState}
        status={String(summary.warningCount)}
        value={detail(summary.productionReady ? "Ready" : "Needs review")}
      />
    </div>
  );
});
