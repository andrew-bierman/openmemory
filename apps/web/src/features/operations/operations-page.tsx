import { Button, Card, InfoTooltip } from "@openmemory/ui";
import { getReadinessSummary } from "../../dashboard-model";
import { cleanBaseUrl } from "../../lib/urls";
import {
  useGraphStatsQuery,
  useReadinessQuery,
  useWorkspaceInvalidation,
} from "../workspace/queries";
import { useTenantLoadState } from "../workspace/use-load-state";
import { useWorkspace } from "../workspace/workspace-context";
import { BindingsSection, WarningsSection } from "./bindings-warnings";
import { DiagnosticsCollapsible } from "./diagnostics-collapsible";
import { ReadinessGrid } from "./readiness-grid";
import { TenantMcpSummary } from "./tenant-mcp-summary";

const EMPTY_WARNINGS: readonly string[] = [];

export function OperationsPage() {
  const { apiUrl } = useWorkspace();
  const readinessQuery = useReadinessQuery();
  const graphStatsQuery = useGraphStatsQuery();
  const { invalidateIndexHealth } = useWorkspaceInvalidation();
  const readiness = readinessQuery.data ?? null;
  const summary = getReadinessSummary(readiness);
  const loadState = useTenantLoadState();
  const readinessState = loadState(readinessQuery);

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
          {/* Focus refetches keep this live; Retry is only for a failed load. */}
          {readinessQuery.isError ? (
            <Button
              disabled={readinessQuery.isFetching}
              onClick={() => void invalidateIndexHealth()}
              size="sm"
              type="button"
              variant="outline"
            >
              Retry
            </Button>
          ) : null}
        </div>
        <ReadinessGrid
          graphStats={graphStatsQuery.data ?? null}
          graphStatsState={loadState(graphStatsQuery)}
          readiness={readiness}
          readinessState={readinessState}
          summary={summary}
        />
        <TenantMcpSummary
          baseUrl={cleanBaseUrl(apiUrl)}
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
