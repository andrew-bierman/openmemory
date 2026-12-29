<div align="center">

<img src="docs/assets/openmemory-mark.svg" alt="OpenMemory logo" width="64" height="64" />

# OpenMemory

**One memory graph for every AI agent you use. Open source, MCP-native, runs on Cloudflare Workers.**

[![CI](https://github.com/andrew-bierman/openmemory/actions/workflows/ci.yml/badge.svg)](https://github.com/andrew-bierman/openmemory/actions/workflows/ci.yml)
[![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-18181b)](LICENSE)

[Hosted app](https://openmemory.biermancollective.com) · [Quick start](#quick-start) · [Features](#features) · [How it works](#how-it-works) · [The science](#the-science) · [Docs](#documentation)

</div>

<p align="center">
  <img src="docs/images/hero.webp" alt="OpenMemory landing page with the Brain Atlas graph demo" width="100%" />
</p>

## What it is

Claude Code, Cursor, Codex and ChatGPT each keep their own memory, so what one learns about you is lost in the next. OpenMemory is a single memory store they all connect to over [MCP](https://modelcontextprotocol.io). Your memories live in a graph (typed memories joined by typed edges) with one SQLite database per user, inside a Cloudflare Durable Object.

Writing and recalling memories makes no LLM calls by default. Recall combines keyword search, vector search and graph traversal. Optional features that do call a model (AI reranking, AI dreaming) are off unless you ask for them and are limited to Pro.

## Quick start

### Hosted

Sign in with GitHub (email one-time codes also work) at [openmemory.biermancollective.com](https://openmemory.biermancollective.com), then add the MCP URL to your client. The first connect opens a browser to approve scopes; there is nothing to register by hand.

```sh
# any client
npx add-mcp "https://openmemory.biermancollective.com/mcp"

# Claude Code
claude mcp add --transport http openmemory "https://openmemory.biermancollective.com/mcp"

# Codex CLI
codex mcp add openmemory --url "https://openmemory.biermancollective.com/mcp"
```

Cursor (`~/.cursor/mcp.json`):

```json
{
  "mcpServers": {
    "openmemory": { "url": "https://openmemory.biermancollective.com/mcp" }
  }
}
```

The dashboard's Connect page also has presets for VS Code, Claude Desktop, ChatGPT, Antigravity, Windsurf and Gemini CLI. Scopes and discovery URLs: [docs/mcp.md](docs/mcp.md).

Optionally, install the OpenMemory plugin (bundles the MCP server config and the [`openmemory` skill](skills/openmemory/SKILL.md), so updates stay in sync) or add the skill standalone:

```sh
# Claude Code plugin (MCP + skill, kept updated via /plugin update)
/plugin marketplace add andrew-bierman/openmemory
/plugin install openmemory@openmemory-marketplace

# Gemini CLI extension
gemini extensions install https://github.com/andrew-bierman/openmemory

# Standalone skill (without plugin)
npx skills add andrew-bierman/openmemory --skill openmemory
# or install from a local checkout into ~/.agents/skills/openmemory/
bun run openmemory skill install
```

Cursor can also install the plugin from this repository via [`.cursor-plugin/plugin.json`](.cursor-plugin/plugin.json). History backfill instructions live in [`references/backfill.md`](skills/openmemory/references/backfill.md).

### Local

Needs [Bun](https://bun.sh) 1.4.4. No Cloudflare login or API keys.

```sh
bun install
bun run db:migrate:local
bun run dev
```

The API and MCP endpoint run on `http://127.0.0.1:54150` and the dashboard on `http://127.0.0.1:54152`. The local dashboard acts as `local-user` by sending `x-openmemory-user-id: local-user`; your own requests to `/mcp` and `/v1/*` must send that header too or they get `401 missing_tenant`. Production rejects it.

Two things to expect locally: email sign-in reports that it is unavailable because no email provider is configured, and each write logs a `Binding AI needs to be run remotely` error while still succeeding.

### Self-host on Cloudflare

Needs a Cloudflare account with Workers, Durable Objects, D1, Vectorize, R2 and Queues. Start from [`wrangler.selfhost.jsonc`](wrangler.selfhost.jsonc):

```sh
bun run setup:cloudflare
bun run deploy
```

GitHub OAuth, email OTP and CI-gated migrations are covered in [docs/deployment.md](docs/deployment.md).

## Features

|                                                                                                                                                                                                                                                                                                                                                          |                                                                                                                                                                                                                                                                                                                                                       |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| <img src="docs/images/memories.webp" alt="Memories table with recall box, context and profile panels" /><br />**Graph memory and recall.** Seven memory types (`fact`, `preference`, `decision`, `episode`, `insight`, `profile`, `procedure`) with typed edges. The Memories page pages, searches and filters on the server, so large graphs stay fast. | <img src="docs/images/lab.webp" alt="Memory Lab with retrieval presets and weight sliders" /><br />**Memory Lab.** Four presets (Balanced, Coding, Research, Minimal) with controls for retrieval weights, hop depth, decay model and Brain display. The weights are dashboard-side config; the server scores with the fixed weights described below. |
| <img src="docs/images/history.webp" alt="History page listing manual and safety snapshots with Restore buttons" /><br />**Snapshots and history.** Named snapshots in R2, plus automatic safety snapshots before replace imports, restores, large dream applies and promotes. Restore any of them.                                                       | <img src="docs/images/switcher.webp" alt="Graph switcher showing a sandbox with Promote and Delete actions" /><br />**Sandboxes.** Fork the graph, let an agent write freely (point it at `/mcp?sandbox=<id>`), then [promote](docs/snapshots-and-sandboxes.md) the changes or delete the fork.                                                       |

- **Brain (2D and 3D).** Explore the graph as a canvas or WebGL view, colour by type, brain region or lifecycle, and drag the time-travel scrubber to see the graph `asOf` a past date. The landing-page image above is the 3D view.
- **Keyboard first.** Press `⌘K` (or `Ctrl+K`) for the command palette: it searches the loaded memories as you type, highlights the matches, previews the active memory and jumps to every section. The memory table answers the keyboard too: `/` focuses the search field, `↑`/`↓` move the active row and `Enter` opens it.
- **Lenses.** Define your own views by tag, type or hand-picked memories, and point an agent at one with `/mcp?lens=<id>` so it sees only that context. A lens can also hide what dreaming found redundant. Memories themselves never change ([docs](docs/api.md#lenses)).
- **Dreaming.** Analyze the graph, review proposed merges, links, supersessions and distilled procedures, apply what you pick, and undo a run from the Dream Journal. A run can stay inside one lens, and then only adds links and procedures. A deterministic pass is available to everyone; Pro can add a Workers AI pass ([docs](docs/api.md#dreaming)).
- **Plugins.** Signed webhooks or Cloudflare Dynamic Workers that tag, link, re-rank and propose dream operations, with every response validated and clamped. See [Plugins](#plugins-and-sdk).
- **MCP.** Twelve tools (`remember`, `recall`, `profile`, `forget`, `snapshot_list`, `snapshot_create`, `dream`, `dream_list`, and four read-only `shared_*` tools), three resources and a `context` prompt.
- **Export and import.** Versioned JSON export, dry-run preview, merge or replace import, and a typed [`@openmemory/client`](packages/client) SDK.
- **Tiers.** Free: 250 memories, 2 plugins, 3 snapshots, 1 sandbox. Pro: 25,000 memories, 20 plugins, 50 snapshots, 10 sandboxes, AI rerank and async ingestion. Self-hosters set their own limits (`PLAN_LIMITS` in [`packages/core`](packages/core/src/index.ts)).

<p align="center">
  <img src="docs/images/promote.webp" alt="Promote dialog showing new, changed and forgotten counts and a conflict policy" width="60%" />
  <img src="docs/images/mobile.webp" alt="OpenMemory landing page on a phone" width="22%" />
</p>

## How it works

One Worker serves everything: the Elysia API, Better Auth, the MCP endpoint and the TanStack Start dashboard (static assets plus server rendering).

```mermaid
flowchart LR
  subgraph Clients
    MCP["MCP clients<br/>Claude, Cursor, Codex"]
    Web["Dashboard<br/>TanStack Start"]
  end

  subgraph Worker["Cloudflare Worker: openmemory-api"]
    API["Elysia API /v1<br/>MCP /mcp<br/>Better Auth + OAuth 2.1"]
  end

  MCP -- "OAuth 2.1 bearer" --> API
  SDK["Scripts, CLIs, SDKs"] -- "OAuth 2.1 bearer" --> API
  Web -- "session cookie" --> API
  API --> D1[("D1<br/>users, workspaces,<br/>OAuth grants")]
  API --> DO[("MemoryGraph Durable Object<br/>one per tenant, SQLite<br/>nodes, edges, FTS5 + trigram")]
  API --> VEC[("Vectorize<br/>tenant-scoped vectors")]
  API --> AI["Workers AI<br/>embeddings, optional rerank"]
  API --> R2[("R2<br/>exports, snapshots")]
```

**Write path.** Validate the input, extract tags, entities and relationships with deterministic rules, run `on_remember` plugins (fail open), then write the memory in the tenant's Durable Object, where the FTS5 index is updated in the same transaction. The memory is then embedded with Workers AI (`bge-small-en-v1.5`) and upserted into Vectorize. Quota checks run before any plugin sees the content.

**Recall path.** Embed the query and query Vectorize; run BM25 over FTS5 in the Durable Object; take the strongest hits as seeds for a bounded two-hop Personalized PageRank over typed edges; score each candidate by relevance, which importance, confidence, learned utility, freshness and activation can lower by at most 22%, so they only reorder close matches; optionally rerank with Workers AI (Pro) and apply `on_recall` plugins.

Per-user data is a Durable Object named by the tenant id; a sandbox is a separate, isolated tenant. More detail: [architecture](docs/architecture.md), [data model](docs/data-model.md), [features](docs/features.md).

## The science

OpenMemory borrows ideas from recent agent-memory research and implements cheap, deterministic versions of them. The table says what the code does and where it differs from the paper. Detailed notes: [docs/research/](docs/research/).

| Idea                            | Source                                                                                                                                    | What OpenMemory does                                                                                                                                                                                                                                                              |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Hybrid retrieval                | BM25, dense retrieval                                                                                                                     | SQLite FTS5 BM25 plus Vectorize cosine scores, combined by fixed weights in the Worker. Not rank fusion, not learned.                                                                                                                                                             |
| Graph expansion                 | HippoRAG 2, [arXiv:2502.14802](https://arxiv.org/abs/2502.14802)                                                                          | Bounded two-hop Personalized PageRank (damping 0.85) from the top retrieval hits over typed edges. HippoRAG builds its graph from LLM-extracted triples; OpenMemory's edges come from deterministic extraction, explicit links and plugins, so the graph is sparser.              |
| Temporal validity, supersession | Zep / Graphiti, [arXiv:2501.13956](https://arxiv.org/abs/2501.13956)                                                                      | Memories and edges carry `validFrom`, `validUntil` and `supersededAt`. Updates supersede instead of overwriting, and `asOf` queries read the graph at a past time. Contradiction detection is not automatic on write; dreaming can propose supersessions.                         |
| Decay and activation            | FadeMem, [arXiv:2601.18642](https://arxiv.org/abs/2601.18642); ACT-R                                                                      | Freshness is `(1 + ageDays)^-rate` with a rate per type (profile 0.15 up to episode 0.75). An ACT-R-style activation term uses how often and how recently a memory was marked helpful; being returned by a search does not count. These are fixed heuristics, not fitted to data. |
| Utility feedback                | MemRL, [arXiv:2601.03192](https://arxiv.org/abs/2601.03192)                                                                               | Helpful / not-helpful feedback moves a per-memory `utilityQ` by exponential moving average (alpha 0.25), which feeds the score. This is a bandit-style signal, not the paper's reinforcement-learning training.                                                                   |
| Procedural memory               | Memp, [arXiv:2508.06433](https://arxiv.org/abs/2508.06433)                                                                                | A `procedure` memory type, served separately as `openmemory://procedures`. No procedure learning loop.                                                                                                                                                                            |
| Consolidation ("dreaming")      | Sleep-time compute, [arXiv:2504.13171](https://arxiv.org/abs/2504.13171); Hindsight, [arXiv:2512.12818](https://arxiv.org/abs/2512.12818) | On-demand analyze, review, apply, undo. Deterministic pass: near-duplicate merge (Jaccard 0.72), stale-fact supersession. Pro can add a Workers AI proposal pass. Nothing is hard-deleted. **Roadmap:** automatic, debounced background runs; today you trigger a run.            |

The repo includes a deterministic, credential-free regression suite for these behaviours in [`apps/api/test/frontier-benchmark.test.ts`](apps/api/test/frontier-benchmark.test.ts). It compares hybrid recall with a vector-only baseline on small synthetic cases. It guards against regressions and is not a published benchmark such as LongMemEval. We have not published scores on public benchmarks.

Roadmap items (A-MEM-style semantic auto-linking, scheduled consolidation, operator console, capture connectors) are tracked in [docs/roadmap.md](docs/roadmap.md).

## Plugins and SDK

A plugin is an HTTPS endpoint or a Dynamic Worker that OpenMemory calls at `on_remember`, `on_recall` or `on_dream`. Each call is signed with HMAC-SHA256 (`X-OpenMemory-Signature-256`), so your plugin can verify the caller with `verifyPluginSignature` from `@openmemory/core`. Calls time out within 3 seconds, redirects are refused, outputs are bounded, and a plugin that fails more than 10 times in a row is disabled. Full contract: [docs/plugins.md](docs/plugins.md).

Scripts and apps can use the typed client, which wraps the API with Eden Treaty: [`packages/client`](packages/client). Reference: [API](docs/api.md) · [MCP](docs/mcp.md) · [Snapshots and sandboxes](docs/snapshots-and-sandboxes.md).

## Security and privacy

- **Where data lives.** Memories and edges: your tenant's Durable Object. Accounts, workspaces and OAuth grants: D1. Embeddings: Vectorize, scoped per tenant. Exports and snapshots: R2. Memory text is sent to Workers AI to compute embeddings, and to a plugin only if you register one.
- **Isolation.** Each user gets their own Durable Object. Production rejects tenant headers and requires a Better Auth session or an OAuth 2.1 PKCE bearer token with explicit scopes, on both `/mcp` and the REST API. On REST a token can read the personal graph (`memory:read`) and make ordinary memory writes (`memory:write`); sandboxes, plugins, purge, import, restore, index repair and dream apply or revert need a signed-in session ([details](docs/api.md#authenticating-rest-calls)). Shared workspaces are read-only and never merge personal graphs.
- **Plugins.** Requests are signed, secrets are shown once and never stored in snapshots, and `metadata.pluginEnrichment` cannot be forged by callers.
- **Your data is portable.** Export or delete it any time, including full tenant deletion.

See [SECURITY.md](SECURITY.md) to report a vulnerability and [PRIVACY.md](PRIVACY.md) for the policy.

## Development

```sh
bun install
bun run verify                  # types, unit tests, migration and manifest checks, secret scan
bun run lint                    # Bun type-aware linter (--max-warnings 0)
bun run format:check            # Bun formatter (bun fmt --check)
bun run react-doctor:check      # React Doctor health gate (score 100/100)
bun run test:integration:local  # Wrangler Durable Object + D1 integration tests
bun run test:e2e:local          # Playwright browser tests
```

| Path                                 | Contents                                                                    |
| ------------------------------------ | --------------------------------------------------------------------------- |
| [`apps/api`](apps/api)               | Worker: Elysia API, MCP, Better Auth, `MemoryGraph` Durable Object, plugins |
| [`apps/web`](apps/web)               | TanStack Start dashboard, Brain, Memory Lab, Connect hub                    |
| [`packages/cli`](packages/cli)       | `openmemory` CLI and local skill installer                                  |
| [`packages/core`](packages/core)     | Zod schemas, edge taxonomy, plan limits, plugin SDK helpers                 |
| [`packages/client`](packages/client) | Typed Eden client                                                           |
| [`packages/ui`](packages/ui)         | Shared UI components                                                        |

## Documentation

[Architecture](docs/architecture.md) · [Features](docs/features.md) · [Data model](docs/data-model.md) · [API](docs/api.md) · [MCP](docs/mcp.md) · [Plugins](docs/plugins.md) · [Snapshots and sandboxes](docs/snapshots-and-sandboxes.md) · [Deployment](docs/deployment.md) · [Operations](docs/operations.md) · [Research](docs/research/) · [Roadmap](docs/roadmap.md) · [Changelog](CHANGELOG.md)

## Contributing

Issues and pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) first. Commit subjects start with a Gitmoji (see [AGENTS.md](AGENTS.md)), and code changes need a version bump that `bun run semver:check` verifies.

## License

[AGPL-3.0](LICENSE)
