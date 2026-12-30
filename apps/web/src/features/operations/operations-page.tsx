import { Button, Card, InfoTooltip } from "@openmemory/ui";
import { RefreshCw } from "lucide-react";
import { useCallback, useMemo } from "react";
import { getReadinessSummary } from "../../dashboard-model";
import { cleanBaseUrl } from "../../lib/urls";
import { CopyTextButton } from "../workspace/copy-text-button";
import {
  useGraphStatsQuery,
  useReadinessQuery,
  useWorkspaceInvalidation,
} from "../workspace/queries";
import { useTenantLoadState } from "../workspace/use-load-state";
import { useWorkspace } from "../workspace/workspace-context";
import { BindingsSection, WarningsSection } from "./bindings-warnings";
import { DiagnosticsCollapsible } from "./diagnostics-collapsible";
import { formatReadinessDiagnosticsJson } from "./operations-model";
import { ReadinessGrid } from "./readiness-grid";
import { TenantMcpSummary } from "./tenant-mcp-summary";

const EMPTY_WARNINGS: readonly string[] = [];

export function OperationsPage() {
  const { apiUrl } = useWorkspace();
  const readinessQuery = useReadinessQuery();
  const graphStatsQuery = useGraphStatsQuery();
  const { invalidateIndexHealth } = useWorkspaceInvalidation();
  const readiness = readinessQuery.data ?? null;
  const summary = useMemo(() => getReadinessSummary(readiness), [readiness]);
  const diagnosticsJson = useMemo(
    () => formatReadinessDiagnosticsJson(readiness),
    [readiness],
  );
  const baseUrl = useMemo(() => cleanBaseUrl(apiUrl), [apiUrl]);
  const loadState = useTenantLoadState();
  const readinessState = loadState(readinessQuery);
  const refreshReadiness = useCallback(() => {
    void invalidateIndexHealth();
  }, [invalidateIndexHealth]);

  return (
    <Card className="panel min-w-0 overflow-hidden p-4 sm:p-5">
      <section aria-label="Operations readiness" className="grid min-w-0 gap-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h2 className="m-0 text-base font-semibold tracking-tight text-foreground">
              Operations
            </h2>
            <InfoTooltip
              content="Live Worker readiness across bindings, graph, MCP discovery, and semantic index."
              label="Worker readiness details"
            />
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {readinessState === "ready" ? (
              <>
                <CopyTextButton
                  label="Copy readiness diagnostics JSON"
                  text={diagnosticsJson}
                />
                <Button
                  aria-label="Refresh operations readiness"
                  className="h-7 gap-1 px-2 text-xs"
                  disabled={readinessQuery.isFetching}
                  onClick={refreshReadiness}
                  size="sm"
                  type="button"
                  variant="outline"
                >
                  <RefreshCw
                    aria-hidden="true"
                    className={
                      readinessQuery.isFetching
                        ? "size-3 shrink-0 animate-spin"
                        : "size-3 shrink-0"
                    }
                  />
                  Refresh
                </Button>
              </>
            ) : null}
            {/* Focus refetches keep this live; Retry is only for a failed load. */}
            {readinessQuery.isError ? (
              <Button
                disabled={readinessQuery.isFetching}
                onClick={refreshReadiness}
                size="sm"
                type="button"
                variant="outline"
              >
                Retry
              </Button>
            ) : null}
          </div>
        </div>
        <ReadinessGrid
          graphStats={graphStatsQuery.data ?? null}
          graphStatsState={loadState(graphStatsQuery)}
          readiness={readiness}
          readinessState={readinessState}
          summary={summary}
        />
        <TenantMcpSummary
          baseUrl={baseUrl}
          mcpStatus={summary.mcpStatus}
          readiness={readiness}
          readinessState={readinessState}
        />
        <DiagnosticsCollapsible
          readiness={readiness}
          readinessState={readinessState}
          rerankStatus={summary.rerankStatus}
        />
        <BindingsSection
          configuredBindings={summary.configuredBindings}
          readiness={readiness}
          readinessState={readinessState}
        />
        <WarningsSection
          readinessState={readinessState}
          warnings={readiness?.warnings ?? EMPTY_WARNINGS}
        />
      </section>
    </Card>
  );
}
