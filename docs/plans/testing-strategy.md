# Testing Strategy

Created: 2026-06-06

OpenMemory should follow the testing trophy: many static/unit tests, a strong integration layer, focused end-to-end tests, and a small number of manual/product checks when UI or provider behavior cannot be fully automated.

## Principles

- Prefer real behavior over mocks at service boundaries that matter: Worker routing, Durable Object storage, tenant isolation, graph mutation, and retrieval response shape.
- Keep external-provider behavior isolated. Workers AI, Vectorize, connector providers, and OAuth vendors should have contract tests and remote smoke tests, but core graph behavior must remain testable offline.
- Never trust default ports. Test servers must allocate explicit random local ports, explicit inspector ports, and isolated persistence directories.
- Use unique tenants per test run so Durable Object state cannot leak across runs.
- Treat provenance, currentness, temporal validity, and tenant isolation as correctness properties, not implementation details.

## Trophy Layers

### Static Checks

- TypeScript strict mode for packages and apps.
- Biome formatting/linting.
- Schema contract type checks for public inputs and outputs.

Command:

```sh
bun run check-types
```

### Unit Tests

Scope:

- Core schema validation.
- Tenant normalization.
- Memory ID generation.
- Retrieval scoring helpers once extracted into pure modules.
- Temporal/currentness helper logic.

Command:

```sh
bun test packages
```

### Integration Tests

Scope:

- Cloudflare Worker HTTP API through Wrangler.
- Durable Object SQLite persistence.
- Per-tenant isolation.
- Auth requirements.
- Memory create/list/get/search.
- Edge idempotency and neighbor traversal.
- Keyword fallback when Workers AI and Vectorize are unavailable locally.

The API integration test starts Wrangler on allocated non-default ports and uses an isolated `--persist-to` directory.

Command:

```sh
bun test apps/api/test
```

Container reproduction:

```sh
bun run test:integration:docker
```

When Docker Hub credential or metadata lookup is unavailable on a maintainer
machine, the cached-image variant reuses an existing OpenMemory test image and
mounts the current checkout into `/workspace` before running the same local
Wrangler integration suite:

```sh
bun run test:integration:docker:cached
```

### Provider Contract Tests

Scope:

- Workers AI embedding response shape.
- Vectorize upsert/query metadata shape, including scalar-only routing metadata
  for hosted compatibility.
- Cloudflare AI Search candidate response shape when configured.
- OAuth/MCP protected-resource metadata.
- Connector webhook payloads.

These should run in a separate remote-capable suite with explicit opt-in environment variables to avoid accidental usage charges.

### End-To-End Tests

Scope:

- MCP remember/recall/context flows.
- Browser capture to API to recall.
- Web UI search/detail/profile/correction flows.
- Export/restore.

Use Playwright or the Codex Browser plugin once the web app exists. These tests should still use explicit non-default ports.

Command for the opt-in live production smoke:

```sh
bun run --cwd apps/api test:live
```

Command for opt-in hosted UI browser E2E:

```sh
bun run test:e2e:ui
```

This uses `OPENMEMORY_LIVE_BASE_URL` when provided and otherwise targets the deployed Workers URL. It is intentionally excluded from default `bun run check` runs because it creates real remote auth and memory state.

## Required Regression Fixtures

- Tenant A cannot read Tenant B memories.
- New fact updates old fact and old fact becomes historical.
- Extension preserves both facts as current.
- Derived fact records provenance to source memories.
- Temporary event expires after its validity window.
- Duplicate captures merge or flag rather than append blindly.
- Search can return memory facts and document chunks in one response.
- Profile projection separates stable facts from current focus.
- Forget excludes memory from search but preserves audit trail.
- Context assembly respects token budgets.

## Current Coverage

- Core schema/unit tests in `packages/core/src/index.test.ts`.
- Worker integration test in `apps/api/test/http.integration.test.ts`.
- Auth boundary tests in `apps/api/test/auth-boundaries.integration.test.ts`
  cover sign-out replay, expired and revoked sessions, cookie attributes,
  cross-origin mutations, team roles, operator routes, and MCP token scopes
  against a local Worker with real D1 and Durable Object state.
- Client request contract tests in `packages/client/src/index.test.ts`.
- Opt-in production E2E smoke in `apps/api/test/live.e2e.test.ts`, including
  remote Workers AI and Vectorize semantic indexing/recall checks after
  `/v1/index/repair` reports the sampled semantic index is current.
- Opt-in hosted UI browser E2E in `apps/api/e2e/live-ui.spec.ts`, including
  session auth, account/team settings, dashboard-managed MCP OAuth client
  registration and disable, browser OAuth callback verification, and cleanup.
- Local browser E2E in `apps/web/e2e/dashboard.spec.ts` covers dashboard,
  graph inspection, graph import preview, source ingest, MCP setup, operations,
  and screenshot capture.
- Workers AI / Vectorize binding contract tests in `apps/api/test/semantic-index.test.ts`.
- Semantic recall and its keyword fallback against the real `MemoryGraph` in
  `apps/api/test/semantic-recall.test.ts`, and over local Wrangler HTTP with
  in-memory AI/Vectorize fakes (including index repair) in
  `apps/api/test/semantic-recall.integration.test.ts`.
- HTTP validation, malformed-body, and not-found contracts in
  `apps/api/test/api-errors.integration.test.ts`.

## Next Coverage Work

- Add Cloudflare Vitest worker-pool tests if we need direct Durable Object method tests without HTTP.
- Add MemoryBench provider once graph-aware recall is available.
