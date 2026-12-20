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
- `DELETE /v1/tenant`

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

### MCP Streamable HTTP
- `POST /mcp` (8 tools: `remember`, `recall`, `profile`, `forget`, `shared_workspaces`, `shared_list`, `shared_read`, `shared_search`; resources: `openmemory://profile`, `openmemory://recent`; prompt: `context`)

## Auth, Rate Limits, Quotas, & Reranking

Hosted sign-in uses **GitHub OAuth** and **Passwordless Email OTP** (Cloudflare Email Service `send_email` binding directly on the single `openmemory-api` Worker; optional Google OAuth when configured). Password authentication is disabled server-side.

During local development, pass `x-openmemory-user-id: local-user`. If `OPENMEMORY_API_TOKEN` is configured, also pass `Authorization: Bearer <token>`. Production rejects tenant headers by design and enforces Better Auth browser sessions or OAuth 2.1 PKCE bearer tokens (`memory:read`, `memory:write`, `memory:shared:read`).

Every response includes `x-openmemory-request-id` and rate-limit headers. Per-tenant `free` and `pro` limits (`@openmemory/core` `PLAN_LIMITS`) enforce storage, daily UTC writes/recalls/exports, RPM, OAuth clients, workspace seats, Workers AI reranking, and async Queue/Workflow ingestion. Configure the global rate-limit safety valve with `OPENMEMORY_RATE_LIMIT_PER_MINUTE` or disable it with `OPENMEMORY_RATE_LIMIT_ENABLED=false` for controlled environments.

Set `OPENMEMORY_RERANK_MODEL` to opt into a bounded Workers AI rerank pass over recall candidates (Pro tier); leave it unset for deterministic-only recall.
