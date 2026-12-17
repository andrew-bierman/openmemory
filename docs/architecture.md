# OpenMemory Architecture

```txt
apps/web        TanStack Start app and hosted product UI assets
apps/api        Cloudflare Worker API, Better Auth, MCP endpoint
packages/client Eden Treaty client for typed API access
packages/core   Shared memory, graph, recall, and auth domain logic
packages/ui     Shared UI primitives
```

## Runtime Services

- **Cloudflare Workers + Elysia**: HTTP API, auth routes, and MCP transport.
- **Cloudflare Worker Assets**: hosted TanStack dashboard shell served from the same Worker origin as the API.
- **Durable Objects + SQLite**: isolated per-user memory graph databases.
- **Durable Objects**: global application rate limiting.
- **D1 + Drizzle**: Better Auth and control-plane schema.
- **Vectorize + Workers AI**: embedding generation and semantic retrieval.
- **R2**: tenant graph exports and backup artifacts.
- **Workers Analytics Engine**: request, error, rate-limit, and async worker telemetry.
- **Cloudflare Agents MCP**: streamable HTTP MCP surface.
- **Queues + Workflows**: async source ingestion plus memory entity/relationship extraction.

## Deployment Shape

The default deployment shape is monolithic: API routes, Better Auth, hosted TanStack dashboard assets, and `/mcp` ship as one Worker. The build renders `apps/web/dist/client/index.html` from the TanStack server bundle, then Worker Assets serves it while API/auth/MCP paths remain Worker-first. MCP uses Cloudflare Agents' `createMcpHandler`; split it into a dedicated `McpAgent` Worker only if session-specific MCP state or separate operational scaling becomes necessary.
