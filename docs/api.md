# OpenMemory API Reference

## Endpoints

- `GET /`
- `GET /health`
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
- `GET /v1/account`
- `DELETE /v1/account`
- `PATCH /v1/account/profile`
- `PATCH /v1/account/workspace`
- `POST /v1/account/members`
- `DELETE /v1/account/members/:memberId`
- `GET /v1/graph/stats`
- `GET /v1/graph/relationships`
- `GET /v1/graph/:id/neighbors`
- `POST /v1/graph/edges`
- `POST /v1/exports`
- `POST /v1/imports/preview` (`mode: "replace" | "merge"`, optional `conflictPolicy: "skip" | "overwrite"`)
- `POST /v1/imports` (`mode: "replace" | "merge"`, optional `conflictPolicy: "skip" | "overwrite"`)
- `POST /v1/index/repair`
- `DELETE /v1/tenant`
- `GET /v1/oauth/clients`
- `POST /v1/oauth/clients`
- `DELETE /v1/oauth/clients/:clientId`
- `GET /v1/oauth/connections`
- `DELETE /v1/oauth/connections/:clientId`
- `POST /mcp`
- `GET /.well-known/oauth-authorization-server`
- `GET /.well-known/openid-configuration`
- `GET /.well-known/oauth-protected-resource/mcp`
- `/api/auth/*`

## Auth, Rate Limits, and Reranking

During local development, pass `x-openmemory-user-id: local-user`. If `OPENMEMORY_API_TOKEN` is configured, also pass `Authorization: Bearer <token>`. Production rejects tenant headers by design and uses OAuth-backed identity or browser sessions.

Every response includes `x-openmemory-request-id` and rate-limit headers. Configure the per-isolate safety valve with `OPENMEMORY_RATE_LIMIT_PER_MINUTE` or disable it with `OPENMEMORY_RATE_LIMIT_ENABLED=false` for controlled environments.

Set `OPENMEMORY_RERANK_MODEL` to opt into a bounded Workers AI rerank pass over recall candidates; leave it unset for deterministic-only recall.
