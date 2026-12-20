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
(`version`, `exportedAt`, `stats`, `memories`, `edges`). It is written to the
`MEMORY_EXPORTS` R2 bucket at `<tenant-id>/snapshots/<snapshot-id>.json`. The
tenant's `MemoryGraph` Durable Object keeps the metadata in a
`graph_snapshots` table, so snapshots need no D1 migrations.

| Route | Purpose |
| --- | --- |
| `GET /v1/snapshots` | `{ snapshots, limits, usage, storageConfigured }`. Each snapshot has `id`, `label`, `reason` (`manual` or `auto`), `trigger`, `createdAt`, `memoryCount`, `edgeCount`, and `bytes`. |
| `POST /v1/snapshots` | Body `{ label? }`. Takes a manual snapshot. Uses one daily export. Returns `429 snapshot_limit_exceeded` at the plan cap and `503 snapshot_storage_unavailable` when R2 is not bound. |
| `POST /v1/snapshots/:id/restore` | Body `{ confirmTenantId, preview?, mode?: "replace" \| "merge", conflictPolicy? }`. Uses the same validation, plan checks, and import code as `POST /v1/imports`. `preview: true` returns the import preview and changes nothing. The default mode is `replace`. |
| `DELETE /v1/snapshots/:id` | Deletes the metadata row and the R2 object. |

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
| `POST /v1/dream/runs/:id/apply` that applies 10 or more proposals, or any `merge_duplicate` or `supersede_outdated` proposal | `dream_apply` |
| `DELETE /v1/tenant` (purge) | `tenant_purge` |
| `POST /v1/sandboxes/:id/promote` (apply) | `sandbox_promote` |

Account deletion (`DELETE /v1/account`) does not take a snapshot. It deletes
every snapshot and sandbox the tenant owns.

The response reports what happened in two places:

- Headers: `x-openmemory-safety-snapshot: <snapshot-id>` when a snapshot was
  taken or reused, or `x-openmemory-safety-snapshot-warning: <code>` when it
  failed.
- Body: `safetySnapshot` set to one of
  `{ status: "created" | "reused", snapshotId, createdAt }`,
  `{ status: "skipped", reason: "empty_graph" | "sandbox" }`, or
  `{ status: "failed", warning: "snapshot_storage_unavailable" | "snapshot_write_failed" }`.

**Fail open, not closed.** When R2 is not bound or the write fails, the
destructive operation still runs and the response carries the warning. Blocking
a purge or restore because the backup store is down would leave a user unable
to manage their own data. The warning lets clients tell the user that this
change has no safety snapshot.

**Debounce.** If an automatic snapshot was taken in the last 60 seconds, it is
reused (`status: "reused"`) rather than taken again. That keeps a burst of
destructive calls cheap. The trade-off: if one destructive call follows another
within 60 seconds, the state between them is not captured on its own. The state
before the first call is.

Tenant purge (`DELETE /v1/tenant`) still deletes R2 objects under
`<tenant-id>/exports/`. Snapshots live under `snapshots/`, so the safety
snapshot taken just before the purge survives and can be restored. Delete
snapshots explicitly, or delete the account, to remove them.

## Sandboxes

A sandbox is a separate tenant with its own `MemoryGraph` Durable Object.
`POST /v1/sandboxes` creates it and seeds it from the current graph.

| Route | Purpose |
| --- | --- |
| `GET /v1/sandboxes` | `{ sandboxes, limits }`. Each sandbox has `id`, `name`, `tenantId`, `seededMemoryCount`, `seededEdgeCount`, and `createdAt`. |
| `POST /v1/sandboxes` | Body `{ name }`. Copies the graph into a new sandbox. Uses one daily export. Returns `429 sandbox_limit_exceeded` at the plan cap. The response includes `semanticIndex: { indexed, pending }`. |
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
  always operate on the main graph.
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
- Each sandbox keeps its own memory count and daily write and recall counters,
  with the same plan limits as the main graph: one `maxMemories` per sandbox,
  not a share of the main graph's cap. Creating a sandbox needs a full copy of
  the graph, and that copy would not fit if it had to share the main graph's
  cap. The total stored is bounded by `(1 + maxSandboxes) × maxMemories`
  (2 × 250 on Free).
- Requests per minute are charged to the owner's tenant, so sandboxes do not
  multiply the rate limit.
- Creating a sandbox uses one daily export, which limits how often the graph
  can be copied and re-embedded.
- Seeding embeds up to 500 active memories synchronously. Larger graphs stay
  searchable lexically. To finish semantic indexing, run
  `POST /v1/index/repair` with the sandbox header.
- Webhook plugins are not copied into sandboxes.

### Promote

Promote exports the sandbox and passes it to the main graph's merge import:

- Memories created in the sandbox are imported with their ids.
- Memories that are identical in both graphs are skipped.
- Memories the sandbox changed (updated, superseded, forgotten) show up as
  conflicts in the preview. `conflictPolicy: "skip"` (the default) keeps the
  main graph's version. `overwrite` takes the sandbox's version, and
  `semantic_merge` combines the two.

Run `preview: true` first to see `impact` and `duplicates`. Applying a promote
takes a `sandbox_promote` safety snapshot of the main graph. The sandbox is
not deleted after a promote.

## Known limits

- Import, restore, sandbox seeding, and promote all accept at most 10,000
  memories and 50,000 edges, the bounds of `GraphExportPayloadSchema`. Pro
  graphs larger than that can be snapshotted but not restored through these
  routes. Sandbox creation returns `409 graph_too_large`.
- There is no bulk-forget endpoint yet. When one is added, it should call
  `takeSafetySnapshot` with its own trigger.
- The dashboard UI for snapshots and sandboxes ships in a later change.
