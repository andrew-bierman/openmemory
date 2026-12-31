# Changelog

All notable changes to OpenMemory are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and
Semantic Versioning (`vMAJOR.MINOR.PATCH`).

## Unreleased

### Security

- The first email-code sign-in of an account that was never verified now
  deletes its sessions, OAuth tokens, consents, linked sign-in accounts
  (including a stored password) and OAuth clients. Reconnect AI tools after
  that sign-in. Memories and workspaces are unchanged. Accounts are matched
  by email address regardless of capitals (A to Z).
- The dashboard's recent recall queries are kept per account (per tenant on a
  local server). They were one list per browser, so the next account to sign in
  saw the previous one's queries. Signing out or deleting the account now erases
  them, and the old shared list is discarded.
- A shared memory is no longer readable by teammates after its `validUntil`
  passes, and a memory that is expired or not yet valid cannot be shared.

### Fixed

- Dashboard page loads no longer eat the free plan's 60 requests/minute. GET and
  HEAD requests authenticated by the dashboard's browser session now use a
  separate bucket capped by the global per-minute limit, while writes, API
  keys, OAuth/MCP calls and sandbox traffic keep the plan limit.
- Deleting an account no longer leaves stored exports or snapshots behind when
  their storage delete fails. `DELETE /v1/account` now stops with
  `500 export_cleanup_failed` before it deletes the memories and the account,
  so the same request can be retried. It used to delete the account anyway,
  after which nobody could sign in to remove the remaining files.
- `openmemory ingest` and `backfill` with `--sandbox` recorded their uploads as
  if they were in Main, so a later run without it skipped those items as
  already uploaded, and the other way round. Each graph now has its own
  entries. Entries written before this release count as Main.

### Added

- A memory can be edited from the dashboard: **Edit** in the memory inspector
  changes its text, tags and importance. Saving stores a new version that
  supersedes the old one, and the inspector moves to it. An expiry still ahead
  is kept. Workspace shares of the old version end, and the dialog says so.
- The memory inspector has a "Version history" section with the text a memory
  had before, when it changed and why, and the earlier versions it replaced.
- The client SDK has `updateMemory(id, input)` for `PATCH /v1/memories/:id`.
- The Brain page's import / restore form takes an export file by picking it or
  dropping it on the form. The file is checked in the browser first (valid
  JSON, memory and edge counts, size, export date) and shown as a one-line
  summary instead of being rendered into the text box, so multi-megabyte
  exports no longer freeze the page. Files over 25 MB are refused with a
  message. Pasting JSON still works.
- `openmemory ingest` reads the `conversations.json` of a ChatGPT or Claude data
  export, given directly or found in a directory. Each conversation becomes a
  transcript tagged `chatgpt-export` or `claude-export`; lines that may hold a
  secret are removed and email addresses masked before upload. Reruns skip
  conversations already imported, and `openmemory undo` forgets them. Any other
  `.json` file given directly is now refused instead of uploaded as a document.
- The dashboard has a command palette (`⌘K` on macOS, `Ctrl+K` elsewhere, or
  the "Search" button in the sidebar). It searches the loaded memories as you
  type with a fuzzy matcher that ranks content, tags and types, highlights the
  matched text, shows a preview of the active memory and refines the list
  with the server once the query is long enough. It also jumps to every
  section of the workspace and captures a memory.
- The memory table is navigable from the keyboard: `/` focuses the search
  field, `↑`/`↓` (or `j`/`k`) move the active row, `Enter` opens it in the
  inspector, and the active row is announced to screen readers.
- MCP `remember` accepts `confidence`, `importance`, `validFrom`, `validUntil`
  and `conversationId`, with the same bounds as the REST API.
- The dashboard has a "Skip to main content" link, the row actions in the
  memory table name the memory they act on, the switch control meets the 24px
  minimum target size, links get a themed focus outline, and every transition
  and animation stops when the OS asks for reduced motion.

### Changed

- Bulk forget (`POST /v1/memories/forget`) classifies and forgets up to 1,000
  memories with a constant number of graph statements. It no longer reads each
  memory, FTS index entry and share grant in its own statement.

### Fixed

- `openmemory undo` with several paths forgets nothing when one of them has no
  ledger. It used to forget the others first and then fail. When forgets fail
  outright, it now says so instead of blaming the account.
- A backfill review line with a blank `identity` is refused before anything is
  uploaded. Every later line with the same blank identity used to be dropped as
  a duplicate.
- A dream reply the CLI cannot read, and a recall result whose optional fields
  are of another type, no longer end in a raw JavaScript error.
- A dream apply or undo that fails after you switch lens or leave the page is
  now reported in a toast. It used to be reported nowhere.
- Remembering or updating a memory with a `validUntil` that is not after its
  `validFrom` is rejected with a 400. It used to be stored and then never
  appear in recall at any time. The CLI's `--valid-until` now also rejects a
  value equal to `--valid-from`.
- `POST /v1/graph/edges` rejects a `validUntil` that is not after `validFrom`
  with a 422. Saving an ended edge again with a past `validUntil` keeps its
  start, and an edge saved with only a past `validUntil` no longer gets a start
  after its end.
- A search index that failed or was skipped during a write is rebuilt on the
  next start. It could be trusted again with missing or old text, so recall and
  memory listings missed memories. A listing search whose index fails now scans
  instead of returning an error.
- Recall without its full-text index no longer lets forgotten, superseded,
  expired or untagged memories use up the 1,000 rows it scans.
- MCP `remember` no longer reports an error for a memory it saved when adding it
  to the lens fails, and says so when the lens was deleted meanwhile.
- A dream run whose every proposal is rejected when applied ends as `rejected`
  instead of staying `pending`.
- Recall reranking uses Workers AI output that arrives as an object, or with
  text after the JSON, instead of falling back to the normal order.
- Dreaming no longer proposes merging a statement with its opposite, such as
  "is allowed" and "is not allowed".
- Dreaming ignores memories that have expired or are not valid yet. It used to
  distill them into live procedures.
- The seven-day activity chart no longer repeats or skips a day around a
  daylight-saving change.
- A graph over 32 MiB answers `409 graph_too_large` to an export or fork, and a
  replace import, restore or promote onto it is refused. It used to be replaced
  without a safety snapshot.
- Deleting a team keeps its owner's operator-granted Pro plan.
- Undoing a dream no longer brings back a memory that was updated since, and
  applying one no longer restores text from a source forgotten since, or retires
  the only valid copy of a fact.
- Undoing an older dream no longer drops tags that a newer merge added to the
  same memory, and an undo at the memory limit counts the procedure it removes.
- Dreaming no longer fails on a graph whose memories share entity ids longer
  than 80 characters.
- A conversation sent with 50 tags is stored. It used to be refused.
- Promoting a sandbox includes memories and edges imported into it and tags
  added by a dream merge, and never reuses a safety snapshot taken before an
  import changed the graph.
- A `semantic_merge` keeps a memory without an end date open-ended.
- A memory replaced from a later date stays in recall, profile and procedures
  until then. Its vector is removed at once, so only keyword recall finds it.
- Expired, scheduled and newer memories no longer crowd valid ones out of the
  profile, procedures, linked results or vector matches, and live recall no
  longer follows edges that have ended.
- `PATCH /v1/memories/:id`, `/v1/sources` and `/v1/conversations` no longer
  answer 500 for data they saved when the extraction queue is unavailable.
- An ingestion job whose workflow cannot start ends as `failed` instead of
  staying at `processing`.
- Chunks never split an emoji, conversation overlap no longer repeats messages
  longer than the overlap, blank input is refused, and a transcript's size limit
  counts only its message text.
- Memory metadata over 1 MB is refused as invalid input instead of answering 500.
- `PUT` routes accept only JSON, and lens bodies with unknown fields are
  refused. A form post used to clear a lens's rules.
- Blank workspace and display names are refused.
- The bearer scheme is accepted in any letter case.
- A refused `shared_search` no longer uses a recall.
- MCP tool and prompt calls may leave out `arguments`. A token without a needed
  scope gets a `WWW-Authenticate` challenge naming it, and `/mcp` sends CORS
  headers only to allowed origins.
- IDs with a `/` work in every route and client method, so an OAuth client whose
  ID is a URL can be revoked.
- The client reports a readable error for error objects and for replies that are
  not JSON.
- `openmemory ingest` uploads a file named twice once, sign-in advice names a
  self-hosted server's `--url`, and `openmemory logout` removes a damaged
  credentials file. `scripts/memory-import.ts` accepts procedures.
- Lens rules match accented tags in any letter case, so excluding `école` also
  leaves out `École`.
- Historical recall through a lens no longer loses results to stronger links or
  newer forgotten memories outside it.
- A consolidated lens keeps a memory whose stand-in has expired or is not valid
  yet, and reads no longer slow down with the number of episodes.
- A lens created or changed after a distillation leaves out procedures made
  from memories it does not show.
- `GET /v1/lenses/:id/graph` sets `truncated` when it leaves out edges.
- An import or snapshot restore no longer shows a procedure in a lens that leaves
  out one of the memories it was distilled from.
- Dreaming logs the expiry it replaces, extraction keeps stored tags exactly as
  they were saved, and a failed edge write leaves no stray revision.
- Purging an account also erases its words from the keyword search index.
- Selecting a loaded node, recoloring or resizing nodes no longer restarts the
  Brain's layout, and large graphs build faster.
- The Brain no longer stops at 1,000 memories. It streams 5,000 by default (or
  all of them on request), redraws only a few times while loading, and lists
  node cards 100 at a time.
- The dashboard refetches when its window regains focus, so memories written by
  an MCP client show up without the manual Refresh buttons, which are removed.
- Counts and statuses show a placeholder while loading instead of flashing `0`.
- The client encodes memory IDs in request paths. Forgetting an imported ID
  such as `m1?x` used to forget `m1`.
- Keyword recall finds Korean, Vietnamese, voiced kana and similar text, and
  words over 64 characters.
- Matches outside their validity window, and old versions of a linked memory,
  no longer crowd valid results out of recall.
- Background linking no longer overwrites an edge saved by a person or plugin,
  and saving an edge again keeps its original `validFrom`.
- `POST /v1/graph/edges` refuses an edge from a memory to itself (422) or to a
  forgotten memory (404). `graphDensity` counts linked pairs of active memories.
- Forgetting a memory again keeps its original time and reason.
- Merge imports reject repeated memory IDs. `semantic_merge` no longer repeats
  text already merged or shortens stored text.
- A memory superseded by a dream run no longer appears in later `asOf` results
  when it had a future expiry.
- An `on_recall` plugin no longer undoes the AI rerank order.
- MCP tools check input before charging quota and no longer return internal
  error text. `shared_search` counts against the daily recall quota, and a
  JSON-RPC batch may hold at most 20 messages.
- `GET /v1/memories` answers 400, not 500, for a `q` with a NUL character.
- Applying a dream run no longer loses its Undo after 25 later analyses.
  Retention used to delete the oldest runs whatever their state, which removed
  the rollback data of an applied run. Applied and partly applied runs are now
  kept until they are reverted.
- A memory whose `validFrom` is in the future stays out of recall, context,
  profile and procedures until that time. `asOf` and `includeHistorical`
  queries still return it.
- A possessive in a query (`Sarah's editor`) no longer adds a stray `s` search
  term, and queries longer than 24 terms are scored on the 24 that are
  searched.
- A `429` for the daily write quota now carries `Retry-After`, counted to the
  reset time already in the body.
- Browser clients on an allowed origin can read `x-openmemory-request-id`,
  `retry-after` and the `x-ratelimit-*` headers, and can send
  `mcp-protocol-version` and `mcp-session-id`.
- The MCP `forget` tool reports an unknown ID as a tool error instead of a
  plain "Memory not found." result.

- Undoing a distilled procedure hides it instead of deleting it. It stays
  readable by id as `forgotten`.

### Added

- `openmemory remember`, `recall` and `forget` in the CLI, matching the MCP
  tools: store a memory (with `--type`, `--tag`, `--confidence`,
  `--importance`, `--valid-from`, `--valid-until`), search with `--limit`,
  `--tag`, `--lens`, `--as-of` and `--include-historical`, and forget an id
  with `--reason`. All take `--json`.
- **Connect an agent to a lens**: with a lens active, every address, command and
  config under Connect carries it, together with the sandbox if one is open. A
  note says that new memories go into the lens and that a lens is not a
  permission.
- `@openmemory/client`: `ContextResult` declares each memory's `reason` and
  `score`, and `rerank`, which the API already returned.
- **Lenses in the dashboard** ([docs](docs/api.md#lenses)): make one from a
  starter or from scratch with a live preview, read Memories, recall, profile
  and Brain through it, put single memories in or keep them out, and leave it
  with one click. A memory saved while a lens is active also goes into it unless
  unticked. Brain compares one question with and without the lens and lists what
  a consolidated lens hides.
- **Reading a lens** ([docs](docs/api.md#lenses)): `GET /v1/memories?lens=<id>`
  pages through one, `POST /v1/lenses/preview` counts what its rules would show
  without saving them, and `GET /v1/lenses/:id/hidden` lists what a consolidated
  lens leaves out, why, and what stands in for it.
- Snapshots store lenses, and a replace restore adds back those that no longer
  exist ([docs](docs/snapshots-and-sandboxes.md#snapshots-include-lenses)).
  They used to be lost with a purge.
- **Dreaming inside a lens** ([docs](docs/api.md#dreaming)): `lens` on
  `POST /v1/dream/analyze` keeps a run, its links and its distilled procedures
  inside one lens. `nonDestructive: true`, always on with a lens, only adds
  edges and procedures and leaves every stored memory as it is.
  `GET /v1/dream/runs` filters by `lens`, and `GET /v1/dream/runs/:id` returns
  one run. MCP adds `dream` and `dream_list`, the CLI adds `openmemory dream`,
  and an OAuth token with `memory:write` can apply and revert non-destructive
  runs.
- **Lenses** ([docs](docs/api.md#lenses)): user-defined, read-only views that
  scope search, recall, context and profile by tag, type or hand-picked
  memories. `/mcp?lens=<id>` keeps an MCP connection inside one. With
  `consolidated: true` a lens also hides what dreaming found redundant.
  Dreaming no longer merges memories across a lens boundary.
- **Raw memory history** ([docs](docs/data-model.md#raw-memories-and-derived-views)):
  imports, dreaming and edge updates log the earlier record before changing it.
  `GET /v1/memories/:id/history` returns the current row, the raw record and
  the revisions.
- The MCP server sends instructions on when to recall and write back, and its
  tools and parameters are described in more detail. An optional agent skill
  covers more: `npx skills add andrew-bierman/openmemory --skill openmemory`.
- MCP tools declare read-only and destructive annotations.
- **Bulk forget with a safety snapshot** ([docs](docs/snapshots-and-sandboxes.md#bulk-forget)):
  `POST /v1/memories/forget` takes `{ ids, reason? }` with 1 to 1,000 ids and
  forgets them in one transaction. It takes a `bulk_forget` safety snapshot
  first, never debounced. Unlike the other snapshotting routes it fails
  closed: if the snapshot cannot be taken it answers `503` and forgets
  nothing. The response lists `forgotten`, `alreadyForgotten` and `notFound`
  ids. Dashboard session only; no daily writes are used. `@openmemory/client`
  adds `forgetMemories`.
- **Operator quota and Vectorize drift inspection** ([docs](docs/api.md#operator-admin)):
  `GET /v1/operator/tenants/:workspaceId/usage` reports one tenant's usage
  against its effective plan's limits, which limits it is over (for example
  after a demotion to `free`), and whether its vector index still matches its
  graph. It returns counts only. `@openmemory/client` adds
  `getOperatorTenantUsage`.
- **OAuth access tokens on the REST API** ([docs](docs/api.md#authenticating-rest-calls)):
  `/v1/*` tenant routes accept the OAuth 2.1 access token `/mcp` accepts, as
  `Authorization: Bearer`, so a server, CLI or SDK can call a hosted
  deployment without a browser session. Tokens issued for the deployment
  origin or for `/mcp` both work. `memory:read` covers reads of the
  personal graph; `memory:write` (with `memory:read`) covers creating,
  updating and forgetting memories, edges, ingestion, snapshots and exports.
  Tenant purge, graph import, snapshot restore and delete, index repair,
  dream apply or revert, every `/v1/sandboxes*` and `/v1/plugins*` route
  (reads included) and any request carrying `x-openmemory-sandbox` answer
  `403 session_required` to a token and still need the dashboard session.
  `/v1/readiness` reports `tenant.source: "oauth-bearer"` for these calls. A
  JWT-shaped bearer is always the identity: one that does not verify is
  refused with `401`, on localhost and beside a valid session cookie too,
  instead of falling back to the cookie or the tenant header.
- **OAuth Client ID Metadata Documents** ([docs](docs/mcp.md#client-id-metadata-documents-cimd)):
  an MCP client can use an `https` URL as its `client_id` and skip
  registration. Open to any URL, with no allowlist. The fetch refuses
  non-public hosts and every IP encoding of them, redirects, bodies over
  5 KB, and slow responses, and is rate-limited per caller, per origin and in
  total. The consent screen shows the `client_id` hostname. The metadata
  endpoints advertise `client_id_metadata_document_supported`.
- **Server-side memory pagination** ([docs](docs/api.md#listing-memories)):
  `GET /v1/memories` takes `cursor`, `limit` (default 50, max 200), `q`,
  `type`, `status`, `sort`, `order` and `tag`, and returns
  `{ items, nextCursor, totalEstimate? }`. Pages use a keyset on
  `(sortKey, id)`, never `OFFSET`, and seek new
  `(status, is_latest, sortKey, id)` indexes. `q` is a substring search over
  content, tags and `metadata.title`, backed by a new contentless trigram
  FTS5 index (`memories_search`). Existing graphs are indexed in batches by a
  Durable Object alarm; search uses an escaped `LIKE` scan with the same
  results until then. `totalEstimate` counts up to 10,000 and sets
  `totalIsLowerBound` beyond that. Cursors are bound to the tenant (and sandbox) and
  the filters; edited or foreign cursors return `400 invalid_cursor`.
  Requests without the new params keep the legacy array response.
- **Cursor pagination for graph edges**: `GET /v1/graph/edges?format=page`
  pages edges in key order. `GET /v1/graph/:id/neighbors` takes `limit`
  (default 100, max 500) and reports truncation in an
  `x-openmemory-truncated` header or `{ items, truncated }` with
  `format=page`.
- Client methods `listMemoriesPage`, `iterateMemoryPages`, `iterateMemories`,
  `listGraphEdgesPage`, `iterateGraphEdges` and `getNeighborsPage`.
  `listAllMemories` and `listAllGraphEdges` now follow cursors to the end
  instead of stopping after 200 offset pages.

- **Snapshots and sandboxes** ([docs](docs/snapshots-and-sandboxes.md)):
  - Named snapshots (`/v1/snapshots`) store full graph exports in R2, plus
    plugin registrations without secrets, and can be previewed and restored
    through the existing import path. A replace restore also restores plugin
    config, disables plugins added since, and reports deleted ones in
    `pluginsNotRestored`. Free plans keep 3, Pro plans keep 50.
  - Automatic safety snapshots are taken before replace imports, snapshot
    restores, large or merging dream applies, tenant purges, and sandbox
    promotes. Dream applies and promotes reuse a snapshot from the last 60
    seconds only if the graph is unchanged. Each snapshot has a 10-second
    budget. If R2 is unavailable, slow, or failing, the operation still runs
    and returns a warning header and body field.
  - Sandbox forks (`/v1/sandboxes`) copy the graph into an isolated tenant
    that is targeted with `x-openmemory-sandbox` or `/mcp?sandbox=<id>`.
    Daily quotas and the rate limit are charged to the owner. Promote merges
    only what changed since the fork, with a preview mode. Plugin routes are
    unavailable in a sandbox. Free plans get 1 sandbox, Pro plans get 10.
  - MCP tools `snapshot_list` and `snapshot_create`.
  - Client methods `listSnapshots`, `createSnapshot`, `restoreSnapshot`,
    `deleteSnapshot`, `listSandboxes`, `createSandbox`, `deleteSandbox`, and
    `promoteSandbox`, plus a `sandbox` client option.

- **1-Click MCP Connect Hub** (`/connect/$client`): presets for `npx add-mcp`
  (default), Claude Code, Codex, Cursor (one-click `cursor://` deeplink), VS
  Code, Claude Desktop, ChatGPT, Antigravity, Windsurf, and Gemini CLI, with
  copyable code blocks. Manual OAuth client registration now sits in a
  collapsed "Advanced" disclosure for non-DCR clients.
- **AI Elements primitives** in `@openmemory/ui`: `CodeBlock`, `Sources` /
  `SourceChip`, `Reasoning`, and `Suggestions`.
- **Recall upgrades**: quick-prompt suggestions, clickable source citations, a
  collapsed retrieval trace (Vectorize / BM25 / HippoRAG PPR / decay / MemRL
  signals), and Helpful / Not helpful MemRL feedback.
- **Dreaming / Graph-Weaver panel** on Brain: an XState v5 machine drives
  analyze → review → apply, with per-operation selection, Pro AI synthesis,
  and a Dream Journal with one-click Undo.

### Changed

- MCP `remember` no longer stores a second copy of a statement. When a current
  memory of the same type already says the same thing, it returns that memory
  and uses no daily write, so agents can retry safely. `POST /v1/memories`
  does the same with `?dedupe=true`; without it nothing changes.
- Merging a graph file, and previewing that merge, reads only the stored
  memories the file names. Both used to load every memory in the graph, even to
  add one. A memory's tags and entities are each written in one statement.
- Imports, snapshot restores, sandbox seeding, index repair, dream applies and
  chunked ingestion embed and store vectors 50 memories at a time. Each memory
  used to cost about eight subrequests of its own, so an index repair of a few
  hundred memories could exceed the Worker's subrequest limit. A new sandbox now
  has up to 500 memories semantically indexed at once, up from 50.
- Assigning memories to a lens (`POST /v1/lenses/:lensId/memories`) checks and
  writes up to 1,000 memory ids in a constant number of graph statements. It no
  longer reads each memory and writes its assignment one statement at a time.
- Dashboard recall uses the Memory Lab weights, graph hop depth, decay model and
  decay half-life. They used to be saved and never sent. The Balanced preset
  ranks as before; if you picked another preset or moved one of these sliders,
  results can come back in another order. The Lab warns when the semantic and
  keyword weights are both 0.
- Memory Lab says what each setting does. Settings that nothing uses yet (AI
  rerank, consolidation, enabled types and default tags) moved to a closed
  group, "Saved, not used yet". Saved configs and the JSON format are unchanged.
- The retrieval trace shows the lens, result limit, history switch, weights, hop
  depth and decay that were sent, and the reason and score the API returned for
  each memory. It used to show Lab weights that recall never read.
- Copied `add-mcp`, Claude Code and Codex commands quote the address, so zsh
  accepts one with a sandbox or lens.
- Dreaming in the dashboard starts with "Find overlaps", which leaves every
  stored memory as it is. "Rewrite memories" is a separate choice, replaces
  "Weave & Clean Graph" and is not offered inside a lens.

- **Better Auth 1.7.31** (`better-auth`, `@better-auth/oauth-provider`,
  `@better-auth/drizzle-adapter`, `@better-auth/memory-adapter`). The access
  token audiences now come from the `resources` model, so the OAuth tables
  added in migration 0010 are mapped in the adapter. Dynamic registration
  answers `201` and registers every client with all offered scopes; a client
  that omits `application_type` is treated as native when its callbacks are
  loopback or custom-scheme. `WWW-Authenticate` is exposed to browser clients.
- **Auth schema expanded for Better Auth 1.7** (migration `0010`): adds the
  `oauth_resource`, `oauth_client_resource` and `oauth_client_assertion`
  tables and nullable or defaulted columns on `oauth_client`,
  `oauth_access_token`, `oauth_refresh_token`, `oauth_consent` and `jwks`.
  Nothing is dropped; the dependency bump follows in a later release. Apply
  the migration to production right after merge (see
  [docs/deployment.md](docs/deployment.md#d1-migrations-drizzle-orm--ci-only-production-gate)).
- **No raw SQL for the D1 auth database**: the last 16 raw D1 SQL sites
  (account, OAuth client creation, MCP grant and JWKS reads, workspace
  invitations and membership, share directory, send budget, readiness probe)
  now use the Drizzle query builder with the same atomic single-statement and
  `db.batch` guarantees. `bun run db:sql-ratchet` now fails on any raw site
  unless it is a named, justified exception (none today). The send budget test
  moved from Python to `apps/api/test/send-budget.test.ts`.


- Graph import / restore now runs on an XState v5 state machine.

### Fixed

- **Relevance decides recall order**: a fresh or important memory could outrank
  a clearly more relevant one. Importance, confidence, feedback, freshness and
  activation can now lower a score by at most 22%, so they only reorder close
  matches, and a memory reached only through the graph stays below the best
  direct match. In historical searches, a directly matching current version
  ranks at least as relevant as the versions it replaced. `score` values differ from earlier releases. The optional AI
  reranker and recall plugins still run afterwards and can change the order.
- **Searching no longer boosts what it returns**: every search counted as an
  access, so returned memories ranked higher next time. Only positive feedback
  now changes `accessCount` and `lastAccessedAt`; existing counts are kept.
- A throwing rate-limiter Durable Object no longer takes the Worker down
  ([docs](docs/operations.md#waf-and-global-rate-limiting)). Every request,
  `/health` included, used to fail with a bare 500 and no CORS headers,
  request id or log line. The general per-IP limit now falls back to a
  per-isolate bucket with the same key and limit, reports
  `x-ratelimit-scope: isolate`, and logs `openmemory.rate_limit_failed_open`.
  The OAuth client registration and CIMD fetch budgets refuse the request
  instead (`429` with `retry-after: 5`, or a refused metadata fetch) and log
  `openmemory.rate_limit_failed_closed`, so the shared totals cannot be
  multiplied per isolate. `GET /health` no longer calls the Durable Object.
  A call that hangs without throwing, and the per-tenant limit, are
  unchanged.
- Adding an edge inside a sandbox charges the owner's daily writes again, not
  the sandbox's own counter.
- Adding an edge to a memory removed mid-request no longer costs a daily write.
- A sign-in request refused by the caller's or address's rate limit no longer
  searches the accounts (one refused by the daily email budget still does, to
  know which budget applies), and revoking several accounts on one address now happens all at once.
- A snapshot holding an edge to a missing memory can be restored, and a sandbox
  with an edge to a memory the main graph no longer has can be promoted. Those
  edges are left out.
- `POST /v1/graph/edges` can no longer save an edge to a memory removed while
  the request was running.
- A manual snapshot over the daily export quota is refused before the graph is
  exported, and a graph holding only dangling edges no longer uses an automatic
  snapshot slot.
- **Replace imports and restores are atomic**: a payload that failed partway
  (for example, one with a repeated memory ID) used to leave the graph wiped or
  partial. Duplicate IDs are now rejected before the quota is charged, and a
  failed import or merge rolls back.
- **Snapshots stay restorable**: background extraction could grow a memory past
  50 tags or entities, which made every snapshot holding it fail to restore.
  Lists are capped, and existing rows and stored snapshots are trimmed on read.
- **Memory search accepts long queries**: `q` over about 48 bytes failed because
  Durable Object SQLite limits `LIKE` patterns to 50 bytes. Operator tenant
  search had the same limit in D1.
- **Recall and profile no longer drop matching memories**: superseded versions
  and untagged matches could use up the 120-row keyword cutoff, and important
  facts could push all episodes out of the profile.
- **Source ingestion**: async sources over 128 KB can be queued, retries reuse
  the chunks already written instead of duplicating them, chunking no longer
  drops part of a word between chunks at low `overlap`, and an `overlap` above
  half of `chunkSize` is reduced to half.
- **Outages are reported as outages**: a D1 failure during sign-in or MCP grant
  checks returns `503 auth_unavailable` instead of `401`, and a failed plan
  lookup returns `503` instead of applying free limits. Unhandled `/v1` errors
  return a JSON `internal_error` without SQL text and are counted in alerting.
- **Fewer round trips**: listing 25 shared memories takes about 10 membership
  checks instead of about 200, tenant and plan are resolved once per request,
  and recall stops waiting for a stalled vector search after 3 seconds.
- **Sign-up floods no longer lock out existing users**: in open multi-tenant
  mode every OTP send — new address or returning user — spent one shared
  `global_daily` bucket, so a single actor could exhaust the platform's daily
  budget and block all sign-in until UTC midnight. Addresses with no account
  now spend a reserved `signup_daily` share
  (`OPENMEMORY_DAILY_SIGNUP_OTP_EMAIL_CAP`, default 100, clamped to
  `OPENMEMORY_DAILY_OTP_EMAIL_CAP`), charged before the total bucket so a
  refused attempt spends none of it. Total daily email spend, every other
  bucket and the generic `429` response are unchanged.
- **Dynamic client registration narrows unknown scopes**: a registration that
  requests scopes OpenMemory does not offer now succeeds with the scopes it
  does offer (RFC 7591 section 2) instead of failing with `invalid_scope`
  ([docs](docs/mcp.md#oauth-scopes)).
- **CORS for browser-based MCP clients**: the public OAuth endpoints
  (`/.well-known/oauth-authorization-server*`, `/.well-known/openid-configuration*`,
  `/.well-known/oauth-protected-resource*`, `/api/auth/oauth2/register`,
  `/api/auth/oauth2/token`, `/api/auth/jwks`) answer any origin with
  `access-control-allow-origin: *` and no credentials, preflights included.
  Session, sign-in, consent and `/v1/*` routes keep the origin allowlist
  ([docs](docs/mcp.md#browser-based-clients-cors)).

## [0.3.0] - 2026-12-20

### Added

- **Frontier Memory Phase 1 (zero hot-path LLM tokens)** (#137):
  - Bi-temporal knowledge graph (`validFrom`, `validUntil`, `supersededAt`) with
    `asOf` point-in-time recall across search, context, and the Brain UI.
  - Durable Object SQLite FTS5 BM25 (`memories_fts`) fused with Vectorize
    candidates and bounded 2-hop HippoRAG Personalized PageRank (PPR).
  - ACT-R activation, FadeMem type-aware differential decay, and MemRL runtime
    Q-utility (`POST /v1/memories/:id/feedback`).
  - Tri-Memory `procedure` type and `openmemory://procedures` MCP resource.
  - Deterministic zero-credential 5-slice frontier memory benchmark
    (`apps/api/test/frontier-benchmark.test.ts`).
- **Zero-LLM Semantic Auto-Linking & Pro Reversible AI Dreaming** (#139):
  - Vectorize top-*k* cosine neighbor auto-linking (`similar_to` edges) behind a
    benchmark-gated flag.
  - Pro-tier debounced background consolidation (`MemoryConsolidationWorkflow`)
    with a reversible Approve/Undo Dream Journal and hardened quota/prompt
    sanitization.
- **2D/3D Interactive Brain Visualizer, Config-Driven Memory Lab & Dashboard
  Shell** (#130, #133, #134, #136, #138):
  - WebGL 3D and 2D Canvas graph views with Time-Travel scrubber, spreading
    activation inspection, and paginated full-graph loading.
  - Config-Driven Memory Lab for live retrieval presets, decay curves, and
    hybrid scoring controls.
  - Rebuilt TanStack Start dashboard on a shadcn `sidebar-07` shell with
    accessible focus, scroll preservation, and error feedback.
- **OAuth Bulk Memory Import CLI & Backfill Collector** (#132):
  - Resumable OAuth bulk import CLI (`bun run memory:import`) with batch undo.
  - Atuin, shell history, and GitHub backfill collector plus `openmemory-backfill`
    skill and chat handoff prompts.
- **Multi-Tenant Tiers & Cloudflare Access Operator Admin API** (#123, #125, #143):
  - Code-level `free` and `pro` tier quotas (`PLAN_LIMITS` in `@openmemory/core`).
  - Zero-trust operator admin API (`/v1/operator/{me,tenants,tenants/:id/plan,audit}`)
    with RS256 Cloudflare Access JWT verification, fail-closed defaults, and
    typed `@openmemory/client` helpers.
- **MCP Marketplace, Registry & Self-Host Distribution** (#118):
  - Aligned `package.json`, `server.json`, and `McpServer` runtime version to
    `0.3.0`.
  - Added `glama.json`, `smithery.yaml`, `wrangler.selfhost.jsonc`,
    `.github/workflows/publish-mcp-registry.yml`, and `docs/marketplace.md`.
- **Engineering & Quality Gates** (#127, #129, #142):
  - Converted D1 control-plane queries to typed Drizzle ORM with append-only
    migration checks, remote D1 Time Travel recovery verification, and raw SQL
    ratchet.
  - Added strict Bun canary lint, `portless` dev support, SemVer merge-base
    check, repo pattern linter, and React Doctor ratchet.

### Changed

- Removed dead launch-evidence theater scripts, configs, and no-op workflows in
  favor of real local Wrangler integration, MCP SDK smoke, and Playwright E2E
  coverage (#129).
- Polished `README.md` with framed screenshots, architecture diagram, memory
  science references, and deterministic benchmark reproduction (#140).

### Fixed

- Included memory IDs in MCP `recall` output so clients can call `forget`
  directly on recalled items (#135).
- Fixed hosted Sign-in redirect loopback href (#131), 3D Brain reheat mount
  crash (#133), scroll reset during in-page navigation (#134), and sign-in
  delivery / GitHub OAuth onboarding edge cases (#126).
- Hardened API auth-before-validation, CSRF/CORS origin checks, global rate
  limiter key handling, and Vectorize delete/reindex synchronization (#128).

## [0.2.0] - 2026-12-19

- Switched production to custom domain `https://openmemory.biermancollective.com`
  with `workers_dev: false` on root `wrangler.jsonc` and aligned Better Auth
  trusted origins (#117, #119).
- Consolidated authentication email delivery onto Cloudflare Email Service
  (`send_email` binding directly on `openmemory-api`) and removed password
  sign-in/sign-up endpoints in favor of GitHub OAuth + passwordless Email OTP
  (#104, #106).
- Added deep `/health/ready` dependency checks, Live Smoke contract coverage
  (O1–O7), and security/CORS/auth-gate regression tests (#111, #114, #115).
- Added shared workspace read-only MCP tools (`shared_workspaces`,
  `shared_list`, `shared_read`, `shared_search`) alongside personal tools
  (`remember`, `recall`, `profile`, `forget`).
- Added Official MCP Registry manifest (`server.json`), `ROADMAP.md`, and
  automated GitHub Release workflow (`.github/workflows/release.yml`) (#120).
- Relicensed from MIT to AGPL-3.0-only with contribution grant, security policy,
  privacy policy, and support docs.

## 2026-07-16 Alpha

- Added Worker request IDs, structured request logs, JSON error envelopes, and
  rate-limit headers.
- Added configurable per-isolate rate limiting keyed by client IP and a
  non-secret credential fingerprint.
- Hardened manual Wrangler deploys with `--keep-vars`.
- Added operational-control unit tests and Worker integration coverage.
- Added MCP JSON-RPC tool-list smoke coverage.
- Verified production smoke for hosted UI, Better Auth session, graph recall,
  source ingestion, R2 export, OAuth PKCE, and MCP bearer tools.

## 2026-07-15 Alpha

- Polished the hosted dashboard direction with memory health metrics, charts,
  MCP setup, admin settings, and a library-backed knowledge graph explorer.
- Expanded local browser E2E coverage for dashboard, chart, table, ingest,
  graph, admin, and MCP setup panels.
- Confirmed Cloudflare Git/Workers Builds as the preferred production deploy
  path.

## 2026-07-08 Alpha

- Added Better Auth OAuth/OIDC discovery, dynamic client registration, JWKS,
  resource-token support, and MCP bearer authentication.
- Added OAuth/MCP connection listing and revocation.
- Added source ingestion, R2 exports, Vectorize repair, graph stats, recall
  benchmarking, and deterministic reranking coverage.
