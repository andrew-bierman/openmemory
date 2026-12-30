# Snapshots and Sandboxes

OpenMemory gives each tenant three ways to experiment without losing memory
data:

- **Version history** (existing): updates supersede older memories instead of
  overwriting them, forgets are soft, `asOf` recall reads the graph at a past
  point in time, and dream runs can be reverted.
- **Snapshots**: full copies of the graph stored in R2. You can take them on
  demand, and OpenMemory also takes them automatically before destructive
  operations. Any snapshot can be previewed and restored.
- **Sandboxes**: isolated copies of the graph that an agent can read and write
  freely. When the experiment works, promote the sandbox back into the main
  graph. When it does not, delete it.

## Snapshots

A snapshot is the same JSON document that `POST /v1/exports` produces
(`version`, `exportedAt`, `stats`, `memories`, `edges`) plus a `plugins` array
holding the tenant's plugin registrations and a `lenses` object holding its
lenses and their assignments. It is written to the
`MEMORY_EXPORTS` R2 bucket at `<tenant-id>/snapshots/<snapshot-id>.json`. The
tenant's `MemoryGraph` Durable Object keeps the metadata in a
`graph_snapshots` table, so snapshots need no D1 migrations.

| Route | Purpose |
| --- | --- |
| `GET /v1/snapshots` | `{ snapshots, limits, usage, storageConfigured }`. Each snapshot has `id`, `label`, `reason` (`manual` or `auto`), `trigger`, `createdAt`, `memoryCount`, `edgeCount`, and `bytes`. |
| `POST /v1/snapshots` | Body `{ label? }`. Takes a manual snapshot. Uses one daily export. Returns `429 snapshot_limit_exceeded` at the plan cap and `503 snapshot_storage_unavailable` when R2 is not bound. |
| `POST /v1/snapshots/:id/restore` | Body `{ confirmTenantId, preview?, mode?: "replace" \| "merge", conflictPolicy? }`. Uses the same validation, plan checks, and import code as `POST /v1/imports`. `preview: true` returns the import preview and changes nothing. The default mode is `replace`. |
| `DELETE /v1/snapshots/:id` | Deletes the metadata row and the R2 object. |

### Snapshots include plugin configuration

Snapshots are meant to be true history, so they record each plugin's `id`,
`name`, `description`, `runtime`, `endpointUrl` or `workerScript`, `hooks`,
`enabled`, `timeoutMs`, `createdAt`, and `updatedAt`. Signing secrets are
never stored in a snapshot.

A **replace** restore makes the plugin set match the snapshot, reversibly:

| Plugin state now | What the restore does |
| --- | --- |
| In the snapshot and still registered | Config and `enabled` go back to the snapshot. The current signing secret is kept. |
| Registered after the snapshot | Disabled, not deleted. `lastError` reads `disabled_by_restore:<snapshot-id>`. Re-enable it with `PATCH /v1/plugins/:id`. |
| In the snapshot but deleted since | Not recreated, because its secret is gone. Listed in `pluginsNotRestored`. |

The restore response, and the preview, carry
`plugins: { restored, disabled, unchanged, pluginsNotRestored }` and a
top-level `pluginsNotRestored`. A preview reports the planned changes and
applies none. Because a replace restore first takes a `snapshot_restore`
safety snapshot, which also records plugin config, restoring that safety
snapshot undoes the restore, plugins included.

A **merge** restore never touches plugins (`plugins: null`). Neither do plain
graph export (`POST /v1/exports`), import (`POST /v1/imports`, either mode),
or sandbox promote: those move memory data only. Snapshots taken before this
change have no `plugins` section, and restoring them leaves plugins alone.

### Snapshots include lenses

A **replace** restore adds back each [lens](api.md#lenses) of the snapshot that
no longer exists, with the memories put in or out of it by hand. A tenant purge
deletes lenses, so this is how to get them back. A lens that still exists keeps
its current rules and assignments, and one made after the snapshot stays.

The restore response, and the preview, carry `lensesRestored` and
`lensesNotRestored`, both lists of `{ id, name }`. The second names lenses left
out because the account would pass 50. A **merge** restore touches no lens.
Snapshots taken before this change have no `lenses` section and restore as they
did. Plain exports and imports still carry no lenses.

### Plan limits

| Limit (`PLAN_LIMITS`) | Free | Pro |
| --- | --- | --- |
| `maxSnapshots`: manual snapshots kept | 3 | 50 |
| `autoSnapshotRetention`: automatic snapshots kept | 3 | 20 |
| `maxSandboxes` | 1 | 10 |

Automatic snapshots never count against `maxSnapshots`. When a new automatic
snapshot would go over `autoSnapshotRetention`, OpenMemory deletes the oldest
automatic snapshots and their R2 objects. Manual snapshots are never pruned.
To make room for a new one, delete an old one yourself.

### Automatic safety snapshots

OpenMemory snapshots the current graph right before these operations, after
their own validation and quota checks pass:

| Operation | `trigger` |
| --- | --- |
| `POST /v1/imports` with `mode: "replace"`, or a merge with `conflictPolicy` set to `overwrite` or `semantic_merge` | `import_replace` |
| `POST /v1/snapshots/:id/restore` that replaces the graph or overwrites/merges existing memories | `snapshot_restore` |
| `POST /v1/dream/runs/:id/apply` that applies 10 or more proposals, or any `merge_duplicate` or `supersede_outdated` proposal, unless the run is [non-destructive](api.md#dreaming) | `dream_apply` |
| `DELETE /v1/tenant` (purge) | `tenant_purge` |
| `POST /v1/sandboxes/:id/promote` (apply) | `sandbox_promote` |
| `POST /v1/memories/forget` (bulk forget) | `bulk_forget` |

Account deletion (`DELETE /v1/account`) does not take a snapshot. It deletes
every snapshot and sandbox the tenant owns.

The response reports what happened in two places:

- Headers: `x-openmemory-safety-snapshot: <snapshot-id>` when a snapshot was
  taken or reused, or `x-openmemory-safety-snapshot-warning: <code>` when it
  failed.
- Body: `safetySnapshot` set to one of
  `{ status: "created" | "reused", snapshotId, createdAt }`,
  `{ status: "skipped", reason: "empty_graph" | "sandbox" | "nothing_to_forget" }`, or
  `{ status: "failed", warning: "snapshot_storage_unavailable" | "snapshot_write_failed" | "snapshot_timeout" | "snapshot_not_restorable" }`.
  Only a purge reports `snapshot_not_restorable`.

If an import, restore, or promote fails after the snapshot step, the error
response carries the same header and `safetySnapshot` field:

- `400 graph_import_failed`: the import step failed. The graph write itself is
  atomic, so a failed write leaves the previous graph in place. A merge can
  also report this after its write committed, if reading the merged memories
  back fails.
- `500 lens_restore_failed`: a replace restore wrote the graph, then could not
  add back the lenses, and left plugins alone. Restoring again repeats all
  three.
- `500 plugin_restore_failed`: a replace restore wrote the graph, then could
  not restore plugin settings. The graph is already the snapshot's, and some
  plugins may be restored and others not. Check and fix plugin settings
  directly. If a safety snapshot was taken, keep the first `safetySnapshot.snapshotId`: it holds the graph
  from before the restore. Each retry takes another automatic snapshot, and
  retention pruning can then delete that first one. The snapshot you were
  restoring can be pruned too if it is an automatic one.

**Fail open, not closed.** When R2 is not bound or the write fails, the
destructive operation still runs and the response carries the warning. Blocking
a purge or restore because the backup store is down would leave a user unable
to manage their own data. The warning lets clients tell the user that this
change has no safety snapshot.

**Bulk forget fails closed.** `POST /v1/memories/forget` is the exception. If
its safety snapshot cannot be taken, it returns `503` with the warning code
and forgets nothing. Blocking it does not lock anyone out of their data:
`DELETE /v1/memories/:id` still forgets one memory at a time without a
snapshot.

**Dangling edges.** Older releases could store a snapshot with an edge to a
missing memory. A restore leaves such an edge out; a merge restore keeps it if
the live graph still holds the memory. Promote does the same for a sandbox edge
to a memory the main graph no longer has. Preview counts exclude edges that are
left out.

**Unrestorable graphs stop the change.** Before saving any snapshot,
OpenMemory checks it against the limits every restore has: at most 10,000
memories (history included), 50,000 edges, and every record valid. Edges that
point to a missing memory are left out of the snapshot. If the graph fails the
check, nothing is saved:

- Replace and overwriting imports, restores, dream applies that need a
  snapshot, sandbox promotes, and bulk forgets return `409 safety_snapshot_unrestorable`,
  say why, and change nothing.
- `DELETE /v1/tenant` still deletes your data and reports the
  `snapshot_not_restorable` warning. No copy of the graph is kept.
- A manual snapshot (REST or MCP) returns `409 snapshot_unrestorable`. Use
  `POST /v1/exports` to keep a copy.

This also blocks restoring an older snapshot over a graph that fails the check.
The only way through is to purge first, which permanently discards the current
graph, so export it before you do. A snapshot that exceeds the time budget
below is not checked.

A graph over 32 MiB cannot be read out in one piece, so it fails this check too.
`POST /v1/exports` and `POST /v1/sandboxes` answer `409 graph_too_large` for it,
which means there is no way to copy it yet.

**Time budget.** A safety snapshot gets 10 seconds. If the export and R2 write
take longer, the operation proceeds and reports
`{ status: "failed", warning: "snapshot_timeout" }` with the warning header.
A bulk forget returns `503` instead.

**Debounce.** `dream_apply` and `sandbox_promote` reuse an automatic snapshot
from the last 60 seconds (`status: "reused"`), but only when the graph has not
changed since. Each snapshot records a graph version: a fingerprint of the
ingestion generation plus row counts and latest `updated_at` of memories,
edges, plugins, and lenses. Any row-count or `updated_at` change in between changes it
and forces a fresh snapshot; background extraction that only rewrites tags,
entities, and metadata may not. `tenant_purge`, `import_replace`,
`snapshot_restore`, and `bulk_forget` are never debounced; they always take a
fresh snapshot.

Tenant purge (`DELETE /v1/tenant`) still deletes R2 objects under
`<tenant-id>/exports/`. Snapshots live under `snapshots/`, so the safety
snapshot taken just before the purge survives and can be restored. Delete
snapshots explicitly, or delete the account, to remove them.

## Bulk forget

`POST /v1/memories/forget` forgets up to 1,000 memories by id in one request.
The body is `{ ids, reason? }`: 1 to 1,000 ids, each 1 to 200 characters.
Duplicate ids are collapsed. It takes ids only. To forget by tag or type, page
`GET /v1/memories` with the filter and pass the ids.

- One `bulk_forget` safety snapshot is taken before anything is forgotten.
  Every request that forgets at least one memory gets its own snapshot.
- A request that would forget nothing, such as a retry or a list of unknown
  ids, takes no snapshot and writes nothing. It returns `safetySnapshot` as
  `{ status: "skipped", reason: "nothing_to_forget" }`, so retries do not push
  the snapshot holding the undo out of retention.
- The graph write is one transaction: all the listed memories are forgotten
  or none are.
- Unknown ids come back in `notFound` and do not fail the request. Memories
  that were already forgotten come back in `alreadyForgotten` and are left
  untouched.
- The `200` response is
  `{ forgotten, alreadyForgotten, notFound, vectorIndex, safetySnapshot }`
  with the safety snapshot headers. Removing the vectors is best-effort, as
  for `DELETE /v1/memories/:id`.
- If the snapshot cannot be taken the request returns `503` and nothing is
  forgotten (see "Bulk forget fails closed" above). If the graph is over the
  restore limits it returns `409 safety_snapshot_unrestorable`. On a sandbox
  the snapshot is skipped and the forget proceeds.
- It needs the dashboard session. OAuth bearer tokens get
  `403 session_required`.
- It uses no daily writes, and the snapshot does not count against
  `maxSnapshots`.
- Typed client: `forgetMemories(input, requestOptions?)` returns a
  `BulkForgetResult`.

## Sandboxes

A sandbox is a separate tenant with its own `MemoryGraph` Durable Object.
`POST /v1/sandboxes` creates it and seeds it from the current graph.

| Route | Purpose |
| --- | --- |
| `GET /v1/sandboxes` | `{ sandboxes, limits }`. Each sandbox has `id`, `name`, `tenantId`, `seededMemoryCount`, `seededEdgeCount`, `forkedAt`, and `createdAt`. |
| `POST /v1/sandboxes` | Body `{ name }`. Copies the graph into a new sandbox. Uses one daily export. Returns `429 sandbox_limit_exceeded` at the plan cap. The response includes `semanticIndex: { indexed, pending, repair? }`. |
| `DELETE /v1/sandboxes/:id` | Hard-deletes the sandbox graph (the sandbox Durable Object is retired), its vectors, and its exports. |
| `POST /v1/sandboxes/:id/promote` | Body `{ preview?, conflictPolicy? }`. Merges the sandbox into the main graph with the existing merge import. `preview: true` returns the merge preview and changes nothing. |

### Tenancy model

The sandbox tenant id is derived from the owner's tenant id:
`<tenant-id>~sbx-<12 hex chars>`. That id names the sandbox's Durable Object,
its Vectorize partition, and its R2 prefix.

- `normalizeTenantId` replaces `~` in every caller-supplied tenant id, so no
  header, session, or OAuth subject can name a sandbox tenant directly.
- The sandbox registry lives in the owner's Durable Object (`graph_sandboxes`).
  A sandbox id resolves only after the caller is authenticated as the owner and
  the id is found in that owner's registry. If another tenant sends the same id,
  they get `404 sandbox_not_found`. A malformed id gets `400 invalid_sandbox`.
- Vectors use the sandbox tenant id as their partition key. Main-graph recall
  never returns sandbox memories, and sandbox recall never returns main-graph
  memories. Shared workspace grants are created only from the main graph.

### Targeting a sandbox

- REST: send `x-openmemory-sandbox: <sandbox-id>` with any tenant route
  (`/v1/memories`, `/v1/search`, `/v1/context`, `/v1/dream/*`, `/v1/imports`,
  `/v1/index/repair`, and so on). Snapshot and sandbox management routes return
  `409 sandbox_context_not_allowed` when this header is present, because they
  always operate on the main graph. Plugin routes (`/v1/plugins*`) return
  `409 sandbox_not_supported`: plugins are registered on the main graph only,
  so sandboxes cannot multiply `maxPlugins` or outbound webhooks.
- Typed client: `createOpenMemoryClient(baseUrl, { ..., sandbox: id })` adds
  the header to every memory request. The snapshot and sandbox management
  methods always target the main graph.
- MCP: point the client at `https://<host>/mcp?sandbox=<sandbox-id>`, or send
  the `x-openmemory-sandbox` header. Authorization is the same OAuth token as
  the main graph. `remember`, `recall`, `forget`, `profile`, the resources, and
  the `context` prompt then use the sandbox. `snapshot_list` and
  `snapshot_create` are refused in sandbox mode.

```jsonc
// Example MCP client entry for an experiment
{
  "mcpServers": {
    "openmemory-sandbox": {
      "type": "http",
      "url": "https://openmemory.biermancollective.com/mcp?sandbox=3f9a1c2b7d4e"
    }
  }
}
```

### Quotas inside a sandbox

- The sandbox count is capped by `maxSandboxes`.
- Every daily counter (writes, recalls, exports) and the per-minute rate limit
  are charged to the owner's tenant, through REST, MCP, imports, and the
  memory lifecycle alike. Sandboxes do not get their own daily quotas, and
  deleting and recreating a sandbox does not reset anything. `GET
  /v1/readiness` with the sandbox header reports the owner's daily counters.
- A sandbox write is charged before it is saved. The owner and the sandbox are
  stored separately, so a save that then fails is not refunded.
- Only `maxMemories` is checked against the sandbox itself: one `maxMemories`
  per sandbox, not a share of the main graph's cap. Creating a sandbox needs a
  full copy of the graph, and that copy would not fit if it had to share the
  main graph's cap. The total stored is bounded by
  `(1 + maxSandboxes) × maxMemories` (2 × 250 on Free).
- Creating a sandbox uses one daily export, which limits how often the graph
  can be copied and re-embedded.
- Seeding embeds at most 500 active memories inline, to keep sandbox creation
  well inside the Worker subrequest budget. The rest stay searchable lexically
  and are reported as `semanticIndex.pending`, with a `repair` hint. Run
  `POST /v1/index/repair` with the sandbox header to finish semantic indexing;
  it runs in bounded batches.
- Webhook plugins are not copied into sandboxes, and plugin hooks do not run
  for sandbox writes.

### Promote

Each sandbox records `forkedAt`, the `exportedAt` of the parent graph it was
seeded from. Promote exports the sandbox, keeps only memories and edges whose
`createdAt` or `updatedAt` is after `forkedAt`, or that were imported or
rewritten in the sandbox since it was seeded, and passes that to the main
graph's merge import:

- Memories created in the sandbox are imported with their ids.
- Seeded memories the sandbox never touched are not sent at all, so a promote
  never replays the sandbox's stale copy over changes made to the main graph
  since the fork.
- Memories the sandbox changed (updated, superseded, forgotten) show up as
  conflicts in the preview. `conflictPolicy: "skip"` (the default) keeps the
  main graph's version. `overwrite` takes the sandbox's version, which is how
  a forget in the sandbox propagates, and `semantic_merge` combines the two.
  Background extraction that only enriches tags, entities, and metadata does
  not bump `updatedAt`, so it does not by itself mark a seeded memory as
  changed for promote.

Run `preview: true` first to see `impact` and `duplicates`. Applying a promote
takes a `sandbox_promote` safety snapshot of the main graph. The sandbox is
not deleted after a promote.

## Dashboard

- **Graph switcher** (sidebar header): Main, each sandbox, "Fork to sandbox…"
  (shows `used / maxSandboxes`), and Promote/Delete for the active sandbox.
  The active sandbox lives in the URL as `?sandbox=<id>`; a search middleware
  on the workspace layout keeps it across navigation, and the workspace API
  client sends `x-openmemory-sandbox`. Every tenant query key carries the
  sandbox id, so Main and sandbox caches never mix. A quiet banner under the
  header marks sandbox mode, and Connect shows `/mcp?sandbox=<id>`.
- **Promote**: a dialog previews new, changed, and forgotten counts with a
  conflict-policy select, then applies and shows the safety snapshot result.
- **History** (`/history`): a timeline of manual and automatic snapshots with
  reason badges (a `bulk_forget` snapshot reads "Before bulk forget"),
  counts, size, and relative time; "Snapshot now" with an
  optional label; Restore (preview of memory/edge counts and plugin changes,
  confirmed by typing the tenant id); Delete. Plan caps show beside the form.
- **Undo**: replace import, dream apply, promote, and restore show a toast
  whose "Undo" opens the restore confirm for the returned safety snapshot. A
  failed safety snapshot shows a warning toast instead.

## Account deletion

`DELETE /v1/account` purges every sandbox first. If any sandbox cannot be
purged, it stops before touching the owner's graph, control-plane rows, or
snapshots, and returns `500 sandbox_cleanup_failed` with `sandboxErrors` and
`sandboxesDeleted`. The registry rows for the failed sandboxes stay so a retry
finishes the job. If stored snapshots or exports then cannot be deleted from
R2, it stops before the owner's graph and control-plane rows and returns
`500 export_cleanup_failed` with the `exports` and `snapshots` cleanup results,
so the still-signed-in owner can retry. After purging, it re-lists the registry (up to three rounds)
to catch a sandbox created mid-deletion. A sandbox whose seed finishes after
its registry row is gone purges its own graph and fails with
`409 sandbox_seed_aborted`. The success response includes `sandboxesDeleted`
and `sandboxErrors: 0`.

## Known limits

- A sandbox starts with a copy of your [lenses](api.md#lenses) and their
  assignments. Promote does not bring lens changes back, so a memory added
  through a lens in a sandbox has to be assigned again on the main graph.
  Exports contain no lenses.
- Neither snapshots nor exports contain dream runs or the
  [revision log](data-model.md#raw-memories-and-derived-views). A replace
  restore clears dream runs, so a consolidated lens shows what they had marked,
  and leaves the revision log as it is.
- **Replace restore is not atomic with concurrent writes.** A replace restore
  runs safety snapshot → purge → re-import → re-index as separate steps. A
  write that lands between the safety snapshot and the purge is in neither
  the restored graph nor the safety snapshot; a write that lands during
  re-import or re-index survives alongside the restored data, but may be
  indexed under the previous ingestion generation and need
  `POST /v1/index/repair`. Pause agents (or MCP clients) writing to the tenant
  while restoring, and check the graph afterward.

- Passing that check does not mean your plan can restore the snapshot. A
  restore costs one daily write per memory in it, history included (Free 50,
  Pro 5,000), and must fit the plan's memory and edge limits (Free 2,500
  edges). A larger snapshot is saved, but restoring it returns `429`.
- A plain export keeps edges that point to a missing memory, and import rejects
  them. Remove those edges from the file before importing it.
- Import, restore, sandbox seeding, and promote all accept at most 10,000
  memories and 50,000 edges, the bounds of `GraphExportPayloadSchema`. Pro
  allows more active memories than that. A larger graph cannot be snapshotted,
  so the operations listed under "Unrestorable graphs stop the change" are
  refused for it, and sandbox creation returns `409 graph_too_large`.
- Bulk forget needs a snapshot, so a graph over the restore limits cannot use
  it. Forgotten memories still count toward the 10,000, so forgetting does
  not bring a graph back under the limit. Use `DELETE /v1/memories/:id`.
- Each bulk forget adds one automatic snapshot, and only
  `autoSnapshotRetention` of them are kept (Free 3, Pro 20). A sweep split
  across more requests than that loses the snapshot from before its first
  batch. Take a manual snapshot before a sweep that needs several requests.
- Forgetting a memory revokes its workspace shares. Snapshots do not record
  shares, so restoring a snapshot does not bring them back. Share the memory
  again after a restore.
