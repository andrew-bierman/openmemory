# OpenMemory Operations Runbook

This runbook is for operators running the alpha Cloudflare deployment. It
documents the minimum launch controls for rollback, incident triage, rate
limits, observability, and data retention.

## Production Surfaces

- Worker: `openmemory-api`
- Production URL: `https://openmemory.biermancollective.com`
- D1 database: `openmemory-auth`
- Durable Object class: `MemoryGraph`
- Vectorize index: `openmemory-vectors`
- R2 bucket: `openmemory-exports`

## Rollback Procedure

Use rollback when a deploy causes sustained 5xxs, auth failures, broken MCP
flows, data-write errors, or unacceptable latency.

1. Confirm the current failure:
   - `curl -i https://openmemory.biermancollective.com/health`
   - search logs for `openmemory.request_error`
   - check 429, 401/403, and 5xx rates
   - capture `x-openmemory-request-id` and Cloudflare ray IDs
2. Prefer Worker version rollback for code-only incidents:
   - Open Cloudflare dashboard -> Workers & Pages -> `openmemory-api` -> Deployments.
   - Select the last known-good version.
   - Roll back or promote that version.
   - Re-run live smoke:

     ```sh
     OPENMEMORY_LIVE_E2E=true bun run --cwd apps/api test:live
     ```

3. Use `main` branch revert only when the bad change is already merged and the
   repository should reflect rollback state:

   ```sh
   git revert <bad-merge-sha>
   bun run verify
   bun run build
   ```

   Push through a PR so CI and Cloudflare Builds verify the reverted state.

4. Treat D1 migrations as forward-only unless a migration has a written rollback
   plan. Before deploying migrations:
   - export or snapshot relevant D1 state from the Cloudflare dashboard or CLI
   - document the migration impact in the PR
   - avoid destructive schema changes while the product is alpha

5. Treat Durable Object SQLite data and R2 exports as tenant data. Do not delete
   or rewrite them during rollback unless the incident is a data-integrity issue
   and a tenant-specific recovery plan exists.

## WAF and Global Rate Limiting

OpenMemory enforces application rate limits through a dedicated `MemoryGraph`
Durable Object instance. That gives the Worker a Cloudflare-native global quota
for each request bucket instead of relying on per-isolate memory. Responses
include standard rate-limit headers plus `x-ratelimit-scope`; production should
report `global`, except on `GET /health`.

What happens when that Durable Object is not available depends on the limiter:

| Limiter | Binding missing | Durable Object throws |
| --- | --- | --- |
| General per-IP limit (every request) | per-isolate bucket, nothing logged | fails open: per-isolate bucket with the same key and limit, `x-ratelimit-scope: isolate`, logs `openmemory.rate_limit_failed_open` |
| OAuth client registration budget | per-isolate bucket, nothing logged | fails closed: `429` with `retry-after: 5`, logs `openmemory.rate_limit_failed_closed` |
| CIMD metadata fetch budget | per-isolate bucket, nothing logged | fails closed: the fetch is refused, logs `openmemory.rate_limit_failed_closed` |

- A missing `MEMORY_GRAPHS` binding is local and test mode, not a failure. A
  deployed Worker always has the binding.
- The general limit fails open because every request passes through it. The
  cap is then per isolate, so it is looser than the global one.
- The two unauthenticated budgets fail closed because a per-isolate fallback
  would give every isolate its own copy of a shared total, on routes that
  write D1 rows or fetch caller-chosen URLs. While the Durable Object throws,
  new clients cannot register and URL clients cannot be resolved.
- `GET /health` and `HEAD /health` always use the per-isolate bucket and never
  call the Durable Object, so liveness does not depend on it. `/health/ready`
  goes through the general limit like any other route.

Not covered:

- The per-tenant limit runs on the tenant's own `MemoryGraph` Durable Object.
  If that call throws, the `/v1` or `/mcp` request fails.
- A Durable Object call that hangs without throwing still holds the request.
  There is no timeout on limiter calls.

Configuration:

- `OPENMEMORY_RATE_LIMIT_PER_MINUTE` defaults to `600`.
- `OPENMEMORY_RATE_LIMIT_ENABLED=false` disables the limiter for controlled
  incident mitigation.
- Normal Worker deployments use the `MEMORY_GRAPHS` Durable Object binding and
  report `x-ratelimit-scope: global`. On a deployed Worker, `isolate` on any
  route other than `/health` means the general limit fell back; look for
  `openmemory.rate_limit_failed_open`.

Keep this application limiter paired with Cloudflare edge controls before a
larger public launch.

Recommended Cloudflare controls:

- Enable Cloudflare WAF managed rules for the Worker route.
- Add a rate limiting rule for high-frequency unauthenticated traffic to:
  - `/api/auth/*`
  - `/.well-known/*`
  - `/mcp`
  - `/v1/*`
- Start with conservative challenge or block thresholds, then tune from logs:
  - challenge obvious bursts from a single IP
  - avoid blocking normal MCP clients that perform repeated `tools/call`
  - keep `/health` inexpensive and separately rate limited if needed
- Keep `OPENMEMORY_RATE_LIMIT_PER_MINUTE` as the global application quota.
  Raise it or set `OPENMEMORY_RATE_LIMIT_ENABLED=false` only during controlled
  incident mitigation.

## Logs and Saved Queries

Every Worker response should include `x-openmemory-request-id`. Worker logs emit
structured JSON with:

- `event: "openmemory.request"`
- `requestId`
- `method`
- `path`
- `status`
- `durationMs`
- `rateLimited`
- `colo`

Errors emit:

- `event: "openmemory.request_error"`
- `requestId`
- `message`

A throwing rate-limiter Durable Object emits one of two events, neither of
which is an `openmemory.request_error`:

- `event: "openmemory.rate_limit_failed_open"`: the general per-IP limit fell
  back to the per-isolate bucket and the request was served
  - `limiter`: `global`
  - `requestId`
  - `message`
- `event: "openmemory.rate_limit_failed_closed"`: an unauthenticated budget
  could not be checked and the request was refused
  - `limiter`: `oauth_registration` or `cimd_fetch`
  - `requestId` (absent for `cimd_fetch`)
  - `message`

Async source ingestion failures emit:

- `event: "openmemory.source_ingestion_error"`
- `sourceId`
- `message`

Async memory extraction failures emit:

- `event: "openmemory.memory_extraction_error"`
- `memoryId`
- `message`

Create saved Cloudflare log queries or dashboard filters for:

- `openmemory.request_error`
- `openmemory.source_ingestion_error`
- `openmemory.memory_extraction_error`
- `openmemory.request` with `status >= 500`
- `openmemory.request` with `status = 429`
- `openmemory.request` with `status = 401 OR status = 403`
- `/mcp` non-2xx responses
- `/api/auth/*` non-2xx responses
- high `durationMs` on `/v1/search`, `/v1/context`, `/v1/sources`, and `/mcp`
- stuck source ingestion jobs where `GET /v1/sources/:sourceId` remains
  `queued` or `processing` beyond the expected document size window

Saved Workers Analytics Engine SQL lives in
[observability-queries.sql](observability-queries.sql), and the broader
observability setup is documented in [observability.md](observability.md).

Healthy signals:

- `/health` returns 200 and includes `x-openmemory-request-id`
- rate-limited responses include `x-ratelimit-scope: global`
- no `openmemory.rate_limit_failed_open` or
  `openmemory.rate_limit_failed_closed` events
- async source ingestion jobs transition from `queued` to `processing` to
  `completed`
- memory extraction updates memory metadata with
  `extraction.strategy = deterministic-worker-v1`
- 429s are rare under normal UI and MCP usage
- auth failures are isolated to invalid sessions or denied clients
- `openmemory.request_error` stays near zero
- `openmemory.source_ingestion_error` stays near zero
- `openmemory.memory_extraction_error` stays near zero

## Alerting

Create alerts before broader public launch for:

- sustained 5xx responses for 5 minutes
- sustained `openmemory.request_error`
- sustained `openmemory.source_ingestion_error`
- sustained `openmemory.memory_extraction_error`
- sudden 429 spikes
- sustained 401/403 spikes on OAuth or MCP routes
- live smoke failure after deploy
- missing Cloudflare binding or startup/deploy failures

The `Live Smoke` GitHub Actions workflow runs hourly and should be treated as
one default alpha alert path. The deployed Worker also has a Cloudflare Cron
Trigger every 15 minutes that checks `/health` and MCP OAuth protected-resource
metadata, writes `openmemory.scheduled_health`, and dispatches
`openmemory.scheduled_health_failed` to `OPENMEMORY_ALERT_WEBHOOK_URL` or
`OPENMEMORY_ALERT_EMAIL_ENDPOINT` when configured. Set
`OPENMEMORY_ALERT_PAGERDUTY_ROUTING_KEY` to route those failures directly to a
PagerDuty Events API v2 service integration.

The scheduled CI `Analytics Engine threshold check` job runs
`bun run observability:alerts` every 15 minutes when
`CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` are configured. It queries
Workers Analytics Engine through Cloudflare's SQL API and fails when the
sustained thresholds below breach. Add Cloudflare Notifications, Grafana, or
another dedicated policy destination later if the team needs routing outside
GitHub Actions and PagerDuty cron-failure escalation.

Suggested first thresholds:

- 5xx: alert when 5xx rate is greater than 2% for 5 minutes
- request errors: alert on any sustained nonzero `openmemory.request_error`
- 429: alert when 429s are greater than 5% of requests for 10 minutes
- graph/RAG latency: alert when p95 exceeds 2 seconds for 10 minutes
- async workers: alert on any source ingestion or memory extraction failure
- auth/MCP: alert on sudden changes rather than absolute volume until normal
  traffic patterns are known

## Data Retention and User Control

Alpha retention policy:

- Memory graph data is retained until the user or authorized client forgets it.
- `DELETE /v1/memories/:id` is a soft-forget operation. It removes the memory
  from active recall but preserves historical graph state for auditability and
  supersession behavior.
- `/v1/exports` writes tenant graph JSON to R2 for operator-controlled backups
  and portability.
- OAuth/MCP connections can be revoked through `/v1/oauth/connections`.
- Better Auth user/session/OAuth rows live in D1.

Current limitations:

- R2 export lifecycle expiration is configured by
  [r2-lifecycle.json](../infra/cloudflare/r2-lifecycle.json). Tenant/account
  deletion also best-effort removes the deleted tenant's export objects when
  the R2 binding is available.
- Durable Object graph import supports tenant-scoped preview, destructive
  `replace`, additive `merge`, and explicit duplicate-memory overwrite from
  OpenMemory export payloads. Automatic semantic merge of two changed records
  is not implemented.

Recommended operator controls before broader public launch:

- Keep the R2 lifecycle policy applied with `bun run setup:r2-lifecycle` after
  bucket creation or policy changes. The alpha policy deletes exports after 90
  days and aborts incomplete multipart uploads after 7 days.
- For user-initiated account deletion, call `DELETE /v1/account` from an
  authenticated session with `confirmEmail` and `confirmTenantId`. It purges
  the tenant graph, best-effort deletes Vectorize ids and R2 export objects,
  and removes user-owned D1 auth/workspace/OAuth rows.
- For operator-only graph deletion, use `DELETE /v1/tenant` with
  `confirmTenantId` set to the tenant id shown in `/v1/account` or
  `/v1/readiness`. It also best-effort removes export objects under that tenant
  prefix when `MEMORY_EXPORTS` is bound.
- Treat both deletion paths as destructive. Export any required tenant data
  first through `/v1/exports`.
- Do not use production tenant data for demos, tests, screenshots, or issue
  reproduction.

## Tenant Graph Restore

Restore an exported graph only when the tenant has requested recovery or an
operator has a written incident plan. Use `mode: "merge"` when preserving
current tenant memories is required; use `mode: "replace"` only when the
current tenant graph should be wiped before restoring the export.

1. Retrieve the tenant export JSON from R2 or another trusted backup location.
2. Confirm the target tenant id from `/v1/account` or `/v1/readiness`.
3. Preview the import:

   ```sh
   curl -X POST "$OPENMEMORY_API_URL/v1/imports/preview" \
     -H "content-type: application/json" \
     -H "authorization: Bearer $OPENMEMORY_ACCESS_TOKEN" \
     -d @restore-payload.json
   ```

   `OPENMEMORY_ACCESS_TOKEN` is the tenant's OAuth access token with
   `memory:read` ([how to get one](api.md#authenticating-rest-calls)).
   `OPENMEMORY_API_TOKEN` is not an identity and does not work here on a
   deployed Worker.

   Confirm the previewed `existing`, `incoming`, `impact`, `conflicts`, and
   `candidates` fields match the recovery plan. In merge mode, `conflicts`
   separates unchanged duplicate IDs from changed duplicate IDs and lists the
   changed field names without returning memory content. Preview is read-only,
   but it validates the same tenant confirmation, export shape, and dangling
   edge rules as import.

4. Import from the tenant's signed-in session. `POST /v1/imports` refuses
   OAuth access tokens with `403 session_required`, because replace mode
   deletes the current graph:

   ```sh
   curl -X POST "$OPENMEMORY_API_URL/v1/imports" \
     -H "content-type: application/json" \
     -H "origin: $OPENMEMORY_API_URL" \
     -H "cookie: $OPENMEMORY_SESSION_COOKIE" \
     -d @restore-payload.json
   ```

   where `restore-payload.json` contains:

   ```json
   {
     "confirmTenantId": "tenant-id",
     "mode": "replace",
     "export": {
       "version": 1,
       "exportedAt": "2026-07-18T00:00:00.000Z",
       "memories": [],
       "edges": []
     }
   }
   ```

   Set `"mode": "merge"` to preserve current tenant graph data and import only
   new memory IDs from the export. Merge validates that every incoming edge
   points to either an existing memory or an incoming memory. The default
   conflict policy is `"skip"`, so changed duplicate memories keep the current
   tenant record.

   Use `"conflictPolicy": "overwrite"` only after previewing changed duplicate
   IDs. It replaces duplicate memory records by ID, refreshes tags/entities,
   upserts export edges, and re-indexes overwritten active latest memories.

5. Verify `/v1/graph/stats`, `/v1/search`, and `/v1/readiness` for the tenant.

## Incident Notes

For every production incident, record:

- time window
- deploy version or commit SHA
- affected routes
- sample request IDs and Cloudflare ray IDs
- customer-visible impact
- mitigation or rollback action
- follow-up issue or PR
