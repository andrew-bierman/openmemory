import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core";

/**
 * Per-tenant Durable Object SQLite schema (the `MemoryGraph` class).
 *
 * This reproduces what a fully migrated legacy tenant has today, i.e. what
 * `MemoryGraph.migrate()` (apps/api/src/memory-graph.ts) leaves behind. It is
 * NOT wired into the runtime yet. Column order inside each table follows the
 * order legacy tenants experienced it (base `create table` columns first, then
 * the `addColumn` columns in call order) so `pragma table_xinfo` matches.
 *
 * Not representable here (created at runtime by memory-graph.ts, never by
 * drizzle): the `memories_fts` and `memories_search` FTS5 virtual tables and
 * their shadow tables, and the seed rows for `tenant_lifecycle` and
 * `ingestion_generation`. See docs/design/durable-object-drizzle.md.
 *
 * The D1 auth schema lives in ./schema.ts and is a different database.
 */

export const memories = sqliteTable(
  "memories",
  {
    id: text("id").primaryKey(),
    content: text("content").notNull(),
    source: text("source").notNull(),
    conversationId: text("conversation_id"),
    tagsJson: text("tags_json").notNull(),
    metadataJson: text("metadata_json").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    // Columns below were added by addColumn(), in this order.
    type: text("type").notNull().default("fact"),
    status: text("status").notNull().default("active"),
    isLatest: integer("is_latest").notNull().default(1),
    confidence: real("confidence").notNull().default(0.8),
    importance: real("importance").notNull().default(0.5),
    validFrom: text("valid_from"),
    validUntil: text("valid_until"),
    supersededAt: text("superseded_at"),
    supersedesId: text("supersedes_id"),
    accessCount: integer("access_count").notNull().default(0),
    lastAccessedAt: text("last_accessed_at"),
    utilityQ: real("utility_q"),
    entityIdsJson: text("entity_ids_json").notNull().default("[]"),
    forgottenAt: text("forgotten_at"),
    forgetReason: text("forget_reason"),
    // Virtual generated column backing `sort=signals`.
    signalsCount: integer("signals_count").generatedAlwaysAs(
      sql`(json_array_length(tags_json) + json_array_length(entity_ids_json))`,
      { mode: "virtual" },
    ),
  },
  (t) => [
    index("memories_created_at_idx").on(t.createdAt),
    index("memories_conversation_id_idx").on(t.conversationId),
    index("memories_status_latest_idx").on(t.status, t.isLatest),
    index("memories_valid_until_idx").on(t.validUntil),
    index("memories_superseded_at_idx").on(t.supersededAt),
    index("memories_updated_order_idx").on(t.updatedAt, t.id),
    index("memories_created_order_idx").on(t.createdAt, t.id),
    index("memories_type_order_idx").on(t.type, t.id),
    index("memories_signals_order_idx").on(t.signalsCount, t.id),
    index("memories_active_updated_idx").on(
      t.status,
      t.isLatest,
      t.updatedAt,
      t.id,
    ),
    index("memories_active_created_idx").on(
      t.status,
      t.isLatest,
      t.createdAt,
      t.id,
    ),
    // Narrows the duplicate check on write to memories of about the same length.
    index("memories_content_length_idx").on(sql`length(${t.content})`),
    // Reads each profile section in order. `memories_type_order_idx` serves
    // lookups by type alone.
    index("memories_profile_order_idx").on(
      t.type,
      sql`${t.importance} desc`,
      sql`${t.updatedAt} desc`,
      t.id,
      t.status,
      t.isLatest,
    ),
    index("memories_active_type_idx").on(t.status, t.isLatest, t.type, t.id),
    index("memories_active_signals_idx").on(
      t.status,
      t.isLatest,
      t.signalsCount,
      t.id,
    ),
  ],
);

export const edges = sqliteTable(
  "edges",
  {
    sourceId: text("source_id").notNull(),
    targetId: text("target_id").notNull(),
    relationship: text("relationship").notNull(),
    weight: real("weight").notNull(),
    metadataJson: text("metadata_json").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    validFrom: text("valid_from"),
    validUntil: text("valid_until"),
  },
  (t) => [
    primaryKey({ columns: [t.sourceId, t.relationship, t.targetId] }),
    index("edges_source_id_idx").on(t.sourceId),
    index("edges_target_id_idx").on(t.targetId),
    index("edges_valid_until_idx").on(t.validUntil),
    index("edges_weight_order_idx").on(
      sql`${t.weight} desc`,
      sql`${t.createdAt} desc`,
      t.sourceId,
      t.relationship,
      t.targetId,
    ),
  ],
);

export const memoryTags = sqliteTable(
  "memory_tags",
  {
    memoryId: text("memory_id").notNull(),
    tag: text("tag").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.memoryId, t.tag] }),
    index("memory_tags_tag_idx").on(t.tag),
  ],
);

export const memoryEntities = sqliteTable(
  "memory_entities",
  {
    memoryId: text("memory_id").notNull(),
    entityId: text("entity_id").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.memoryId, t.entityId] }),
    index("memory_entities_entity_idx").on(t.entityId),
  ],
);

export const rateLimitBuckets = sqliteTable(
  "rate_limit_buckets",
  {
    key: text("key").primaryKey(),
    count: integer("count").notNull(),
    resetAt: integer("reset_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [index("rate_limit_buckets_reset_idx").on(t.resetAt)],
);

// Single-row table; the row is seeded by `insert or ignore` in migrate().
export const tenantLifecycle = sqliteTable(
  "tenant_lifecycle",
  {
    id: integer("id").primaryKey(),
    retired: integer("retired").notNull().default(0),
  },
  () => [check("tenant_lifecycle_single_row", sql`id = 1`)],
);

// Single-row table; the row is seeded by `insert or ignore` in migrate().
export const ingestionGeneration = sqliteTable(
  "ingestion_generation",
  {
    id: integer("id").primaryKey(),
    generation: integer("generation").notNull(),
  },
  () => [check("ingestion_generation_single_row", sql`id = 1`)],
);

export const memoryShares = sqliteTable(
  "memory_shares",
  {
    shareId: text("share_id").primaryKey(),
    memoryId: text("memory_id").notNull(),
    workspaceId: text("workspace_id").notNull(),
    ownerMembershipId: text("owner_membership_id").notNull(),
    generation: integer("generation").notNull(),
    requestId: text("request_id").notNull().unique(),
    createdAt: text("created_at").notNull(),
    revokedAt: text("revoked_at"),
  },
  (t) => [index("memory_shares_memory_idx").on(t.memoryId)],
);

export const consumedShareIntents = sqliteTable("consumed_share_intents", {
  requestId: text("request_id").primaryKey(),
});

export const memoryShareAudit = sqliteTable("memory_share_audit", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  shareId: text("share_id").notNull(),
  workspaceId: text("workspace_id").notNull(),
  memoryId: text("memory_id").notNull(),
  event: text("event").notNull(),
  createdAt: text("created_at").notNull(),
});

export const ingestionJobs = sqliteTable(
  "ingestion_jobs",
  {
    sourceId: text("source_id").primaryKey(),
    status: text("status").notNull(),
    inputJson: text("input_json").notNull(),
    metadataJson: text("metadata_json").notNull(),
    resultJson: text("result_json"),
    errorJson: text("error_json"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    completedAt: text("completed_at"),
  },
  (t) => [index("ingestion_jobs_status_updated_idx").on(t.status, t.updatedAt)],
);

export const dailyUsageCounters = sqliteTable(
  "daily_usage_counters",
  {
    dayUtc: text("day_utc").notNull(),
    metric: text("metric").notNull(),
    count: integer("count").notNull().default(0),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.dayUtc, t.metric] })],
);

export const dreamRuns = sqliteTable(
  "dream_runs",
  {
    id: text("id").primaryKey(),
    status: text("status").notNull().default("pending"),
    useAi: integer("use_ai").notNull().default(0),
    aiUsed: integer("ai_used").notNull().default(0),
    aiModel: text("ai_model"),
    aiFallbackReason: text("ai_fallback_reason"),
    analyzedMemoryCount: integer("analyzed_memory_count").notNull().default(0),
    createdAt: text("created_at").notNull(),
    appliedAt: text("applied_at"),
    revertedAt: text("reverted_at"),
    lensId: text("lens_id"),
    nonDestructive: integer("non_destructive").notNull().default(0),
  },
  (t) => [index("dream_runs_created_at_idx").on(sql`${t.createdAt} desc`)],
);

export const dreamProposals = sqliteTable(
  "dream_proposals",
  {
    id: text("id").primaryKey(),
    runId: text("run_id").notNull(),
    kind: text("kind").notNull(),
    status: text("status").notNull().default("pending"),
    origin: text("origin").notNull().default("deterministic"),
    confidence: real("confidence").notNull().default(0.8),
    summary: text("summary").notNull(),
    payloadJson: text("payload_json").notNull(),
    rollbackJson: text("rollback_json"),
    createdAt: text("created_at").notNull(),
    appliedAt: text("applied_at"),
    revertedAt: text("reverted_at"),
  },
  (t) => [index("dream_proposals_run_idx").on(t.runId, t.createdAt)],
);

// Append-only log of memories and edges as they were before a rewrite. An edge
// row uses `memory_id` for its source.
export const graphRevisions = sqliteTable(
  "graph_revisions",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    kind: text("kind").notNull(),
    memoryId: text("memory_id").notNull(),
    targetId: text("target_id"),
    relationship: text("relationship"),
    cause: text("cause").notNull(),
    refId: text("ref_id"),
    recordJson: text("record_json").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    index("graph_revisions_memory_idx").on(t.memoryId, t.id),
    index("graph_revisions_target_idx").on(t.targetId, t.id),
  ],
);

// User-defined read views. `rules_json` holds the parsed LensInput.
export const memoryLenses = sqliteTable("memory_lenses", {
  id: text("id").primaryKey(),
  rulesJson: text("rules_json").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const lensAssignments = sqliteTable(
  "lens_assignments",
  {
    lensId: text("lens_id").notNull(),
    memoryId: text("memory_id").notNull(),
    included: integer("included").notNull(),
    createdAt: text("created_at").notNull(),
    derived: integer("derived").notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.lensId, t.memoryId] }),
    index("lens_assignments_memory_idx").on(t.memoryId),
  ],
);

export const memoryPlugins = sqliteTable(
  "memory_plugins",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    description: text("description"),
    runtime: text("runtime").notNull(),
    endpointUrl: text("endpoint_url"),
    workerScript: text("worker_script"),
    hooksJson: text("hooks_json").notNull().default("[]"),
    enabled: integer("enabled").notNull().default(1),
    signingSecret: text("signing_secret").notNull(),
    timeoutMs: integer("timeout_ms").notNull().default(2000),
    lastInvokedAt: text("last_invoked_at"),
    lastStatus: text("last_status"),
    lastError: text("last_error"),
    failureCount: integer("failure_count").notNull().default(0),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [index("memory_plugins_created_at_idx").on(t.createdAt)],
);

export const graphSnapshots = sqliteTable(
  "graph_snapshots",
  {
    id: text("id").primaryKey(),
    label: text("label"),
    reason: text("reason").notNull(),
    trigger: text("trigger"),
    r2Key: text("r2_key").notNull(),
    memoryCount: integer("memory_count").notNull(),
    edgeCount: integer("edge_count").notNull(),
    bytes: integer("bytes").notNull(),
    graphVersion: text("graph_version"),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    index("graph_snapshots_reason_created_idx").on(
      t.reason,
      sql`${t.createdAt} desc`,
    ),
  ],
);

export const graphSandboxes = sqliteTable("graph_sandboxes", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  seededMemoryCount: integer("seeded_memory_count").notNull().default(0),
  seededEdgeCount: integer("seeded_edge_count").notNull().default(0),
  forkedAt: text("forked_at"),
  createdAt: text("created_at").notNull(),
});

// Bookkeeping for the contentless `memories_search` FTS5 index. The table is
// ordinary; the FTS5 table it describes is not drizzle-representable.
export const memorySearchIndexState = sqliteTable(
  "memory_search_index_state",
  {
    id: integer("id").primaryKey(),
    version: integer("version").notNull(),
    status: text("status").notNull(),
    lastRowid: integer("last_rowid").notNull(),
  },
  () => [check("memory_search_index_state_single_row", sql`id = 1`)],
);
