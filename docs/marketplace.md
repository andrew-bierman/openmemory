# Release, Marketplace & Self-Host Distribution

This runbook documents OpenMemory's release artifacts, MCP directory/registry
manifests, and self-hosting template — separating what is automated in-repo from
the credentialed publishing steps run by the maintainer.

## In-Repo Distribution Artifacts

| Artifact | Purpose | Validation |
| :--- | :--- | :--- |
| [`server.json`](../server.json) | Official MCP Registry manifest (`io.github.andrew-bierman/openmemory` -> `https://openmemory.biermancollective.com/mcp`) | `bun run mcp:server-manifest:check` (runs in `bun run verify`) |
| [`glama.json`](../glama.json) | Glama MCP directory ownership manifest (`maintainers: ["andrew-bierman"]`) | `bun run mcp:server-manifest:check` |
| [`smithery.yaml`](../smithery.yaml) | Smithery remote Streamable HTTP MCP configuration (`type: http`, OAuth 2.1 DCR, no static secrets) | `bun run mcp:server-manifest:check` |
| [`wrangler.selfhost.jsonc`](../wrangler.selfhost.jsonc) | Account-agnostic Cloudflare Workers self-host manifest (`workers_dev: true`, no production custom domain or D1 ID) | `bun run mcp:server-manifest:check` |
| [`.github/workflows/release.yml`](../.github/workflows/release.yml) | Automated GitHub Release workflow (`release:validate`, 1,000-memory scale gate, benchmark artifacts, tag + Release) | Manual `workflow_dispatch` or `v*` tag push |
| [`.github/workflows/publish-mcp-registry.yml`](../.github/workflows/publish-mcp-registry.yml) | Manual GitHub OIDC publisher for Official MCP Registry (`mcp-publisher` Cosign-verified) | Manual `workflow_dispatch` (`dry_run: true` by default) |

## Self-Hosting on Cloudflare (`wrangler.selfhost.jsonc`)

OpenMemory's root [`wrangler.jsonc`](../wrangler.jsonc) is bound to the hosted
production environment (`openmemory.biermancollective.com`, `workers_dev: false`,
production D1 `database_id`, and `login@openmemory.biermancollective.com` Cloudflare Email
Service). For that reason — and because Cloudflare's one-click
`deploy.workers.cloudflare.com` button does not create the required Vectorize
metadata indexes (`tenantId`, `status`, `isLatest`), R2 lifecycle policy, or
OAuth/auth secrets — OpenMemory does **not** ship a broken root "Deploy to
Cloudflare" button.

Instead, self-hosters start from [`wrangler.selfhost.jsonc`](../wrangler.selfhost.jsonc):

```sh
cp wrangler.selfhost.jsonc wrangler.local-deploy.jsonc
bun install
bun --cwd apps/api wrangler login
bun --cwd apps/api wrangler d1 create openmemory-auth --binding AUTH_DB --update-config --config ../../wrangler.local-deploy.jsonc
bun --cwd apps/api wrangler vectorize create openmemory-vectors --preset @cf/baai/bge-small-en-v1.5 --config ../../wrangler.local-deploy.jsonc
OPENMEMORY_WRANGLER_CONFIG=../../wrangler.local-deploy.jsonc bash scripts/setup-vectorize-metadata.sh
bun --cwd apps/api wrangler r2 bucket create openmemory-exports --config ../../wrangler.local-deploy.jsonc
OPENMEMORY_WRANGLER_CONFIG=wrangler.local-deploy.jsonc bash scripts/apply-r2-lifecycle.sh
bun --cwd apps/api wrangler queues create openmemory-memory-extraction --config ../../wrangler.local-deploy.jsonc
bun --cwd apps/api wrangler queues create openmemory-memory-extraction-dlq --config ../../wrangler.local-deploy.jsonc
bun --cwd apps/api wrangler queues create openmemory-source-ingestion --config ../../wrangler.local-deploy.jsonc
bun --cwd apps/api wrangler queues create openmemory-source-ingestion-dlq --config ../../wrangler.local-deploy.jsonc
bun --cwd apps/api wrangler d1 migrations apply openmemory-auth --remote --config ../../wrangler.local-deploy.jsonc
bun run build:web-shell
bun --cwd apps/api wrangler deploy --config ../../wrangler.local-deploy.jsonc --keep-vars
```

Then configure secrets (`BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, and GitHub or
Google OAuth credentials — plus optional `send_email` binding if enabling Email
OTP). See [docs/deployment.md](deployment.md) for the full self-hosting guide.

## Maintainer Checklist (Credentials / Manual Actions)

The steps below require maintainer GitHub/marketplace credentials or live client
sign-in and cannot be performed by an automated PR:

1. **Cut GitHub Release `v0.3.0`**
   - After merging to `main`, trigger the **Release** workflow
     (`.github/workflows/release.yml`) with `tag: v0.3.0`, `prerelease: auto`,
     `draft: false`.
   - Confirm `/releases/latest` updates to `OpenMemory v0.3.0` with attached
     `benchmark-local.jsonl` and `scale-local.jsonl` assets.
2. **Publish to the Official MCP Registry**
   - Option A (GitHub Actions OIDC, no local credentials needed): run
     **Publish MCP Registry** (`.github/workflows/publish-mcp-registry.yml`) on
     `main` with `dry_run: true` first, then `dry_run: false`.
   - Option B (local CLI):
     ```sh
     brew install mcp-publisher
     mcp-publisher login github
     mcp-publisher publish
     curl "https://registry.modelcontextprotocol.io/v0.1/servers?search=io.github.andrew-bierman/openmemory"
     ```
3. **Submit to Smithery**
   - Sign in at <https://smithery.ai/new> and register the remote Streamable
     HTTP server URL `https://openmemory.biermancollective.com/mcp` linked to
     `https://github.com/andrew-bierman/openmemory` (`smithery.yaml` is already
     at repo root).
4. **Claim & Verify on Glama**
   - Sign in at <https://glama.ai/mcp/servers>, submit or locate
     `andrew-bierman/openmemory`, and claim ownership using root `glama.json`.
   - Confirm Glama's remote endpoint scan reflects the Streamable HTTP OAuth
     endpoint at `https://openmemory.biermancollective.com/mcp`.
5. **Interactive Vendor Client Dogfooding**
   - Complete interactive OAuth 2.1 PKCE + 10-tool sign-in smoke tests in live
     **Claude Code**, **Cursor**, **Codex**, and **ChatGPT** clients against
     `https://openmemory.biermancollective.com/mcp`.
