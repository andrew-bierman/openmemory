# OpenMemory Engineering Roadmap

This is the authoritative, honest roadmap for OpenMemory. It reflects what actually runs in code today and organizes upcoming work into **Now**, **Next**, and **Later**.

For the underlying 2025–2026 memory research and trade-off analysis, see [`docs/research/frontier-memory-architectures.md`](research/frontier-memory-architectures.md) and [`docs/research/dreaming-and-memory-consolidation.md`](research/dreaming-and-memory-consolidation.md).

---

## Shipped Baseline (Verified in Code)

- **Single-Worker Cloudflare runtime (`openmemory-api`)**: Elysia API, Better Auth + OAuth 2.1 PKCE provider, streamable HTTP MCP endpoint (`/mcp`), and TanStack Start dashboard assets served from one Worker (`wrangler.jsonc`).
- **Authentication**: GitHub OAuth (when `GITHUB_CLIENT_ID`/`GITHUB_CLIENT_SECRET` are set; optional Google OAuth too) + Passwordless Email OTP via Cloudflare Email Service (`send_email` binding `EMAIL` directly on `openmemory-api`). Password login is disabled server-side; production rejects header-tenant routing.
- **D1 Control Plane**: Drizzle ORM schema (`apps/api/src/db/schema.ts`) and schema-only Drizzle Kit migrations (`apps/api/drizzle/`), applied to production via CI migration gates with ordering and D1 Time Travel recovery verification.
- **Per-Tenant Durable Object Graph**: SQLite-backed `MemoryGraph` DO per user with typed memories (`fact`, `preference`, `decision`, `episode`, `insight`, `profile`), canonical relationship taxonomy (`packages/core`), soft-forget/supersession, R2 exports, validated merge/replace imports, confirmed tenant/account deletion, named + automatic R2 snapshots, bulk forget by id behind a safety snapshot (`POST /v1/memories/forget`), and isolated sandbox forks with promote ([snapshots-and-sandboxes.md](snapshots-and-sandboxes.md)). The dashboard has a sidebar graph switcher (`?sandbox=<id>`), a `/history` snapshot timeline with restore, and Undo toasts for every safety snapshot.
- **Semantic & Async Pipelines**: Workers AI embeddings + Vectorize tenant-scoped vector indexing with `/v1/index/repair`, document/conversation chunking (`/v1/sources`, `/v1/conversations`), and Cloudflare Queues + Workflows for async ingestion and entity extraction.
- **Streamable HTTP MCP Surface (12 tools)**:
  - Personal tools: `remember`, `recall`, `profile`, `forget` (`memory:read`, `memory:write`)
  - Snapshot tools: `snapshot_list` (`memory:read`), `snapshot_create` (`memory:write`)
  - Dreaming tools: `dream_list` (`memory:read`), `dream` (`memory:write`)
  - Shared workspace read-only tools: `shared_workspaces`, `shared_list`, `shared_read`, `shared_search` (`memory:shared:read`)
  - Resources & prompts: `openmemory://profile`, `openmemory://recent`, and `context` prompt
  - Official MCP Registry manifest in `server.json` validated by `bun run mcp:server-manifest:check`
- **Multi-Tenant Tiers & Observability**: Code-level `free` / `pro` quotas (`@openmemory/core` `PLAN_LIMITS`), Workers Analytics Engine request/error telemetry (`bun run observability:alerts`), 15-minute Cron health monitor, and local Wrangler + Playwright E2E test suites.

---

## Now

High-leverage foundational reliability, UI, and zero-LLM memory architecture work:

### 1. Rock-Solid Auth & Onboarding
- Deliver seamless production sign-in via **GitHub OAuth + Passwordless Email OTP (`send_email`)** on the single `openmemory-api` Worker (zero split `openmemory-auth-email` worker).
- Tighten first-run onboarding from login through initial memory capture and MCP client setup, verified with real local Playwright E2E coverage (no header-tenant masking on OAuth callback verification).

### 2. Drizzle & CI-Only Production Migration Gates
- Keep `apps/api/src/db/schema.ts` as the single source of truth for D1 with Drizzle Kit **schema-only** migrations (`apps/api/drizzle/`) and **zero data seeding in migrations**.
- Apply production D1 migrations exclusively through CI workflows after migration-order verification and Cloudflare D1 Time Travel recovery-point confirmation.

### 3. API Security & Vectorize Sync Hardening
- Maintain strict auth-before-validation on all `/v1/*` and `/mcp` routes, strict CORS origin allowlisting, and framing protection (`X-Frame-Options: DENY`, `Content-Security-Policy: frame-ancestors 'none'`) across `/`, `/login`, and `/consent`.
- Keep Vectorize deletions and re-indexing synchronized with memory updates, supersessions, soft-forgets, imports, and account purges so stale vectors do not leak into semantic recall.

### 4. shadcn TanStack Start UI + Real Eden RPC + 2D/3D Brain + Memory Lab
- Migrate dashboard data flows onto the typed `@openmemory/client` **Eden RPC** client with clean shadcn UI primitives.
- Build the interactive **2D/3D Brain UI** backed by live tenant graph data:
  - **Time-Travel Scrubber** over bi-temporal memory intervals
  - **Live Spreading Activation** animating query seeds and 2-hop PPR paths
  - **Node Size / Glow / Halo** encoding ACT-R activation, FadeMem freshness, and MemRL Q-utility
  - **3 Brain Regions** spatial layout (Semantic, Episodic, Procedural)
- Build the **Config-Driven Memory Lab** so operators and users can adjust retrieval weights, decay constants, PPR damping, and toggle experimental features with live rank breakdowns and benchmark comparisons. **Shipped:** result limit, history, weights, hop depth, decay and Brain settings, and a trace of what each recall sent and got back. **Remaining:** the rerank, consolidation, enabled types and default tags settings are not read yet (the Lab lists them as "Saved, not used yet"), PPR damping has no setting, and lens comparison takes only the result limit from the Lab.

### 5. 5-Slice Benchmarks & Zero-LLM Frontier Memory Upgrades
All items run at **0 hot-path LLM tokens** inside the tenant DO + existing Vectorize index (full design in [`docs/research/frontier-memory-architectures.md`](research/frontier-memory-architectures.md)):
- **5-Slice Deterministic Local Benchmark Harness**: LongMemEval / MemoryAgentBench-inspired local suite comparing OpenMemory's hybrid recall against a naïve vector-only RAG baseline across (1) single-hop factual/lexical, (2) 2-hop multi-hop associative, (3) temporal supersession/contradiction, (4) abstention/distractor resistance, and (5) procedural/preference consistency.
- **Bi-Temporal Knowledge Graph** (Zep / Graphiti `arXiv:2501.13956`): `valid_from`/`valid_until` intervals + `asOf` point-in-time recall + non-destructive invalidation.
- **DO-Local SQLite FTS5 BM25 + 2-Hop HippoRAG PPR** (`arXiv:2502.14802`): replace `LIKE` scans with transactional SQLite FTS5 BM25 fused with Vectorize candidates and sparse 2-hop Personalized PageRank over typed graph edges.
- **ACT-R Activation + FadeMem Differential Decay (`arXiv:2601.18642`) + MemRL Runtime Q-Utility (`arXiv:2601.03192`)**: access-history power-law activation, type-specific decay rates, and online utility EMA without model fine-tuning.
- **Tri-Memory Architecture** (LangMem / Mem^p `arXiv:2508.06433` / AWM): add `procedure` memory type and expose `openmemory://procedures` over MCP.
- **Experiment (flagged off by default)**: zero-LLM Vectorize top-$k$ auto-linking (A-MEM `arXiv:2502.12110` hybrid), promoted only if the 5-slice benchmark shows net gains without abstention regressions.

---

## Next

Pro-tier intelligence, operator tooling, and real-world MCP ecosystem verification:

### 1. Pro Opt-In Dreaming Consolidation (`MemoryConsolidationWorkflow`)
- Per-tenant Durable Object `alarm()` debounced behind a dirty-write threshold (`>= 25` unconsolidated writes), cooldown (`>= 6h`), and daily cap (`<= 4` runs/day) — **zero idle spend and strictly off the `free` tier**.
- Combines **Letta `MemFS` reversible diffs** with **Hindsight `reflect` (`arXiv:2512.12818`)** grounded synthesis: emits cited `insight`/`profile` memories (`derives` edges) and implicit contradiction invalidations (`updates` edges) without hard-deleting source memories.
- **Shipped:** on-demand dreaming in the dashboard, inside a lens or over everything, that leaves stored memories as they are ([api.md](api.md#dreaming)). Scheduled runs remain.
- Surfaces a **Dream Journal** in the dashboard with provenance links, token spend, and **one-click Undo**.

### 2. Cloudflare Access Operator Admin Panel
- Zero-trust operator console gated by Cloudflare Access JWT verification (strictly for operators; customer auth stays on Better Auth).
- Enables manual `free <-> pro` workspace tier promotion/demotion with audit trails, cross-tenant quota and Vectorize drift inspection, and Dream Journal cost monitoring.
- **API shipped:** `/v1/operator/{me,tenants,tenants/:id/plan,tenants/:id/usage,audit}` with RS256 Access JWT verification, a break-glass operator secret, fail-closed defaults, and typed `@openmemory/client` helpers; `tenants/:id/usage` reports one tenant's quota usage against its effective plan and its Vectorize drift. Remaining: the `/operator` web console and Dream Journal cost views.

### 3. Real MCP Client Dogfooding & Registry Distribution
- Complete interactive OAuth 2.1 PKCE + 10-tool verification against production in **Claude Code**, **Cursor**, **Codex**, and **Gemini CLI** (building on local SDK smoke and MCP Inspector CLI coverage).
- Publish and maintain directory listings (Official MCP Registry via `server.json`, Smithery, Glama) once interactive client dogfooding is complete.

---

## Later

Ecosystem breadth once the core memory engine, Brain UI, and Pro consolidation are battle-tested:

### 1. Capture Connectors
- Productized importers and sync adapters for external AI chat histories, coding sessions, markdown vaults, and knowledge bases feeding `/v1/sources` and `/v1/conversations` with full provenance.

### 2. Multi-Workspace Collaboration
- Expand explicit read-only workspace sharing into richer team discovery, scoped shared-memory search, and collaborative curation workflows while keeping every user's personal Durable Object graph strictly isolated.
