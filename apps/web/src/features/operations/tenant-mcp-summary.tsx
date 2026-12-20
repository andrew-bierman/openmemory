import type { ReadinessSnapshot } from "@openmemory/client";
import { Badge } from "@openmemory/ui";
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
}: Readonly<{
  baseUrl: string;
  mcpStatus: string;
  readiness: ReadinessSnapshot | null;
}>) {
  const providers = readiness?.auth.socialProviders;
  return (
    <div className="grid min-w-0 grid-cols-1 gap-3 lg:grid-cols-2">
      <section className={PANEL_SECTION_CLASS}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className={SECTION_LABEL_CLASS}>Tenant and auth</span>
          <Badge variant="outline">
            {readiness?.tenant.source ?? "loading"}
          </Badge>
        </div>
        <dl className="m-0 grid gap-2.5">
          <DefinitionRow
            label="Tenant"
            value={readiness?.tenant.id ?? "Loading"}
          />
          <DefinitionRow
            label="Mode"
            value={readiness?.auth.mode ?? "Unknown"}
          />
          <DefinitionRow
            label="Better Auth URL"
            value={readiness?.auth.betterAuthUrl ?? (baseUrl || "Same-origin")}
          />
          <DefinitionRow
            label="Providers"
            value={`GitHub ${formatProviderStatus(providers?.github)} · Google ${formatProviderStatus(providers?.google)}`}
          />
        </dl>
      </section>

      <section className={PANEL_SECTION_CLASS}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className={SECTION_LABEL_CLASS}>MCP discovery</span>
          <Badge>{mcpStatus}</Badge>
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
            value={readiness?.mcp.authorizationServer ?? "Loading"}
          />
          <DefinitionRow
            label="Protected resource"
            value={readiness?.mcp.protectedResource ?? "Loading"}
          />
          <DefinitionRow
            label="Tools"
            value={readiness?.mcp.tools.join(", ") ?? "Loading"}
          />
        </dl>
      </section>
    </div>
  );
}
