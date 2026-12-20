# OpenMemory Features

- Multi-user memory isolation through Durable Object names.
- SQLite-backed memory graph per tenant with nodes, edges, entities, metadata, tags, confidence, importance, currentness, validity windows, and supersession.
- Canonical typed graph relationship taxonomy shared by the API, Durable Object graph store, Eden client, stats, tests, and web explorer.
- Memory create, read, update, soft-forget, search, profile, context, graph neighbors, graph stats, source ingestion, conversation transcript ingestion, R2 export, graph restore, and Vectorize repair APIs.
- Chunked source/document ingestion with source and chunk provenance.
- Async source and conversation ingestion jobs backed by Cloudflare Queues, Workflows, and the tenant Durable Object job ledger.
- Async entity and relationship extraction workers that enrich memory metadata and add relationship-specific graph edges.
- Deterministic recall reranking that combines retrieval score, reason, confidence, importance, recency, and currentness.
- Optional semantic candidate retrieval through Workers AI embeddings and Cloudflare Vectorize.
- Optional Workers AI reranking for API and MCP recall when `OPENMEMORY_RERANK_MODEL` is configured.
- Semantic index diagnostics that report expected current vectors, stale vector candidates, sampled missing vectors, sampled stale vectors, and repair recommendations.
- Better Auth passwordless email OTP routes, OAuth 2.1/OIDC discovery, dynamic client registration, dashboard-managed public PKCE MCP clients, JWT/JWKS-backed resource tokens, and optional GitHub/Google login providers.
- Session-backed workspace and team member management backed by Drizzle/D1 with explicit per-version read-only sharing.
- Confirmed account and tenant deletion paths for graph purge, Vectorize cleanup, R2 export cleanup, and user-owned auth/workspace/OAuth control-plane rows.
- Streamable HTTP MCP endpoint with `remember`, `recall`, `profile`, and `forget` tools (plus shared team workspace tools when `memory:shared:read` is granted).
- Authenticated OAuth/MCP client registration management, connection listing, and grant revocation.
- Worker-hosted TanStack Start dashboard for capture, recall, forgetting, team sharing, and local inspection. The Memories table pages, searches, filters (type, status) and sorts on the server with infinite scroll, keeping filters in the URL; the Brain streams memory and edge pages progressively behind an explicit, user-adjustable node cap.
- Wrangler-backed integration tests and optional Docker reproduction.
