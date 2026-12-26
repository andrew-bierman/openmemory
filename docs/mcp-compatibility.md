# MCP Compatibility Matrix

OpenMemory exposes MCP over streamable HTTP at `/mcp` using Cloudflare Agents'
Worker-native `createMcpHandler`. Production clients authenticate with OAuth 2.1
PKCE bearer tokens. Local integration tests use the development tenant header
path so protocol behavior can run in CI without external OAuth fixtures.

Marketplace and registry metadata lives in [`server.json`](../server.json)
(Official MCP Registry), [`glama.json`](../glama.json) (Glama), and
[`smithery.yaml`](../smithery.yaml) (Smithery), validated in `bun run verify`
via `bun run mcp:server-manifest:check`. See [docs/marketplace.md](marketplace.md)
for publishing instructions.

## Protocol Coverage

| Client behavior | Status | Evidence |
| --- | --- | --- |
| Streamable HTTP `POST /mcp` | Supported | `apps/api/test/http.integration.test.ts` and `scripts/mcp-sdk-smoke.ts` post JSON-RPC requests with `Accept: application/json, text/event-stream`. |
| OAuth protected resource discovery | Supported | Local and live contract tests validate `/.well-known/oauth-protected-resource/mcp`. |
| OAuth dynamic client registration | Supported | Local and live tests register Better Auth OAuth clients via RFC 7591 DCR. |
| Dashboard OAuth client registration | Supported | Authenticated users can create, list, and disable public PKCE MCP clients through `/v1/oauth/clients`. |
| Authorization code with PKCE | Supported | Live API E2E exchanges a PKCE code for an MCP-scoped bearer token. |
| Browser OAuth callback redirect | Supported | Local and live browser E2E register a client with a randomized localhost callback listener, accept consent in the browser, capture `code` and `state`, exchange the code, and call MCP. |
| Bearer token audience validation | Supported | MCP verifies access-token audience against `<resource>/mcp` and enforces `grant_version` revocation. |
| `initialize` handshake | Supported | Integration and MCP SDK smoke tests assert OpenMemory server metadata and capability advertisement. |
| `notifications/initialized` | Supported | Integration tests assert the initialized notification is accepted as a 2xx request. |
| `tools/list` & `tools/call` (12 tools) | Supported | Local and live tests verify `remember`, `recall`, `profile`, `forget`, `shared_workspaces`, `shared_list`, `shared_read`, `shared_search`, `snapshot_list`, `snapshot_create`, `dream`, and `dream_list`. |
| `resources/list` & `resources/read` (3 resources) | Supported | Local and live tests verify `openmemory://profile`, `openmemory://recent`, and `openmemory://procedures`. |
| `prompts/list` & `prompts/get` (1 prompt) | Supported | Local and live tests verify the `context` prompt. |
| Server-sent streaming tool results | Not required today | Tools return JSON responses. Streaming can be added later for long-running ingest or recall. |

## Named Client Verification

| Client | Status | Evidence | Notes |
| --- | --- | --- | --- |
| Official MCP TypeScript SDK `StreamableHTTPClientTransport` | Tested in CI | `bun run test:mcp:sdk` starts local Wrangler, connects to `/mcp`, lists tools/resources/prompts, calls `remember` and `recall`, reads `openmemory://profile` and `openmemory://recent`, and gets the `context` prompt. | Runs on every PR in `.github/workflows/ci.yml`. |
| MCP Inspector | Verified against production | `bun run mcp:inspector:live` registers a PKCE client with the Inspector loopback callback, mints a bearer token, and runs `@modelcontextprotocol/inspector --cli` against production `/mcp`. | Re-runnable via `.github/workflows/mcp-inspector-dogfood.yml`. |
| Claude Code / Cursor / Codex / ChatGPT / Gemini CLI | Config-shape + generic OAuth callback verified; manual live vendor sign-in pending | `bun run test:mcp:sdk` exercises named client request shapes and Playwright E2E exercises browser OAuth callbacks. | Interactive vendor sign-ins require maintainer credentials; tracked in [docs/marketplace.md](marketplace.md). |

## Client Expectations

Generic MCP clients should use:

```txt
Transport: streamable-http
URL: https://openmemory.biermancollective.com/mcp
Accept: application/json, text/event-stream
Content-Type: application/json
Scopes: openid profile memory:read memory:write memory:shared:read
```

Clients should run the standard MCP + OAuth 2.1 handshake:

1. Discover protected-resource metadata from `/.well-known/oauth-protected-resource/mcp`.
2. Discover authorization-server metadata from `/.well-known/oauth-authorization-server/api/auth`.
3. Register a public PKCE client via dynamic registration or the hosted dashboard.
4. Complete authorization code + PKCE requesting `resource=https://openmemory.biermancollective.com/mcp`.
5. Send `initialize` and `notifications/initialized`.
6. Call `tools/list`, `resources/list`, `prompts/list`, and invoke tools/resources/prompts.

## Known Gaps

- Interactive live sign-in dogfooding in external vendor surfaces (Claude,
  Cursor, Codex, ChatGPT) remains a manual maintainer verification step.
- MCP runs inside the single `openmemory-api` Worker. Move to a dedicated
  `McpAgent` Worker only if session-specific state or independent scaling
  becomes necessary.
