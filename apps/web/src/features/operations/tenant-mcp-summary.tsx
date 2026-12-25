import type { ReadinessSnapshot } from "@openmemory/client";
import { Badge } from "@openmemory/ui";
import type { LoadState } from "../workspace/load-state";
import { PendingValue } from "../workspace/pending-value";
import { DefinitionRow } from "./definition-row";
import {
  formatProviderStatus,
  PANEL_SECTION_CLASS,
  SECTION_LABEL_CLASS,
} from "./readiness-format";

export function TenantMcpSummary({
  baseUrl,
  mcpStatus,
  readiness,
  readinessState = readiness ? "ready" : "loading",
}: Readonly<{
  baseUrl: string;
  mcpStatus: string;
  readiness: ReadinessSnapshot | null;
  readinessState?: LoadState;
}>) {
  const pending = (value: string | undefined) => (
    <PendingValue className="w-28" state={readinessState}>
      {value}
    </PendingValue>
  );
  const providers = readiness?.auth.socialProviders;
  return (
    <div className="grid min-w-0 grid-cols-1 gap-3 lg:grid-cols-2">
      <section className={PANEL_SECTION_CLASS}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className={SECTION_LABEL_CLASS}>Tenant and auth</span>
          <Badge variant="outline">{pending(readiness?.tenant.source)}</Badge>
        </div>
        <dl className="m-0 grid gap-2.5">
          <DefinitionRow label="Tenant" value={pending(readiness?.tenant.id)} />
          <DefinitionRow label="Mode" value={pending(readiness?.auth.mode)} />
          <DefinitionRow
            label="Better Auth URL"
            value={readiness?.auth.betterAuthUrl ?? (baseUrl || "Same-origin")}
          />
          <DefinitionRow
            label="Providers"
            value={pending(
              `GitHub ${formatProviderStatus(providers?.github)} · Google ${formatProviderStatus(providers?.google)}`,
            )}
          />
        </dl>
      </section>

      <section className={PANEL_SECTION_CLASS}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className={SECTION_LABEL_CLASS}>MCP discovery</span>
          <Badge>{pending(mcpStatus)}</Badge>
        </div>
        <dl className="m-0 grid gap-2.5">
          <DefinitionRow
            label="Endpoint"
            value={
              readiness?.mcp.endpoint ?? (baseUrl ? `${baseUrl}/mcp` : "/mcp")
            }
          />
          <DefinitionRow
            label="Authorization"
            value={pending(readiness?.mcp.authorizationServer)}
          />
          <DefinitionRow
            label="Protected resource"
            value={pending(readiness?.mcp.protectedResource)}
          />
          <DefinitionRow
            label="Tools"
            value={pending(readiness?.mcp.tools.join(", "))}
          />
        </dl>
      </section>
    </div>
  );
}
