# OpenMemory Deployment

## Current Deployment

The API is deployed as a single Cloudflare Worker (`openmemory-api`):

- `https://openmemory.biermancollective.com`
- HTTP API, Better Auth (GitHub OAuth + Passwordless Email OTP via `send_email`), the TanStack hosted dashboard, static web assets, and `/mcp` deploy as one Worker (there is no split `openmemory-auth-email` worker).
- D1 `openmemory-auth` is bound as `AUTH_DB` (managed via Drizzle ORM and schema-only Drizzle Kit migrations).
- Cloudflare Email Service (`send_email`) is bound as `EMAIL` directly on `openmemory-api` for passwordless OTP delivery.
- Durable Object `MemoryGraph` is bound as `MEMORY_GRAPHS`.
- Vectorize `openmemory-vectors` is bound as `MEMORY_VECTORS`.
- Workers AI is bound as `AI` for embeddings and optional recall reranking.
- R2 `openmemory-exports` is bound as `MEMORY_EXPORTS`.
- `BETTER_AUTH_SECRET` and `BETTER_AUTH_URL` are set as Worker secrets.

## Deployment Shape

Default to a single Worker deploy for now:

- The backend is the workhorse and owns memory graph logic, auth, Vectorize, exports, and MCP tools.
- The hosted UI is a companion dashboard/control plane served from the same origin so cookies, OAuth redirects, and MCP discovery stay simple.
- The root `wrangler.jsonc` serves `apps/web/dist/client` through Cloudflare
  Worker Assets. API, auth, MCP, health, login, consent, and well-known routes
  are listed in `assets.run_worker_first` so they still hit the Elysia Worker.
- `bun run build` renders the TanStack server bundle once into
  `apps/web/dist/client/index.html`, giving Worker Assets a production shell
  without committing generated files.
- The MCP endpoint uses Cloudflare Agents' `createMcpHandler`, which is Cloudflare's lightweight Worker-native path for streamable HTTP MCP servers.

Split MCP into a dedicated Cloudflare Agents `McpAgent` Worker only when we need session-specific Agent state, separate scaling/isolation, or a different release cadence. The persistent OpenMemory state currently lives in Durable Objects, so a separate MCP Agent would mostly add operational surface area rather than new durability.

If provisioning a new account, authenticate Wrangler first:

```sh
bun --cwd apps/api wrangler login
```

Alternatively, set `CLOUDFLARE_ACCOUNT_ID` for the shell or GitHub Actions.

## Provision Cloudflare Resources

For a clean self-hosted deploy on your own Cloudflare account, start from the
account-agnostic [`wrangler.selfhost.jsonc`](../wrangler.selfhost.jsonc)
manifest (it uses `workers_dev: true` and omits the hosted
`openmemory.biermancollective.com` custom domain, production D1 `database_id`,
and `login@openmemory.biermancollective.com` `send_email` binding). See
[docs/marketplace.md](marketplace.md#self-hosting-on-cloudflare-wranglerselfhostjsonc)
for the exact `wrangler.selfhost.jsonc` command sequence and why OpenMemory does
not wire a broken root `deploy.workers.cloudflare.com` button to the production
custom-domain `wrangler.jsonc` (one-click flows also do not create Vectorize
metadata indexes or OAuth app credentials).

The hosted deployment sends sign-in codes from
`login@openmemory.biermancollective.com`. Cloudflare Email Sending is enabled per
domain or subdomain, so enable the sender's exact domain before deploying:
`wrangler email sending enable openmemory.biermancollective.com`. `/health/ready`
only checks that the binding is configured, so confirm delivery by requesting a
code.

To provision resources in-place with the default script:

```sh
bun install
bash scripts/setup-cloudflare.sh
```

The script creates:

- D1 database bound as `AUTH_DB`
- Vectorize index bound as `MEMORY_VECTORS`, plus metadata indexes for
  `tenantId`, `status`, and `isLatest`
- R2 bucket bound as `MEMORY_EXPORTS`
- R2 lifecycle policy from `infra/cloudflare/r2-lifecycle.json`
- Workers Analytics Engine dataset bound as `OPENMEMORY_ANALYTICS`
- Queue producer/consumer resources for async source ingestion and memory
  extraction
- Dead-letter queues for failed source ingestion and memory extraction messages
- Remote D1 migrations

The Worker already has Durable Object migrations and the
`SOURCE_INGESTION_WORKFLOW` binding in `apps/api/wrangler.jsonc` and root
`wrangler.jsonc`. Cloudflare creates the Workflow from that Worker config during
deploy.

To re-apply or verify R2 lifecycle policy after bucket changes:

```sh
bun run setup:r2-lifecycle
```

The alpha policy expires tenant graph exports after 90 days and aborts
incomplete multipart uploads after 7 days.

To add or verify the required Vectorize metadata indexes on an existing
environment without recreating other Cloudflare resources:

```sh
bun run setup:vectorize-metadata
```

Only scalar Vectorize metadata is used for hosted recall routing:
`tenantId`, `memoryId`, `source`, `status`, and `isLatest`. Do not add graph
tags or entities to Vectorize metadata; those are canonical Durable Object data
and are hydrated after vector candidate lookup.

## Required Secrets

Set these before production deploy (set `BETTER_AUTH_URL` to
`https://openmemory.biermancollective.com` so OAuth metadata, redirects, and
cookies use the custom domain):

```sh
bun --cwd apps/api wrangler secret put BETTER_AUTH_SECRET
bun --cwd apps/api wrangler secret put BETTER_AUTH_URL
```

Tenant headers are a localhost-only development mechanism. Deployed HTTP and MCP requests must use OAuth-backed identity: the dashboard session cookie, or an OAuth 2.1 access token sent as `Authorization: Bearer` to `/mcp` or `/v1/*` ([scopes and routes](api.md#authenticating-rest-calls)).

OAuth login providers (GitHub OAuth is the primary social sign-in; Google OAuth is optional — configure provider callback URLs to
`https://openmemory.biermancollective.com/api/auth/callback/github` and
`https://openmemory.biermancollective.com/api/auth/callback/google`):

```sh
bun --cwd apps/api wrangler secret put GITHUB_CLIENT_ID
bun --cwd apps/api wrangler secret put GITHUB_CLIENT_SECRET
bun --cwd apps/api wrangler secret put GOOGLE_CLIENT_ID
bun --cwd apps/api wrangler secret put GOOGLE_CLIENT_SECRET
```

`GET /v1/readiness` reports each provider as `ready`, `partial`, or `missing`
without exposing credential values. A `partial` provider means only the client
id or only the client secret is configured, and the readiness response includes
`github_oauth_provider_partial` or `google_oauth_provider_partial`.

Passwordless Email OTP uses the `EMAIL` (`send_email`) binding directly on `openmemory-api` with `EMAIL_FROM` and `EMAIL_MODE` (`production` or `staging`). Password authentication is disabled server-side.

Optional shared gate:

```sh
bun --cwd apps/api wrangler secret put OPENMEMORY_API_TOKEN
```

`OPENMEMORY_API_TOKEN` is an extra gate, not a machine identity. When set,
`/v1/*` tenant requests that are not carrying a verified OAuth access token
must send it as `Authorization: Bearer`, and they still need an identity of
their own: a session cookie, or the tenant header on localhost. It cannot name
a tenant, so on a deployed Worker it is not a way to call the API from a
script. Use an OAuth access token for that.

### Operator admin access

`/v1/operator/*` lets an operator inspect tenants and move workspaces between
`free` and `pro`. It fails closed (`503 operator_not_configured`) until one of
these is configured:

- **Cloudflare Access (preferred):** protect `/v1/operator/*` with an Access
  application, then set `CF_ACCESS_TEAM_DOMAIN` (team name or
  `<team>.cloudflareaccess.com`; anything else is rejected), `CF_ACCESS_AUD`
  (the application's audience tag), and `OPENMEMORY_OPERATOR_EMAILS`
  (comma-separated allowlist; `OPENMEMORY_PRO_EMAILS` is never used here).
- **Break-glass secret:** `bun --cwd apps/api wrangler secret put
  OPENMEMORY_OPERATOR_SECRET` with at least 24 random characters (shorter values
  are ignored). Send it as `X-OpenMemory-Operator-Secret` or
  `Authorization: Bearer`; audit rows record the actor as `operator-secret`.

On `localhost` with neither configured, `X-OpenMemory-Operator-Email` grants
local-only access for development.

Optional operational controls can be set as Cloudflare environment variables or
dashboard-managed secrets. `OPENMEMORY_RATE_LIMIT_PER_MINUTE` defaults to `600`
and is enforced globally through a dedicated `MemoryGraph` Durable Object
instance. Set `OPENMEMORY_RATE_LIMIT_ENABLED=false` only for trusted controlled
environments.
Responses include `x-openmemory-request-id`, `x-ratelimit-limit`,
`x-ratelimit-remaining`, `x-ratelimit-reset`, and `x-ratelimit-scope`.

Optional recall reranking can be enabled by setting `OPENMEMORY_RERANK_MODEL`
to a Workers AI text-generation model. When unset, recall uses deterministic
ranking only. `OPENMEMORY_RERANK_TIMEOUT_MS` defaults to `900`; timeout,
malformed model output, or local binding gaps fall back to deterministic order.

Optional alert dispatch can be enabled for the built-in Cloudflare Cron health
monitor:

```sh
bun --cwd apps/api wrangler secret put OPENMEMORY_ALERT_WEBHOOK_URL
bun --cwd apps/api wrangler secret put OPENMEMORY_ALERT_WEBHOOK_TOKEN
bun --cwd apps/api wrangler secret put OPENMEMORY_ALERT_PAGERDUTY_ROUTING_KEY
```

`OPENMEMORY_ALERT_WEBHOOK_TOKEN` is optional. If present, the monitor sends it
as a bearer token to the webhook destination. For email-style routing through a
separate internal Worker or provider endpoint, set
`OPENMEMORY_ALERT_EMAIL_ENDPOINT`. For PagerDuty, create an Events API v2
integration on the target service and store its routing key in
`OPENMEMORY_ALERT_PAGERDUTY_ROUTING_KEY`; the monitor sends a `trigger` event
with a stable dedup key per monitored base URL. `OPENMEMORY_BASE_URL` can
override the monitored base URL; otherwise the monitor uses `BETTER_AUTH_URL`
and then the current production Worker URL as fallback.

The Worker Cron Trigger runs every 15 minutes from Wrangler config and checks
`/health` plus MCP OAuth protected-resource metadata. It writes
`openmemory.scheduled_health` Analytics Engine datapoints every run and sends
`openmemory.scheduled_health_failed` JSON alerts on failures when a destination
is configured. PagerDuty Events API v2 is documented at
<https://developer.pagerduty.com/docs/events-api-v2-overview>.

## Cloudflare Git Deploys

Preferred production deploy path:

1. Connect the GitHub repo to Cloudflare Workers Builds from the Cloudflare dashboard.
2. Use `main` as the production branch.
3. Keep root `wrangler.jsonc` as the Cloudflare Builds deploy entrypoint, and
   keep `apps/api/wrangler.jsonc` aligned for app-local Wrangler commands.
4. Use the dashboard integration for deploy auth instead of storing a deploy token in GitHub.

## D1 Migrations (Drizzle ORM & CI-Only Production Gate)

D1 schema authority lives in `apps/api/src/db/schema.ts` (Drizzle ORM), and migrations in `apps/api/drizzle/` are generated with Drizzle Kit (`bun run db:generate`). Never hand-write a migration, and never write raw SQL against `AUTH_DB`: all queries go through Drizzle (enforced by `bun run db:sql-ratchet`).

- **Schema-only migrations**: migrations contain DDL only (`CREATE TABLE`, `ALTER TABLE`, `CREATE INDEX`) with **zero data seeding in migrations**.
- **CI-only production execution**: never run ad-hoc `wrangler d1 migrations apply --remote` from a laptop against production. Before applying production D1 migrations, CI verifies migration ordering (`scripts/check-d1-migration-order.sh`) and requires a Cloudflare D1 Time Travel recovery point for `openmemory-auth` (`scripts/check-d1-recovery-point.sh`). A missing or invalid receipt blocks migration.
- **Required CI secrets**: the `D1 migrations (production)` job on `main` needs the `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` secrets (repository or `production` environment). Without them the job fails and new migrations never reach production while Workers Builds still ships the code that needs them; `/health/ready` then reports `authSchema: false` (issue #156).
- **Deploy guard**: `bun run deploy` runs `scripts/require-d1-migrations-applied.sh` first and refuses to deploy while production D1 has unapplied migrations.
- **Merging a migration is not applying it**: Workers Builds deploys `main` without running migrations, and the `D1 migrations (production)` job (and the `Deploy API` workflow) only runs after the other CI jobs pass, so for a few minutes after a merge the new Worker can be live against the old schema. The `d1-migrations` job and `scripts/require-d1-migrations-applied.sh` fail on `main` while a migration is pending, which is the signal that production still needs it. Right after merging a PR that adds a migration, confirm the `D1 migrations (production)` job succeeded, or run the `Deploy API` workflow from `main`, and check `/health/ready` reports `authSchema: true`.
- **Expand before contract**: a migration that only adds nullable or defaulted columns and tables (expand) may land ahead of the code that uses it. Better Auth's Drizzle adapter selects every column declared in `schema.ts`, so code that declares a new column on a table Better Auth reads still needs the migration applied; keep the merge-to-apply window short. Drop or rename steps (contract) must ship in a later PR, after no running Worker reads the old columns.

### D1 down migrations

Drizzle Kit only generates up migrations. Downs are generated from the same snapshots, never written by hand:

- Create migrations only with `bun run db:generate`; create downs only with `bun run db:generate:down`. Never hand-write SQL.
- `db:generate:down` diffs snapshot N against snapshot N-1 through `drizzle-kit/api` (`generateSQLiteMigration`) and writes `apps/api/drizzle-down/<tag>.down.sql`. The directory is a sibling of the Wrangler `migrations_dir` on purpose: Wrangler applies every `.sql` file in `apps/api/drizzle` as an up migration, so a down placed there would run in production. A test fails if any down file lands under a manifest's `migrations_dir`.
- Migrations that snapshots cannot represent are recorded as `<tag>.irreversible.json` with the reason instead of being guessed: the `0000` baseline, and any migration with triggers or data backfills (`0005`, `0006`). `bun run db:down:check` (part of `bun run verify`) fails when an up migration has neither a down file nor a marker, or when regenerating would change a file.
- `bun run db:down` applies the latest down to **local** D1 only (`--local`). `--dry-run` prints the plan. `--remote` additionally needs `OPENMEMORY_ALLOW_MANUAL_PROD_D1_MIGRATION=1` and first runs `scripts/check-d1-recovery-point.sh`; it refuses irreversible migrations. It also removes the migration's row from Wrangler's `d1_migrations` table so the up can be re-applied.
- A down restores the schema, not the data. Rows in dropped tables or columns are gone: use D1 Time Travel to recover data.

## GitHub Actions

The default CI workflow runs:

```sh
bun run verify
bun run build
```

`bun run build` runs the package builds and then `bun run web:shell`, which
renders the TanStack dashboard shell expected by Worker Assets.

CI also has an explicit local Wrangler integration job:

```sh
bun run test:integration:local
```

That job is credential-free. It starts Wrangler locally on randomized ports, applies D1 migrations to isolated local state, and exercises the Worker through HTTP against local Durable Object and D1 bindings.

CI also runs the local dashboard browser E2E suite:

```sh
bun run test:e2e:local
```

That job installs Playwright Chromium and starts the local API plus TanStack Start app on explicit non-default ports, then checks the dashboard, graph explorer, admin settings, ingest flow, and MCP setup panel.

The manual `Live Smoke` workflow runs:

```sh
bun run --cwd apps/api test:live
bun run test:e2e:ui
```

It accepts an optional `base_url` input and defaults to the current production Worker URL.

For optional live-smoke cleanup, the fallback manual deploy workflow, and the
scheduled CI analytics threshold job, configure:

- `CLOUDFLARE_API_TOKEN`
- `CLOUDFLARE_ACCOUNT_ID`

The API token needs permission to operate D1 migrations and, for the fallback
deploy workflow, deploy Workers for the target Cloudflare account. It also needs
`Account | Account Analytics | Read` for the scheduled CI analytics threshold job,
which runs:

```sh
bun run observability:alerts
```

That script queries the `openmemory_events` Workers Analytics Engine dataset
through Cloudflare's SQL API and exits nonzero when request-error, 5xx,
rate-limit, graph/RAG latency, or async worker failure thresholds breach. The
live-smoke cleanup step runs `scripts/cleanup-live-smoke-auth.sql` against D1
after every smoke attempt when those secrets are present.

## Docker Test Runner

For a clean Linux reproduction of the local Wrangler integration suite:

```sh
bun run test:integration:docker
```

This builds `Dockerfile.test` through `docker-compose.test.yml` and runs `bun run test:integration:local` inside the container. It is optional for developer machines and CI; use it when investigating host-specific failures or validating a clean environment.

## Deploy

```sh
bun run deploy
```

Or run the `Deploy API` workflow from GitHub Actions after secrets are configured. Prefer Cloudflare Git deploys for normal production releases.

## Operations

See [docs/operations.md](operations.md) for rollback, Cloudflare WAF/global rate
limit recommendations, saved log queries, alerting, and alpha data retention
guidance.
