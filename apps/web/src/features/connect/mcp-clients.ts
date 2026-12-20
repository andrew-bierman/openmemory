export const MCP_CLIENT_IDS = [
  "cursor",
  "claude",
  "vscode",
  "inspector",
] as const;
export type McpClientId = (typeof MCP_CLIENT_IDS)[number];

export type McpEndpoints = {
  authServerMetadataUrl: string;
  issuerUrl: string;
  mcpUrl: string;
  protectedResourceMetadataUrl: string;
};

type McpClientPreset = {
  description: string;
  label: string;
  snippet: (endpoints: McpEndpoints) => string;
};

export function isMcpClientId(value: string): value is McpClientId {
  return (MCP_CLIENT_IDS as readonly string[]).includes(value);
}

export function getMcpEndpoints(baseUrl: string): McpEndpoints {
  return {
    authServerMetadataUrl: baseUrl
      ? `${baseUrl}/.well-known/oauth-authorization-server/api/auth`
      : "/.well-known/oauth-authorization-server/api/auth",
    issuerUrl: baseUrl ? `${baseUrl}/api/auth` : "/api/auth",
    mcpUrl: baseUrl ? `${baseUrl}/mcp` : "/mcp",
    protectedResourceMetadataUrl: baseUrl
      ? `${baseUrl}/.well-known/oauth-protected-resource/mcp`
      : "/.well-known/oauth-protected-resource/mcp",
  };
}

export const MCP_CLIENT_PRESETS: Record<McpClientId, McpClientPreset> = {
  cursor: {
    description: "Add to .cursor/mcp.json; Cursor runs the OAuth flow.",
    label: "Cursor",
    snippet: ({ mcpUrl }) =>
      JSON.stringify({ mcpServers: { openmemory: { url: mcpUrl } } }, null, 2),
  },
  claude: {
    description: "Register the remote server with Claude Code.",
    label: "Claude",
    snippet: ({ mcpUrl }) =>
      `claude mcp add --transport http openmemory ${mcpUrl}`,
  },
  vscode: {
    description: "Add to .vscode/mcp.json for VS Code agent mode.",
    label: "VS Code",
    snippet: ({ mcpUrl }) =>
      JSON.stringify(
        { servers: { openmemory: { type: "http", url: mcpUrl } } },
        null,
        2,
      ),
  },
  inspector: {
    description: "Open the MCP Inspector and connect via Streamable HTTP.",
    label: "Inspector",
    snippet: ({ mcpUrl }) =>
      `npx @modelcontextprotocol/inspector\n# Transport: Streamable HTTP · URL: ${mcpUrl}`,
  },
};
