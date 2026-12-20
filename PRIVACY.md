# Privacy Policy

OpenMemory is open-source memory infrastructure for AI tools and MCP clients.
This policy describes the default hosted alpha and the repository's intended
self-hosted behavior.

## Data We Store

OpenMemory may store:

- account identity data such as email, display name, sessions, and OAuth client
  grants in D1
- user or workspace memories, tags, entities, graph edges, ingestion jobs, and
  profile/context summaries in tenant-scoped Durable Objects
- embeddings and vector metadata in Vectorize when Workers AI and Vectorize are
  configured
- graph export files in R2 when exports are requested
- operational telemetry such as request counts, errors, route names, status
  codes, and rate-limit events in Workers Analytics Engine

OpenMemory should not log secrets, OAuth tokens, raw memory contents, private
keys, or full export payloads in operational telemetry.

## How Data Is Used

Stored memory data is used to provide recall, graph traversal, profile/context
summaries, MCP tools, dashboard views, source ingestion, exports, and index
repair. Operational telemetry is used to debug reliability, abuse, and launch
readiness.

## Data Sharing

The hosted alpha runs on Cloudflare services inside the single `openmemory-api` Worker. Data is processed by Cloudflare Workers, Durable Objects, D1, Cloudflare Email Service (`send_email`, for passwordless Email OTP delivery), Vectorize, Workers AI, R2, Queues, Workflows, and Workers Analytics Engine according to the deployment configuration. When you sign in with GitHub OAuth (or optional Google OAuth), authentication redirects through that provider.

Self-hosters control their own Cloudflare account, configured providers, data retention, and access policies.

## Export and Deletion

Users can export tenant graph data through `/v1/exports`.

Users can delete their hosted account through `DELETE /v1/account` from an authenticated session by confirming both email and tenant id. Account deletion purges tenant graph data, best-effort deletes matching Vectorize ids and tenant-scoped R2 export objects under `<tenant-id>/exports/`, and removes user-owned D1 auth, session, workspace, and OAuth control-plane rows.

Operators can hard-delete a tenant graph through `DELETE /v1/tenant` with a matching `confirmTenantId`, which also purges the Durable Object graph and best-effort deletes matching Vectorize ids and tenant-scoped R2 export objects.

Any remaining R2 export objects are also bounded by the configured R2 lifecycle policy (90-day expiration by default). Operators should verify export bucket cleanup when a stricter deletion request requires immediate confirmation.

## Security

Report security issues according to [SECURITY.md](SECURITY.md). Do not include
secrets, tokens, private user data, or production memory contents in public
issues, discussions, logs, screenshots, or pull requests.

## Status

The hosted service is an alpha. This policy should be reviewed before any
broader self-serve SaaS launch or material change to data processing.
