import type { OAuthClientRegistration } from "@openmemory/client";
import type { McpEndpoints } from "./mcp-clients";

export type OAuthClientStatusFilter = "all" | "active" | "disabled";

export type EndpointFieldEntry = Readonly<{
  copyLabel: string;
  id: string;
  label: string;
  value: string;
}>;

/** Ordered discovery endpoint fields shown in the MCP Connect hub. */
export function getEndpointFieldEntries(
  endpoints: McpEndpoints,
): readonly EndpointFieldEntry[] {
  return [
    {
      copyLabel: "Copy MCP endpoint",
      id: "mcpUrl",
      label: "Server URL",
      value: endpoints.mcpUrl,
    },
    {
      copyLabel: "Copy issuer address",
      id: "issuer",
      label: "OAuth issuer",
      value: endpoints.issuerUrl,
    },
    {
      copyLabel: "Copy auth discovery URL",
      id: "authorizationMetadata",
      label: "Authorization metadata",
      value: endpoints.authServerMetadataUrl,
    },
    {
      copyLabel: "Copy resource discovery URL",
      id: "resourceMetadata",
      label: "Protected resource metadata",
      value: endpoints.protectedResourceMetadataUrl,
    },
  ];
}

/** Pretty-printed JSON client config for copy-paste MCP clients. */
export function buildMcpClientConfigJson(
  endpoints: McpEndpoints,
  scopes: readonly string[],
): string {
  return JSON.stringify(
    {
      transport: "streamable-http",
      url: endpoints.mcpUrl,
      authorizationServer: endpoints.authServerMetadataUrl,
      protectedResource: endpoints.protectedResourceMetadataUrl,
      scopes,
    },
    null,
    2,
  );
}

/** Counts active vs disabled manual OAuth clients in a single pass. */
export function getOAuthClientCounts(
  clients: readonly OAuthClientRegistration[],
): Readonly<{ active: number; disabled: number; total: number }> {
  let active = 0;
  let disabled = 0;
  for (const client of clients) {
    if (client.disabled) {
      disabled += 1;
    } else {
      active += 1;
    }
  }
  return { active, disabled, total: clients.length };
}

/** Filters manual OAuth clients by active/disabled state. */
export function filterOAuthClients(
  clients: readonly OAuthClientRegistration[],
  filter: OAuthClientStatusFilter,
): OAuthClientRegistration[] {
  if (filter === "all") {
    return [...clients];
  }
  const wantDisabled = filter === "disabled";
  return clients.filter((client) => Boolean(client.disabled) === wantDisabled);
}
