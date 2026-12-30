# Per-tenant Durable Object SQLite under drizzle

Status: design plus an unwired baseline. Nothing here changes runtime
behaviour. `MemoryGraph.migrate()` still runs exactly as before.

Goal: the per-tenant `MemoryGraph` Durable Object database is managed by
drizzle (`drizzle-orm/durable-sqlite` + `drizzle-kit`, up migrations bundled
into the Worker) with no hand-written SQL, and later gets generated down
migrations. Versions checked: `drizzle-orm` 0.45.2, `drizzle-kit` 0.31.10.

## What is in this change

| Path | Purpose |
| --- | --- |
| `apps/api/src/db/do-schema.ts` | Drizzle schema for what a fully migrated legacy tenant has today |
| `apps/api/drizzle-do.config.ts` | drizzle-kit config (`driver: "durable-sqlite"`, `out: ./drizzle-do`) |
| `apps/api/drizzle-do/` | Generated baseline `0000_do_baseline.sql`, `meta/` snapshot + journal, `migrations.js` bundle |
| `apps/api/src/db/do-adoption.ts` | Unwired adoption step (see below) |
| `apps/api/test/do-schema-equivalence.integration.test.ts` (+ `fixtures/do-equivalence-worker.ts`) | Real-DO (workerd) equivalence + adoption tests |

`apps/api/drizzle-do/` is deliberately separate from `apps/api/drizzle/`, which
is the D1 `migrations_dir` that wrangler applies to the auth D1. Regenerate
with `bunx drizzle-kit generate --config apps/api/drizzle-do.config.ts` (from
`apps/api`). The output is standard drizzle-kit: `meta/_journal.json`
(`version: 7`, `dialect: sqlite`) and `meta/NNNN_snapshot.json`, so a
snapshot-diffing down-migration generator can consume it unchanged.

## What `migrate()` creates today

`MemoryGraph` constructor -> `blockConcurrencyWhile(() => this.migrate())`
(memory-graph.ts ~L2360). Every statement is idempotent
(`if not exists`, `insert or ignore`, `addColumn` checks `pragma table_info`),
so one code path serves fresh and old tenants. Order a tenant sees it:

1. `memories` (id pk, content, source, conversation_id, tags_json,
   metadata_json, created_at, updated_at); indexes `memories_created_at_idx`,
   `memories_conversation_id_idx`.
2. `edges` (source_id, target_id, relationship, weight, metadata_json,
   created_at, updated_at; pk `(source_id, relationship, target_id)`); indexes
   `edges_source_id_idx`, `edges_target_id_idx`.
3. `addColumn` on `memories`, in order: `type`, `status`, `is_latest`,
   `confidence`, `importance`, `valid_from`, `valid_until`, `superseded_at`,
   `supersedes_id`, `access_count`, `last_accessed_at`, `utility_q`,
   `entity_ids_json`, `forgotten_at`, `forget_reason`, then `signals_count`
   (virtual generated column
   `json_array_length(tags_json) + json_array_length(entity_ids_json)`).
   On `edges`: `valid_from`, `valid_until`. (The base columns have been the same
   since the initial commit, so every tenant's `table_xinfo` order is base
   columns then these.)
4. Indexes: `memories_status_latest_idx`, `memories_profile_order_idx`,
   `memories_valid_until_idx`, `memories_superseded_at_idx`,
   `edges_valid_until_idx`, `edges_weight_order_idx` (weight desc, created_at
   desc, source_id, relationship, target_id), `memories_updated_order_idx`,
   `memories_created_order_idx`, `memories_type_order_idx`,
   `memories_signals_order_idx`, `memories_active_{updated,created,type,signals}_idx`.
   `drop index if exists` for `memories_visible_order_idx` and
   `memories_type_idx` (retired indexes; not modelled).
5. Tables, in order: `memory_tags` (+`memory_tags_tag_idx`), `memory_entities`
   (+`memory_entities_entity_idx`), `rate_limit_buckets`
   (+`rate_limit_buckets_reset_idx`), `tenant_lifecycle` (`check (id = 1)`,
   seed row `(1, 0)`), `ingestion_generation` (`check (id = 1)`, seed row
   `(1, 0)`), `memory_shares` (`request_id unique`, +`memory_shares_memory_idx`),
   `consumed_share_intents` (backfilled from `memory_shares.request_id`),
   `memory_share_audit` (autoincrement), `ingestion_jobs`
   (+`ingestion_jobs_status_updated_idx`), `daily_usage_counters`, `dream_runs`
   (+`dream_runs_created_at_idx`), `dream_proposals` (+`dream_proposals_run_idx`),
   `graph_revisions` (+`graph_revisions_memory_idx`, `graph_revisions_target_idx`),
   `memory_lenses`, `lens_assignments` (+`lens_assignments_memory_idx`, then `addColumn` `derived`),
   `memory_plugins` (+`memory_plugins_created_at_idx`), `graph_snapshots`
   (+`graph_snapshots_reason_created_idx`), `graph_sandboxes`.
6. `initFts5()`: virtual table `memories_fts` (fts5, porter unicode61) and a
   rebuild from `memories` when counts or the rowid mapping disagree, or when
   the ordinary table `memories_fts_state` (`check (id = 1)`) says that writes
   skipped the index.
7. `initSearchIndex()`: ordinary table `memory_search_index_state`
   (`check (id = 1)`), drop/recreate of the contentless trigram FTS5 table
   `memories_search` when `SEARCH_INDEX_VERSION` changes, state row, and an
   alarm-driven backfill.

### What drizzle cannot represent (listed, not dropped)

- `memories_fts` and `memories_search` FTS5 virtual tables and their shadow
  tables (`*_data`, `*_idx`, `*_docsize`, `*_config`, `*_content`), and the
  `memories_fts_state` bookkeeping row that goes with them. They are
  excluded from the baseline and from the equivalence dump (the test asserts
  they exist in legacy). They stay in `memory-graph.ts` (`initFts5`,
  `initSearchIndex`), including their version-driven drop/rebuild.
- Seed rows: `tenant_lifecycle (1,0)`, `ingestion_generation (1,0)`, and the
  `consumed_share_intents` backfill. Generated migrations are schema-only
  (`scripts/check-drizzle-migrations.ts` forbids DML after the legacy range for
  D1; same policy here). While `migrate()` still runs first these keep being
  seeded; before it is ever removed they must move to code
  (`insert ... on conflict do nothing`).
- Triggers and views: none exist.
- `memories_visible_order_idx` drop: a one-time cleanup, no schema equivalent.

## Equivalence result

`do-schema-equivalence.integration.test.ts` runs the real `MemoryGraph` class
(current `migrate()`) in workerd via `wrangler dev --local`, dumps
`sqlite_master`-derived structure (`pragma table_xinfo`, `index_list`,
`index_xinfo`, `foreign_key_list`, standalone index names) and compares it with
the generated baseline applied to an empty DO through drizzle's real
`migrate()`. It also probes behaviour the dump cannot see. Result: **equal
except two differences**, both asserted exactly in `KNOWN_DIFFERENCES` (a new or
removed difference fails the test):

1. **Primary keys declared `id text primary key` are nullable in legacy**
   (`table_xinfo.notnull = 0`, a SQLite quirk for non-INTEGER pks); drizzle emits
   `PRIMARY KEY NOT NULL`. 16 tables: `consumed_share_intents`,
   `dream_proposals`, `dream_runs`, `graph_sandboxes`, `graph_snapshots`,
   `graph_revisions`, `ingestion_generation`, `ingestion_jobs`, `memories`,
   `memory_lenses`, `memory_plugins`,
   `memory_search_index_state`, `memory_share_audit`, `memory_shares`,
   `rate_limit_buckets`, `tenant_lifecycle`. (For `integer primary key` the id is
   a rowid alias and can never be NULL, so only the text-pk tables differ in
   effect.) Adoption does not alter existing tables, so adopted tenants keep the
   nullable declaration; fresh tenants get NOT NULL. Code always supplies ids.
2. **`memory_shares.request_id unique`** is an inline UNIQUE constraint
   (auto-index, origin `u`) in legacy and a named unique index
   `memory_shares_request_id_unique` (origin `c`) in the baseline. Same
   enforcement (behaviour probe matches); only the index name differs, and
   adopted tenants will not have that named index.

Matching exactly (behaviour probe, both sides): generated `signals_count` value,
`check (id = 1)` rejection on `tenant_lifecycle`, duplicate `request_id`
rejection, autoincrement ids. Checks are compared by behaviour: `table_xinfo`
does not expose CHECK constraints, and the constraint names differ
(anonymous in legacy, named in drizzle).

Not verified: tenants in production whose history diverged from the current
code (e.g. a half-applied `migrate()` from a past crash). The adoption step
refuses those rather than guessing (below).

## How drizzle's durable-sqlite migrator works

Read from `drizzle-orm@0.45.2/durable-sqlite/migrator.js`:

- Input is the bundle `drizzle-kit generate` writes as `migrations.js`:
  `{ journal, migrations: { m0000: "<sql>" } }`. Files are `import`ed as text,
  so wrangler needs a `rules` entry `{ type: "Text", globs: ["**/*.sql"] }`
  (the test fixture config has one; production `wrangler.jsonc` does not yet).
- One `db.transaction`: `CREATE TABLE IF NOT EXISTS __drizzle_migrations
  (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at numeric)`, then
  `SELECT ... ORDER BY created_at DESC LIMIT 1`, then every journal entry whose
  `when` is greater than that one row's `created_at` runs, statement by
  statement (split on `--> statement-breakpoint`), each followed by an
  `INSERT` of `("", when)`.
- Consequences to design around:
  - Applied-ness is decided only by `created_at < journal.when` against the
    newest row. Hashes are written as `""` and never compared. A migration
    merged later with an earlier `when` than one already applied is silently
    skipped; editing an applied migration is undetected. Journal order must
    stay monotonic (rebase and regenerate on conflict).
  - On any error it calls `tx.rollback()`, which throws a generic
    `DrizzleError: Rollback`; the original cause (e.g. "table already exists")
    is lost. Rollback itself is verified: a failed naive baseline leaves no
    changes and not even `__drizzle_migrations` (test step 4).
  - `migrate` is `async` but all statements run synchronously inside the
    transaction, so it is safe to `await` inside `blockConcurrencyWhile`.
  - An empty journal creates `__drizzle_migrations` and does nothing else
    (used by adoption to create the bookkeeping table through drizzle).

## The central risk, and options

Every existing tenant already has all baseline tables. A fresh baseline
`CREATE TABLE` fails with "table already exists", the transaction rolls back,
the constructor throws, and the DO resets: that tenant is down on every
request. Verified in the test (`naiveBaseline`).

Options:

1. **Adoption (recommended).** Detect a fully migrated legacy schema (every
   baseline table with every baseline column present, no
   `__drizzle_migrations` rows) and insert the baseline row
   `("", journal[0].when)` without running its SQL; empty DBs run the baseline
   normally; partial schemas throw. Generated SQL is never hand-edited, the
   decision is data-driven per tenant, and later migrations apply through the
   normal path because their `when` is greater. Implemented in
   `do-adoption.ts`; exercised on a populated legacy DO (data and schema
   unchanged, one recorded row, second call is `already-managed`, partial schema
   refused).
2. Idempotent baseline (`CREATE TABLE IF NOT EXISTS`, ...). Needs hand-editing
   generated SQL on every regeneration, still cannot add the `addColumn`
   columns to a tenant that predates them, and breaks snapshot/SQL parity.
   Rejected.
3. Keep legacy `migrate()` as the only DDL for old tenants and give drizzle
   only new tables. Leaves two sources of truth and no baseline snapshot for
   down migrations. Rejected.

Recommended wiring (a later PR, with the guard rails in "Staging"):

```
blockConcurrencyWhile(async () => {
  this.migrate();                       // legacy, frozen: brings any tenant to the full legacy schema
  await adoptLegacyBaseline(storage, bundle);   // records baseline, runs newer drizzle migrations
})
```

Legacy `migrate()` is frozen (no new edits) and kept for tenants that sleep
through the rollout; DOs cannot be enumerated, so it cannot be removed on a
date. All new schema changes go through `drizzle-kit generate`.

## Timing and failure behaviour

- Runs in the constructor inside `blockConcurrencyWhile`, i.e. on every cold
  start of every tenant DO, before any request is delivered. Today that is
  ~60 idempotent statements plus FTS checks. Drizzle adds two cheap statements
  per start (create-if-not-exists, last-row select); adoption and any new
  migration are one-time per tenant, inside the same transaction.
- A throw inside the callback resets the object (Cloudflare Durable Objects
  docs: `blockConcurrencyWhile` terminates the object if the callback throws);
  the next request re-instantiates and retries. Failures are therefore per
  tenant, repeat on every request until fixed, and are not visible as a
  rollout-wide error. Today's failure modes are the same; drizzle's
  `Rollback` error hides the cause, so wiring must log schema classification
  and migration tags before calling `migrate` (and catch/rethrow with them).
- Transactions: the drizzle migrator is atomic per call (verified rollback), so
  a failed migration leaves the previous schema intact.
- Large tenants: DDL on big `memories` tables (new indexes) runs while all
  requests to that tenant wait. Index-creating migrations need a size check
  before shipping; none are planned in the baseline.

## Staging the ~199 raw query conversions

(`grep -c "storage.sql" memory-graph.ts` = 180 call sites plus helpers; ~199
counting `sqlState` helpers.) Principles: no behaviour change per PR, one
feature area at a time, results compared old vs new on the same seeded DO.

0. **This PR**: schema, baseline, adoption (unwired), tests.
1. **Wire adoption** (no query changes): `rules` for `.sql`, call after legacy
   `migrate()`. Verify: equivalence test + a staging DO restored from a
   production-shaped export; watch DO exception rate. Needs the local test shim
   (`test/support/local-memory-graph.ts`) to implement `sql.exec(...).raw()`
   so drizzle's durable session works under bun tests.
2. **Leaf bookkeeping**: `rate_limit_buckets`, `daily_usage_counters`,
   `tenant_lifecycle`, `ingestion_generation` (~20 sites). Verify: rate limit
   and usage unit tests, `ingestion-fence.integration.test.ts`.
3. **Sharing and ingestion jobs**: `memory_shares`, `consumed_share_intents`,
   `memory_share_audit`, `ingestion_jobs` (~25). Verify:
   `shared-grants.integration.test.ts`, `source-ingestion*.test.ts`,
   ingestion fence.
4. **Admin features**: `dream_runs`/`dream_proposals`, `memory_plugins`,
   `graph_snapshots`, `graph_sandboxes` (~35). Verify: `dreaming.test.ts`,
   `plugins.test.ts`, `snapshots.test.ts`.
5. **Memory write path**: `writeMemory`, `upsertEdge`, tags/entities,
   forget/reinforce, restore/import (~45). FTS sync hooks stay raw and are
   called in the same `transactionSync`. Verify: http integration, export/restore
   round trip, search-index consistency tests.
6. **Read path and ranking**: listing/pagination, stats, recall candidates,
   PPR, export (~60). Dynamic `ORDER BY`, `json_each`, FTS `MATCH` and
   recursive CTEs need `sql` fragments; anything still raw gets a named
   justified exception, never a widened `memory-graph.ts` exclusion. Verify:
   pagination tests, `frontier-benchmark`, `test:scale`/`test:benchmark`
   (compare plans via `describeMemoryPageQuery`, same indexes used).
7. **FTS/search index** stays a documented raw module (virtual tables).

Per stage the harness is the same: seed one DO via the legacy path, run the old
and new implementation of each method, and compare results and
`drizzle .toSQL()` where the SQL text matters (index usage). The raw-SQL
ratchet (`scripts/check-d1-sql-ratchet.ts`) keeps excluding only
`memory-graph.ts` and `db/schema.ts`; the new files in `src/db/` are scanned and
contain no ratchet-matching raw SQL (adoption uses the DO's own
`storage.sql.exec` only for `pragma_table_xinfo`, which is not a pattern the
ratchet counts).

## Down migrations (later)

Another agent builds a generator diffing consecutive drizzle snapshots. This
change keeps to standard drizzle-kit output in `apps/api/drizzle-do/`
(`meta/_journal.json`, `meta/0000_snapshot.json`). The baseline has no
predecessor, so it has no down; the adopted-baseline row must never be
reverted. Down migrations for DOs also face the `when` ordering rule above:
the migrator has no down path, so any runner needs its own bookkeeping.
