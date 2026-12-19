# OpenMemory

Memory for your AI tools that you own. OpenMemory keeps facts, preferences and decisions in a per-user graph and serves them to MCP clients over OAuth, so your tools can share one memory instead of each keeping its own.

It runs on Cloudflare end to end: Workers for the API and MCP endpoint, a Durable Object with SQLite per user, D1 for auth, Vectorize and Workers AI for semantic recall, and R2 for exports. You can run your own copy.

Status: alpha. The API, MCP endpoint and dashboard work. Hosted sign-in with GitHub and Google is off for now.

## What it does

- `remember`, `recall`, `profile` and `forget` tools over streamable HTTP MCP
- Keyword, graph and semantic recall, reranked by confidence, importance and recency
- Ingests documents and chat transcripts and keeps where each memory came from
- Export, restore and full account deletion
- Each user's graph is isolated; team workspaces never merge personal memories
- Multi-tenant out of the box with `free` and `pro` usage tiers (`OPENMEMORY_PRO_EMAILS`, `OPENMEMORY_SUPPORT_REPO`) and a GitHub issue CTA to request higher limits
- A dashboard to capture, search and inspect memories

Full capability list: [docs/features.md](docs/features.md).

## Run it locally

You need Bun 1.4.4 or later. No Cloudflare login is required for local development.

```sh
bun install
bun run db:migrate:local
bun run dev:api
bun run dev:web
```

- API & MCP server: `http://127.0.0.1:54150`
- Web dashboard: `http://127.0.0.1:54152`

Local requests default to the `local-user` tenant (`x-openmemory-user-id: local-user`). To provision Cloudflare resources and deploy your own hosted copy, log in with Wrangler and run `bun run setup:cloudflare`. Deploying: [docs/deployment.md](docs/deployment.md).

## Connect an MCP client

Streamable HTTP MCP endpoint:

```txt
https://openmemory.biermancollective.com/mcp
```

For clients that support streamable HTTP plus OAuth (Claude Code, Cursor, Gemini CLI, ChatGPT):

```json
{
  "transport": "streamable-http",
  "url": "https://openmemory.biermancollective.com/mcp",
  "authorizationServer": "https://openmemory.biermancollective.com/.well-known/oauth-authorization-server/api/auth",
  "protectedResource": "https://openmemory.biermancollective.com/.well-known/oauth-protected-resource/mcp",
  "scopes": ["openid", "profile", "memory:read", "memory:write"]
}
```

Copy-pasteable snippets for Claude Code, Cursor, and Gemini CLI plus OAuth discovery details: [docs/mcp.md](docs/mcp.md).

## Docs

Architecture, the full API, auth, testing, and the roadmap live in [docs/](docs/):

- [Features](docs/features.md)
- [Architecture](docs/architecture.md)
- [API reference](docs/api.md)
- [MCP setup](docs/mcp.md)
- [Deployment](docs/deployment.md)
- [Operations](docs/operations.md)
- [Roadmap](ROADMAP.md) ([detailed engineering roadmap](docs/roadmap.md))

## License

AGPL-3.0
