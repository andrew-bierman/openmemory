# OpenMemory MCP

OpenMemory exposes a streamable HTTP MCP endpoint at:

```txt
https://openmemory.biermancollective.com/mcp
```

The MCP server uses OAuth 2.1 PKCE bearer tokens in production. Local development can use the tenant header flow for fast iteration, while deployed clients use OAuth discovery plus either dashboard-managed public PKCE client registration or dynamic client registration.

Implementation note: OpenMemory serves MCP from the single `openmemory-api` Worker using Cloudflare Agents' `createMcpHandler`. Durable memory state lives in per-tenant `MemoryGraph` Durable Objects, not in per-MCP-session Agent state.

## Discovery

OAuth authorization server metadata:

```txt
https://openmemory.biermancollective.com/.well-known/oauth-authorization-server
```

Better Auth issuer-scoped metadata URL:

```txt
https://openmemory.biermancollective.com/.well-known/oauth-authorization-server/api/auth
```

Protected resource metadata:

```txt
https://openmemory.biermancollective.com/.well-known/oauth-protected-resource/mcp
```

## OAuth Scopes

- `openid`, `profile`: standard OIDC user identity claims
- `offline_access`: issues a refresh token; it grants no additional access. A client that registered without it keeps working, without a refresh token, until it registers again. Dashboard-created clients always include it, and are granted only the scopes they registered; an authorization requesting more is narrowed to the registration
- `memory:read`: read personal memories (`recall`, `profile`, `openmemory://profile`, `openmemory://recent`, `context` prompt)
- `memory:write`: write or soft-forget personal memories (`remember`, `forget`)
- `memory:shared:read`: read-only access to explicitly shared memories in accepted workspaces (`shared_workspaces`, `shared_list`, `shared_read`, `shared_search`)

Dynamic client registration (`POST /api/auth/oauth2/register`) answers `201`. It does not fail with `invalid_scope` for scopes OpenMemory does not offer (RFC 7591 section 2): they are dropped, and a registration that asks only for unknown scopes is treated as one without a `scope`. Since Better Auth 1.7 every registered client is stored with every scope listed above, whatever it asked for; the consent screen and the scopes an authorization requests decide what a token carries. The registered scope in the response shows what the client was given. A registration that omits `application_type` is native when its redirect URIs are `http://127.0.0.1`, `http://localhost`, `http://[::1]` or a custom scheme, and web otherwise, so a web client needs an `https` redirect URI.

## Browser-based clients (CORS)

The public OAuth endpoints answer any origin with `access-control-allow-origin: *` and no credentials, so a browser-based MCP client can discover, register and exchange a code: `/.well-known/oauth-authorization-server*`, `/.well-known/openid-configuration*`, `/.well-known/oauth-protected-resource*`, `/api/auth/oauth2/register`, `/api/auth/oauth2/token` and `/api/auth/jwks`. Preflights allow `GET`, `POST`, `authorization`, `content-type` and `mcp-protocol-version`. Every other route, including `/api/auth/get-session`, sign-in, consent and `/v1/*`, keeps the origin allowlist (`OPENMEMORY_CORS_ALLOWED_ORIGINS`) with credentials.

## Tools (10 Total)

### Personal Memory Graph (`memory:read` / `memory:write`)

- `remember`: stores a `fact`, `preference`, `decision`, `episode`, `insight`, or `profile` memory in the authenticated user's Durable Object graph.
- `recall`: returns hybrid keyword, graph, and semantic context for a query.
- `profile`: returns stable and current profile context.
- `forget`: soft-forgets a memory by ID.

### Snapshots

- `snapshot_list` (`memory:read`): lists manual and automatic snapshots of the graph.
- `snapshot_create` (`memory:write`): saves a named snapshot before an experiment. It stores a full copy of the graph and uses one daily export, so it needs write scope. Snapshots are restored through `POST /v1/snapshots/:id/restore` or the dashboard.

### Shared Workspaces (`memory:shared:read`, OAuth required)

Shared workspace tools expose only explicitly shared, read-only memory versions from workspaces where the authenticated user is an accepted member. Personal graphs are never merged.

- `shared_workspaces`: lists accepted workspaces (IDs, names, and your role) available to shared-memory tools.
- `shared_list`: paginates explicitly shared read-only memories in an accepted workspace (`workspaceId`, optional `limit` and `cursor`).
- `shared_read`: reads a currently authorized shared memory by `workspaceId` and `shareId`.
- `shared_search`: searches explicitly shared memories in an accepted workspace with page-local lexical matching (`workspaceId`, `q`, optional `limit` and `cursor`).

## Resources

- `openmemory://profile`: stable and current profile context for the authenticated tenant.
- `openmemory://recent`: the most recent active memories for the authenticated tenant.
- `openmemory://procedures`: active procedural playbooks and checklists (`procedure` memories) for session start.

## Prompts

- `context`: returns profile plus relevant recall context for a client-provided task or question.

## Client Setup Examples

### Any client (`add-mcp`)

```sh
npx add-mcp https://openmemory.biermancollective.com/mcp
```

### Claude Code

```sh
claude mcp add --transport http openmemory https://openmemory.biermancollective.com/mcp
```

### Codex CLI

```sh
codex mcp add openmemory --url https://openmemory.biermancollective.com/mcp
```

### Cursor (`~/.cursor/mcp.json`)

```json
{
  "mcpServers": {
    "openmemory": {
      "url": "https://openmemory.biermancollective.com/mcp"
    }
  }
}
```

### Gemini CLI (`~/.gemini/settings.json`)

```json
{
  "mcpServers": {
    "openmemory": {
      "httpUrl": "https://openmemory.biermancollective.com/mcp"
    }
  }
}
```

## Generic Client Config

Use this shape for MCP clients that support streamable HTTP plus OAuth:

```json
{
  "transport": "streamable-http",
  "url": "https://openmemory.biermancollective.com/mcp",
  "authorizationServer": "https://openmemory.biermancollective.com/.well-known/oauth-authorization-server/api/auth",
  "protectedResource": "https://openmemory.biermancollective.com/.well-known/oauth-protected-resource/mcp",
  "scopes": [
    "openid",
    "profile",
    "offline_access",
    "memory:read",
    "memory:write",
    "memory:shared:read"
  ]
}
```

Requests should include:

```txt
Accept: application/json, text/event-stream
Content-Type: application/json
```

## Pointing an Agent at a Sandbox

To let an agent experiment without touching your main memory graph, create a
sandbox (`POST /v1/sandboxes` or `createSandbox` in `@openmemory/client`) and
append its id to the MCP URL:

```json
{
  "transport": "streamable-http",
  "url": "https://openmemory.biermancollective.com/mcp?sandbox=3f9a1c2b7d4e"
}
```

The same OAuth token works. Clients that support custom headers can send
`x-openmemory-sandbox: <id>` instead. `remember`, `recall`, `forget`,
`profile`, the resources, and the `context` prompt then use the sandbox.
`snapshot_*` tools are refused in sandbox mode. If the id does not belong to
the authenticated user, the request returns `404 sandbox_not_found`. Promote
or delete the sandbox through the REST API. See
[snapshots and sandboxes](snapshots-and-sandboxes.md).

## Local Development

Run the Worker locally:

```sh
bun run dev:api
```

For local-only calls, pass:

```txt
x-openmemory-user-id: local-user
```

Production rejects tenant headers by design. Use OAuth bearer tokens outside localhost. Note that shared workspace tools (`shared_*`) always require an authenticated OAuth user ID and return an error in local header-only mode.

## Connection Management

Authenticated users can create, inspect, and disable first-party public PKCE OAuth clients:

```sh
curl -H "Cookie: better-auth.session_token=..." \
  https://openmemory.biermancollective.com/v1/oauth/clients

curl -X POST -H "Cookie: better-auth.session_token=..." \
  -H "Content-Type: application/json" \
  -d '{"name":"Cursor MCP","redirectUris":["http://127.0.0.1:39123/callback"]}' \
  https://openmemory.biermancollective.com/v1/oauth/clients

curl -X DELETE -H "Cookie: better-auth.session_token=..." \
  https://openmemory.biermancollective.com/v1/oauth/clients/<client-id>
```

Authenticated users can also inspect and revoke OAuth/MCP grants:

```sh
curl -H "Cookie: better-auth.session_token=..." \
  https://openmemory.biermancollective.com/v1/oauth/connections

curl -X DELETE -H "Cookie: better-auth.session_token=..." \
  https://openmemory.biermancollective.com/v1/oauth/connections/<client-id>
```

The TanStack app MCP panel shows the streamable HTTP URL, OAuth issuer, authorization metadata URL, protected resource metadata URL, client registration form, registered clients, connection list, and revoke actions.

For a repeatable local SDK check across all 10 tools, resources, and prompts, run:

```sh
bun run test:mcp:sdk
```

That starts local Wrangler and connects with the official MCP TypeScript SDK `StreamableHTTPClientTransport`.

## MCP Registry & Marketplace Metadata

- Official MCP Registry manifest: [`server.json`](../server.json) (`io.github.andrew-bierman/openmemory` -> `https://openmemory.biermancollective.com/mcp`)
- Glama ownership manifest: [`glama.json`](../glama.json)
- Smithery remote HTTP manifest: [`smithery.yaml`](../smithery.yaml)
- Publishing & release guide: [docs/marketplace.md](marketplace.md)

Validate all marketplace and self-host manifests locally with:

```sh
bun run mcp:server-manifest:check
```
