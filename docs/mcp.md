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
- `memory:read`: read personal memories (`recall`, `profile`, `openmemory://profile`, `openmemory://recent`, `openmemory://procedures`, `context` prompt) and list snapshots (`snapshot_list`) and dream runs (`dream_list`)
- `memory:write`: write or soft-forget personal memories (`remember`, `forget`) and save snapshots (`snapshot_create`), and analyze, apply and revert non-destructive dream runs (`dream`)
- `memory:shared:read`: read-only access to explicitly shared memories in accepted workspaces (`shared_workspaces`, `shared_list`, `shared_read`, `shared_search`)

The same token and scopes work on the REST API. `memory:read` reads the personal graph under `/v1`: memories, sources, profile, readiness, the snapshot list, graph edges and stats, dream runs, search, recall, context and import preview. `memory:write` (with `memory:read`) adds ordinary memory writes: creating, updating and soft-forgetting memories, feedback, edges, source and conversation ingestion, creating a snapshot or export, dream analysis, and applying or reverting non-destructive dream runs. Neither scope reaches sandboxes or plugins (reads included), a request carrying `x-openmemory-sandbox`, tenant purge, graph import, snapshot restore or delete, index repair, or dream runs that rewrite memories; those answer `403 session_required` and need a signed-in dashboard session. On `/mcp` the sandbox selector keeps working as before. `memory:shared:read` has no REST routes. See [Authenticating REST calls](api.md#authenticating-rest-calls).

Dynamic client registration (`POST /api/auth/oauth2/register`) answers `201`. It does not fail with `invalid_scope` for scopes OpenMemory does not offer (RFC 7591 section 2): they are dropped, and a registration that asks only for unknown scopes is treated as one without a `scope`. Since Better Auth 1.7 every registered client is stored with every scope listed above, whatever it asked for; the consent screen and the scopes an authorization requests decide what a token carries. The registered scope in the response shows what the client was given. A registration that omits `application_type` is native when its redirect URIs are `http://127.0.0.1`, `http://localhost`, `http://[::1]` or a custom scheme, and web otherwise, so a web client needs an `https` redirect URI.

## Client ID Metadata Documents (CIMD)

OpenMemory supports [OAuth Client ID Metadata Documents](https://datatracker.ietf.org/doc/draft-ietf-oauth-client-id-metadata-document/), the MCP authorization default for clients the server has never seen. The authorization server metadata advertises `client_id_metadata_document_supported: true`. A client skips registration and uses an `https` URL as its `client_id`; the URL serves a JSON document describing the client:

```json
{
  "client_id": "https://app.example.com/oauth/client.json",
  "client_name": "Example App",
  "redirect_uris": ["http://127.0.0.1:33419/callback"],
  "token_endpoint_auth_method": "none",
  "grant_types": ["authorization_code", "refresh_token"],
  "response_types": ["code"]
}
```

`client_id` must equal the URL the document was fetched from, and `client_name` and `redirect_uris` are required. The MCP TypeScript SDK does this when its provider sets `clientMetadataUrl`. Registration (`POST /api/auth/oauth2/register`) keeps working for clients that do not publish a document.

CIMD is open: any `https` URL is accepted, with no allowlist, so a client can connect from anywhere. The consent screen therefore shows the hostname of the `client_id` next to the app name, which the app chooses and OpenMemory does not verify. A CIMD client never skips consent, and its `redirect_uri` must be one the document lists.

### Limits on the fetch

OpenMemory fetches the document server-side, from a URL an unauthenticated caller chose, so the fetch is restricted:

- `https` only, no credentials in the URL, and the default port only. Redirects are never followed; a document that redirects is refused.
- The URL host is judged before the request and refused when it is a private, loopback, link-local, carrier-grade NAT, multicast or otherwise non-public address, or a name such as `localhost`, `*.local`, `*.internal` or `metadata.google.internal`. The URL is parsed first, so decimal, octal and hex IPv4 (`2130706433`, `0177.0.0.1`, `0x7f000001`) and IPv4-mapped IPv6 (`[::ffff:7f00:1]`) are judged as the address they mean.
- The response must be `application/json`, at most 5 KB, and arrive within 5 seconds.
- The document's `client_id` must equal the URL. A document that fails validation is refused and never stored, and a failed fetch is not remembered, so the next request tries again. Cache freshness is bounded at 30 minutes, and shorter when `Cache-Control` says so (`no-store` and `private` are not cached), but the cache lives in one request's auth instance: each authorize, consent and token request for a URL client fetches its document again, so one authorization costs a few fetches.
- Fetches are rate-limited per caller IP (60 a minute), per target origin (300) and in total (1,200), through the same Durable Object limiter as the rest of the API. A request over a limit is refused, and the document is not fetched.

DNS rebinding: the Better Auth plugin asks its transport to resolve the host once, check every address, and pin the connection. A Cloudflare Worker cannot: `fetch()` resolves and connects inside the runtime, so no address is visible to check or pin. OpenMemory checks the URL (the host as written, which covers every IP-literal encoding) and relies on Cloudflare's egress for the rest: Workers cannot connect to private IP space, and Cloudflare refuses requests to its own internal and loopback addresses. We have not verified that behaviour from here, so a public name that resolves to a private address is refused by the platform, not by OpenMemory. The Node transport that ships with the plugin uses `node:dns` and `node:http`, which do not run on Workers.

## Browser-based clients (CORS)

The public OAuth endpoints answer any origin with `access-control-allow-origin: *` and no credentials, so a browser-based MCP client can discover, register and exchange a code: `/.well-known/oauth-authorization-server*`, `/.well-known/openid-configuration*`, `/.well-known/oauth-protected-resource*`, `/api/auth/oauth2/register`, `/api/auth/oauth2/token` and `/api/auth/jwks`. Preflights allow `GET`, `POST`, `authorization`, `content-type` and `mcp-protocol-version`. Every other route, including `/api/auth/get-session`, sign-in, consent and `/v1/*`, keeps the origin allowlist (`OPENMEMORY_CORS_ALLOWED_ORIGINS`) with credentials.

## Tools (12 Total)

### Personal Memory Graph (`memory:read` / `memory:write`)

- `remember`: stores a `fact`, `preference`, `decision`, `episode`, `insight`, `profile`, or `procedure` memory in the authenticated user's Durable Object graph (`content`, optional `type`, `tags` and `metadata`; `type` defaults to `fact`). It never edits an existing memory. Repeating a statement that is already stored with the same type returns the existing ID (`Already stored as …`) and uses no daily write, so a retry is safe; tags and other fields of the repeat are ignored. A reworded statement, or one with `validFrom` or `validUntil`, is always added.
- `recall`: returns the profile plus hybrid keyword, graph, and semantic matches for a query (`query`, optional `limit` from 1 to 30, `includeHistorical` and `asOf`). `includeHistorical` adds superseded and expired memories; `asOf` takes a UTC timestamp and returns what was valid then. An optional `lens` limits it to one of your [lenses](#lenses). There are no tag or type filters.
- `profile`: returns stable and current profile context.
- `forget`: soft-forgets a memory by ID (`id`, optional `reason`). A forgotten memory is hidden from every recall, including historical ones. An ID that matches no memory returns a tool error (`isError: true`).

There is no MCP update tool. To correct a memory, `remember` the new statement, then `forget` the old ID. To keep the old version readable through `asOf`, update it over REST instead (`PATCH /v1/memories/:id`), which supersedes it.

### Snapshots

- `snapshot_list` (`memory:read`): lists manual and automatic snapshots of the graph.
- `snapshot_create` (`memory:write`): saves a named snapshot before an experiment. It stores a full copy of the graph and uses one daily export, so it needs write scope. Snapshots are restored through `POST /v1/snapshots/:id/restore` or the dashboard.

### Dreaming

- `dream` (`memory:write`): consolidates memories without changing any (`action`, `runId`, optional `proposalIds`, `maxProposals` and `lens`). `analyze` returns a run with proposals and applies nothing, `apply` adds the links and distilled procedures of a run, and `revert` undoes it. Runs are always [non-destructive](api.md#dreaming); one made in the dashboard that would rewrite memories is refused.
- `dream_list` (`memory:read`): lists recent runs, or returns one with its proposals (`runId`, optional `limit` and `lens`).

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
npx add-mcp "https://openmemory.biermancollective.com/mcp"
```

This connects the client. The server's `initialize` response carries short instructions on when to recall and when to write back, so clients that use server instructions need nothing else.

### Agent plugin and skill (optional)

The [`openmemory` skill](../skills/openmemory/SKILL.md) covers the same ground with progressive disclosure: core recall/write rules in `SKILL.md`, CLI usage in [`references/cli.md`](../skills/openmemory/references/cli.md), and history import in [`references/backfill.md`](../skills/openmemory/references/backfill.md).

Install the coding-agent plugin to bundle both the MCP config and the skill (so updates stay in sync), or install the skill standalone:

```sh
# Claude Code plugin (MCP + skill, updated via /plugin update)
/plugin marketplace add andrew-bierman/openmemory
/plugin install openmemory@openmemory-marketplace

# Gemini CLI extension
gemini extensions install https://github.com/andrew-bierman/openmemory

# Standalone skill (does not connect MCP; run add-mcp too)
npx skills add andrew-bierman/openmemory --skill openmemory
# or install from a local checkout into ~/.agents/skills/openmemory/
bun run openmemory skill install
```

Cursor can also load the plugin from [`.cursor-plugin/plugin.json`](../.cursor-plugin/plugin.json).

### Claude Code

```sh
claude mcp add --transport http openmemory "https://openmemory.biermancollective.com/mcp"
```

### Codex CLI

```sh
codex mcp add openmemory --url "https://openmemory.biermancollective.com/mcp"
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

## Lenses

A [lens](api.md#lenses) is a saved view you define, with an id you choose. Add
the id to the MCP URL to keep a connection inside it, so that agents for one
area of your life or work do not pull in context from another:

```sh
npx add-mcp "https://openmemory.biermancollective.com/mcp?lens=<lens-id>"
```

Keep the quotes: zsh reads a bare `?` as a file pattern and refuses the
command. In the dashboard, choose the lens and open Connect: every command and
config there already has the address, with the sandbox too if one is open.

Clients that support custom headers can send `x-openmemory-lens: <lens-id>`
instead. On a pinned connection:

- `recall`, `profile`, the resources and the `context` prompt return only
  memories in the lens.
- `remember` puts the new memory in the lens, whatever its tags.
- `forget` answers "Memory not found" for a memory outside it.
- `dream` reads and links only memories in the lens, and `dream_list` shows only
  runs made inside it.
- Asking for another lens is an error.

An unknown lens answers `404 lens_not_found`. The `shared_*` and `snapshot_*`
tools are not affected. Without a pinned lens, `recall`, `remember`,
`profile`, `dream` and `dream_list` take an optional `lens`. Lenses are created and changed in the dashboard or over REST from
a signed-in session, so an agent cannot widen its own.

The URL sets what a client sees, not what its token may do: the same token
still works on `/mcp` without a lens and on the REST API.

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

For a repeatable local SDK check across all 12 tools, resources, and prompts, run:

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
