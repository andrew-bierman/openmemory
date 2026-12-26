export const MCP_CLIENT_IDS = [
  "add-mcp",
  "claude-code",
  "codex",
  "cursor",
  "vscode",
  "claude-desktop",
  "chatgpt",
  "antigravity",
  "windsurf",
  "gemini-cli",
] as const;
export type McpClientId = (typeof MCP_CLIENT_IDS)[number];
export const DEFAULT_MCP_CLIENT_ID: McpClientId = "add-mcp";

export type McpEndpoints = {
  authServerMetadataUrl: string;
  issuerUrl: string;
  mcpUrl: string;
  protectedResourceMetadataUrl: string;
};

export type McpSnippet = {
  code: string;
  filename?: string;
  language: "bash" | "json" | "toml" | "text";
};

export type McpDeeplink = { href: string; label: string };

export type McpClientPreset = {
  deeplink?: (endpoints: McpEndpoints) => McpDeeplink;
  label: string;
  /** Short note shown under the snippets (e.g. OAuth behavior). */
  note?: string;
  snippets: (endpoints: McpEndpoints) => McpSnippet[];
  /** Ordered UI steps for clients configured through a settings screen. */
  steps?: readonly string[];
  summary: string;
};

const SERVER_NAME = "openmemory";
const DCR_NOTE =
  "Sign-in uses OAuth 2.1 with Dynamic Client Registration — no client ID needed.";

export function isMcpClientId(value: string): value is McpClientId {
  return (MCP_CLIENT_IDS as readonly string[]).includes(value);
}

/**
 * MCP discovery URLs. With `sandboxId` or `lensId`, the server URL keeps the
 * connection to that sandbox or lens (`/mcp?sandbox=<id>&lens=<id>`); OAuth
 * endpoints stay the same.
 */
export function getMcpEndpoints(
  baseUrl: string,
  sandboxId?: string | null,
  lensId?: string | null,
): McpEndpoints {
  const mcpPath = baseUrl ? `${baseUrl}/mcp` : "/mcp";
  const params = new URLSearchParams();
  if (sandboxId) {
    params.set("sandbox", sandboxId);
  }
  if (lensId) {
    params.set("lens", lensId);
  }
  const query = params.toString();
  return {
    authServerMetadataUrl: baseUrl
      ? `${baseUrl}/.well-known/oauth-authorization-server/api/auth`
      : "/.well-known/oauth-authorization-server/api/auth",
    issuerUrl: baseUrl ? `${baseUrl}/api/auth` : "/api/auth",
    mcpUrl: query ? `${mcpPath}?${query}` : mcpPath,
    protectedResourceMetadataUrl: baseUrl
      ? `${baseUrl}/.well-known/oauth-protected-resource/mcp`
      : "/.well-known/oauth-protected-resource/mcp",
  };
}

/**
 * One argument in bash, zsh, PowerShell and cmd alike, where a bare `?` or `&`
 * would mean something. Double quotes, as cmd knows no others.
 */
function shellArg(url: string): string {
  const inert = url.replace(
    /["$`\\!]/g,
    (character) => `%${character.charCodeAt(0).toString(16)}`,
  );
  return `"${inert}"`;
}

function json(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

function mcpServersJson(entry: Record<string, string>): string {
  return json({ mcpServers: { [SERVER_NAME]: entry } });
}

/** UTF-8 safe base64 so non-ASCII hosts never throw inside `btoa`. */
function toBase64(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

/** Cursor's one-click MCP install deeplink (config is base64 JSON). */
export function getCursorDeeplink(mcpUrl: string): string {
  const config = toBase64(JSON.stringify({ url: mcpUrl }));
  return `cursor://anysphere.cursor-deeplink/mcp/install?name=${SERVER_NAME}&config=${encodeURIComponent(config)}`;
}

export const MCP_CLIENT_PRESETS: Record<McpClientId, McpClientPreset> = {
  "add-mcp": {
    label: "Any agent",
    summary: "One command installs OpenMemory into every detected agent.",
    snippets: ({ mcpUrl }) => [
      { code: `npx add-mcp ${shellArg(mcpUrl)}`, language: "bash" },
    ],
    note: DCR_NOTE,
  },
  "claude-code": {
    label: "Claude Code",
    summary: "Register the remote server, then run /mcp to sign in.",
    snippets: ({ mcpUrl }) => [
      {
        code: `claude mcp add --transport http ${SERVER_NAME} ${shellArg(mcpUrl)}`,
        language: "bash",
      },
    ],
    note: DCR_NOTE,
  },
  codex: {
    label: "Codex",
    summary: "Add the server, then run codex mcp login openmemory.",
    snippets: ({ mcpUrl }) => [
      {
        code: `codex mcp add ${SERVER_NAME} --url ${shellArg(mcpUrl)}`,
        language: "bash",
      },
      {
        code: `[mcp_servers.${SERVER_NAME}]\nurl = "${mcpUrl}"`,
        filename: "~/.codex/config.toml",
        language: "toml",
      },
    ],
    note: DCR_NOTE,
  },
  cursor: {
    deeplink: ({ mcpUrl }) => ({
      href: getCursorDeeplink(mcpUrl),
      label: "Add to Cursor",
    }),
    label: "Cursor",
    summary: "One click, or add the server to .cursor/mcp.json.",
    snippets: ({ mcpUrl }) => [
      {
        code: mcpServersJson({ url: mcpUrl }),
        filename: ".cursor/mcp.json",
        language: "json",
      },
    ],
    note: DCR_NOTE,
  },
  vscode: {
    label: "VS Code",
    summary: "Add to .vscode/mcp.json for agent mode.",
    snippets: ({ mcpUrl }) => [
      {
        code: json({
          servers: { [SERVER_NAME]: { type: "http", url: mcpUrl } },
        }),
        filename: ".vscode/mcp.json",
        language: "json",
      },
    ],
    note: DCR_NOTE,
  },
  "claude-desktop": {
    label: "Claude Desktop",
    summary: "Add a custom connector with this URL.",
    steps: [
      "Settings → Connectors → Add custom connector",
      "Paste the URL below and click Add",
      "Click Connect and approve access",
    ],
    snippets: ({ mcpUrl }) => [
      { code: mcpUrl, filename: "Connector URL", language: "text" },
    ],
    note: DCR_NOTE,
  },
  chatgpt: {
    label: "ChatGPT",
    summary: "Create a Developer Mode connector with this URL.",
    steps: [
      "Settings → Apps & Connectors → Advanced → enable Developer mode",
      "Create connector, paste the URL below, choose OAuth",
      "Enable it from the composer's Developer mode menu",
    ],
    snippets: ({ mcpUrl }) => [
      { code: mcpUrl, filename: "MCP Server URL", language: "text" },
    ],
    note: DCR_NOTE,
  },
  antigravity: {
    label: "Antigravity",
    summary: "Agent panel → MCP Servers → Manage → View raw config.",
    snippets: ({ mcpUrl }) => [
      {
        code: mcpServersJson({ serverUrl: mcpUrl }),
        filename: "~/.gemini/antigravity/mcp_config.json",
        language: "json",
      },
    ],
    note: DCR_NOTE,
  },
  windsurf: {
    label: "Windsurf",
    summary: "Cascade → MCP Servers → View raw config.",
    snippets: ({ mcpUrl }) => [
      {
        code: mcpServersJson({ serverUrl: mcpUrl }),
        filename: "~/.codeium/windsurf/mcp_config.json",
        language: "json",
      },
    ],
    note: DCR_NOTE,
  },
  "gemini-cli": {
    label: "Gemini CLI",
    summary: "Add to settings, then run /mcp auth openmemory.",
    snippets: ({ mcpUrl }) => [
      {
        code: mcpServersJson({ httpUrl: mcpUrl }),
        filename: "~/.gemini/settings.json",
        language: "json",
      },
    ],
    note: DCR_NOTE,
  },
};
