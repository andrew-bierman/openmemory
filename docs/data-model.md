# OpenMemory Data Model

This document describes the launch-time data shape across the Cloudflare-native
stack. Every table, object, binding, and relationship here maps back to current
code.

## Tenant Boundary

OpenMemory stores product memory by tenant. In local development, the tenant is
resolved from `x-openmemory-user-id`. In hosted production, tenant identity is
session/OAuth-backed and header tenant mode is rejected outside localhost.

```mermaid
flowchart LR
  User[Better Auth user] --> Workspace[workspace]
  User --> Owner[workspace_member owner]
  User --> Tenant[tenant id]
  Tenant --> DO[MemoryGraph Durable Object]
  Tenant --> Vectorize[Vectorize namespace]
  Tenant --> R2[R2 export prefix]
  Tenant --> Snapshots[R2 snapshot prefix]
  Tenant --> Sandbox[sandbox tenant tenant~sbx-id]
  Sandbox --> SandboxDO[own MemoryGraph Durable Object]
  MCP[OAuth token on /mcp or /v1] --> Tenant
```

Sandboxes are derived tenants named `<tenant-id>~sbx-<12 hex>`. The
`~` character never survives `normalizeTenantId`, so a header, session, or
OAuth subject can never name a sandbox tenant directly. A sandbox is reachable
only through the `x-openmemory-sandbox` header (or `?sandbox=` on `/mcp`), and
only after the id is found in the authenticated owner's `graph_sandboxes`
registry. See [snapshots and sandboxes](snapshots-and-sandboxes.md).

The effective tenant id is normalized before it is used as the Durable Object
name. That keeps casing differences from creating separate graph partitions.

## D1 Control Plane

Drizzle ORM defines the D1 schema in `apps/api/src/db/schema.ts`, and Drizzle Kit generates schema-only migrations in `apps/api/drizzle/` (zero data seeding in migrations; applied to production exclusively through CI migration gates with ordering and D1 Time Travel recovery checks).

| Table | Purpose | Important relationships |
| --- | --- | --- |
| `user` | Better Auth user profile and identity root. | Owns `session`, `account`, `workspace`, and OAuth grants. |
| `session` | Better Auth session cookie records. | `session.user_id -> user.id`. |
| `account` | Better Auth provider/account credentials (GitHub / optional Google OAuth links). | `account.user_id -> user.id`. |
| `verification` | Better Auth verification state. | Independent auth support table. |
| `jwks` | OAuth/JWT signing keys used by Better Auth OAuth Provider. | Read by bearer verification on `/mcp` and `/v1`. |
| `oauth_client` | Dynamic and dashboard-managed OAuth client registrations for MCP and other clients. | Optional `user_id -> user.id`; first-party MCP rows are public PKCE clients owned by a user and disabled by client id. |
| `oauth_access_token` | Issued OAuth access tokens. | Carries user/client/session references and scopes. |
| `oauth_refresh_token` | Issued refresh tokens and revocation state. | `user_id` is required. |
| `oauth_consent` | User consent records for OAuth clients/scopes and `grant_version` revocation binding. | `client_id` plus `user_id`. |
| `workspace` | Session-backed workspace/control-plane tenant with `plan` (`free` or `pro`). | `owner_user_id -> user.id`. |
| `workspace_member` | Owner/admin/member rows with explicit acceptance timestamps. | `workspace_id -> workspace.id`, optional `user_id -> user.id`. |
| `workspace_invitation` | Single-use hashed capability invitations for team membership. | `workspace_id -> workspace.id`, `inviter_user_id -> user.id`. |
| `workspace_share_directory` | Directory index of explicitly shared read-only memory versions per workspace. | `workspace_id -> workspace.id`, `owner_user_id -> user.id`. |
| `workspace_audit` | Audit log of workspace membership, invitation, and share lifecycle actions. | Indexed by `workspace_id`. |
| `passwordless_otp` | HMAC-hashed 6-digit email OTP records with expiry and attempt counters. | Keyed by normalized `email`. |
| `passwordless_throttle` | Durable atomic rate-limit counters for OTP sends and verifications. | Keyed by email/IP bucket `key`. |
| `send_budget` | Atomic staging/run send cap ledger (`0008_send_budget.sql`). | Guards bounded OTP email delivery in staging/qualification runs. |

The product graph is not stored in D1. D1 is the auth/control-plane database;
Durable Objects hold tenant graph state.

## Durable Object Memory Graph

Each tenant maps to one `MemoryGraph` Durable Object in
`apps/api/src/memory-graph.ts`. The object uses SQLite-backed Durable Object
storage.

| Entity | Shape | Notes |
| --- | --- | --- |
| Memory | `id`, `content`, `tags`, `metadata`, `type`, `confidence`, `importance`, `status`, `isLatest`, `supersedesId`, `entityIds`, timestamps. | Active memories are default recall candidates. Superseded/forgotten rows remain available for historical/export paths. |
| Edge | `sourceId`, `targetId`, `relationship`, `weight`, `metadata`, timestamps. | Relationship values come from the canonical taxonomy in `packages/core/src/index.ts`. |
| Memory tag | `memory_id`, `tag`. | Used for filtering and dashboard stats. |
| Memory entity | `memory_id`, `entity_id`. | Used for deterministic graph expansion and related-memory links. |
| Graph revision | `graph_revisions`: `kind` (`memory`/`edge`), `memory_id`, `target_id`, `cause`, `ref_id`, `record_json`, `created_at`. | Append-only copies taken before a rewrite. |
| Lens | `memory_lenses`: `id`, `rules_json`, timestamps; `lens_assignments`: `lens_id`, `memory_id`, `included`, `derived`. | User-defined read views. Copied into sandboxes and snapshots, not into exports. |
| Ingestion job | `sourceId`, `status`, `input`, `metadata`, `result`, timestamps. | Async source ingestion state for Queue/Workflow processing. |
| Profile summary | Derived from current profile/preference/fact memories. | Returned by `/v1/profile` and MCP `profile`. |
| Graph snapshot | `graph_snapshots`: `id`, `label`, `reason` (`manual`/`auto`), `trigger`, `r2_key`, `memory_count`, `edge_count`, `bytes`, `created_at`. | Metadata for R2 snapshot objects. Survives tenant purge and graph restore; cleared on account deletion. |
| Sandbox | `graph_sandboxes`: `id`, `name`, `seeded_memory_count`, `seeded_edge_count`, `created_at`. | Registry of sandbox tenants owned by this tenant. Survives tenant purge; cleared on account deletion. |

```mermaid
erDiagram
  MEMORY ||--o{ MEMORY_TAG : has
  MEMORY ||--o{ MEMORY_ENTITY : mentions
  MEMORY ||--o{ EDGE : source
  MEMORY ||--o{ EDGE : target
  MEMORY ||--o| MEMORY : supersedes
  INGESTION_JOB ||--o{ MEMORY : creates
```

## Raw Memories and Derived Views

What a memory was when it was stored, and what recall shows now, are kept apart.

**Raw record.** Updating a memory inserts a new row and leaves the old text in
place. The few operations that rewrite a row or replace an edge first copy it to
`graph_revisions`, an append-only log, in the same transaction:

| Cause | When |
| --- | --- |
| `import_overwrite`, `import_semantic_merge` | A merge import rewrites a memory |
| `import_edge` | An import replaces an edge, whatever its conflict policy |
| `edge_update` | An edge is saved again with other values |
| `dream_apply`, `dream_revert` | Dreaming, or its undo, rewrites the kept memory, replaces an expiry the superseded memory had, or replaces or unlinks an edge |
| `supersede` | A new version replaces an expiry the old one had |

Background extraction adds tags and entities in place and lists them in
`metadata.extraction.addedTags` and `addedEntityIds`. Undoing a distilled
procedure soft-forgets it (`forgetReason: "dream_reverted"`) and keeps its
`derived_from` edges. `GET /v1/memories/:id/history` returns the current row,
the raw record and the revisions.

Limits: lifecycle fields (`status`, `isLatest`, `updatedAt`), feedback counters
and background refreshes of an automatic link are not logged. Tags found in the
text while a memory is first saved are part of the raw record. Snapshots and
exports do not contain the log. A restore or replace import keeps the log of
this tenant; a tenant purge and account deletion erase it. The restore itself
does not log what it replaces: a row it drops or changes survives only in the
safety snapshot. History returns the newest 200 revisions at most and sets
`truncated` when there are more.

**Lenses.** A lens is a saved, read-only view with an id and rules the user
chooses. OpenMemory ships none. `memory_lenses` holds the rules and
`lens_assignments` holds memories put in or out by hand, and distilled procedures
judged by their sources (`derived` = 1). A lens is applied when
reading and never changes a memory. See [Lenses](api.md#lenses).

**Dream runs.** `dream_runs.lens_id` names the lens a run read, and
`non_destructive` = 1 means that applying it changes no memory. What a run inside
a lens creates carries `metadata.dreamLens`, on edges and on distilled
procedures, and other lenses leave it out. See [Dreaming](api.md#dreaming).

## Relationship Taxonomy

The canonical graph relationship catalog is exported from
`packages/core/src/index.ts` and served through `/v1/graph/relationships`.

| Relationship | Category | Direction | Default weight | Meaning |
| --- | --- | --- | --- | --- |
| `updates` | temporal | reverse | 0.95 | Newer memory updates an older memory. |
| `extends` | temporal | forward | 0.82 | Newer memory adds detail without replacing the old one. |
| `derives` | provenance | forward | 0.78 | Memory was derived from another memory/source. |
| `supports` | causal | forward | 0.72 | Source strengthens the target. |
| `blocks` | causal | forward | 0.7 | Source prevents or conflicts with the target. |
| `depends_on` | causal | forward | 0.76 | Source requires target context. |
| `replaces` | temporal | reverse | 0.9 | Source supersedes the target. |
| `uses` | provenance | forward | 0.64 | Source references or uses target material. |
| `improves` | causal | forward | 0.68 | Source improves the target. |
| `shares_entity` | semantic | bidirectional | 0.46 | Memories mention the same extracted entity. |
| `next_chunk` | sequence | forward | 0.52 | Source chunk adjacency. |
| `previous_chunk` | sequence | reverse | 0.52 | Reverse source chunk adjacency. |

Edge writes validate against this taxonomy at the HTTP boundary and again in the
Durable Object.

## Embeddings and Vectorize

When `AI` and `MEMORY_VECTORS` are configured, `apps/api/src/semantic-index.ts`
creates embeddings with the configured `EMBEDDING_MODEL` and writes vectors to
Vectorize. Vector ids are tenant-scoped so one tenant cannot retrieve another
tenant's vectors.

Vectorize metadata is deliberately limited to scalar routing fields:
`tenantId`, `memoryId`, `source`, `status`, and `isLatest`. Tags, entities,
relationships, source offsets, and confidence signals remain canonical graph
data and are hydrated from the Durable Object after candidate retrieval.

Imports, sandbox seeding, index repair, dream applies and chunked ingestion
index memories in batches of 50: one embedding call and one upsert per batch.
The graph is read before the embedding, after it and after the upsert, so a
memory that is edited, forgotten or purged meanwhile does not keep a vector. If
Workers AI rejects a batch, its memories are embedded one at a time, so one bad
text does not keep the others out of the index.

The search path uses semantic candidates when available and falls back to
deterministic keyword/graph ranking when embeddings are not configured.

Recall query embeddings are cached in each Worker isolate for 10 minutes (256
entries, least recently used evicted first), keyed by model, tenant and exact
query text. A repeated query skips the Workers AI call, and keeps its semantic
matches while Workers AI is down. Vectorize, the generation checks and graph
ranking still run every time, so results are never served from the cache.

## Source and Conversation Ingestion

`POST /v1/sources` ingests long-form documents as ordered chunk memories.
`POST /v1/conversations` ingests AI chat transcripts as ordered conversation
chunk memories. Both paths index each chunk, enqueue deterministic entity and
relationship extraction, link related memories, and write `next_chunk` /
`previous_chunk` edges between adjacent chunks.

Conversation memories set `conversationId` on the memory row and preserve
transcript provenance in metadata:

- `sourceId`
- `title`
- `conversationId`
- `messageStartIndex` and `messageEndIndex`
- `messageCount`
- `roles`
- `startedAt` and `endedAt` when message timestamps are present
- `ingestion.strategy: "conversation-transcript-v1"`

Async transcript ingestion uses `POST /v1/conversations/async`, the same
`SOURCE_INGESTION_QUEUE`, and the same Durable Object ingestion-job ledger as
document ingestion.

Chunk memory ids are derived from the source id, the ingestion generation and the
chunk index, so a retried job reuses the chunks it already wrote and does not
restore ones forgotten in between.

`GET /v1/readiness` includes a semantic-index diagnostic derived from the
canonical Durable Object graph plus sampled Vectorize lookups when Vectorize is
bound. The diagnostic reports:

- expected current vectors from active latest graph memories
- stale vector candidates from superseded, historical, or forgotten graph
  records
- sampled missing current vectors
- sampled stale vectors that still exist in Vectorize
- whether `/v1/index/repair` is recommended

`POST /v1/index/repair` deletes tenant-scoped vectors for stale graph records
before re-upserting every active latest graph memory. Its response includes
attempted, indexed, failed, skipped, and bounded provider error samples so live
smoke can distinguish remote-provider failure from local Wrangler's expected
semantic-provider limitations. The graph remains the source of truth; Vectorize
is treated as an eventually consistent secondary index.

## R2 Exports

`POST /v1/exports` serializes the current tenant graph and writes JSON to R2
when `MEMORY_EXPORTS` is bound.

Export keys use:

```txt
<tenant-id>/exports/<timestamp>.json
```

The export payload contains `version`, `exportedAt`, graph `stats`, `memories`,
and `edges`.

Snapshots use the same payload and are stored at:

```txt
<tenant-id>/snapshots/<snapshot-id>.json
```

Tenant purge leaves the `snapshots/` prefix alone, so the safety snapshot taken
before the purge can still be restored. Account deletion deletes the whole
prefix and every sandbox tenant.

`POST /v1/imports/preview` validates an OpenMemory graph export against the
resolved tenant after the caller supplies a matching `confirmTenantId`. It
returns incoming counts, existing graph counts, bounded duplicate/new memory ID
lists, field-level duplicate conflict summaries, and the expected replace/merge
impact without mutating the graph.

`POST /v1/imports` imports an OpenMemory graph export into the resolved tenant
after the same tenant confirmation and validation.

- `mode: "replace"` is intentionally destructive: it purges the current tenant
  Durable Object graph, best-effort deletes stale Vectorize ids, imports
  validated memory and edge records with their original IDs and timestamps, then
  re-indexes active latest memories.
- `mode: "merge"` is additive: it skips incoming memories whose IDs already
  exist in the tenant, imports new memories, upserts export edges, validates
  that every edge endpoint exists in either the current graph or incoming
  export, and re-indexes only newly imported active latest memories.
- `conflictPolicy: "overwrite"` can be used with merge after previewing
  conflicts. It replaces changed duplicate memory records by ID, refreshes
  their tags/entities, upserts export edges, and re-indexes overwritten active
  latest memories.
- `conflictPolicy: "semantic_merge"` can be used with merge after previewing
  conflicts. It keeps the existing memory ID and lifecycle state, combines
  changed content with an imported-update section, unions tags/entities, merges
  metadata with an `openmemoryImportMerge` provenance record, and re-indexes
  the synthesized active latest memory. The default policy is `skip`.

## Tenant Purge

`DELETE /v1/tenant` hard-deletes the resolved tenant's Durable Object graph data
after the caller supplies a matching `confirmTenantId`. The operation removes
memories, edges, memory tags, memory entities, and ingestion jobs from the
tenant Durable Object, along with the revision log and lenses. It also best-effort deletes matching Vectorize ids using
the `t_<tenant-hash>:<memory-id>` vector id convention, which keeps hosted
tenant IDs under Cloudflare Vectorize's 64-byte vector-id limit, and best-effort
deletes R2 export objects under `<tenant-id>/exports/`.

`DELETE /v1/account` is the session-backed account deletion path. It requires
matching `confirmEmail` and `confirmTenantId`, purges the tenant graph first,
best-effort deletes Vectorize ids and R2 export objects under the tenant export
prefix, then deletes user-owned D1 control-plane rows for OAuth grants,
sessions, auth accounts, owned workspaces, workspace memberships, and the user
record.

Both destructive routes report R2 cleanup counts without returning object
contents or unrelated tenant keys. Operators should still apply an R2 lifecycle
policy for abandoned exports and defense-in-depth retention control.

## Queues and Workflows

| Binding | Message | Consumer |
| --- | --- | --- |
| `SOURCE_INGESTION_QUEUE` | `IngestionQueueMessage` with `kind: "source"` or `kind: "conversation"`, `sourceId`, `tenantId`, `generation`, and request timestamp. The input is read from the ingestion job. | Starts `SOURCE_INGESTION_WORKFLOW` when configured, otherwise processes inline. |
| `MEMORY_EXTRACTION_QUEUE` | `MemoryExtractionMessage` with `memoryId`, `tenantId`, and reason. | Starts `MEMORY_EXTRACTION_WORKFLOW` when configured, otherwise processes inline. |

Both consumers retry failed messages and write structured error telemetry.

## OAuth and MCP

Better Auth OAuth Provider owns discovery, dynamic client registration, consent,
token issuance, JWKS, and bearer verification. OpenMemory also exposes
authenticated dashboard management routes over the same `oauth_client` rows for
first-party public PKCE MCP clients.

```mermaid
sequenceDiagram
  participant Client as MCP Client
  participant Auth as Better Auth OAuth Provider
  participant API as OpenMemory Worker
  participant Graph as Tenant MemoryGraph

  Client->>API: GET /.well-known/oauth-protected-resource/mcp
  Client->>Auth: Dynamic client registration / authorization
  Auth-->>Client: Bearer access token with memory scopes
  Client->>API: POST /mcp with Bearer token
  API->>Auth: Verify JWT/JWKS
  API->>Graph: remember/recall/profile/forget (+ shared_* read-only grants)
  Graph-->>API: Tenant memory result
  API-->>Client: MCP tool response
```

MCP exposes 12 tools over streamable HTTP:

- Personal graph (`memory:read`, `memory:write`): `remember`, `recall`, `profile`, `forget`
- Snapshots: `snapshot_list` (`memory:read`), `snapshot_create` (`memory:write`)
- Dreaming: `dream_list` (`memory:read`), `dream` (`memory:write`)
- Shared workspaces (`memory:shared:read`, OAuth required): `shared_workspaces`, `shared_list`, `shared_read`, `shared_search`

Resources: `openmemory://profile`, `openmemory://recent`. Prompt: `context`.

## Readiness Snapshot

`GET /v1/readiness` returns a safe operational summary for the resolved tenant:

- tenant source and normalized tenant id
- graph counts, density, entity count, tag count
- semantic index status, expected vector count, stale candidate count, sampled
  missing vectors, sampled stale vectors, and repair recommendation
- relationship catalog size and top relationship distribution
- binding availability booleans
- auth mode plus GitHub/Google provider readiness without secret values
- plan (`free`/`pro`), tier limits, current usage snapshot, and optional `limitRequestUrl`
- MCP endpoint and metadata URLs
- rate-limit status
- warning codes for incomplete optional production bindings

The endpoint does not expose secrets, raw tokens, private keys, full memory
contents, or cross-tenant state.
