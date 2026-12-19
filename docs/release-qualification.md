# Release Qualification

Run release qualification before tagging or publishing a public alpha release.
This is stricter than the normal pull-request loop because it records the
current backend behavior that makes OpenMemory useful: graph-aware recall,
bounded local graph performance, MCP compatibility, auth, and browser flows.

## Required Local Gate

```sh
bun run release:validate
```

The release validation command runs formatting, secret scanning, type checks,
unit/integration tests, the production build, MCP SDK smoke tests, local
Playwright E2E, recall benchmarks, and the heavier opt-in scale gate.

It also validates the MCP vendor dogfood status artifact in allow-pending mode.
MCP Inspector dogfooding passed in
`https://github.com/andrew-bierman/openmemory/actions/runs/33257516761` and can
be rerun from CI or a local shell with:

```sh
bun run mcp:inspector:live
```

Before broad hosted launch, replace the remaining pending entries in
`config/mcp-vendor-dogfood.json` with real Cursor, Claude, and ChatGPT evidence and run the strict gate:

```sh
bun run mcp:vendor-dogfood:check
```

Hosted social login is disabled for alpha. When it is re-enabled, install
`GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `GOOGLE_CLIENT_ID`, and
`GOOGLE_CLIENT_SECRET`, verify GitHub and Google report `ready` in
`/v1/readiness`, complete hosted sign-in through both providers, mark the
providers required in `config/social-oauth-dogfood.json`, update their
evidence, and run:

```sh
bun run social-oauth:check
```

The local browser E2E suite also captures launch-review screenshots under
`.tmp/screenshots/launch-readiness/`. Those artifacts are intentionally ignored
by git and can be regenerated with:

```sh
bun run test:e2e:local
```

For a faster pull-request loop, run the same checks individually:

```sh
bun run format
bun run verify
bun run build
bun run test:mcp:sdk
bun run test:integration:local
bun run test:e2e:local
bun run test:benchmark:local
```

Verify production R2 lifecycle policy before tagging an alpha release:

```sh
CLOUDFLARE_ACCOUNT_ID=<account-id> bun run setup:r2-lifecycle
```

The command applies `infra/cloudflare/r2-lifecycle.json` and lists the active
bucket rules.

The benchmark command runs the focused recall and graph-scale cases from
`apps/api/test/http.integration.test.ts`:

- Golden recall ranking must keep mean reciprocal rank at or above `0.84`.
- MemoryBench-style recall fixtures must keep Hit@3 at or above `0.9`.
- A 220-memory tenant graph must return bounded recall results in under
  `7.5s` on the local Wrangler test runner.

Local benchmark commands write JSONL evidence to
`.tmp/benchmark-reports/benchmark-local.jsonl` and
`.tmp/benchmark-reports/scale-local.jsonl`. Each row includes the generated
timestamp, commit when available, benchmark type, graph size or recall case
count, measured recall latency or quality score, and the threshold asserted by
the test.

The heavier launch scale gate is:

```sh
bun run test:scale:local
```

It runs the same bounded graph benchmark with `OPENMEMORY_SCALE_GRAPH_SIZE=360`
by default. The test clamps custom sizes between 220 and 1,000 memories so local
runs cannot accidentally create unbounded Durable Object state.

To run the largest supported local graph gate explicitly:

```sh
OPENMEMORY_SCALE_GRAPH_SIZE=1000 bun run test:scale:local
```

The hosted production graph benchmark is separate from `release:validate`
because it creates production Durable Object, Vectorize, and auth state for a
throwaway account:

```sh
bun run test:benchmark:live
```

It imports a generated graph export, asserts hosted graph recall latency under
`12s`, deletes the account through `DELETE /v1/account`, and writes
`.tmp/benchmark-reports/live-production.jsonl`. Set
`OPENMEMORY_LIVE_GRAPH_SIZE` to request a size; the live test clamps it between
40 and 160 memories.

The standard live production smoke also repairs and checks the semantic index
for its throwaway account, asserts Workers AI and Vectorize are configured, and
requires at least one hosted recall result with `reason: "semantic"`. This keeps
remote provider coverage explicit while preserving the same account cleanup
path as the rest of live smoke.

External MemoryBench-style fixtures can be converted into an OpenMemory graph
export for local restore/import testing:

```sh
bun run benchmark:import -- fixtures/memorybench.example.jsonl --out .tmp/memorybench-export.json
```

The importer accepts JSON fixture objects with `memories`, `distractors`,
`cases`, and `edges`, or JSONL rows with `kind: "memory"`, `"distractor"`,
`"case"`, or `"edge"`. It validates references and writes a
`GraphExportPayloadSchema`-compatible export, with recall cases preserved under
`stats.cases`.

## Recorded GitHub Gate

Use the manual `Release Qualification` workflow before publishing a release tag
when you want a durable GitHub Actions record. It runs `bun run
release:validate` and, by default, follows it with the 1,000-memory local scale
gate. Set `scale_graph_size` to `0` only when intentionally skipping the
additional high-volume local gate for a maintenance-only release.

Use the manual `MCP Vendor Dogfood` workflow in strict mode after updating
`config/mcp-vendor-dogfood.json`; it is the durable GitHub Actions record for
real MCP Inspector, Cursor, Claude, and ChatGPT surface compatibility.

Use the manual `Social OAuth Dogfood` workflow in strict mode after updating
`config/social-oauth-dogfood.json`; it is the durable GitHub Actions record for
hosted GitHub and Google sign-in compatibility.

The workflow uploads the generated `.tmp/benchmark-reports/*.jsonl` files as a
`benchmark-reports` artifact so release reviewers can compare graph latency and
recall-quality evidence across candidate commits.

The historical recorded release gate for
`3e4b35fa57c0dfb2d7cc45359858145dbf272813` passed in
`https://github.com/andrew-bierman/openmemory/actions/runs/29666687105` with
recall MRR `1.0`, Hit@3 `1.0`, 220-memory graph recall `18.82ms`,
360-memory graph recall `21.28ms`, and 1,000-memory graph recall `39.67ms`.

Launch-readiness evidence pointers live in
`config/launch-evidence.json`. Keep that manifest and
`docs/launch-readiness.md` synchronized when promoting a candidate:

```sh
bun run launch:evidence:check
```

## Optional Live Gate

Run this only when production secrets and Cloudflare resources are configured:

```sh
OPENMEMORY_LIVE_E2E=true bun run --cwd apps/api test:live
```

The live gate exercises the hosted dashboard, Better Auth session flow, tenant
readiness snapshot, graph recall, source ingestion, conversation transcript
ingestion, R2 export, OAuth PKCE, and MCP bearer-token `remember`, `recall`,
`profile`, and `forget`. The hosted UI smoke also verifies the authenticated
browser session can fetch readiness content from the deployed Worker, update
profile and workspace settings, invite and remove a team member, create and
disable a dashboard-managed MCP OAuth client, revoke a seeded OAuth/MCP
connection, and delete the test account through the Admin danger zone.

Use the `Live Production Benchmark` workflow for recurring hosted graph
performance evidence. It runs the same live benchmark command, defaults to an
80-memory synthetic graph, runs on a daily schedule, and uploads
`live-production-benchmark` artifacts for comparison across production
deployments. The workflow restores recent successful benchmark artifacts,
combines them with the current run, and uploads
`.tmp/benchmark-reports/live-production-summary.md` with latest, average, best,
worst, threshold, and run-over-run delta summaries.

The workflow restores historical artifacts under `$RUNNER_TEMP`, skips
historical benchmark artifacts larger than 1 MiB, reads only prior
`live-production.jsonl` files into the trend input, and uploads only the current
benchmark JSONL plus the markdown summary. Do not restore old artifacts under
the upload directory, upload history/trend JSONL, or use a wildcard upload path;
doing so recursively republishes artifact history and can make trend generation
fail before the hosted benchmark evidence is usable.

The latest Hosted graph benchmark trend evidence for
`48fac89c85fa5f25dfc76b45e28044bc646bb774` passed in
`https://github.com/andrew-bierman/openmemory/actions/runs/33231544217`. Its
trend summary analyzed 10 unique runs, ignored 495 duplicate artifact rows, and
reported latest recall latency `2895.96ms`, average recall latency `1221.60ms`,
and a `12000ms` threshold. That threshold is a per-run synthetic fixture
regression ceiling, not the user-facing latency target. The production route
p95 alert remains `2000ms` over 10 minutes (see `docs/observability.md`). Neither
the fixture mean nor its latest sample measures p95. Before broad launch,
review route-level p95, sample counts, and the observation window independently;
a passing benchmark does not waive a production latency breach. Keep optional
AI reranking disabled until its quality, added latency, timeout/failure rates,
and cost evidence have been reviewed.

To generate the same summary from local JSONL files:

```sh
bun run benchmark:trend -- .tmp/benchmark-reports/live-production.jsonl --out .tmp/benchmark-reports/live-production-summary.md
```

Broad hosted launch also requires the remaining graph/RAG production review
items. Update `config/rag-production-review.json` after reviewing semantic RAG
trace review and rerank threshold review evidence, then run:

```sh
bun run rag:production-review:check
```

Use the manual `RAG Production Review` workflow in strict mode for the durable
GitHub Actions record.

## Cutting a GitHub Release

Use the `Release` workflow (`.github/workflows/release.yml`) to validate, tag, and publish a GitHub Release cleanly:

- **Manual dispatch from `main`:** trigger `Release` with a semantic version tag (for example `v0.2.0` for a stable release that updates `/releases/latest`, or `v0.2.0-alpha.1` for a prerelease). With `prerelease: auto`, tags containing `-` are published as prereleases and clean `vMAJOR.MINOR.PATCH` tags update `/releases/latest`.
- **Tag push:** pushing a `v*` tag runs `bun run release:validate`, runs the 1,000-memory scale gate, attaches `.tmp/benchmark-reports/*.jsonl`, and publishes the GitHub Release with generated notes and qualification metadata.

Before cutting a release, keep `server.json` version metadata aligned with the release and verify it with `bun run mcp:server-manifest:check`.

## Release Evidence

For each release, record:

- commit SHA
- local gate result
- live gate result, if run
- live production benchmark result, if run
- live production benchmark trend summary, if run
- Cloudflare Workers Build result
- R2 lifecycle policy verification result
- known skipped checks or production limitations
- screenshot capture path for the current launch-review pass, when relevant

Do not publish a release as broadly production-ready while launch readiness
still has unchecked operational controls, async ingestion, extraction workers,
real Cursor, Claude, and ChatGPT vendor dogfooding, enabled hosted social OAuth
dogfooding, or graph/RAG production review.

## Local candidate evidence (2026-10-17)

`config/launch-evidence.json.currentLocalCandidate` records the exact locally
qualified application commit and its external SSD manifest. Historical GitHub
CI, runtime, benchmark and cleanup fields remain unchanged and apply only to
their named commits/runs. A successful launch-evidence checker establishes
documentation consistency, not permission to release or proof that pending
vendor/hosted gates passed. Maintenance integration is locally qualified
separately; deployment and hosted writes require scoped approval.
