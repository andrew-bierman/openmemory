<div align="center">

<img src="docs/assets/openmemory-mark.svg" alt="OpenMemory logo" width="64" height="64" />

# OpenMemory

**Portable, Cloudflare-native graph memory for AI agents and MCP clients — zero hot-path LLM tokens.**

One personal and team knowledge graph across **Claude, Cursor, Codex, Antigravity (`agy`), ChatGPT, VS Code, Windsurf, and the web** — with full JSON export/import, a typed SDK, and open MCP.

<p>
  <a href="https://github.com/andrew-bierman/openmemory/actions/workflows/ci.yml"><img src="https://github.com/andrew-bierman/openmemory/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-18181b" alt="License: AGPL-3.0" /></a>
  <img src="https://img.shields.io/badge/runtime-Cloudflare%20Workers-f38020" alt="Runtime: Cloudflare Workers" />
  <img src="https://img.shields.io/badge/protocol-MCP%20OAuth%202.1-4f46e5" alt="Protocol: MCP OAuth 2.1" />
  <img src="https://img.shields.io/badge/toolchain-Bun%20%2B%20TypeScript-09090b" alt="Toolchain: Bun + TypeScript" />
</p>

<p>
  <a href="https://openmemory.biermancollective.com"><strong>Live Hosted App</strong></a>
  &nbsp;·&nbsp;
  <a href="#three-ways-to-run">3 Ways to Run</a>
  &nbsp;·&nbsp;
  <a href="#connect-in-10-seconds">Connect MCP</a>
  &nbsp;·&nbsp;
  <a href="#architecture">Architecture</a>
  &nbsp;·&nbsp;
  <a href="#the-science-behind-openmemory">The Science</a>
  &nbsp;·&nbsp;
  <a href="#deterministic-benchmarks">Benchmarks</a>
  &nbsp;·&nbsp;
  <a href="#extensible-platform-coming-next">Extensibility</a>
  &nbsp;·&nbsp;
  <a href="docs/roadmap.md">Roadmap</a>
</p>

</div>

---

Every AI tool builds its own walled-off memory silo. Switch from Claude Code to Cursor or Codex, and your decisions, coding preferences, and operational playbooks disappear.

**OpenMemory** gives you a single, portable memory graph you actually own. Each tenant runs inside an isolated **SQLite-backed Cloudflare Durable Object** (`MemoryGraph`) with full-text BM25 search, 2-hop graph traversal, bi-temporal history, and Vectorize semantic recall — served alongside a TanStack Start dashboard and OAuth 2.1 MCP endpoint from **one Cloudflare Worker**.

## Showcase

<p align="center">
  <img src="docs/assets/screenshot-dashboard.png" alt="OpenMemory Memories and Recall Dashboard" width="100%" />
  <br />
  <em>Memories &amp; Recall Dashboard — shadcn sidebar shell, graph KPIs, filterable memory table, and live hybrid context panel.</em>
</p>

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/assets/screenshot-brain.png" alt="OpenMemory 2D and 3D Interactive Brain Visualizer" width="100%" />
      <p align="center"><em><strong>Interactive 2D/3D Brain Visualizer (Beta)</strong> — typed graph nodes, relationship inspector, and bi-temporal Time-Travel scrubber.</em></p>
    </td>
    <td width="50%" valign="top">
      <img src="docs/assets/screenshot-memory-lab.png" alt="OpenMemory Config-Driven Memory Lab" width="100%" />
      <p align="center"><em><strong>Config-Driven Memory Lab (Beta)</strong> — retrieval presets, decay curves, and live hybrid scoring controls.</em></p>
    </td>
  </tr>
</table>

---

## Three Ways to Run

| Mode | Best For | Command / Entry Point | Requirements |
| :--- | :--- | :--- | :--- |
| **1. Hosted (10 seconds)** | Instant personal or team memory across all MCP clients | [`openmemory.biermancollective.com`](https://openmemory.biermancollective.com) | **1-click GitHub OAuth** (or passwordless Email OTP) |
| **2. 100% Local** | Offline hacking, privacy-first local graph, zero cloud accounts | `bun install && bun run db:migrate:local && bun run dev` | Bun ≥ 1.4.4 only — **zero Cloudflare login, zero API keys** |
| **3. Self-Host on Cloudflare** | Full ownership on your own Cloudflare Workers account | [`wrangler.selfhost.jsonc`](wrangler.selfhost.jsonc) + `bun run setup:cloudflare && bun run deploy` | Cloudflare account (Workers, DO SQLite, D1, Vectorize, R2) |

Local mode boots the real SQLite Durable Object (`MemoryGraph` with FTS5 BM25, 2-hop PPR, and bi-temporal `asOf`), the TanStack Start web UI, and the local Streamable HTTP MCP endpoint via `wrangler dev --local` — and works cleanly with [`portless`](https://github.com/vercel-labs/portless) for worktree-friendly `.localhost` URLs.

---

## Connect in 10 Seconds

Hosted endpoint: `https://openmemory.biermancollective.com/mcp`

OpenMemory implements **OAuth 2.1 PKCE** with **RFC 7591 Dynamic Client Registration (DCR)** and **1-click GitHub OAuth** sign-in. Compatible MCP clients discover metadata automatically, register themselves on first connect, and open your browser to approve scopes — **zero manual OAuth client setup, zero passwords, zero static API keys**.

### Universal (`add-mcp`)

```sh
npx add-mcp https://openmemory.biermancollective.com/mcp
```

### Claude Code

```sh
claude mcp add --transport http openmemory https://openmemory.biermancollective.com/mcp
```

### Codex CLI

```sh
codex mcp add openmemory --url https://openmemory.biermancollective.com/mcp
```

### Cursor (`~/.cursor/mcp.json`)

```json
{
  "mcpServers": {
    "openmemory": {
      "url": "https://openmemory.biermancollective.com/mcp"
    }
  }
}
```

Works with **Antigravity (`agy`)**, **ChatGPT**, **VS Code**, **Windsurf**, and **Gemini CLI** too. Full OAuth discovery URLs, scopes, and client recipes live in [docs/mcp.md](docs/mcp.md).

### MCP Surface (8 Tools · 3 Resources · 1 Prompt)

- **Personal Graph Tools** (`memory:read`, `memory:write`): `remember`, `recall`, `profile`, `forget`
- **Shared Workspace Tools** (`memory:shared:read`, read-only explicit grants — personal graphs never merge): `shared_workspaces`, `shared_list`, `shared_read`, `shared_search`
- **Resources**: `openmemory://profile`, `openmemory://recent`, `openmemory://procedures`
- **Prompt**: `context` (profile + ranked hybrid recall for a task)

---

## Live Today (Beta) vs. Next on Roadmap

| Capability | Status | Details |
| :--- | :---: | :--- |
| **1-Click GitHub OAuth + Passwordless Email OTP** | **Live** | Better Auth on D1 + Cloudflare `send_email`; zero passwords stored |
| **Streamable HTTP MCP + OAuth 2.1 DCR** | **Live** | 10 tools, 3 resources, 1 prompt, PKCE + `grant_version` revocation |
| **Per-Tenant SQLite DO Graph + Typed Edges** | **Live** | 12 canonical edge types (`updates`, `depends_on`, `supports`, `uses`, `derives`, etc.) |
| **Bi-Temporal `asOf` Time-Travel** | **Beta** | `validFrom`, `validUntil`, `supersededAt` intervals across search, context, and Brain UI |
| **DO FTS5 BM25 + 2-Hop HippoRAG PPR** | **Beta** | Sparse Personalized PageRank over typed edges at **0 hot-path LLM tokens** |
| **ACT-R + FadeMem Decay + MemRL Q-Utility** | **Beta** | Type-aware decay rates + online EMA feedback via `/v1/memories/:id/feedback` |
| **Tri-Memory `procedure` + `openmemory://procedures`** | **Beta** | Separate procedural playbooks loaded cleanly at session start |
| **2D/3D Interactive Brain + Config-Driven Memory Lab** | **Beta** | WebGL 3D & 2D Canvas views, Time-Travel scrubber, live preset & stage tuning |
| **Data Ownership (R2 Export, Import Preview, SDK)** | **Live** | Full versioned JSON export, dry-run merge/replace import, `@openmemory/client` Eden RPC |
| **Zero-LLM Vectorize Top-*k* Auto-Linking** | **Beta** | Automatic cosine neighbor `similar_to` weaving behind a benchmark-gated flag |
| **Pro Reversible AI Dreaming Journal** | **Beta** | DO `alarm()` debounced `MemoryConsolidationWorkflow` with Approve/Undo ledger |
| **Cloudflare Access Operator Admin API** | **Live** | Zero-trust `/v1/operator/*` tier promotion, tenant inspection, and audit trails |
| **Custom Memory Plugins & Dynamic Workers** | **Next** | Sandboxed user-defined extractors, rankers, and sync connectors (see below) |

---

## Architecture

Everything ships in a **single Cloudflare Worker** (`openmemory-api`) backed by native Cloudflare primitives — no Neo4j cluster, no separate auth microservice, and no hot-path LLM dependency.

```mermaid
flowchart LR
  Clients["MCP Clients<br/>(Claude · Cursor · Codex · agy · ChatGPT)"] -->|Streamable HTTP + OAuth 2.1 DCR| Worker
  Web["Web App<br/>(TanStack Start · shadcn/ui · Tailwind v4)"] -->|Eden RPC + Session Cookie| Worker

  subgraph CF["Single Cloudflare Worker (openmemory-api)"]
    Worker["Elysia API · Better Auth · MCP Handler"]
  end

  Worker -->|Drizzle ORM · CI-Only Migrations| D1[("Cloudflare D1<br/>Auth · Workspaces · OAuth Grants")]
  Worker -->|1 Isolated Isolate per Tenant| DO[("Per-Tenant SQLite Durable Object<br/>MemoryGraph: Nodes · Typed Edges · FTS5 BM25<br/>Bi-Temporal asOf · 2-Hop PPR · ACT-R/FadeMem/MemRL")]
  Worker -->|Tenant-Scoped Embeddings| Vec[("Vectorize + Workers AI<br/>bge-small-en-v1.5 · Optional Rerank")]
  Worker -->|Async Extraction & Ingestion| Q["Queues + Workflows"]
  Worker -->|Versioned JSON Backups| R2[("Cloudflare R2<br/>Graph Exports")]
```

### Monorepo & Stack

| Package | Role | Key Technologies |
| :--- | :--- | :--- |
| [`apps/api`](apps/api) | Single Cloudflare Worker hosting REST `/v1/*`, `/mcp`, Better Auth, and `MemoryGraph` DO | Elysia, Cloudflare Workers, Durable Object SQLite, Drizzle ORM, Better Auth, Agents MCP SDK |
| [`apps/web`](apps/web) | Hosted dashboard, 2D/3D Brain Visualizer, Memory Lab, and MCP connection UI | TanStack Start, TanStack Query & Table, shadcn/ui, Tailwind CSS v4, `react-force-graph` / Three.js |
| [`packages/core`](packages/core) | Shared Zod schemas, canonical 12-edge relationship taxonomy, Memory Lab config, plan limits | TypeScript, Zod |
| [`packages/client`](packages/client) | End-to-end typed SDK for scripts, integrations, and the web dashboard | `@elysia/eden` Treaty RPC |
| [`packages/ui`](packages/ui) | Shared accessible UI primitives and brand components | shadcn/ui, Radix UI, Lucide |

**Engineering patterns baked in:**
- **Single-Worker origin**: Worker Assets serves the TanStack Start bundle alongside Worker-first `/v1/*`, `/api/*`, and `/mcp` routes.
- **Schema-only Drizzle D1 migrations**: `apps/api/src/db/schema.ts` is the single source of truth; `apps/api/drizzle/` contains schema-only migrations (zero seeding in migrations) applied remotely only through CI gates with D1 Time Travel recovery checks.
- **Native Bun toolchain**: `bun install`, `bun test`, `bun fmt`, and Turborepo orchestration across workspaces.

---

## The Science Behind OpenMemory

Most agent memory layers bolt a vector database onto a write-time LLM extraction loop, adding 1–5 seconds of latency and unbounded token spend per turn. OpenMemory adapts five 2025–2026 memory architectures directly onto per-tenant Durable Object SQLite so **the entire default write and recall path uses 0 hot-path LLM tokens**:

1. **Bi-Temporal Knowledge Graph** — *Zep / Graphiti* ([arXiv:2501.13956](https://arxiv.org/abs/2501.13956))
   Separates *valid time* (`validFrom`, `validUntil`) from *transaction time* (`createdAt`, `supersededAt`) on both memories and edges. Updates invalidate prior facts with `updates` edges instead of overwriting history, enabling exact `asOf` point-in-time recall without leaking future state.
2. **Edge-Local SQLite FTS5 BM25 + Bounded 2-Hop HippoRAG PPR** — *HippoRAG 2* ([arXiv:2502.14802](https://arxiv.org/abs/2502.14802))
   Syncs a rowid-keyed `memories_fts` index inside the same SQLite transaction as memory writes for exact identifier/code recall, fuses BM25 + Vectorize seeds, and runs sparse 2-hop Personalized PageRank directly inside the tenant Durable Object isolate in single-digit milliseconds.
3. **ACT-R Activation + FadeMem Differential Decay + MemRL Runtime Q-Utility** — *FadeMem* ([arXiv:2601.18642](https://arxiv.org/abs/2601.18642)), *MemRL* ([arXiv:2601.03192](https://arxiv.org/abs/2601.03192))
   Assigns cognitive half-lives by memory type (`profile`, `procedure`, `decision`, `preference` decay slowly; transient `episode` logs fade fast) and tracks a per-memory scalar utility `utilityQ` updated via online EMA through `POST /v1/memories/:id/feedback` — adapting recall quality with zero fine-tuning.
4. **Tri-Memory Architecture (`Semantic` / `Episodic` / `Procedural`)** — *LangMem / Mem^p* ([arXiv:2508.06433](https://arxiv.org/abs/2508.06433))
   Separates reusable runbooks (`procedure`) from facts and logs, and serves active procedures directly via `openmemory://procedures` so agents load checklists deterministically at session start.
5. **Graph Weaving & Reversible Consolidation *(Next Wave)*** — *A-MEM* ([arXiv:2502.12110](https://arxiv.org/abs/2502.12110)), *Letta `MemFS`*, *Hindsight `reflect`* ([arXiv:2512.12818](https://arxiv.org/abs/2512.12818))
   Post-write Vectorize top-*k* semantic auto-linking (zero LLM tokens) plus optional Pro-tier Workers AI Dreaming triggered by a debounced DO `alarm()`, writing every synthesized insight and invalidation into a reversible **Approve / Undo Dream Journal**.

Full architectural mapping, formulas, and non-goals: [docs/research/frontier-memory-architectures.md](docs/research/frontier-memory-architectures.md).

---

## Deterministic Benchmarks

OpenMemory ships a deterministic, zero-credential **5-slice local benchmark** in [`apps/api/test/frontier-benchmark.test.ts`](apps/api/test/frontier-benchmark.test.ts) comparing OpenMemory's hybrid pipeline (**FTS5 BM25 + Vector + 2-Hop PPR + Bi-Temporal `asOf` + ACT-R/FadeMem/MemRL**) against a **Naïve Vector-Only RAG** baseline across LongMemEval- and MemoryAgentBench-inspired scenarios:

| Benchmark Slice | Primary Metric | OpenMemory Hybrid | Naïve Vector RAG | Hybrid MRR | Naïve MRR | Hybrid Hit@3 | Naïve Hit@3 |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: |
| **1. Single-Hop Factual & Lexical** | MRR | **1.00** | 1.00 | 1.00 | 1.00 | 1.00 | 1.00 |
| **2. Multi-Hop 2-Hop PPR Recall** | Hit@3 | **1.00** | 0.00 | 0.33 | 0.06 | 1.00 | 0.00 |
| **3. Bi-Temporal & `asOf` Time-Travel** | Temporal Acc | **1.00** | 0.00 | 1.00 | 0.75 | 1.00 | 1.00 |
| **4. Abstention & Distractor Resistance** | Abstention Prec | **1.00** | 0.00 | 1.00 | 0.00 | 1.00 | 0.00 |
| **5. Procedural & Preference Consistency** | MRR | **1.00** | 0.30 | 1.00 | 0.30 | 1.00 | 0.33 |

Reproduce these exact numbers locally in under a second (no Cloudflare account or API keys required):

```sh
bun test apps/api/test/frontier-benchmark.test.ts
```

---

## Extensible Platform (Coming Next)

Memory systems shouldn't lock researchers and power users into one hardcoded extraction or ranking pipeline. Next on the architecture roadmap is a **Custom Memory Plugin runtime powered by sandboxed Cloudflare Dynamic Workers**:

- **Custom Extractors & Classifiers**: Transform transcripts, git diffs, Linear issues, or Markdown vaults into typed memories and edges using your own TypeScript logic.
- **Custom Ranking & Decay Stages**: Plug domain-specific scoring functions into the Memory Lab retrieval pipeline and A/B test them on the 5-slice benchmark harness.
- **Sync Connectors & Hygiene Agents**: Schedule scoped deduplication, staleness audits, or bidirectional sync workers that run directly against your own tenant graph inside isolated V8 sandboxes — without exposing your memory graph to third-party servers.

---

## Local Development, Self-Hosting & Testing

### Quickstart (100% Local)

Requires **Bun 1.4.4+**. No Cloudflare login or external API keys needed.

```sh
bun install
bun run db:migrate:local
bun run dev
```

- API & MCP server: `http://127.0.0.1:54150`
- Web dashboard: `http://127.0.0.1:54152`

Local requests default to `x-openmemory-user-id: local-user`. Production rejects tenant headers and enforces Better Auth sessions or OAuth 2.1 bearer tokens.

### Verification & Test Suites

```sh
bun run verify                  # Type checks, unit tests, Drizzle migration checks, secret scan, manifest checks
bun test apps/api/test/frontier-benchmark.test.ts  # 5-slice deterministic frontier memory benchmark
bun run test:integration:local  # Local Wrangler Durable Object + D1 integration suite
bun run test:mcp:sdk            # Official MCP TypeScript SDK Streamable HTTP smoke test (all 10 tools)
bun run test:e2e:local          # Local Playwright browser E2E suite
```

### Hosted Plans (`PLAN_LIMITS`)

Self-hosters control their own limits. On the hosted instance (`openmemory.biermancollective.com`), quotas are defined transparently in [`packages/core/src/index.ts`](packages/core/src/index.ts):

| Limit / Capability | Free | Pro |
| :--- | ---: | ---: |
| Active memories | 250 | 25,000 |
| Max memory / source size | 8 KB / 32 KB | 200 KB / 500 KB |
| Daily writes / recalls / exports | 50 / 100 / 3 | 5,000 / 10,000 / 100 |
| Requests per minute | 60 | 600 |
| OAuth MCP clients / workspace members | 3 / 3 | 50 / 50 |
| Workers AI rerank & async Queue/Workflow ingestion | — | Included |

### Self-Hosting on Cloudflare

Start from the account-agnostic [`wrangler.selfhost.jsonc`](wrangler.selfhost.jsonc) template (root `wrangler.jsonc` is bound to `openmemory.biermancollective.com`), provision D1, Vectorize + metadata indexes, R2, Queues, and secrets, then deploy the single Worker:

```sh
bun run setup:cloudflare
bun run deploy
```

Full step-by-step setup (including `wrangler.selfhost.jsonc`, GitHub OAuth, Cloudflare Email Service `send_email`, CI-gated D1 migrations, and why a one-click root Deploy button is not used): [docs/deployment.md](docs/deployment.md) · [docs/marketplace.md](docs/marketplace.md).

---

## Documentation, Security & License

- **Docs**: [Architecture](docs/architecture.md) · [Features](docs/features.md) · [API Reference](docs/api.md) · [Data Model](docs/data-model.md) · [MCP Setup](docs/mcp.md) · [Deployment](docs/deployment.md) · [Marketplace & Releases](docs/marketplace.md) · [Operations](docs/operations.md)
- **Research & Roadmap**: [Frontier Memory Architectures](docs/research/frontier-memory-architectures.md) · [Engineering Roadmap](docs/roadmap.md) · [Changelog](CHANGELOG.md)
- **Trust & Compliance**: [Security Policy](SECURITY.md) · [Privacy Policy](PRIVACY.md) · [Contributing](CONTRIBUTING.md)
- **License**: [AGPL-3.0](LICENSE)
