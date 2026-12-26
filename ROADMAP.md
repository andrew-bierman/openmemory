# OpenMemory Roadmap

OpenMemory is open-source, Cloudflare-native memory infrastructure for AI tools and MCP clients.

**Current status:** Beta (`v0.3.0` candidate). The single-Worker API (`openmemory-api`), streamable HTTP MCP endpoint (`https://openmemory.biermancollective.com/mcp`, 12 tools · 3 resources · 1 prompt), per-user Durable Object SQLite memory graph, Frontier Memory Phase 1 zero-LLM retrieval, 2D/3D Brain Visualizer & Memory Lab, semantic auto-linking & Pro reversible Dreaming engine, lenses with non-destructive dreaming in the API, MCP, CLI and dashboard, GitHub OAuth + Passwordless Email OTP (`send_email`), Cloudflare Access Operator Admin API, Drizzle ORM D1 control plane, and TanStack Start dashboard are live.

## Now

- **Release & marketplace distribution**: Cut `v0.3.0`, publish `server.json` to the Official MCP Registry, submit `smithery.yaml` / `glama.json` directory listings, and complete interactive vendor OAuth dogfooding across Claude Code, Cursor, Codex, and ChatGPT ([docs/marketplace.md](docs/marketplace.md)).
- **Operator Web Console**: Build the `/operator` UI on top of the shipped `/v1/operator/*` Cloudflare Access API for tier promotion/demotion, quota/Vectorize drift inspection, and Dream Journal cost monitoring.
- **Rock-solid auth & reliability**: Keep GitHub OAuth + Passwordless Email OTP (`send_email`), CI-gated Drizzle D1 migrations, strict CORS/CSRF allowlists, and Vectorize sync airtight.

## Next

- **Snapshots & sandboxes UI**: The API, MCP tools, and client for named and automatic snapshots and for sandbox forks have shipped, as has a bulk-forget endpoint with a safety snapshot (`POST /v1/memories/forget`) ([docs/snapshots-and-sandboxes.md](docs/snapshots-and-sandboxes.md)). Next: dashboard UI and restore for graphs over 10k memories.

- **Custom Memory Plugins & Dynamic Workers**: The plugin SDK (`2026-06`) has shipped: signed HTTPS webhook plugins on `on_remember` / `on_recall`, a per-tenant registry in Durable Object SQLite, and a `dynamic_worker` runtime contract behind the optional `PLUGIN_DISPATCHER` binding ([docs/plugins.md](docs/plugins.md)). Next: wire `on_dream` operations into Dreaming runs, provision the Workers for Platforms namespace, and add a dashboard UI for plugins.
- **Capture connectors**: Productized importers and sync adapters for external AI chat histories, coding sessions, markdown vaults, and knowledge bases building on `bun run memory:import`.

## Later

- **Multi-workspace collaboration**: Richer shared-workspace discovery, selective memory sharing workflows, and team ergonomics while preserving strict personal-graph isolation.

## Detailed Docs

- Full engineering roadmap: [docs/roadmap.md](docs/roadmap.md)
- Release & marketplace distribution guide: [docs/marketplace.md](docs/marketplace.md)
- Frontier memory research blueprint: [docs/research/frontier-memory-architectures.md](docs/research/frontier-memory-architectures.md)
- Dreaming & consolidation analysis: [docs/research/dreaming-and-memory-consolidation.md](docs/research/dreaming-and-memory-consolidation.md)
- Notable changes: [CHANGELOG.md](CHANGELOG.md)
