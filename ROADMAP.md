# OpenMemory Roadmap

OpenMemory is open-source, Cloudflare-native memory infrastructure for AI tools and MCP clients.

**Current status:** Alpha. The hosted API, streamable HTTP MCP endpoint (`https://openmemory.biermancollective.com/mcp`), per-user Durable Object memory graph, and companion dashboard work. Hosted social login (GitHub and Google) is disabled for alpha, and real interactive OAuth dogfooding for Cursor, Claude, and ChatGPT remains open before a broad self-serve launch.

## Shipped Foundation

- **Per-user graph memory:** SQLite-backed Durable Object per user with facts, preferences, decisions, episodes, insights, profile entries, and typed graph relationships.
- **Multi-tenant tiers & quotas:** Open self-serve multi-tenant sign-up with isolated per-user workspaces, code-level `free`/`pro` quotas (storage, daily UTC writes/recalls/exports, RPM, OAuth clients, workspace seats, Workers AI rerank, async ingestion), operator promotion via `OPENMEMORY_PRO_EMAILS` / D1, and a GitHub issue upgrade CTA (`OPENMEMORY_SUPPORT_REPO`).
- **Hybrid recall:** Keyword, graph-traversal, and Vectorize/Workers AI semantic recall with deterministic reranking and opt-in Workers AI reranking.
- **Streamable HTTP MCP + OAuth:** `remember`, `recall`, `profile`, and `forget` tools, `openmemory://profile` and `openmemory://recent` resources, and the `context` prompt over OAuth 2.1 PKCE.
- **Ingestion & extraction:** Document and chat transcript chunking with provenance metadata, plus Cloudflare Queues and Workflows for async ingestion and entity/relationship extraction.
- **Data ownership:** Graph export to R2, validated merge/replace import preview and restore, Vectorize index repair, and confirmed tenant/account deletion.
- **Companion dashboard & operations:** TanStack Start dashboard served via Worker Assets, Workers Analytics Engine telemetry, Cron health checks, and automated local/live qualification gates.

## Active Milestones

### 1. Release & MCP Registry Distribution (`#118`)

- Cut current GitHub Releases via the automated `.github/workflows/release.yml` workflow so `/releases/latest` stays up to date after qualification passes.
- Maintain Official MCP Registry metadata in [`server.json`](server.json) pointing to `https://openmemory.biermancollective.com/mcp` and validate it in CI (`bun run mcp:server-manifest:check`).
- Publish external directory listings (Official MCP Registry, Smithery, Glama) and evaluate one-click Cloudflare self-host deployment once hosted auth and vendor dogfood gates are ready.

### 2. MCP Client Vendor Dogfooding

- Complete real interactive OAuth callback dogfooding against `https://openmemory.biermancollective.com/mcp` in Cursor, Claude, and ChatGPT (MCP Inspector CLI dogfooding has already passed).
- Record proof in [`config/mcp-vendor-dogfood.json`](config/mcp-vendor-dogfood.json) and pass the strict `bun run mcp:vendor-dogfood:check` gate.

### 3. Auth Hardening & Hosted Sign-In

- Complete production email OTP rollout and preserve strict session/OAuth isolation (production rejects local tenant headers by design).
- Install GitHub and Google OAuth app credentials when re-enabling hosted social login, record evidence in [`config/social-oauth-dogfood.json`](config/social-oauth-dogfood.json), and pass `bun run social-oauth:check`.

### 4. RAG & Extraction Quality

- Complete semantic RAG trace review and rerank threshold/latency review in [`config/rag-production-review.json`](config/rag-production-review.json) and pass `bun run rag:production-review:check`.
- Expand transcript connectors and tune Workers AI extraction and reranking from production traces and hosted benchmark trends.

### 5. Companion Dashboard & Operations

- Refine authenticated dashboard navigation and graph explorer ergonomics from early-adopter feedback.
- Expand charts for recall quality, memory growth, indexing health, MCP usage, and graph latency.
- Keep Cloudflare Workers Builds connected to `main` with hourly live smoke and 15-minute Analytics Engine threshold checks.

## Detailed Docs

- Full engineering baseline and track details: [docs/roadmap.md](docs/roadmap.md)
- Release qualification & tagging workflow: [docs/release-qualification.md](docs/release-qualification.md)
- Evidence-based launch checklist: [docs/launch-readiness.md](docs/launch-readiness.md)
- Notable changes: [CHANGELOG.md](CHANGELOG.md)
