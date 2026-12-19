# OpenMemory Roadmap

## Current Working Baseline

- Public GitHub repo is live at `andrew-bierman/openmemory`.
- Open-source launch scaffolding exists: AGPL-3.0 license, contribution guide,
  security policy, support policy, code of conduct, changelog, issue templates,
  PR template, and launch-readiness checklist.
- `apps/api` runs as a Cloudflare Worker with Elysia.
- Per-tenant memory graph storage works in SQLite-backed Durable Objects.
- Better Auth OAuth Provider exposes auth routes and OAuth/OIDC discovery.
- Drizzle defines the D1 auth/control-plane schema and generates migrations.
- `apps/web` is a TanStack Start app that can create, list, forget, and recall memories against the API.
- Production `/` serves the generated TanStack dashboard shell through
  Cloudflare Worker Assets while API, auth, MCP, health, login, consent, and
  discovery routes remain Worker-first.
- `packages/client` exposes the Eden Treaty client foundation.
- `packages/ui` contains shadcn-style shared UI primitives.
- `bun run verify` passes across Bun fmt, Bun check, canary Bun lint, Turbo,
  Vitest, and Wrangler-backed API integration tests.
- `bun run --cwd apps/web build` produces a production TanStack Start build.
- CI, manual deploy, manual live-smoke, manual release-qualification, and
  automated release-tagging workflows are defined in `.github/workflows`.
- Official MCP Registry metadata lives in root `server.json` pointing to
  `https://openmemory.biermancollective.com/mcp` and is checked by
  `bun run mcp:server-manifest:check`.
- High-level milestones are summarized in root `ROADMAP.md`.
- CI runs local type/build checks, Wrangler-backed integration tests, and local browser E2E against the TanStack dashboard.
- Cloudflare production resources are provisioned in the personal account:
  - D1 `openmemory-auth` bound as `AUTH_DB`
  - Vectorize `openmemory-vectors` bound as `MEMORY_VECTORS`
  - R2 `openmemory-exports` bound as `MEMORY_EXPORTS`
  - Queue `openmemory-source-ingestion` and dead-letter queue
    `openmemory-source-ingestion-dlq`
  - Workflow `openmemory-source-ingestion` bound as
    `SOURCE_INGESTION_WORKFLOW`
  - Queue `openmemory-memory-extraction` and dead-letter queue
    `openmemory-memory-extraction-dlq`
  - Workflow `openmemory-memory-extraction` bound as
    `MEMORY_EXTRACTION_WORKFLOW`
  - Workers Analytics Engine `openmemory_events` bound as
    `OPENMEMORY_ANALYTICS`
  - Worker secrets for `BETTER_AUTH_SECRET` and `BETTER_AUTH_URL`
- The API Worker is deployed at `https://openmemory.biermancollective.com`.
- Worker-hosted login, signup, consent, and dashboard flows use Better Auth session cookies.
- `apps/web` now has a polished hosted-dashboard direction with memory health metrics, capture cadence charts, memory-type distribution, hosted profile editing, onboarding empty states, admin settings, MCP setup, graph operations signals, and a library-backed Obsidian-style knowledge map over graph-shaped memory data.
- Opt-in production API E2E covers hosted UI response, Better Auth session,
  tenant readiness snapshots, graph recall, source ingestion, R2 export, OAuth
  PKCE, MCP `remember`, `recall`, `profile`, and `forget`.
- Opt-in browser E2E covers deployed login/signup, dashboard remember, refresh,
  recall, forget, browser-session readiness access, profile/workspace updates,
  team member invite/remove, dashboard-managed MCP OAuth client
  registration/disable, browser OAuth callback capture for MCP bearer-token
  exchange, seeded OAuth/MCP connection revocation, and confirmed account
  deletion.
- `/v1/sources` chunks longer source/document content, preserves source/chunk provenance metadata, indexes each chunk, and creates graph edges between adjacent chunks.
- `/v1/conversations` chunks AI chat transcripts by role-preserving turns,
  stores `conversationId` on each memory, preserves transcript message ranges in
  metadata, indexes each chunk, and creates graph edges between adjacent chunks.
- `/v1/sources/async` and `/v1/conversations/async` create durable ingestion
  jobs, buffer requests through Cloudflare Queues, and run the same
  graph/indexing pipeline through a Cloudflare Workflow.
- Memory create/update/source chunk ingestion enqueues extraction work that
  enriches entity metadata and adds relationship-specific graph edges.
- `packages/core` owns the canonical graph relationship taxonomy used by edge
  validation, the Durable Object graph store, the Eden client, integration
  tests, and the TanStack graph explorer.
- `/v1/graph/stats` exposes graph size counters, relationship distribution, and
  graph density; `/v1/graph/relationships` exposes the relationship catalog to
  clients.
- `/v1/readiness` exposes a tenant-scoped operational snapshot for graph,
  relationship, semantic-index, auth, MCP, binding, export, and rate-limit
  readiness without leaking secrets or memory contents.
- `docs/data-model.md` records the current D1, Durable Object, Vectorize, R2,
  Queue/Workflow, OAuth, MCP, and readiness data shape.
- Local Wrangler integration includes a moderate graph-scale recall smoke, and
  `bun run test:scale:local` runs a heavier bounded graph check with an
  overridable 220 to 1,000 memory size.
- Local benchmark and release-qualification runs emit JSONL benchmark evidence
  under `.tmp/benchmark-reports/`; the manual GitHub release workflow uploads
  those files as a `benchmark-reports` artifact.
- Recall candidates pass through a deterministic reranker that combines retrieval score, retrieval reason, importance, confidence, recency, and currentness. When `OPENMEMORY_RERANK_MODEL` is configured with the Workers AI binding, API and MCP recall can also apply a bounded Workers AI rerank pass over the top candidates with deterministic fallback.
- Authenticated users can create, list, and disable first-party public PKCE
  OAuth/MCP client registrations through `/v1/oauth/clients`; they can also
  list and revoke OAuth/MCP client grants through `/v1/oauth/connections`, and
  the TanStack MCP panel surfaces both registrations and grants.
- `docs/mcp.md` documents MCP discovery, tool surface, generic streamable HTTP config, local development, and connection revocation.
- `bun run test:mcp:sdk` dogfoods the MCP endpoint through the official
  TypeScript SDK `StreamableHTTPClientTransport` across named request profiles
  for the official SDK, MCP Inspector, Cursor, Claude-style clients, and
  ChatGPT-style connector clients.
- Local and live browser E2E also register OAuth clients with randomized
  localhost callback listeners, accept consent in the browser, exchange PKCE
  codes for MCP bearer tokens, and call MCP. Live browser E2E proves
  bearer-token MCP access; local browser E2E keeps the development tenant
  header for localhost MCP routing.
- Workers Analytics Engine captures `openmemory.request`,
  `openmemory.request_error`, rate-limit, 5xx, and async worker failure events,
  with saved SQL in `docs/observability-queries.sql` and executable threshold
  checks in `bun run observability:alerts`.
- The `Live Smoke` workflow runs hourly against production as the alpha alert
  path for API, auth, readiness, MCP, and hosted UI regressions.
- A Cloudflare Cron Trigger runs every 15 minutes in the Worker, checks
  `/health` and MCP OAuth protected-resource metadata, writes
  `openmemory.scheduled_health`, and can dispatch failure alerts through
  `OPENMEMORY_ALERT_WEBHOOK_URL`, `OPENMEMORY_ALERT_EMAIL_ENDPOINT`, or
  PagerDuty Events API v2 via `OPENMEMORY_ALERT_PAGERDUTY_ROUTING_KEY`.
- The scheduled CI `Analytics Engine threshold check` job runs every 15 minutes when Cloudflare
  analytics secrets are configured and fails on request-error, 5xx, rate-limit,
  graph/RAG latency, or async worker failure threshold breaches.
- `/v1/exports` serializes a tenant graph and writes JSON backups to R2 when `MEMORY_EXPORTS` is configured.
- `/v1/imports/preview` validates replace or merge imports and reports incoming
  counts, existing graph counts, duplicate IDs, changed fields, new IDs, and
  expected impact without mutating tenant graph data.
- `/v1/imports` imports a validated OpenMemory graph export into a tenant as
  either a destructive `replace` or additive `merge`, supports explicit
  duplicate-memory overwrite or deterministic semantic merge, then re-indexes
  active imported, overwritten, or synthesized merged memories.
- `/v1/index/repair` deletes stale tenant-scoped vectors for superseded,
  historical, or forgotten graph records before re-upserting every active latest
  tenant memory through the embedding and Vectorize indexing path.
- `DELETE /v1/tenant` hard-deletes the resolved tenant's Durable Object graph
  data after explicit tenant confirmation and best-effort deletes matching
  Vectorize ids and tenant-scoped R2 exports.
- `DELETE /v1/account` lets authenticated users delete their account after
  confirming email and tenant id; it purges graph data, Vectorize ids,
  tenant-scoped R2 exports, and user-owned auth/workspace/OAuth rows.
- `/v1/account` exposes session-backed account, workspace, and team member
  management backed by Drizzle/D1.
- The TanStack admin panel exposes a confirmed account deletion danger zone for
  hosted sessions.
- The TanStack admin panel can sign in, rename a hosted workspace, invite or
  remove workspace members, manage runtime settings, and revoke MCP OAuth
  grants.
- Local recall benchmark coverage includes larger MemoryBench-style golden cases across people, decisions, preferences, source chunks, graph expansion, operations, MCP, UI, and distractors.
- `bun run benchmark:import` converts JSON or JSONL MemoryBench-style fixtures
  into OpenMemory graph export payloads for local restore/import evaluation.
- Local graph performance coverage exercises a 220-memory tenant graph, and the
  dashboard exposes graph operations status from active node and edge density
  signals.
- The `Live Production Benchmark` workflow runs a bounded synthetic hosted
  graph benchmark, writes JSONL recall-latency evidence, and uploads it as a
  GitHub Actions artifact for production comparison. It also restores only
  small, current-run JSONL evidence from recent successful benchmark artifacts
  outside the uploaded report directory, then uploads a markdown trend summary
  with latest, average, best, worst, threshold, and run-over-run deltas.
- `scripts/setup-cloudflare.sh` documents and automates resource creation for a fresh account.
- `infra/cloudflare/r2-lifecycle.json` and `bun run setup:r2-lifecycle`
  configure the R2 export bucket to expire tenant graph exports after 90 days.

## Not Fully Solved Yet

- Browser auth and dashboard need production feedback:
  - deployed API routes reject header tenant mode by design
  - local development still supports tenant headers for tests and fast iteration
  - the TanStack app now has real account, profile editing, onboarding, team
    management, shadcn-style dashboard surfaces, charts, a wide graph explorer,
    and hosted browser smoke coverage for profile/team/OAuth admin flows, but
    still needs broader hosted user feedback on navigation
- RAG quality is still alpha-grade:
  - optional Workers AI reranking exists behind explicit configuration, but
    model choice, thresholds, and latency/cost budgets still need production
    trace review before broad hosted launch.
- Graph/RAG production review is tracked in
  `config/rag-production-review.json`; the normal status check is CI-safe, and
  the strict gate remains pending until semantic RAG trace review and rerank
  threshold review evidence is recorded.
- Graph performance has larger local smoke coverage, release benchmark
  artifacts, graph-specific product signals, relationship diagnostics,
  production request telemetry, a recurring hosted synthetic benchmark, and
  accepted hosted benchmark trend summaries for alpha readiness.
- Graph restore supports preview, whole-tenant replace, additive merge,
  explicit duplicate overwrite recovery, and deterministic semantic merge of
  two changed memory records.
- GitHub Actions are configured. Cloudflare Git/Workers Builds should be the
  preferred deploy path; the manual GitHub deploy workflow remains a fallback
  and needs a scoped `CLOUDFLARE_API_TOKEN` repository secret.
- Optional GitHub and Google login provider readiness is visible in
  `/v1/readiness`; hosted social login is disabled for alpha and still requires
  installing real OAuth app client IDs and secrets before re-enabling.
- Hosted GitHub and Google sign-in dogfooding is tracked in
  `config/social-oauth-dogfood.json`; the normal status check is CI-safe, and
  the strict gate is disabled until `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`,
  `GOOGLE_CLIENT_ID`, and `GOOGLE_CLIENT_SECRET` are installed and sign-in
  evidence is recorded.
- Real MCP Inspector, Cursor, Claude, and ChatGPT vendor-surface dogfooding is
  tracked in `config/mcp-vendor-dogfood.json`; the normal status check is
  CI-safe, MCP Inspector has passed, and the strict gate remains pending until
  Cursor, Claude, and ChatGPT evidence is recorded.
- Repository public-launch operations are complete: Discussions, topics/about
  metadata, public visibility, and the first tagged alpha release are live.
- Launch copy and first-feedback triage guidance live in
  `docs/launch-announcement.md`.

## Next Implementation Tracks

1. Auth hardening
   - Expand hosted navigation polish from product feedback.
   - Keep `x-openmemory-user-id` only for local development and tests.
   - Install GitHub and Google OAuth app secrets, mark both providers required
     in `config/social-oauth-dogfood.json`, update hosted sign-in evidence, and
     run `bun run social-oauth:check` or the strict `Social OAuth Dogfood`
     workflow before declaring hosted social login complete.

2. MCP production flow
   - Manually test full interactive OAuth callback flows in Cursor, Claude, and
     ChatGPT connector surfaces before broad hosted launch; MCP Inspector CLI
     dogfooding and the generic browser callback redirect/token exchange path
     are now covered.
   - Update `config/mcp-vendor-dogfood.json` with evidence from those runs and
     run `bun run mcp:vendor-dogfood:check` or the strict `MCP Vendor Dogfood`
     workflow before declaring hosted vendor compatibility complete.
   - First-party OAuth client registration/management exists in the dashboard;
     keep hardening it from real Cursor, Claude, ChatGPT, and MCP Inspector setup feedback.

3. RAG pipeline
   - Expand transcript connectors from first-party API/UI ingest into productized
    imports for specific AI chat surfaces.
   - Improve extraction quality with Workers AI once deterministic extraction
     has enough production traces to evaluate.
   - Store embeddings in Vectorize for every chunk and tune stale-index
     thresholds from production diagnostics.
   - Tune deterministic reranking and the optional Workers AI reranker from
     benchmark artifacts and production traces.
   - Use `bun run benchmark:import` when evaluating external MemoryBench-style
     corpora.
   - Review hosted benchmark trend summaries across production deploys and tune
     graph/RAG thresholds from observed trends.
   - Update `config/rag-production-review.json` with hosted graph benchmark
     trend, semantic RAG trace review, and rerank threshold review evidence, then
     run `bun run rag:production-review:check` or the strict
     `RAG Production Review` workflow before declaring graph/RAG production
     posture complete.

4. Web app expansion
   - Expand hosted navigation polish from alpha feedback.
   - Keep the hosted TanStack Start UI as a companion dashboard/control plane; the API and MCP integrations remain the primary product surfaces.
   - Use shadcn dashboard templates, defaults, and theme tokens as the baseline; defer Apple/SwiftUI-specific styling until the product structure is stronger.
   - Expand charts for recall quality, memory growth, stale/superseded memories,
     indexing health, MCP usage, and graph operation latency.
   - Continue hardening the `react-force-graph` explorer and evaluate Sigma.js + Graphology, Reagraph, or React Flow only if graph size and layout requirements outgrow the current approach.
   - Expand browser coverage when new hosted account, team, OAuth, or graph
     workflows are added.

5. CI and deployment
   - Connect Cloudflare Git/Workers Builds to `main`.
   - Keep GitHub CI as quality gate.
   - Use `bun run release:validate` or the manual `Release Qualification`
     workflow before tagging a public alpha.
   - Keep hourly live-smoke passing against production after deploys.
   - Add Cloudflare Notifications or another dedicated Analytics Engine
     threshold destination when broader routing is needed outside GitHub
     Actions.
   - Add a scoped `CLOUDFLARE_API_TOKEN` repository secret only if we keep the GitHub manual deploy fallback.

6. Open-source launch operations
   - Use `docs/launch-announcement.md` for public launch copy and first-feedback
     triage.
   - Convert recurring public feedback into labeled issues and roadmap updates.
