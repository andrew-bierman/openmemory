# OpenMemory Roadmap

OpenMemory is open-source, Cloudflare-native memory infrastructure for AI tools and MCP clients.

**Current status:** Alpha. The single-Worker API (`openmemory-api`), streamable HTTP MCP endpoint (`https://openmemory.biermancollective.com/mcp`, 8 tools), per-user Durable Object memory graph, GitHub OAuth + Passwordless Email OTP (`send_email`), Drizzle ORM D1 control plane, and TanStack Start companion dashboard are live.

## Now

- **Rock-solid auth & onboarding**: Harden GitHub OAuth + Passwordless Email OTP (`send_email` directly on `openmemory-api`, zero split auth-email worker) and first-run onboarding flows.
- **Drizzle & CI migration gates**: Enforce Drizzle ORM + Drizzle Kit schema-only migrations (zero seeding in migrations) with CI-only production execution and D1 Time Travel recovery verification.
- **API security & Vectorize sync**: Keep strict auth-before-validation, CORS allowlists, framing headers, and stale-vector repair/consistency airtight.
- **Dashboard, Brain UI & Memory Lab**: Upgrade the shadcn TanStack Start UI on top of the real Eden RPC client, ship an interactive **2D/3D Brain UI** (time-travel scrubber, live spreading activation, 3 brain regions, activation/utility visual encoding), and launch the **Config-Driven Memory Lab**.
- **Zero-LLM frontier memory upgrades & 5-slice benchmarks**: Build a deterministic 5-slice local benchmark harness (vs. naïve vector-only RAG) and ship zero hot-path LLM upgrades: Bi-Temporal Knowledge Graph, DO-local SQLite FTS5 BM25 + 2-hop HippoRAG Personalized PageRank, ACT-R + FadeMem differential decay + MemRL runtime Q-utility, and Tri-Memory (`procedure` type + `openmemory://procedures`).

## Next

- **Pro opt-in Dreaming (`MemoryConsolidationWorkflow`)**: Per-tenant DO `alarm()` debounced background consolidation (Letta `MemFS` reversible diffs + Hindsight `reflect`), exposed via a Dream Journal with one-click Undo and strictly gated off the free tier.
- **Cloudflare Access Operator Admin Panel**: Zero-trust operator console for manual Pro promotion/demotion, tenant quota/telemetry inspection, and consolidation cost monitoring.
- **Real MCP client dogfooding**: End-to-end interactive OAuth and tool verification in Claude Code, Cursor, Codex, and Gemini CLI, plus MCP Registry (`server.json`) distribution.

## Later

- **Capture connectors**: Productized transcript and knowledge importers for major AI coding and chat tools.
- **Multi-workspace collaboration**: Richer shared-workspace discovery, selective memory sharing workflows, and team ergonomics while preserving strict personal-graph isolation.

## Detailed Docs

- Full Now / Next / Later engineering roadmap: [docs/roadmap.md](docs/roadmap.md)
- Frontier memory research blueprint: [docs/research/frontier-memory-architectures.md](docs/research/frontier-memory-architectures.md)
- Dreaming & consolidation analysis: [docs/research/dreaming-and-memory-consolidation.md](docs/research/dreaming-and-memory-consolidation.md)
- Notable changes: [CHANGELOG.md](CHANGELOG.md)
