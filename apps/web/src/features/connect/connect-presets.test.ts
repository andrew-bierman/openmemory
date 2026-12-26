import { describe, expect, test } from "vitest";
import {
  DEFAULT_MCP_CLIENT_ID,
  getCursorDeeplink,
  getMcpEndpoints,
  isMcpClientId,
  MCP_CLIENT_IDS,
  MCP_CLIENT_PRESETS,
  type McpClientId,
} from "./mcp-clients";

const PROD_BASE = "https://openmemory.biermancollective.com";
const prod = getMcpEndpoints(PROD_BASE);

function codeFor(id: McpClientId) {
  return MCP_CLIENT_PRESETS[id]
    .snippets(prod)
    .map((snippet) => snippet.code)
    .join("\n");
}

describe("MCP connect presets", () => {
  test("resolves the production MCP URL from the API base", () => {
    expect(prod.mcpUrl).toBe(`${PROD_BASE}/mcp`);
    expect(getMcpEndpoints("").mcpUrl).toBe("/mcp");
  });

  test("targets the active sandbox only on the server URL", () => {
    const sandbox = getMcpEndpoints(PROD_BASE, "3f9a1c2b7d4e");
    expect(sandbox.mcpUrl).toBe(`${PROD_BASE}/mcp?sandbox=3f9a1c2b7d4e`);
    expect(sandbox.issuerUrl).toBe(prod.issuerUrl);
    expect(getMcpEndpoints(PROD_BASE, null).mcpUrl).toBe(`${PROD_BASE}/mcp`);
  });

  test("every client gets the sandbox and the lens, alone or together", () => {
    const sandbox = "3f9a1c2b7d4e";
    for (const [sandboxId, lensId] of [
      [null, null],
      [sandbox, null],
      [null, "coding"],
      [sandbox, "coding"],
    ]) {
      const endpoints = getMcpEndpoints(PROD_BASE, sandboxId, lensId);
      for (const id of MCP_CLIENT_IDS) {
        const { deeplink, snippets } = MCP_CLIENT_PRESETS[id];
        const texts = snippets(endpoints).map((snippet) => snippet.code);
        const href = deeplink?.(endpoints).href;
        if (href) {
          texts.push(atob(new URL(href).searchParams.get("config") ?? ""));
        }
        for (const text of texts) {
          const url = new URL(/https:[^"\s]+/.exec(text)?.[0] ?? "");
          expect(url.pathname).toBe("/mcp");
          expect(url.searchParams.get("sandbox")).toBe(sandboxId ?? null);
          expect(url.searchParams.get("lens")).toBe(lensId ?? null);
        }
      }
    }
  });

  test("defaults to the universal add-mcp installer", () => {
    expect(DEFAULT_MCP_CLIENT_ID).toBe("add-mcp");
    expect(codeFor("add-mcp")).toBe(`npx add-mcp "${PROD_BASE}/mcp"`);
  });

  test("validates client ids", () => {
    expect(isMcpClientId("cursor")).toBe(true);
    expect(isMcpClientId("not-a-client")).toBe(false);
  });

  test("builds a Cursor deeplink with base64 JSON config", () => {
    const href = getCursorDeeplink(prod.mcpUrl);
    const url = new URL(href);
    expect(url.protocol).toBe("cursor:");
    expect(
      href.startsWith("cursor://anysphere.cursor-deeplink/mcp/install?"),
    ).toBe(true);
    expect(url.searchParams.get("name")).toBe("openmemory");
    const config = JSON.parse(atob(url.searchParams.get("config") ?? ""));
    expect(config).toEqual({ url: prod.mcpUrl });
    expect(MCP_CLIENT_PRESETS.cursor.deeplink?.(prod).href).toBe(href);
    expect(JSON.parse(codeFor("cursor"))).toEqual({
      mcpServers: { openmemory: { url: prod.mcpUrl } },
    });
  });

  test("renders CLI commands for Claude Code and Codex", () => {
    expect(codeFor("claude-code")).toBe(
      `claude mcp add --transport http openmemory "${prod.mcpUrl}"`,
    );
    expect(codeFor("codex")).toContain(
      `codex mcp add openmemory --url "${prod.mcpUrl}"`,
    );
  });

  test("renders JSON configs for editor clients", () => {
    expect(JSON.parse(codeFor("vscode"))).toEqual({
      servers: { openmemory: { type: "http", url: prod.mcpUrl } },
    });
    expect(JSON.parse(codeFor("antigravity"))).toEqual({
      mcpServers: { openmemory: { serverUrl: prod.mcpUrl } },
    });
    expect(JSON.parse(codeFor("windsurf"))).toEqual({
      mcpServers: { openmemory: { serverUrl: prod.mcpUrl } },
    });
    expect(JSON.parse(codeFor("gemini-cli"))).toEqual({
      mcpServers: { openmemory: { httpUrl: prod.mcpUrl } },
    });
    expect(MCP_CLIENT_PRESETS.antigravity.snippets(prod)[0]?.filename).toBe(
      "~/.gemini/antigravity/mcp_config.json",
    );
  });

  test("never emits a loopback host for production endpoints", () => {
    for (const id of MCP_CLIENT_IDS) {
      const preset = MCP_CLIENT_PRESETS[id];
      const text = [codeFor(id), preset.deeplink?.(prod).href ?? ""].join("\n");
      expect(text).not.toContain("127.0.0.1");
      expect(text).not.toContain("localhost");
      expect(text).toContain(id === "cursor" ? "openmemory" : prod.mcpUrl);
    }
  });
});
