# OpenMemory API Reference

## Endpoints

### Shell, Health, & Discovery
- `GET /` (TanStack Start dashboard shell via Worker Assets)
- `GET /login` (GitHub OAuth + Passwordless Email OTP login page)
- `GET /consent` (OAuth 2.1 PKCE consent page)
- `GET /health`
- `GET /health/ready` (deep readiness: D1 auth schema, Email delivery config, passwordless checks, DO availability)
- `GET /.well-known/oauth-authorization-server`
- `GET /.well-known/openid-configuration`
- `GET /.well-known/oauth-protected-resource/mcp`
- `/api/auth/*` (Better Auth routes including `/api/auth/capabilities`, GitHub/optional Google social OAuth, Passwordless Email OTP, OAuth 2.1 provider endpoints)

### Personal Memory Graph & Recall
- `POST /v1/memories` (`?dedupe=true` returns the existing memory with `200` when a current one of the same type already has the same content; without it every call adds one and answers `201`)
- `GET /v1/memories` (cursor pagination, search, filters and sort; see [Listing memories](#listing-memories))
- `GET /v1/memories/:id`
- `GET /v1/memories/:id/history` (current row, raw record and archived revisions; `limit` default 50, max 200; see [Raw memories](data-model.md#raw-memories-and-derived-views))
- `PATCH /v1/memories/:id` (stores a new version under a new id; see [Updating a memory](#updating-a-memory))
- `DELETE /v1/memories/:id`
- `POST /v1/memories/forget` (bulk forget by id, session only; takes a safety snapshot first; see [Bulk forget](#bulk-forget))
- `POST /v1/search`
- `POST /v1/context`
- `POST /v1/ingest`
- `POST /v1/sources`
- `POST /v1/sources/async`
- `POST /v1/conversations`
- `POST /v1/conversations/async`
- `GET /v1/sources/:sourceId`
- `GET /v1/profile` (optional `lens`)
- `GET /v1/lenses`, `POST /v1/lenses/preview`, `PUT /v1/lenses/:id`, `DELETE /v1/lenses/:id`, `POST /v1/lenses/:id/memories`, `GET /v1/lenses/:id/graph`, `GET /v1/lenses/:id/hidden` (see [Lenses](#lenses))
- `GET /v1/readiness`

### Graph, Export, Import, & Maintenance
- `GET /v1/graph/stats`
- `GET /v1/graph/relationships`
- `GET /v1/graph/edges` (cursor pagination; see [Listing graph edges](#listing-graph-edges))
- `GET /v1/graph/:id/neighbors` (`limit` default 100, max 500; `x-openmemory-truncated` header)
- `POST /v1/graph/edges` (`404 memory_not_found` unless both ends exist; a
  refused edge costs no daily write; `422 invalid_graph_edge` for a self-loop or
  a `validUntil` that is not after `validFrom`)
- `POST /v1/exports`
- `POST /v1/imports/preview` (`mode: "replace" | "merge"`, optional `conflictPolicy: "skip" | "overwrite" | "semantic_merge"`)
- `POST /v1/imports` (`mode: "replace" | "merge"`, optional `conflictPolicy: "skip" | "overwrite" | "semantic_merge"`)
- `POST /v1/index/repair`
- `DELETE /v1/tenant` (takes an automatic safety snapshot first; see below)

### Lenses

A lens is a saved view over your memories, for example one per project or area of
life, so an agent sees only the context it needs. You choose the ids and rules;
none exist until you create one, up to 50. A lens never changes a memory.

`PUT /v1/lenses/:id` creates or replaces one. The id is 1 to 64 lowercase
letters, digits, `-` or `_`.

| Field | Meaning | Default |
| --- | --- | --- |
| `name`, `description` | For your own use | none |
| `match` | `any`: the rules below select memories. `assigned`: only memories you assign | `any` |
| `includeTags` | The memory has at least one of these tags | no tag needed |
| `excludeTags` | The memory has none of these tags | none |
| `types` | The memory is one of these types | every type |
| `consolidated` | Hide memories that dreaming found redundant | `false` |

All rules must match. Tags ignore letter case. A lens without rules shows
everything, so give one that should be narrow `includeTags` or
`match: "assigned"`.

`POST /v1/lenses/:id/memories` with `{ "include": [ids], "exclude": [ids],
"clear": [ids] }` puts memories in or out by hand, whatever the rules say.
`clear` hands the decision back to the rules. Unknown ids come back in `notFound`.
A new version of a memory keeps the assignments of the old one.

`POST /v1/lenses/preview` takes the same fields and answers
`{ "total": 42, "sample": [Memory] }`: how many active memories the lens would
show, and up to ten of them, last updated first. It saves nothing. Add the `id`
of a saved lens to count the memories assigned to it.

**Reading through a lens.** Send `lens` in the body of `POST /v1/search`,
`/v1/recall` or `/v1/context`, or as a query parameter on `GET /v1/profile`.
[`GET /v1/memories?lens=<id>`](#listing-memories) pages through a lens, and
`GET /v1/lenses/:id/graph` returns the active memories in a lens (`limit`
default 200, max 500) and the edges between them (at most 5000); `truncated` is
`true` when either limit leaves something out. Vector matches and graph hops are
filtered too. An unknown lens answers `404 lens_not_found`; it never falls
back to all memories.

**Consolidated lenses.** With `consolidated: true` a lens leaves out:

- duplicates and outdated memories that the newest dream analysis proposes to
  merge or supersede, before you apply anything
- those that an applied [non-destructive run](#dreaming) marked
- episodes that an active distilled procedure was made from

Each is hidden only while the memory that stands in for it is active, within its
validity dates and in the same lens. Runs made inside another lens do not count.
Historical and `asOf` reads show them. No memory is changed, so undoing a dream
run or turning the flag off brings them back.

`GET /v1/lenses/:id/hidden` lists what a consolidated lens leaves out as
`{ "items": [{ "memory", "standIn", "reason" }], "truncated" }`. `standIn` is
the memory the lens shows instead, and `reason` is `duplicate`, `outdated` or
`distilled`. It returns at most 200, and `truncated` says when there are more.

**Dreaming respects lenses.** It can [stay inside one](#dreaming). A run over
everything refuses to merge two memories when a lens shows only one of them, and
a procedure it distills is in the lenses that show all of its sources and kept
out of the others. This is judged again whenever you change the lens or its
assignments. A procedure you put in or out by hand stays there.

**A lens is not a permission.** The same token can still read without one. To
keep an MCP client inside a lens, [pin its connection](mcp.md#lenses). Lenses
do not apply to `GET /v1/memories/:id`, the other graph routes, exports or
shared workspaces.

### Dreaming

Dreaming looks for near-duplicates, outdated facts, unlinked related memories and
repeated episodes. It proposes changes, and nothing happens until you apply them.

- `POST /v1/dream/analyze` with `{ lens?, nonDestructive?, maxMemories?,
  maxProposals?, useAi? }` saves a run with its proposals. `useAi` needs Pro.
- `GET /v1/dream/runs` (optional `limit`, `lens`), `GET /v1/dream/runs/:id`
- `POST /v1/dream/runs/:id/apply` with `{ proposalIds? }`
- `POST /v1/dream/runs/:id/revert`

**Non-destructive runs.** With `nonDestructive: true`, applying a run only adds
to the graph. Every stored memory keeps its text, tags, status and dates.

| Proposal | Non-destructive | Otherwise |
| --- | --- | --- |
| `link_memories` | Adds the edge, unless it exists | Adds or replaces the edge |
| `merge_duplicate` | Adds a `relates_to` edge | Merges the tags and supersedes the duplicate |
| `supersede_outdated` | Adds a `relates_to` edge | Supersedes the older memory |
| `distill_procedure` | Adds a procedure with `derived_from` edges | The same |

A [consolidated lens](#lenses) hides the memories such a run marked as duplicate
or outdated. Undoing the run removes the edges and hides the procedure.

**Dreaming inside a lens.** With `lens`, a run reads only the memories in that
lens and is always non-destructive: superseding a memory would change it for
every other lens. `nonDestructive: false` with a lens answers `400`, and an
unknown lens `404 lens_not_found`. The edges and procedures it creates show only
in that lens and in reads without a lens, even when another lens shows all of
their sources. Proposals about a memory that has since left the lens are
rejected when you apply the run. Two memories can hold one edge of a kind, so a
pair already linked is not linked again for a second lens.

The default without a lens is `nonDestructive: false`. MCP and the CLI
(`openmemory dream`) always ask for non-destructive runs. So does "Find overlaps"
in the dashboard; its separate "Rewrite memories" button does not.

### Listing memories

`GET /v1/memories` returns one page of memories using keyset pagination. It
never uses `OFFSET`, so page 500 costs the same as page 1, and memories written
while you page do not shift or repeat later pages.

| Param | Values | Default |
| --- | --- | --- |
| `cursor` | `nextCursor` from the previous page | first page |
| `limit` | 1–200; larger values are clamped to 200 | 50 |
| `q` | Case-insensitive substring of content, tags or `metadata.title` (max 500 chars). `%`, `_` and `\` match literally. | none |
| `type` | `fact`, `preference`, `decision`, `episode`, `insight`, `profile`, `procedure` (or `all`) | all types |
| `status` | `active`, `superseded`, `archived`, `forgotten`, `historical` (everything except forgotten), `all` | `active` |
| `sort` | `updated`, `created`, `signals` (tag count + entity count), `type` | `updated` |
| `order` | `asc`, `desc` | `desc` |
| `tag` | Exact tag | none |
| `lens` | Only memories this [lens](#lenses) shows. An unknown id answers `404 lens_not_found`. A consolidated lens hides redundant memories from `active` only; the other statuses list them | none |
| `format` | `page` forces the page shape with no other params | none |

Response:

```json
{ "items": [Memory], "nextCursor": "eyJ2Ijox….1k3x9a", "totalEstimate": 1342, "totalIsLowerBound": false }
```

- `nextCursor` is `null` on the last page. Pass it back unchanged with the
  same filters; `limit` may change between pages.
- `totalEstimate` counts memories matching the filters, up to 10,000. It is
  returned on the first page only (no `cursor`), with `totalIsLowerBound: true`
  when more than 10,000 match.
- Rows are ordered by `(sortKey, id)`, so ties are stable.
- Cursors are opaque and bound to the tenant (a sandbox counts as its own
  tenant), the filters and the sort. An edited, foreign or mismatched cursor
  returns `400 { "error": "invalid_cursor" }`; start again from the first
  page. Invalid params return `400 { "error": "invalid_memory_query" }`.
  `offset` cannot be combined with the page shape.
- `q` matches each field separately: content, the tags joined by spaces, and
  `metadata.title`. Matching ignores ASCII letter case; other characters must
  match exactly (`é` does not match `É`). Results are the same whether or not
  the search index is used.
- Search is backed by a contentless trigram FTS5 index (`memories_search`) in
  the Durable Object. Graphs that existed before it are indexed in the
  background in batches by a Durable Object alarm. Until that finishes, and
  for queries under three characters or `status=forgotten`/`all` (forgotten
  memories are not indexed), search uses an escaped `LIKE` scan.
- Every `sort` has a `(status, is_latest, sortKey, id)` index for the default
  `active` filter and a `(sortKey, id)` index for the others, so pages seek
  the index instead of sorting the filtered set. `signals` is a generated
  column (`signals_count`) that stays in sync with the tags and entities.
- `x-openmemory-sandbox` is honored like on every other memory route.

**Backward compatibility.** A request that sends none of `cursor`, `q`,
`type`, `status`, `sort`, `order`, `tag`, `lens` or `format=page` gets the legacy
response: a bare `Memory[]` ordered by `created_at desc`, with `limit`
(default 200, max 1000), `offset`, `includeHistorical` and the
`x-total-count`/`x-has-more` headers. In page mode,
`includeHistorical=true` changes the default `status` to `historical`.

### Updating a memory

`PATCH /v1/memories/:id` never rewrites the text in place. It stores a new
memory, returns it, and links it to the one named in the path. `content` is
required; the rest is optional.

| Field | Meaning | When left out |
| --- | --- | --- |
| `relationship` | `updates` replaces the memory: the old one becomes `superseded` and the new one names it in `supersedesId`. `extends` and `derives` keep the old one active | `updates` |
| `tags` | Replaces the tags; tags found in the new text are added to them | Kept |
| `metadata` | Merged into the current metadata | Kept |
| `confidence`, `importance` | 0 to 1 | Kept |
| `validFrom`, `validUntil` | When the new version applies | For `updates`: from now, with no end, even if the old one had one. Otherwise kept |
| `source` | Where the new version came from | `api` |

Each call costs one daily write. The answer is `404` for an unknown or forgotten
memory.

An `updates` call ends every workspace share of the memory it replaces. The new
version is not shared until it is shared again.

In the SDK:

```ts
const updated = await client.updateMemory(id, {
  content: "We ship on Mondays.",
  importance: 0.9,
});
updated.id; // a new id; `updated.supersedesId === id`

const { current, raw, revisions } = await client.getMemoryHistory(updated.id);
```

`getMemoryHistory` covers one id. To read what an edit replaced, follow
`supersedesId` back. The dashboard does both: **Edit** and **Version history**
are in the memory inspector.

### Bulk forget

`POST /v1/memories/forget` forgets up to 1,000 memories in one request. It
takes a safety snapshot of the graph first.

Body:

```json
{ "ids": ["mem_1", "mem_2"], "reason": "optional" }
```

- `ids` holds 1 to 1,000 ids, each 1 to 200 characters. Duplicates are
  collapsed. There are no tag or type filters: to forget by filter, page
  `GET /v1/memories` and pass the ids.
- The forget is one transaction: every listed memory is forgotten or none is.
- It uses no daily writes.

Response (`200`):

```json
{
  "forgotten": ["mem_1"],
  "alreadyForgotten": ["mem_2"],
  "notFound": [],
  "vectorIndex": { },
  "safetySnapshot": { "status": "created", "snapshotId": "…", "createdAt": "…" }
}
```

- `notFound` lists unknown ids. They do not fail the request.
- `alreadyForgotten` lists memories that were forgotten before this request.
  They are left untouched.
- `vectorIndex` reports the vector deindex, which is best-effort as it is for
  `DELETE /v1/memories/:id`.
- `safetySnapshot` and the `x-openmemory-safety-snapshot` header are the same
  as on the other snapshotting routes. The snapshot has trigger `bulk_forget`,
  is never debounced, and does not count against the manual snapshot limit.
  When no listed id is a live memory, nothing is written and no snapshot is
  taken: `safetySnapshot` is `{ status: "skipped", reason: "nothing_to_forget" }`.

Errors:

| Status | When |
| --- | --- |
| `403 session_required` | The request used an OAuth bearer token. |
| `409 safety_snapshot_unrestorable` | The graph is over the snapshot restore limits (10,000 memories including forgotten ones and other history, or 50,000 edges). Nothing is forgotten. |
| `503` with the snapshot warning code (`snapshot_storage_unavailable`, `snapshot_write_failed`, `snapshot_timeout`) | The safety snapshot could not be taken. Nothing is forgotten. The body carries the failed `safetySnapshot`. |

Unlike the other snapshotting routes, bulk forget does not run without its
snapshot. `DELETE /v1/memories/:id` still works when snapshots are
unavailable. On a sandbox the snapshot is skipped and the forget proceeds. See
[snapshots and sandboxes](snapshots-and-sandboxes.md#bulk-forget).

### Listing graph edges

`GET /v1/graph/edges?format=page` (or any request with `cursor`) returns
`{ items, nextCursor, totalEstimate?, totalIsLowerBound? }`. Edges are ordered by their key
`(sourceId, relationship, targetId)`, which never changes, so weight updates
during iteration cannot skip or repeat an edge. `limit` defaults to 1000 and is
clamped to 5000; `includeHistorical=true` includes edges between historical
memories. Cursor rules match the memory listing. Without `format=page` or
`cursor`, the legacy bare array ordered by weight with `offset` paging is
returned.

### Remaining hard caps

These caps are deliberate and reported, not silent:

| Endpoint | Cap | How it is reported |
| --- | --- | --- |
| `GET /v1/memories` (page mode) | 200 per page | `nextCursor` continues |
| `totalEstimate` (memories and edges) | counts up to 10,000 | `totalIsLowerBound: true` |
| `GET /v1/graph/edges` (page mode) | 5000 per page | `nextCursor` continues |
| `GET /v1/graph/:id/neighbors` | `limit` default 100, max 500 | `x-openmemory-truncated: true` header; `format=page` returns `{ items, truncated }` |
| `POST /v1/exports` / imports | 10,000 memories, 50,000 edges per payload | `400 invalid_graph_export` |
| `POST /v1/memories/forget` | 1,000 ids per request | the request is rejected by body validation |

### Snapshots & Sandboxes
Full details: [snapshots and sandboxes](snapshots-and-sandboxes.md).
- `GET /v1/snapshots` — `{ snapshots, limits, usage, storageConfigured }`
- `POST /v1/snapshots` — body `{ label? }`; one daily export; `429 snapshot_limit_exceeded` (Free 3, Pro 50 manual snapshots); `503 snapshot_storage_unavailable` without R2
- `POST /v1/snapshots/:snapshotId/restore` — body `{ confirmTenantId, preview?, mode?: "replace" | "merge", conflictPolicy? }`; same validation and quota path as `POST /v1/imports`
- `DELETE /v1/snapshots/:snapshotId`
- `GET /v1/sandboxes` — `{ sandboxes, limits }`
- `POST /v1/sandboxes` — body `{ name }`; forks the graph into an isolated sandbox tenant; one daily export; `429 sandbox_limit_exceeded` (Free 1, Pro 10)
- `DELETE /v1/sandboxes/:sandboxId`
- `POST /v1/sandboxes/:sandboxId/promote` — body `{ preview?, conflictPolicy? }`; merges the sandbox into the main graph through the merge import

Send `x-openmemory-sandbox: <sandbox-id>` with any tenant memory route to read
and write that sandbox instead of the main graph. Unknown or foreign ids return
`404 sandbox_not_found`. The management routes above return
`409 sandbox_context_not_allowed` when the header is present.

Replace imports, overwriting merges, snapshot restores, large or merging dream
applies, tenant purges, and sandbox promotes take an automatic safety snapshot
first. Responses carry `safetySnapshot` in the body and either
`x-openmemory-safety-snapshot: <id>` or
`x-openmemory-safety-snapshot-warning: <code>`. If R2 is unavailable, the
operation still runs and the warning is returned. Bulk forget
(`POST /v1/memories/forget`) is the exception: it returns `503` and forgets
nothing.

### Custom Memory Plugins
Per-tenant plugin registry stored in the tenant's `MemoryGraph` Durable Object
SQLite (no D1). Free plans allow 2 plugins, Pro allows 20; create, update and
test each consume one daily write. See [plugins](plugins.md) for the SDK
contract, signing, and the Cloudflare Dynamic Workers runtime.
- `GET /v1/plugins` — `{ sdkVersion, plan, limit, dynamicWorkerDispatcher, plugins }`; plugins carry `hasSigningSecret` + `secretHint` (last 4 chars), never the secret
- `POST /v1/plugins` — body `{ name, runtime: "webhook" | "dynamic_worker", endpointUrl? (public https only), workerScript?, hooks: ("on_remember" | "on_recall" | "on_dream")[], enabled?, timeoutMs? (100-3000), signingSecret? (>= 32 chars) }`; returns `201` with `signingSecret` only when the server generated it; `400 invalid_plugin_endpoint` for blocked URLs; `403 plugin_limit_exceeded` at the plan cap
- `PATCH /v1/plugins/:pluginId` — partial update; `null` clears `description` / `endpointUrl` / `workerScript`; `rotateSigningSecret: true` returns a new secret once
- `DELETE /v1/plugins/:pluginId`
- `POST /v1/plugins/:pluginId/test` — body `{ hook?, sample? }`; sends a dry-run sample payload and returns `{ ok, pluginId, hook, status, latencyMs, httpStatus?, output, truncated?, error }`; `501` with `error: "dynamic_worker_dispatcher_unconfigured"` when a `dynamic_worker` plugin has no `PLUGIN_DISPATCHER` binding

Enabled `on_remember` plugins run on `POST /v1/memories`; enabled `on_recall`
plugins run on `POST /v1/search` and `POST /v1/recall`. Both fail open: a
plugin error, timeout, or invalid response is recorded on the plugin row
(`lastStatus`, `lastError`, `failureCount`) and the request proceeds.

### Account, Workspaces, & Shared Memories
- `GET /v1/account`
- `DELETE /v1/account`
- `PATCH /v1/account/profile`
- `PATCH /v1/account/workspace`
- `POST /v1/account/members`
- `DELETE /v1/account/members/:memberId`
- `GET /v1/workspaces`
- `DELETE /v1/workspaces/:workspaceId`
- `GET /v1/workspaces/:workspaceId/members`
- `PATCH /v1/workspaces/:workspaceId/members/:memberId`
- `DELETE /v1/workspaces/:workspaceId/members/:memberId`
- `POST /v1/workspaces/:workspaceId/invitations`
- `DELETE /v1/workspaces/:workspaceId/invitations/:invitationId`
- `POST /v1/workspace-invitations/:invitationId/accept`
- `GET /v1/workspaces/:workspaceId/shares`
- `POST /v1/workspaces/:workspaceId/shares`
- `GET /v1/workspaces/:workspaceId/shares/:shareId`
- `DELETE /v1/workspaces/:workspaceId/shares/:shareId`
- `POST /v1/workspaces/:workspaceId/search`

### OAuth Client & Grant Management
- `GET /v1/oauth/clients`
- `POST /v1/oauth/clients`
- `DELETE /v1/oauth/clients/:clientId`
- `GET /v1/oauth/connections`
- `DELETE /v1/oauth/connections/:clientId`

### Operator Admin
Operator-only control plane, separate from end-user sessions. Every route
authenticates with Cloudflare Access (`Cf-Access-Jwt-Assertion` header or
`CF_Authorization` cookie, RS256 verified against the team's JWKS) or the
`OPENMEMORY_OPERATOR_SECRET` break-glass secret (`X-OpenMemory-Operator-Secret`
or `Authorization: Bearer`). Unconfigured deployments fail closed with `503`.
See [deployment](deployment.md#operator-admin-access).
- `GET /v1/operator/me` — current operator identity and configured auth methods
- `GET /v1/operator/tenants?q=&plan=free|pro&limit=50&offset=0` — workspaces with owner, stored `plan`, `effectivePlan` (stored plan or `OPENMEMORY_PRO_EMAILS`), `proViaAllowlist`, and member count; `plan` filters on the effective plan
- `PATCH /v1/operator/tenants/:workspaceId/plan` — body `{ "plan": "free" | "pro", "reason"?: string (<= 240) }`; writes an `operator.plan_updated` row to `workspace_audit` when the plan changes
- `GET /v1/operator/tenants/:workspaceId/usage` — quota and Vectorize drift for one tenant: `quota` (`activeMemories`, `dailyWrites`, `dailyRecalls`, `dailyExports`, each `{ used, limit, ratio, exceeded }` against the effective plan), `overQuota`, and `semanticIndex` (`status`, `expectedVectors`, `staleVectorCandidates`, and `missingVectors` / `staleVectors` counted on a sample of up to 25 ids each). Read-only; returns counts, never memory content or ids
- `GET /v1/operator/audit?limit=50` — recent operator audit entries, newest first

### MCP Streamable HTTP
- `POST /mcp` (12 tools: `remember`, `recall`, `profile`, `forget`, `shared_workspaces`, `shared_list`, `shared_read`, `shared_search`, `snapshot_list`, `snapshot_create`, `dream`, `dream_list`; resources: `openmemory://profile`, `openmemory://recent`; prompt: `context`)
- `POST /mcp?lens=<lens-id>` (or the `x-openmemory-lens` header) keeps the connection inside one of your [lenses](#lenses)
- `POST /mcp?sandbox=<sandbox-id>` (or the `x-openmemory-sandbox` header) points memory tools at a sandbox owned by the authenticated tenant

## Auth, Rate Limits, Quotas, & Reranking

Hosted sign-in uses **GitHub OAuth** and **Passwordless Email OTP** (Cloudflare Email Service `send_email` binding directly on the single `openmemory-api` Worker; optional Google OAuth when configured). Password authentication is disabled server-side.

If an account's email address was never verified, its first email-code sign-in verifies it and, in the same transaction, deletes the sessions, OAuth access and refresh tokens, consents, linked sign-in accounts (including a stored password) and OAuth clients it had. Dashboard users sign in again, and AI tools must register or reconnect and be approved again. Memories and workspaces are not changed. Accounts already verified keep everything.

During local development, pass `x-openmemory-user-id: local-user`. If `OPENMEMORY_API_TOKEN` is configured, also pass `Authorization: Bearer <token>`; it is an extra gate on the deployment, not an identity. Production rejects tenant headers by design and enforces Better Auth browser sessions or OAuth 2.1 PKCE bearer tokens (`memory:read`, `memory:write`, `memory:shared:read`).

### Authenticating REST calls

A server, CLI or SDK calls `/v1/*` with the same OAuth 2.1 access token an MCP client uses:

```sh
curl "$OPENMEMORY_API_URL/v1/memories" \
  -H "authorization: Bearer $OPENMEMORY_ACCESS_TOKEN"
```

- **Where the token comes from.** The OAuth flow described in [MCP](mcp.md): register a client (or create one in the dashboard), authorize with PKCE, and exchange the code at `/api/auth/oauth2/token`. The token is a signed JWT. Personal API keys do not exist yet.
- **Audience.** A token is accepted when its audience is the deployment origin (`resource=https://<host>`) or the MCP endpoint (`resource=https://<host>/mcp`), so a token an MCP client already holds works on REST.
- **Identity.** A bearer shaped like a JWT (three dot-separated parts) is always treated as the identity, on a deployed Worker and on localhost alike. The tenant is the token's subject; `x-openmemory-user-id` and the session cookie are ignored. A token that is expired, has the wrong audience, issuer or signature, or whose grant was revoked answers `401 { "error": "unauthorized" }` with a `WWW-Authenticate: Bearer` header. It is never retried as the cookie's or the header's tenant, even when those would have been accepted. If the keys or the grant cannot be read the answer is `503 { "error": "auth_unavailable" }`: retry, do not sign in again. A bearer that is not JWT-shaped is not an identity: it is only compared with `OPENMEMORY_API_TOKEN`.
- **Scopes.** A missing scope answers `403 { "error": "invalid_scope", "required_scope": "..." }`.

| Access | Scopes | Routes |
| --- | --- | --- |
| Read | `memory:read` | `GET /v1/memories`, `GET /v1/memories/:id`, `GET /v1/memories/:id/history`, `GET /v1/lenses`, `GET /v1/lenses/:id/graph`, `GET /v1/lenses/:id/hidden`, `GET /v1/sources/:sourceId`, `GET /v1/profile`, `GET /v1/readiness`, `GET /v1/snapshots`, `GET /v1/graph/edges`, `GET /v1/graph/stats`, `GET /v1/graph/relationships`, `GET /v1/graph/:id/neighbors`, `GET /v1/dream/runs`, `GET /v1/dream/runs/:id`, `POST /v1/search`, `POST /v1/recall`, `POST /v1/context`, `POST /v1/imports/preview` |
| Write | `memory:read` and `memory:write` | `POST /v1/memories`, `POST /v1/ingest`, `POST /v1/sources`, `POST /v1/sources/async`, `POST /v1/conversations`, `POST /v1/conversations/async`, `PATCH /v1/memories/:id`, `DELETE /v1/memories/:id`, `POST /v1/memories/:id/feedback`, `POST /v1/graph/edges`, `POST /v1/snapshots`, `POST /v1/exports`, `POST /v1/dream/analyze`, and for non-destructive runs `POST /v1/dream/runs/:id/apply` and `POST /v1/dream/runs/:id/revert` |
| Session only | none: a token answers `403 { "error": "session_required" }` | every method on `/v1/plugins*` and `/v1/sandboxes*`, including `GET`; `DELETE /v1/tenant`; `POST /v1/memories/forget`; `POST /v1/imports`; `POST /v1/snapshots/:snapshotId/restore`; `DELETE /v1/snapshots/:snapshotId`; `POST /v1/index/repair`; applying or reverting a dream run that is not non-destructive; `PUT` and `DELETE /v1/lenses/:id`; `POST /v1/lenses/:id/memories`; `POST /v1/lenses/preview`; any request that sends `x-openmemory-sandbox` |

What a token cannot do, whatever its scopes:

- **Sandboxes.** A token reaches only the personal graph. A request with the `x-openmemory-sandbox` header answers `403 session_required` before the sandbox is looked up, and the sandbox routes are closed to tokens.
- **Plugins.** Listing, creating, changing, deleting and testing plugins all need the session; the list holds webhook endpoints.
- **Purge, replace and bulk rewrite.** Tenant purge, bulk forget (`POST /v1/memories/forget`), graph import, snapshot restore and delete, index repair, and applying or reverting a dream run that rewrites memories are more than the `memory:write` consent covers. [Non-destructive runs](#dreaming) only add to the graph, so a token may apply and revert those. A token can still forget one memory at a time with `DELETE /v1/memories/:id`.
- **New routes.** A write route that is not in the Write row is session only until it is added there.

Scope and route class are checked before the tenant's graph or sandbox registry is touched, so an under-scoped token learns nothing about them. `/v1/account*`, `/v1/oauth/*`, `/v1/workspaces*` and `/v1/workspace-invitations*` accept only the session cookie, and `/v1/operator/*` only operator credentials. Plan quotas and the per-tenant rate limit apply to token calls as they do to session calls. The session cookie's origin and JSON content-type checks do not apply to token calls.

Every response includes `x-openmemory-request-id` and rate-limit headers. Per-tenant `free` and `pro` limits (`@openmemory/core` `PLAN_LIMITS`) enforce storage, daily UTC writes/recalls/exports, RPM, OAuth clients, workspace seats, Workers AI reranking, and async Queue/Workflow ingestion. Configure the global rate-limit safety valve with `OPENMEMORY_RATE_LIMIT_PER_MINUTE` or disable it with `OPENMEMORY_RATE_LIMIT_ENABLED=false` for controlled environments.

Set `OPENMEMORY_RERANK_MODEL` to opt into a bounded Workers AI rerank pass over recall candidates (Pro tier); leave it unset for deterministic-only recall.
