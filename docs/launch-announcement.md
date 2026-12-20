# OpenMemory `v0.3.0` Release Notes

OpenMemory is an open-source, Cloudflare-native memory graph for AI tools and
MCP clients — built to run on a single Cloudflare Worker with zero hot-path LLM
tokens.

AI memory should not be trapped inside one closed chat product. OpenMemory gives
developers a hosted and self-hostable memory service that saves, searches,
evolves, and traverses personal or shared workspace context through a typed HTTP
API, an interactive web dashboard, and an OAuth 2.1 Streamable HTTP MCP server.

## What ships in `v0.3.0`

- **Single-Worker Cloudflare runtime (`openmemory-api`)** serving Elysia REST
  `/v1/*`, Better Auth, Streamable HTTP `/mcp`, and the TanStack Start
  dashboard from `https://openmemory.biermancollective.com`.
- **Per-tenant Durable Object SQLite graph (`MemoryGraph`)** with typed
  memories (`fact`, `preference`, `decision`, `episode`, `insight`, `profile`,
  `procedure`), 12 canonical edge relationships, soft forgetting, R2 exports,
  merge/replace import preview, and confirmed account deletion.
- **Frontier Memory Phase 1 (0 hot-path LLM tokens)**:
  - Bi-temporal `validFrom`/`validUntil`/`supersededAt` intervals and `asOf`
    point-in-time recall.
  - Edge-local SQLite FTS5 BM25 fused with Vectorize semantic search and
    bounded 2-hop HippoRAG Personalized PageRank (PPR).
  - ACT-R activation, FadeMem type-aware differential decay, and MemRL runtime
    Q-utility feedback (`POST /v1/memories/:id/feedback`).
  - Tri-Memory `procedure` memories exposed via `openmemory://procedures`.
  - Deterministic 5-slice local benchmark (`bun test apps/api/test/frontier-benchmark.test.ts`).
- **Zero-LLM Semantic Auto-Linking & Pro Reversible AI Dreaming**:
  - Vectorize cosine neighbor `similar_to` auto-linking behind a benchmark-gated
    flag.
  - Pro-tier debounced `MemoryConsolidationWorkflow` with a reversible
    Approve/Undo Dream Journal.
- **Interactive 2D/3D Brain Visualizer & Config-Driven Memory Lab** on a rebuilt
  shadcn `sidebar-07` TanStack Start dashboard.
- **Passwordless Authentication & OAuth 2.1 MCP**:
  - 1-click GitHub OAuth plus passwordless Email OTP via Cloudflare Email
    Service (`send_email`) — password login is disabled server-side.
  - Streamable HTTP `/mcp` with RFC 7591 Dynamic Client Registration, PKCE,
    8 tools (`remember`, `recall`, `profile`, `forget`, `shared_workspaces`,
    `shared_list`, `shared_read`, `shared_search`), 3 resources
    (`openmemory://profile`, `openmemory://recent`, `openmemory://procedures`),
    and the `context` prompt.
- **Bulk Import CLI, Multi-Tenant Quotas & Operator Admin API**:
  - Resumable OAuth import CLI (`bun run memory:import`) with Atuin/GitHub
    backfill support and batch undo.
  - `free` / `pro` quotas (`PLAN_LIMITS`) and zero-trust Cloudflare Access
    Operator Admin API (`/v1/operator/*`).
- **Marketplace & Self-Host Distribution**:
  - Official MCP Registry (`server.json`), Glama (`glama.json`), Smithery
    (`smithery.yaml`), and account-agnostic self-hosting manifest
    (`wrangler.selfhost.jsonc`).

## Try it

- Hosted app: <https://openmemory.biermancollective.com>
- MCP endpoint: `https://openmemory.biermancollective.com/mcp`
- Repository: <https://github.com/andrew-bierman/openmemory>
- Releases: <https://github.com/andrew-bierman/openmemory/releases/latest>
- Quickstart & 100% local mode: [README](../README.md)
- MCP setup: [mcp.md](mcp.md)
- Marketplace & self-host guide: [marketplace.md](marketplace.md)
- Self-hosting & deployment: [deployment.md](deployment.md)
- Operations runbook: [operations.md](operations.md)

## Feedback we want first

- Interactive OAuth 2.1 MCP client compatibility across Claude Code, Cursor,
  Codex, Gemini CLI, ChatGPT, and other Streamable HTTP hosts.
- Self-hosting ergonomics using `wrangler.selfhost.jsonc` across D1, Vectorize,
  R2, Queues, Workflows, and OAuth provider setup.
- Recall quality and benchmark feedback on bi-temporal `asOf`, 2-hop PPR, and
  Memory Lab presets.
- Security or privacy reports in auth, tenant isolation, exports, deletion, or
  operator access controls.
