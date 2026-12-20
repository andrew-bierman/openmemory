# OpenMemory API Reference

## Endpoints

### Shell, Health, & Discovery
- `GET /` (TanStack Start dashboard shell via Worker Assets)
- `GET /login` (GitHub OAuth + Passwordless Email OTP login page)
- `GET /consent` (OAuth 2.1 PKCE consent page)
- `GET /health`
- `GET /health/ready` (deep readiness: D1 auth schema, Email delivery config, passwordless checks, DO availability)
- `GET /.well-known/oauth-authorization-server`
- `GET /.well-known/openid-configuration`
- `GET /.well-known/oauth-protected-resource/mcp`
- `/api/auth/*` (Better Auth routes including `/api/auth/capabilities`, GitHub/optional Google social OAuth, Passwordless Email OTP, OAuth 2.1 provider endpoints)

### Personal Memory Graph & Recall
- `POST /v1/memories`
- `GET /v1/memories`
- `GET /v1/memories/:id`
- `PATCH /v1/memories/:id`
- `DELETE /v1/memories/:id`
- `POST /v1/search`
- `POST /v1/context`
- `POST /v1/ingest`
- `POST /v1/sources`
- `POST /v1/sources/async`
- `POST /v1/conversations`
- `POST /v1/conversations/async`
- `GET /v1/sources/:sourceId`
- `GET /v1/profile`
- `GET /v1/readiness`

### Graph, Export, Import, & Maintenance
- `GET /v1/graph/stats`
- `GET /v1/graph/relationships`
- `GET /v1/graph/:id/neighbors`
- `POST /v1/graph/edges`
- `POST /v1/exports`
- `POST /v1/imports/preview` (`mode: "replace" | "merge"`, optional `conflictPolicy: "skip" | "overwrite" | "semantic_merge"`)
- `POST /v1/imports` (`mode: "replace" | "merge"`, optional `conflictPolicy: "skip" | "overwrite" | "semantic_merge"`)
- `POST /v1/index/repair`
- `DELETE /v1/tenant` (takes an automatic safety snapshot first; see below)

### Snapshots & Sandboxes
Full details: [snapshots and sandboxes](snapshots-and-sandboxes.md).
- `GET /v1/snapshots` — `{ snapshots, limits, usage, storageConfigured }`
- `POST /v1/snapshots` — body `{ label? }`; one daily export; `429 snapshot_limit_exceeded` (Free 3, Pro 50 manual snapshots); `503 snapshot_storage_unavailable` without R2
- `POST /v1/snapshots/:snapshotId/restore` — body `{ confirmTenantId, preview?, mode?: "replace" | "merge", conflictPolicy? }`; same validation and quota path as `POST /v1/imports`
- `DELETE /v1/snapshots/:snapshotId`
- `GET /v1/sandboxes` — `{ sandboxes, limits }`
- `POST /v1/sandboxes` — body `{ name }`; forks the graph into an isolated sandbox tenant; one daily export; `429 sandbox_limit_exceeded` (Free 1, Pro 10)
- `DELETE /v1/sandboxes/:sandboxId`
- `POST /v1/sandboxes/:sandboxId/promote` — body `{ preview?, conflictPolicy? }`; merges the sandbox into the main graph through the merge import

Send `x-openmemory-sandbox: <sandbox-id>` with any tenant memory route to read
and write that sandbox instead of the main graph. Unknown or foreign ids return
`404 sandbox_not_found`. The management routes above return
`409 sandbox_context_not_allowed` when the header is present.

Replace imports, overwriting merges, snapshot restores, large or merging dream
applies, tenant purges, and sandbox promotes take an automatic safety snapshot
first. Responses carry `safetySnapshot` in the body and either
`x-openmemory-safety-snapshot: <id>` or
`x-openmemory-safety-snapshot-warning: <code>`. If R2 is unavailable, the
operation still runs and the warning is returned.

### Custom Memory Plugins
Per-tenant plugin registry stored in the tenant's `MemoryGraph` Durable Object
SQLite (no D1). Free plans allow 2 plugins, Pro allows 20; create, update and
test each consume one daily write. See [plugins](plugins.md) for the SDK
contract, signing, and the Cloudflare Dynamic Workers runtime.
- `GET /v1/plugins` — `{ sdkVersion, plan, limit, dynamicWorkerDispatcher, plugins }`; plugins carry `hasSigningSecret` + `secretHint` (last 4 chars), never the secret
- `POST /v1/plugins` — body `{ name, runtime: "webhook" | "dynamic_worker", endpointUrl? (public https only), workerScript?, hooks: ("on_remember" | "on_recall" | "on_dream")[], enabled?, timeoutMs? (100-3000), signingSecret? (>= 32 chars) }`; returns `201` with `signingSecret` only when the server generated it; `400 invalid_plugin_endpoint` for blocked URLs; `403 plugin_limit_exceeded` at the plan cap
- `PATCH /v1/plugins/:pluginId` — partial update; `null` clears `description` / `endpointUrl` / `workerScript`; `rotateSigningSecret: true` returns a new secret once
- `DELETE /v1/plugins/:pluginId`
- `POST /v1/plugins/:pluginId/test` — body `{ hook?, sample? }`; sends a dry-run sample payload and returns `{ ok, pluginId, hook, status, latencyMs, httpStatus?, output, truncated?, error }`; `501` with `error: "dynamic_worker_dispatcher_unconfigured"` when a `dynamic_worker` plugin has no `PLUGIN_DISPATCHER` binding

Enabled `on_remember` plugins run on `POST /v1/memories`; enabled `on_recall`
plugins run on `POST /v1/search` and `POST /v1/recall`. Both fail open: a
plugin error, timeout, or invalid response is recorded on the plugin row
(`lastStatus`, `lastError`, `failureCount`) and the request proceeds.

### Account, Workspaces, & Shared Memories
- `GET /v1/account`
- `DELETE /v1/account`
- `PATCH /v1/account/profile`
- `PATCH /v1/account/workspace`
- `POST /v1/account/members`
- `DELETE /v1/account/members/:memberId`
- `GET /v1/workspaces`
- `DELETE /v1/workspaces/:workspaceId`
- `GET /v1/workspaces/:workspaceId/members`
- `PATCH /v1/workspaces/:workspaceId/members/:memberId`
- `DELETE /v1/workspaces/:workspaceId/members/:memberId`
- `POST /v1/workspaces/:workspaceId/invitations`
- `DELETE /v1/workspaces/:workspaceId/invitations/:invitationId`
- `POST /v1/workspace-invitations/:invitationId/accept`
- `GET /v1/workspaces/:workspaceId/shares`
- `POST /v1/workspaces/:workspaceId/shares`
- `GET /v1/workspaces/:workspaceId/shares/:shareId`
- `DELETE /v1/workspaces/:workspaceId/shares/:shareId`
- `POST /v1/workspaces/:workspaceId/search`

### OAuth Client & Grant Management
- `GET /v1/oauth/clients`
- `POST /v1/oauth/clients`
- `DELETE /v1/oauth/clients/:clientId`
- `GET /v1/oauth/connections`
- `DELETE /v1/oauth/connections/:clientId`

### Operator Admin
Operator-only control plane, separate from end-user sessions. Every route
authenticates with Cloudflare Access (`Cf-Access-Jwt-Assertion` header or
`CF_Authorization` cookie, RS256 verified against the team's JWKS) or the
`OPENMEMORY_OPERATOR_SECRET` break-glass secret (`X-OpenMemory-Operator-Secret`
or `Authorization: Bearer`). Unconfigured deployments fail closed with `503`.
See [deployment](deployment.md#operator-admin-access).
- `GET /v1/operator/me` — current operator identity and configured auth methods
- `GET /v1/operator/tenants?q=&plan=free|pro&limit=50&offset=0` — workspaces with owner, stored `plan`, `effectivePlan` (stored plan or `OPENMEMORY_PRO_EMAILS`), `proViaAllowlist`, and member count; `plan` filters on the effective plan
- `PATCH /v1/operator/tenants/:workspaceId/plan` — body `{ "plan": "free" | "pro", "reason"?: string (<= 240) }`; writes an `operator.plan_updated` row to `workspace_audit` when the plan changes
- `GET /v1/operator/audit?limit=50` — recent operator audit entries, newest first

### MCP Streamable HTTP
- `POST /mcp` (10 tools: `remember`, `recall`, `profile`, `forget`, `shared_workspaces`, `shared_list`, `shared_read`, `shared_search`, `snapshot_list`, `snapshot_create`; resources: `openmemory://profile`, `openmemory://recent`; prompt: `context`)
- `POST /mcp?sandbox=<sandbox-id>` (or the `x-openmemory-sandbox` header) points memory tools at a sandbox owned by the authenticated tenant

## Auth, Rate Limits, Quotas, & Reranking

Hosted sign-in uses **GitHub OAuth** and **Passwordless Email OTP** (Cloudflare Email Service `send_email` binding directly on the single `openmemory-api` Worker; optional Google OAuth when configured). Password authentication is disabled server-side.

During local development, pass `x-openmemory-user-id: local-user`. If `OPENMEMORY_API_TOKEN` is configured, also pass `Authorization: Bearer <token>`. Production rejects tenant headers by design and enforces Better Auth browser sessions or OAuth 2.1 PKCE bearer tokens (`memory:read`, `memory:write`, `memory:shared:read`).

Every response includes `x-openmemory-request-id` and rate-limit headers. Per-tenant `free` and `pro` limits (`@openmemory/core` `PLAN_LIMITS`) enforce storage, daily UTC writes/recalls/exports, RPM, OAuth clients, workspace seats, Workers AI reranking, and async Queue/Workflow ingestion. Configure the global rate-limit safety valve with `OPENMEMORY_RATE_LIMIT_PER_MINUTE` or disable it with `OPENMEMORY_RATE_LIMIT_ENABLED=false` for controlled environments.

Set `OPENMEMORY_RERANK_MODEL` to opt into a bounded Workers AI rerank pass over recall candidates (Pro tier); leave it unset for deterministic-only recall.
