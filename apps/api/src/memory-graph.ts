import { DurableObject } from "cloudflare:workers";
import {
  BulkGraphEdgesSchema,
  ContextSchema,
  CreateMemorySchema,
  createMemoryId,
  type DreamProposal,
  DreamProposalSchema,
  type DreamRun,
  DreamRunSchema,
  BulkForgetMemoriesSchema,
  ForgetMemorySchema,
  createPluginId,
  CreatePluginSchema,
  generatePluginSigningSecret,
  PLUGIN_LIMITS,
  type PluginSnapshotEntry,
  PluginSnapshotEntrySchema,
  PLUGIN_SDK_VERSION,
  PluginConfigSchema,
  type PluginHook,
  PluginHookSchema,
  type PluginOutcomeStatus,
  PluginOutcomeStatusSchema,
  type PluginRecord,
  pluginSecretHint,
  UpdatePluginSchema,
  GraphEdgeSchema,
  normalizeGraphRelationship,
  type GraphExportPayload,
  GraphExportPayloadSchema,
  GraphRelationshipCatalog,
  getGraphRelationshipDefinition,
  GRAPH_NEIGHBOR_DEFAULT_LIMIT,
  GRAPH_NEIGHBOR_MAX_LIMIT,
  MemoryFeedbackSchema,
  type MemoryRecord,
  type PlanUsageSnapshot,
  type SearchInput,
  type SearchResult,
  SearchSchema,
  UpdateMemorySchema,
  type Lens,
  LensAssignmentSchema,
  LensIdSchema,
  type LensHiddenReason,
  type LensInput,
  LensInputSchema,
  LensPreviewSchema,
  MAX_LENSES,
} from "@openmemory/core";
import {
  buildFts5MatchQuery,
  buildSearchBreakdown,
  classifySearchReason,
  computeDirectRelevance,
  computeHybridScoreWithBreakdown,
  computeRelevance,
  computeTermCoverage,
  extractQueryTerms,
  isEdgeVisibleAtTime,
  isVisibleAtTime,
  isWeakLexicalDistractor,
  MIN_SEMANTIC_SCORE,
  normalizeFts5Bm25,
  normalizeIsoTimestamp,
  type PprEdge,
  parseIsoMs,
  runBoundedPpr,
  type TemporalVisibilityOptions,
  updateUtilityQ,
} from "./frontier-ranking";
import {
  clampMemoryLists,
  type ExtractedRelationship,
  extractMemorySignals,
  MEMORY_ENTITY_LIMIT,
  MEMORY_TAG_LIMIT,
  mergeCapped,
} from "./memory-signals";
import type { RateLimitResult } from "./operational-controls";
import {
  type EdgePageRequest,
  encodeEdgeCursor,
  encodeMemoryCursor,
  type MemoryPageRequest,
  trigramPhrase,
} from "./memory-pagination";
import { clampPagination, memoryVisibilityWhere } from "./pagination";
import { nextUtcMidnightIso, utcDayKey } from "./plans";
import {
  assertFiniteQuotaAmount,
  assertQuotaOrNull,
  assertWriteQuotaLimits,
} from "./quota-limits";
import { isRecord } from "./utils";

const RATE_LIMIT_WINDOW_MS = 60_000;
const IMPORT_PREVIEW_DETAIL_LIMIT = 25;
const MAX_RETAINED_DREAM_RUNS = 25;

type GraphImportMode = "replace" | "merge";
type GraphImportConflictPolicy = "skip" | "overwrite" | "semantic_merge";
type ImportMemory = GraphExportPayload["memories"][number];

type SearchWithSemanticIds = Partial<SearchInput> & {
  q: string;
  semanticIds?: string[];
  semanticScores?: Record<string, number>;
};

/** Most older versions one historical search follows, over all its results. */
export const MAX_VERSION_LINKS = 500;

type RankCandidate = {
  memory: MemoryRecord;
  directRelevance: number;
  pprScore: number;
  reason: SearchResult["reason"];
  relevance: number;
};

type RateLimitInput = {
  key: string;
  limit: number;
  now: number;
};

type DailyQuotaMetric = "writes" | "recalls" | "exports";

type DailyQuotaCheckInput = {
  metric: DailyQuotaMetric;
  limit: number;
  amount?: number;
  now?: number;
};

type WriteQuotaCheckInput = {
  maxMemories: number;
  dailyWrites: number;
  memoryDelta?: number;
  writeCost?: number;
  now?: number;
};

export type DailyQuotaCheckResult = {
  allowed: boolean;
  used: number;
  limit: number;
  dayUtc: string;
  resetsAt: string;
};

export type WriteQuotaCheckResult = {
  allowed: boolean;
  reason?: "memory_limit_exceeded" | "daily_write_limit_exceeded";
  activeMemories: number;
  maxMemories: number;
  dailyWrites: number;
  dailyWriteLimit: number;
  dayUtc: string;
  resetsAt: string;
};

type IngestionJobInput = {
  sourceId: string;
  input: unknown;
  metadata?: Record<string, unknown>;
};

type ExtractedSignalsInput = {
  entityIds: string[];
  relationships: ExtractedRelationship[];
  tags: string[];
};

type MemoryShareInput = {
  memoryId: string;
  workspaceId: string;
  ownerMembershipId: string;
  requestId: string;
  generation: number;
};

type MemoryShareRow = {
  share_id: string;
  memory_id: string;
  workspace_id: string;
  owner_membership_id: string;
  generation: number;
  request_id: string;
  revoked_at: string | null;
};

type MemoryGraphEnv = Record<string, unknown>;
type SqlState = {
  storage: {
    sql: {
      exec<T = Record<string, unknown>>(
        query: string,
        ...bindings: unknown[]
      ): {
        toArray(): T[];
      };
    };
    transactionSync?: <T>(closure: () => T) => T;
  };
};
type DurableObjectRuntimeState = ConstructorParameters<
  typeof DurableObject
>[0] &
  SqlState;

const MEMORY_PAGE_SORT_SQL: Record<MemoryPageRequest["sort"], string> = {
  updated: "m.updated_at",
  created: "m.created_at",
  type: "m.type",
  signals: "m.signals_count",
};

/** Bump to drop and rebuild `memories_search` on the next start. */
const SEARCH_INDEX_VERSION = 1;
/** Rows indexed per backfill batch, and per alarm or listing slice. */
const SEARCH_BACKFILL_BATCH = 500;
const SEARCH_BACKFILL_ALARM_ROWS = 5_000;
const SEARCH_BACKFILL_REQUEST_ROWS = 500;
/** Newest memories recall reads when `memories_fts` cannot be used. */
const LEXICAL_SCAN_ROWS = 1_000;
/** `totalEstimate` counts at most this many rows. */
export const MEMORY_PAGE_COUNT_CAP = 10_000;

type SearchIndexState = {
  version: number;
  status: "building" | "ready";
  last_rowid: number;
};

const MEMORY_PAGE_STATUS_SQL: Record<MemoryPageRequest["status"], string> = {
  active: "m.status = 'active' and m.is_latest = 1",
  superseded:
    "(m.status = 'superseded' or (m.status = 'active' and m.is_latest = 0))",
  archived: "m.status = 'archived'",
  forgotten: "m.status = 'forgotten'",
  historical: "m.status != 'forgotten'",
  all: "1 = 1",
};

function logSearchIndexError(event: string, index: string, error: unknown) {
  console.error(
    JSON.stringify({
      event,
      index,
      message: error instanceof Error ? error.message : "unknown_error",
    }),
  );
}

export class MemoryGraph extends DurableObject<MemoryGraphEnv, unknown> {
  declare protected ctx: DurableObjectRuntimeState;
  private fts5Available = false;
  /** `memories_search` exists and write hooks keep it in sync. */
  private searchIndexWritable = false;
  /** Backfill finished, so `q` may use the trigram index. */
  private searchIndexReady = false;

  constructor(ctx: DurableObjectRuntimeState, env: MemoryGraphEnv) {
    super(ctx, env);
    this.ctx.blockConcurrencyWhile(async () => {
      this.migrate();
    });
  }

  async checkRateLimit(input: RateLimitInput): Promise<RateLimitResult> {
    const limit = Math.max(0, input.limit);
    const key = input.key.slice(0, 512);
    this.sqlState.storage.sql.exec(
      `delete from rate_limit_buckets where reset_at <= ?`,
      input.now,
    );

    const existing = this.sqlState.storage.sql
      .exec<RateLimitBucketRow>(
        `select key, count, reset_at from rate_limit_buckets where key = ? limit 1`,
        key,
      )
      .toArray()[0];
    const count = existing ? existing.count + 1 : 1;
    const resetAt = existing?.reset_at ?? input.now + RATE_LIMIT_WINDOW_MS;

    this.sqlState.storage.sql.exec(
      `insert into rate_limit_buckets (key, count, reset_at, updated_at)
       values (?, ?, ?, ?)
       on conflict(key) do update set count = excluded.count, reset_at = excluded.reset_at, updated_at = excluded.updated_at`,
      key,
      count,
      resetAt,
      input.now,
    );

    const retryAfterSeconds = Math.max(
      1,
      Math.ceil((resetAt - input.now) / 1_000),
    );
    const remaining = Math.max(0, limit - count);

    const limited = count > limit;
    return {
      enabled: true,
      headers: {
        ...(limited ? { "retry-after": String(retryAfterSeconds) } : {}),
        "x-ratelimit-limit": String(limit),
        "x-ratelimit-remaining": String(remaining),
        "x-ratelimit-reset": String(retryAfterSeconds),
        "x-ratelimit-scope": "global",
      },
      limit,
      limited,
      remaining,
      retryAfterSeconds,
      scope: "global",
    };
  }

  async consumeDailyQuota(
    input: DailyQuotaCheckInput,
  ): Promise<DailyQuotaCheckResult> {
    const now = input.now ?? Date.now();
    const dayUtc = utcDayKey(now);
    const resetsAt = nextUtcMidnightIso(now);
    assertFiniteQuotaAmount("amount", input.amount ?? 1);
    assertFiniteQuotaAmount("limit", input.limit);
    const amount = Math.max(1, Math.trunc(input.amount ?? 1));
    const limit = Math.max(0, Math.trunc(input.limit));
    this.pruneOldUsageCounters(now);

    const current = this.readDailyCounter(dayUtc, input.metric);
    if (current + amount > limit) {
      return {
        allowed: false,
        used: current,
        limit,
        dayUtc,
        resetsAt,
      };
    }

    const updated = current + amount;
    this.writeDailyCounter(dayUtc, input.metric, updated, now);
    return {
      allowed: true,
      used: updated,
      limit,
      dayUtc,
      resetsAt,
    };
  }

  async consumeWriteQuota(
    input: WriteQuotaCheckInput,
  ): Promise<WriteQuotaCheckResult> {
    return this.consumeWriteQuotaSync(input);
  }

  private consumeWriteQuotaSync(
    input: WriteQuotaCheckInput,
  ): WriteQuotaCheckResult {
    const now = input.now ?? Date.now();
    const dayUtc = utcDayKey(now);
    const resetsAt = nextUtcMidnightIso(now);
    assertWriteQuotaLimits(input);
    assertFiniteQuotaAmount("memoryDelta", input.memoryDelta ?? 1);
    assertFiniteQuotaAmount("writeCost", input.writeCost ?? 1);
    const memoryDelta = Math.max(0, Math.trunc(input.memoryDelta ?? 1));
    const writeCost = Math.max(1, Math.trunc(input.writeCost ?? 1));
    const maxMemories = Math.max(0, Math.trunc(input.maxMemories));
    const dailyWriteLimit = Math.max(0, Math.trunc(input.dailyWrites));
    this.pruneOldUsageCounters(now);

    const activeMemories = this.countActiveMemories();
    const currentWrites = this.readDailyCounter(dayUtc, "writes");

    if (memoryDelta > 0 && activeMemories + memoryDelta > maxMemories) {
      return {
        allowed: false,
        reason: "memory_limit_exceeded",
        activeMemories,
        maxMemories,
        dailyWrites: currentWrites,
        dailyWriteLimit,
        dayUtc,
        resetsAt,
      };
    }

    if (currentWrites + writeCost > dailyWriteLimit) {
      return {
        allowed: false,
        reason: "daily_write_limit_exceeded",
        activeMemories,
        maxMemories,
        dailyWrites: currentWrites,
        dailyWriteLimit,
        dayUtc,
        resetsAt,
      };
    }

    const updatedWrites = currentWrites + writeCost;
    this.writeDailyCounter(dayUtc, "writes", updatedWrites, now);
    return {
      allowed: true,
      activeMemories,
      maxMemories,
      dailyWrites: updatedWrites,
      dailyWriteLimit,
      dayUtc,
      resetsAt,
    };
  }

  async getUsageSnapshot(now = Date.now()): Promise<PlanUsageSnapshot> {
    const dayUtc = utcDayKey(now);
    const resetsAt = nextUtcMidnightIso(now);
    this.pruneOldUsageCounters(now);
    return {
      activeMemories: this.countActiveMemories(),
      dailyWrites: this.readDailyCounter(dayUtc, "writes"),
      dailyRecalls: this.readDailyCounter(dayUtc, "recalls"),
      dailyExports: this.readDailyCounter(dayUtc, "exports"),
      dayUtc,
      resetsAt,
    };
  }

  private countActiveMemories() {
    const row = this.sqlState.storage.sql
      .exec<{ count: number }>(
        `select count(*) as count from memories where status = 'active' and is_latest = 1`,
      )
      .toArray()[0];
    return row?.count ?? 0;
  }

  private readDailyCounter(dayUtc: string, metric: DailyQuotaMetric) {
    const row = this.sqlState.storage.sql
      .exec<{ count: number }>(
        `select count from daily_usage_counters where day_utc = ? and metric = ? limit 1`,
        dayUtc,
        metric,
      )
      .toArray()[0];
    return row?.count ?? 0;
  }

  private writeDailyCounter(
    dayUtc: string,
    metric: DailyQuotaMetric,
    count: number,
    now: number,
  ) {
    this.sqlState.storage.sql.exec(
      `insert into daily_usage_counters (day_utc, metric, count, updated_at)
       values (?, ?, ?, ?)
       on conflict(day_utc, metric) do update set count = excluded.count, updated_at = excluded.updated_at`,
      dayUtc,
      metric,
      count,
      new Date(now).toISOString(),
    );
  }

  private pruneOldUsageCounters(now: number) {
    const cutoff = utcDayKey(now - 7 * 86_400_000);
    this.sqlState.storage.sql.exec(
      `delete from daily_usage_counters where day_utc < ?`,
      cutoff,
    );
  }

  async getIngestionGeneration() {
    return this.currentIngestionGeneration();
  }

  private currentIngestionGeneration() {
    return (
      this.sqlState.storage.sql
        .exec<{ generation: number }>(
          "select generation from ingestion_generation where id = 1",
        )
        .toArray()[0]?.generation ?? 0
    );
  }

  private assertTenantActive() {
    const retired = this.sqlState.storage.sql
      .exec<{ retired: number }>(
        "select retired from tenant_lifecycle where id = 1",
      )
      .toArray()[0]?.retired;
    if (retired) throw new Error("tenant_deleted");
  }

  private assertIngestionGeneration(generation?: number) {
    this.assertTenantActive();
    if (
      generation !== undefined &&
      generation !== this.currentIngestionGeneration()
    ) {
      throw new Error("ingestion_cancelled_by_purge");
    }
  }

  // These RPCs trust the service to resolve identity and current workspace
  // membership. All owner-local checks and writes stay in one synchronous turn.
  async createMemoryShare(input: MemoryShareInput) {
    for (const value of [
      input.memoryId,
      input.workspaceId,
      input.ownerMembershipId,
      input.requestId,
    ]) {
      if (typeof value !== "string" || !value.trim() || value.length > 128)
        throw new Error("invalid_share_intent");
    }
    if (!Number.isSafeInteger(input.generation) || input.generation < 0)
      throw new Error("invalid_share_generation");
    this.assertIngestionGeneration(input.generation);
    const prior = this.sqlState.storage.sql
      .exec<MemoryShareRow>(
        "select * from memory_shares where request_id = ?",
        input.requestId,
      )
      .toArray()[0];
    if (prior) {
      if (
        prior.memory_id !== input.memoryId ||
        prior.workspace_id !== input.workspaceId ||
        prior.owner_membership_id !== input.ownerMembershipId ||
        prior.generation !== input.generation
      )
        throw new Error("share_intent_conflict");
      const projection = this.projectMemoryShare(prior);
      if (!projection) throw new Error("share_intent_revoked");
      return projection;
    }
    const consumed = this.sqlState.storage.sql
      .exec<{ request_id: string }>(
        "select request_id from consumed_share_intents where request_id = ?",
        input.requestId,
      )
      .toArray()[0];
    if (consumed) throw new Error("share_intent_revoked");
    const memory = this.getMemoryById(input.memoryId);
    if (!memory || !isShareable(memory)) throw new Error("share_unavailable");
    const shareId = crypto.randomUUID();
    const now = new Date().toISOString();
    // Keep only the consumed intent identifier across purge. A retry may carry
    // a freshly captured generation; it is still not a new sharing decision.
    this.sqlState.storage.sql.exec(
      "insert into consumed_share_intents (request_id) values (?)",
      input.requestId,
    );
    this.sqlState.storage.sql.exec(
      `insert into memory_shares (share_id, memory_id, workspace_id, owner_membership_id, generation, request_id, created_at)
       values (?, ?, ?, ?, ?, ?, ?)`,
      shareId,
      input.memoryId,
      input.workspaceId,
      input.ownerMembershipId,
      input.generation,
      input.requestId,
      now,
    );
    this.auditMemoryShare(
      shareId,
      input.workspaceId,
      input.memoryId,
      "created",
    );
    const projection = this.projectMemoryShare({
      share_id: shareId,
      memory_id: input.memoryId,
      workspace_id: input.workspaceId,
      owner_membership_id: input.ownerMembershipId,
      generation: input.generation,
      request_id: input.requestId,
      revoked_at: null,
    });
    if (!projection) throw new Error("share_unavailable");
    return projection;
  }

  async readMemoryShare(shareId: string, workspaceId: string) {
    const grant = this.sqlState.storage.sql
      .exec<MemoryShareRow>(
        "select * from memory_shares where share_id = ? and workspace_id = ?",
        shareId,
        workspaceId,
      )
      .toArray()[0];
    return grant ? this.projectMemoryShare(grant) : undefined;
  }

  async revokeMemoryShare(shareId: string, workspaceId: string) {
    const grant = this.sqlState.storage.sql
      .exec<MemoryShareRow>(
        "select * from memory_shares where share_id = ? and workspace_id = ?",
        shareId,
        workspaceId,
      )
      .toArray()[0];
    if (grant && !grant.revoked_at) {
      this.sqlState.storage.sql.exec(
        "update memory_shares set revoked_at = ? where share_id = ?",
        new Date().toISOString(),
        shareId,
      );
      this.auditMemoryShare(shareId, workspaceId, grant.memory_id, "revoked");
    }
    return { revoked: true };
  }

  private projectMemoryShare(grant: MemoryShareRow) {
    if (
      grant.revoked_at ||
      grant.generation !== this.currentIngestionGeneration()
    )
      return undefined;
    const retired = this.sqlState.storage.sql
      .exec<{ retired: number }>(
        "select retired from tenant_lifecycle where id = 1",
      )
      .toArray()[0]?.retired;
    if (retired) return undefined;
    const memory = this.getMemoryById(grant.memory_id);
    // Checked on every read: an expiry passes without any write to act on.
    if (!memory || !isShareable(memory)) return undefined;
    return {
      shareId: grant.share_id,
      workspaceId: grant.workspace_id,
      memoryId: memory.id,
      content: memory.content,
      type: memory.type,
      tags: memory.tags,
      ownerMembershipId: grant.owner_membership_id,
      generation: grant.generation,
    };
  }

  private auditMemoryShare(
    shareId: string,
    workspaceId: string,
    memoryId: string,
    event: string,
  ) {
    this.sqlState.storage.sql.exec(
      "insert into memory_share_audit (share_id, workspace_id, memory_id, event, created_at) values (?, ?, ?, ?, ?)",
      shareId,
      workspaceId,
      memoryId,
      event,
      new Date().toISOString(),
    );
  }

  private invalidateMemoryShares(memoryId: string) {
    this.invalidateMemorySharesBatch([memoryId]);
  }

  private invalidateMemorySharesBatch(memoryIds: string[]) {
    if (memoryIds.length === 0) return;
    const idsJson = JSON.stringify(memoryIds);
    const grants = this.sqlState.storage.sql
      .exec<Pick<MemoryShareRow, "share_id" | "workspace_id" | "memory_id">>(
        `select share_id, workspace_id, memory_id from memory_shares
         where revoked_at is null
           and memory_id in (select value from json_each(?))`,
        idsJson,
      )
      .toArray();
    if (grants.length === 0) return;
    const now = new Date().toISOString();
    this.sqlState.storage.sql.exec(
      `update memory_shares set revoked_at = ?
       where revoked_at is null
         and memory_id in (select value from json_each(?))`,
      now,
      idsJson,
    );
    // One statement for every grant; the audit table keeps one row each.
    this.sqlState.storage.sql.exec(
      `insert into memory_share_audit
         (share_id, workspace_id, memory_id, event, created_at)
       select json_extract(value, '$.shareId'),
              json_extract(value, '$.workspaceId'),
              json_extract(value, '$.memoryId'),
              'memory_invalidated',
              ?
       from json_each(?)`,
      now,
      JSON.stringify(
        grants.map((grant) => ({
          shareId: grant.share_id,
          workspaceId: grant.workspace_id,
          memoryId: grant.memory_id,
        })),
      ),
    );
  }

  async createIngestionJob(input: IngestionJobInput) {
    this.assertTenantActive();
    const now = new Date().toISOString();
    const job = {
      generation: this.currentIngestionGeneration(),
      sourceId: input.sourceId,
      status: "queued" as const,
      input: input.input,
      metadata: input.metadata ?? {},
      result: undefined,
      error: undefined,
      createdAt: now,
      updatedAt: now,
      completedAt: undefined,
    };

    this.sqlState.storage.sql.exec(
      `insert into ingestion_jobs
       (source_id, status, input_json, metadata_json, result_json, error_json, created_at, updated_at, completed_at)
       values (?, ?, ?, ?, null, null, ?, ?, null)
       on conflict(source_id) do update set
         status = excluded.status,
         input_json = excluded.input_json,
         metadata_json = excluded.metadata_json,
         result_json = null,
         error_json = null,
         updated_at = excluded.updated_at,
         completed_at = null`,
      job.sourceId,
      job.status,
      JSON.stringify(job.input),
      JSON.stringify(job.metadata),
      now,
      now,
    );

    return job;
  }

  async startIngestionJob(sourceId: string, generation?: number) {
    const expectedGeneration = generation ?? 0;
    if (expectedGeneration !== this.currentIngestionGeneration())
      return undefined;
    const now = new Date().toISOString();
    this.sqlState.storage.sql.exec(
      `update ingestion_jobs
       set status = 'processing', updated_at = ?
       where source_id = ? and status in ('queued', 'failed')`,
      now,
      sourceId,
    );
    const job = this.readIngestionJob(sourceId);
    return job && job.status !== "completed"
      ? { ...job, generation: expectedGeneration }
      : undefined;
  }

  async completeIngestionJob(
    sourceId: string,
    result: unknown,
    generation = 0,
  ) {
    this.assertIngestionGeneration(generation);
    const now = new Date().toISOString();
    this.sqlState.storage.sql.exec(
      `update ingestion_jobs
       set status = 'completed', result_json = ?, error_json = null, updated_at = ?, completed_at = ?
       where source_id = ?`,
      JSON.stringify(summarizeIngestionResult(result)),
      now,
      now,
      sourceId,
    );
    return this.getIngestionJob(sourceId);
  }

  async failIngestionJob(sourceId: string, error: unknown, generation = 0) {
    this.assertIngestionGeneration(generation);
    const now = new Date().toISOString();
    this.sqlState.storage.sql.exec(
      `update ingestion_jobs
       set status = 'failed', error_json = ?, updated_at = ?
       where source_id = ? and status != 'completed'`,
      JSON.stringify(error),
      now,
      sourceId,
    );
    return this.getIngestionJob(sourceId);
  }

  async getIngestionJob(sourceId: string) {
    return this.readIngestionJob(sourceId);
  }

  private readIngestionJob(sourceId: string) {
    const row = this.sqlState.storage.sql
      .exec<IngestionJobRow>(
        `select * from ingestion_jobs where source_id = ? limit 1`,
        sourceId,
      )
      .toArray()[0];
    return row ? rowToIngestionJob(row) : undefined;
  }

  async applyExtractedSignals(
    id: string,
    input: ExtractedSignalsInput,
    generation = 0,
  ) {
    this.assertIngestionGeneration(generation);
    const memory = this.getMemoryById(id);
    if (!memory || memory.status === "forgotten") {
      return {
        applied: false,
        edges: [],
        memory: undefined,
      };
    }

    // Stored values stay exactly as they are; derived ones fill what is left
    // under the caps. Longer lists would fail schema validation when a
    // snapshot is restored.
    const entityIds = appendDerived(
      memory.entityIds,
      input.entityIds,
      MEMORY_ENTITY_LIMIT,
    );
    const tags = appendDerived(memory.tags, input.tags, MEMORY_TAG_LIMIT);
    const previousExtraction = isRecord(memory.metadata.extraction)
      ? memory.metadata.extraction
      : {};
    const metadata = {
      ...memory.metadata,
      extraction: {
        ...previousExtraction,
        strategy: "deterministic-worker-v1",
        entityIds: input.entityIds,
        relationships: input.relationships,
        tags: input.tags,
        // What this step put on the row, across repeated runs, so the values
        // it was stored with can still be told apart from derived ones.
        addedTags: mergeUnique([
          ...readStringArray(previousExtraction.addedTags),
          ...tags.filter((tag) => !memory.tags.includes(tag)),
        ]),
        addedEntityIds: mergeUnique([
          ...readStringArray(previousExtraction.addedEntityIds),
          ...entityIds.filter((entity) => !memory.entityIds.includes(entity)),
        ]),
      },
    };
    const edges = this.runGraphWriteSync(() => {
      this.sqlState.storage.sql.exec(
        `update memories
         set tags_json = ?, metadata_json = ?, entity_ids_json = ?
         where id = ?`,
        JSON.stringify(tags),
        JSON.stringify(metadata),
        JSON.stringify(entityIds),
        id,
      );
      this.upsertTags(id, tags);
      this.upsertEntities(id, entityIds);
      this.syncFts5Memory(id, memory.content, tags);

      return [
        ...this.linkRelatedMemoriesSync(id, generation),
        ...this.linkExtractedRelationshipsSync(
          id,
          input.relationships,
          generation,
        ),
      ];
    });

    return {
      applied: true,
      edges,
      memory: this.getMemoryById(id),
    };
  }

  private get sqlState(): SqlState {
    return this.ctx as unknown as SqlState;
  }

  private runTransactionSync<T>(closure: () => T): T {
    if (typeof this.sqlState.storage.transactionSync === "function") {
      return this.sqlState.storage.transactionSync(closure);
    }
    return closure();
  }

  /**
   * Runs a write that may touch the search indexes atomically. Their flags live
   * in memory, so a rollback has to put them back to match the restored tables.
   */
  private runGraphWriteSync<T>(closure: () => T): T {
    const { fts5Available, searchIndexReady, searchIndexWritable } = this;
    try {
      return this.runTransactionSync(closure);
    } catch (error) {
      this.fts5Available = fts5Available;
      this.searchIndexReady = searchIndexReady;
      this.searchIndexWritable = searchIndexWritable;
      throw error;
    }
  }

  /**
   * Pass `id` for work that may be retried: a repeated call returns the row
   * the first one wrote instead of inserting a copy.
   */
  async createMemory(input: unknown, generation?: number, id?: string) {
    this.assertIngestionGeneration(generation);
    const data = CreateMemorySchema.parse(input);
    const existing = id ? this.readMemoryRecord(id) : undefined;
    if (existing) {
      return existing;
    }
    return this.runGraphWriteSync(() => this.insertParsedMemory(data, id));
  }

  async createMemoryWithQuota(
    input: unknown,
    generation: number | undefined,
    quota: {
      maxMemories: number;
      dailyWrites: number;
      now?: number;
      /** Return the memory that already says this instead of adding a copy. */
      dedupe?: DedupeScope;
    },
  ): Promise<
    | { ok: true; memory: MemoryRecord; duplicate?: true }
    | { ok: false; quota: WriteQuotaCheckResult }
  > {
    this.assertIngestionGeneration(generation);
    const data = CreateMemorySchema.parse(input);
    return this.runGraphWriteSync(() => {
      // In the same transaction as the insert, so two agents storing the same
      // statement at once cannot both miss it. A duplicate costs no quota.
      const duplicate = quota.dedupe
        ? this.findDuplicateMemory(data, quota.dedupe)
        : undefined;
      if (duplicate) {
        return {
          ok: true as const,
          memory: duplicate,
          duplicate: true as const,
        };
      }
      const check = this.consumeWriteQuotaSync({
        maxMemories: quota.maxMemories,
        dailyWrites: quota.dailyWrites,
        memoryDelta: 1,
        writeCost: 1,
        now: quota.now,
      });
      if (!check.allowed) {
        return { ok: false as const, quota: check };
      }
      return { ok: true as const, memory: this.insertParsedMemory(data) };
    });
  }

  /**
   * The current memory of the same type that makes the same statement. Only a
   * closing full stop is ignored: case can carry meaning in names and paths.
   * A memory with an end date, on either side, is never a duplicate, since one
   * that lasts must not be dropped in favour of one that expires.
   */
  private findDuplicateMemory(
    data: ReturnType<typeof CreateMemorySchema.parse>,
    scope: DedupeScope,
  ): MemoryRecord | undefined {
    if (data.validFrom || data.validUntil) return undefined;
    // The lens may have been deleted since the request began.
    if (scope.lens !== undefined && !this.readLens(scope.lens)) {
      return undefined;
    }
    const statement = data.content.replace(/\.$/, "");
    const now = new Date().toISOString();
    // The length range seeks `memories_content_length_idx`. The unary `+` keeps
    // SQLite off the status and type indexes, which would read every active
    // memory.
    const rows = this.sqlState.storage.sql
      .exec<MemoryRow>(
        `select * from memories
         where length(content) between length(?) and length(?) + 1
           and +status = 'active' and +is_latest = 1
           and +type = ? and +valid_until is null
           and content in (?, ? || '.')
         order by created_at asc, id asc`,
        statement,
        statement,
        data.type,
        statement,
        statement,
      )
      .toArray();
    if (rows.length === 0) return undefined;
    const view = this.openLensView(scope.lens);
    return rows
      .map(rowToMemory)
      .find((memory) => isCurrentAt(memory, now) && view.has(memory.id));
  }

  private insertParsedMemory(
    data: ReturnType<typeof CreateMemorySchema.parse>,
    id: string = createMemoryId(),
  ) {
    const now = new Date().toISOString();
    const memory: MemoryRecord = {
      id,
      content: data.content,
      source: data.source,
      conversationId: data.conversationId,
      tags: data.tags,
      metadata: data.metadata,
      type: data.type,
      status: "active",
      isLatest: true,
      confidence: data.confidence,
      importance: data.importance,
      validFrom: normalizeIsoTimestamp(data.validFrom),
      validUntil: normalizeIsoTimestamp(data.validUntil),
      accessCount: 0,
      utilityQ: data.importance,
      entityIds: data.entityIds,
      createdAt: now,
      updatedAt: now,
    };

    this.insertMemory(memory);
    this.upsertTags(memory.id, memory.tags);
    this.upsertEntities(memory.id, memory.entityIds);

    return memory;
  }

  async updateMemory(id: string, input: unknown, generation?: number) {
    this.assertIngestionGeneration(generation);
    const current = this.getMemoryById(id);
    if (!current || current.status === "forgotten") {
      return undefined;
    }

    const data = UpdateMemorySchema.parse(input);
    return this.runGraphWriteSync(() =>
      this.applyParsedMemoryUpdateSync(current, data, generation),
    );
  }

  async updateMemoryWithQuota(
    id: string,
    input: unknown,
    generation: number | undefined,
    quota: { maxMemories: number; dailyWrites: number; now?: number },
  ): Promise<
    | { ok: true; memory: MemoryRecord | undefined }
    | { ok: false; quota: WriteQuotaCheckResult }
  > {
    this.assertIngestionGeneration(generation);
    const data = UpdateMemorySchema.parse(input);
    const current = this.getMemoryById(id);
    if (!current || current.status === "forgotten") {
      return { ok: true, memory: undefined };
    }
    const replacesActiveLatest =
      current.status === "active" &&
      current.isLatest &&
      data.relationship === "updates";
    return this.runGraphWriteSync(() => {
      const check = this.consumeWriteQuotaSync({
        maxMemories: quota.maxMemories,
        dailyWrites: quota.dailyWrites,
        memoryDelta: replacesActiveLatest ? 0 : 1,
        writeCost: 1,
        now: quota.now,
      });
      if (!check.allowed) {
        return { ok: false as const, quota: check };
      }
      return {
        ok: true as const,
        memory: this.applyParsedMemoryUpdateSync(current, data, generation),
      };
    });
  }

  private applyParsedMemoryUpdateSync(
    current: MemoryRecord,
    data: ReturnType<typeof UpdateMemorySchema.parse>,
    generation?: number,
  ) {
    const now = new Date().toISOString();
    const isSupersedingUpdate = data.relationship === "updates";
    const normalizedValidFrom = normalizeIsoTimestamp(data.validFrom);
    const normalizedValidUntil = normalizeIsoTimestamp(data.validUntil);
    const nextValidFrom = isSupersedingUpdate
      ? (normalizedValidFrom ?? now)
      : (normalizedValidFrom ?? normalizeIsoTimestamp(current.validFrom));
    const nextValidUntil = isSupersedingUpdate
      ? normalizedValidUntil
      : (normalizedValidUntil ?? normalizeIsoTimestamp(current.validUntil));
    const tags =
      data.tags ??
      mergeUpdateTags(current.tags, extractedTagsFromMetadata(data.metadata));
    const next: MemoryRecord = {
      ...current,
      id: createMemoryId(),
      content: data.content,
      source: data.source,
      tags,
      metadata: { ...current.metadata, ...data.metadata },
      status: "active",
      isLatest: true,
      confidence: data.confidence ?? current.confidence,
      importance: data.importance ?? current.importance,
      validFrom: nextValidFrom,
      validUntil: nextValidUntil,
      supersededAt: undefined,
      supersedesId: isSupersedingUpdate ? current.id : undefined,
      accessCount: 0,
      lastAccessedAt: undefined,
      utilityQ: data.importance ?? current.utilityQ ?? current.importance,
      createdAt: now,
      updatedAt: now,
    };

    this.insertMemory(next);
    this.upsertTags(next.id, next.tags);
    this.upsertEntities(next.id, next.entityIds);
    // A new version stays in, or out of, the lenses the old one was put in.
    this.sqlState.storage.sql.exec(
      `insert into lens_assignments (lens_id, memory_id, included, derived, created_at)
       select lens_id, ?, included, derived, ? from lens_assignments where memory_id = ?`,
      next.id,
      now,
      current.id,
    );

    if (isSupersedingUpdate) {
      this.invalidateMemoryShares(current.id);
      const effectiveValidFrom = nextValidFrom ?? now;
      const currentValidUntilMs = parseIsoMs(current.validUntil);
      const effectiveValidFromMs = parseIsoMs(effectiveValidFrom);
      const supersededValidUntil =
        current.validUntil &&
        currentValidUntilMs !== undefined &&
        effectiveValidFromMs !== undefined &&
        currentValidUntilMs < effectiveValidFromMs
          ? (normalizeIsoTimestamp(current.validUntil) ?? current.validUntil)
          : effectiveValidFrom;
      // Ending the old version replaces an expiry the caller had set, or
      // when an already superseded version ended.
      if (
        current.status === "superseded" ||
        (current.validUntil && current.validUntil !== supersededValidUntil)
      ) {
        this.archiveMemory(current.id, "supersede", next.id);
      }
      this.sqlState.storage.sql.exec(
        `update memories
         set status = 'superseded', is_latest = 0, valid_until = ?, superseded_at = ?, updated_at = ?
         where id = ?`,
        supersededValidUntil,
        now,
        now,
        current.id,
      );
      this.endOlderVersions(current, effectiveValidFrom, next.id);
    }

    this.upsertEdgeSync(
      {
        sourceId: next.id,
        targetId: current.id,
        relationship: data.relationship,
        weight: isSupersedingUpdate ? 1 : 0.8,
        validFrom: nextValidFrom,
        metadata: {
          createdBy: "updateMemory",
        },
      },
      generation,
    );

    return next;
  }

  /**
   * A version replaced from a later date stays current until then. When its
   * replacement is itself replaced by one that starts sooner, it ends sooner.
   */
  private endOlderVersions(
    replaced: MemoryRecord,
    startsAt: string,
    replacementId: string,
  ) {
    const seen = new Set([replaced.id]);
    let olderId = replaced.supersedesId;
    while (olderId && !seen.has(olderId)) {
      seen.add(olderId);
      const older = this.readMemoryRecord(olderId);
      if (
        !older ||
        older.status !== "superseded" ||
        !older.validUntil ||
        older.validUntil <= startsAt
      ) {
        return;
      }
      this.archiveMemory(older.id, "supersede", replacementId);
      this.sqlState.storage.sql.exec(
        `update memories set valid_until = ?, updated_at = ? where id = ?`,
        startsAt,
        new Date().toISOString(),
        older.id,
      );
      olderId = older.supersedesId;
    }
  }

  async forgetMemory(id: string, input: unknown) {
    this.assertTenantActive();
    const data = ForgetMemorySchema.parse(input);
    const memory = this.getMemoryById(id);
    if (!memory) {
      return undefined;
    }

    // A repeated request must not replace when and why it was forgotten.
    if (memory.status === "forgotten") {
      return memory;
    }

    this.runGraphWriteSync(() => {
      this.invalidateMemoryShares(id);
      this.markMemoryForgottenSync(id, data.reason, new Date().toISOString());
    });

    return this.getMemoryById(id);
  }

  /**
   * Sorts ids into live, already forgotten and unknown without writing, so a
   * caller can tell whether a bulk forget would change anything.
   */
  async classifyMemoriesForForget(ids: string[]) {
    this.assertTenantActive();
    const uniqueIds = [...new Set(ids)];
    const statusById = new Map<string, string>();
    for (const row of this.sqlState.storage.sql
      .exec<{ id: string; status: string }>(
        `select id, status from memories
         where id in (select value from json_each(?))`,
        JSON.stringify(uniqueIds),
      )
      .toArray()) {
      statusById.set(row.id, row.status);
    }
    const live: string[] = [];
    const alreadyForgotten: string[] = [];
    const notFound: string[] = [];
    for (const id of uniqueIds) {
      const status = statusById.get(id);
      if (status === undefined) {
        notFound.push(id);
      } else if (status === "forgotten") {
        alreadyForgotten.push(id);
      } else {
        live.push(id);
      }
    }
    return { live, alreadyForgotten, notFound };
  }

  /**
   * Forgets many memories in one transaction: either every live id is
   * forgotten or none is. Already-forgotten memories keep their original
   * `forgotten_at` and reason.
   */
  async forgetMemories(ids: string[], input: unknown) {
    this.assertTenantActive();
    const data = BulkForgetMemoriesSchema.parse({
      ...ForgetMemorySchema.parse(input),
      ids,
    });
    const uniqueIds = [...new Set(data.ids)];
    const forgotten: string[] = [];
    const alreadyForgotten: string[] = [];
    const notFound: string[] = [];
    const now = new Date().toISOString();

    this.runGraphWriteSync(() => {
      const rowsById = new Map<
        string,
        { id: string; rowid: number; status: string }
      >();
      for (const row of this.sqlState.storage.sql
        .exec<{ id: string; rowid: number; status: string }>(
          `select id, rowid, status from memories
           where id in (select value from json_each(?))`,
          JSON.stringify(uniqueIds),
        )
        .toArray()) {
        rowsById.set(row.id, row);
      }
      const live: Array<{ id: string; rowid: number }> = [];
      for (const id of uniqueIds) {
        const row = rowsById.get(id);
        if (!row) {
          notFound.push(id);
        } else if (row.status === "forgotten") {
          alreadyForgotten.push(id);
        } else {
          live.push({ id, rowid: row.rowid });
        }
      }
      if (live.length === 0) return;
      this.invalidateMemorySharesBatch(live.map((memory) => memory.id));
      this.markMemoriesForgottenSync(live, data.reason, now);
      for (const memory of live) forgotten.push(memory.id);
    });

    return { forgotten, alreadyForgotten, notFound };
  }

  private markMemoriesForgottenSync(
    memories: Array<{ id: string; rowid: number }>,
    reason: string | undefined,
    now: string,
  ) {
    if (memories.length === 0) return;
    this.sqlState.storage.sql.exec(
      `update memories
       set status = 'forgotten', is_latest = 0, forgotten_at = ?, forget_reason = ?, updated_at = ?
       where id in (select value from json_each(?))`,
      now,
      reason ?? null,
      now,
      JSON.stringify(memories.map((memory) => memory.id)),
    );
    this.deleteFts5ByRowIds(memories.map((memory) => memory.rowid));
  }

  private markMemoryForgottenSync(
    id: string,
    reason: string | undefined,
    now: string,
  ) {
    this.sqlState.storage.sql.exec(
      `update memories
       set status = 'forgotten', is_latest = 0, forgotten_at = ?, forget_reason = ?, updated_at = ?
       where id = ?`,
      now,
      reason ?? null,
      now,
      id,
    );
    this.deleteFts5Memory(id);
  }

  async reinforceMemory(id: string, input: unknown) {
    this.assertTenantActive();
    const data = MemoryFeedbackSchema.parse(input);
    const current = this.readMemoryRecord(id);
    if (!current || current.status === "forgotten") {
      return undefined;
    }

    return this.applyMemoryReinforcement(current, data);
  }

  async reinforceMemoryWithQuota(
    id: string,
    input: unknown,
    quota: { maxMemories: number; dailyWrites: number; now?: number },
  ): Promise<
    | { ok: true; memory: MemoryRecord | undefined }
    | { ok: false; quota: WriteQuotaCheckResult }
  > {
    this.assertTenantActive();
    const data = MemoryFeedbackSchema.parse(input);
    const current = this.readMemoryRecord(id);
    if (!current || current.status === "forgotten") {
      return { ok: true, memory: undefined };
    }

    return this.runTransactionSync(() => {
      const check = this.consumeWriteQuotaSync({
        maxMemories: quota.maxMemories,
        dailyWrites: quota.dailyWrites,
        memoryDelta: 0,
        writeCost: 1,
        now: quota.now,
      });
      if (!check.allowed) {
        return { ok: false as const, quota: check };
      }

      return {
        ok: true as const,
        memory: this.applyMemoryReinforcement(current, data),
      };
    });
  }

  private applyMemoryReinforcement(
    current: MemoryRecord,
    data: ReturnType<typeof MemoryFeedbackSchema.parse>,
  ) {
    const now = new Date().toISOString();
    const currentQ = current.utilityQ ?? current.importance ?? 0.5;
    const nextQ = updateUtilityQ(currentQ, data.helpful, data.weight);

    if (data.helpful) {
      this.sqlState.storage.sql.exec(
        `update memories
         set utility_q = ?, access_count = coalesce(access_count, 0) + 1, last_accessed_at = ?
         where id = ?`,
        nextQ,
        now,
        current.id,
      );
    } else {
      this.sqlState.storage.sql.exec(
        `update memories
         set utility_q = ?
         where id = ?`,
        nextQ,
        current.id,
      );
    }

    return this.readMemoryRecord(current.id);
  }

  async listProcedures(limit = 25, lens?: string) {
    const view = this.openLensView(lens);
    const safeLimit = Math.max(1, Math.min(limit, 100));
    const now = new Date().toISOString();
    const nowMs = parseIsoMs(now);
    const visible = temporalVisibilitySql("memories", {
      includeHistorical: false,
      now,
    });
    const rows = this.sqlState.storage.sql
      .exec<MemoryRow>(
        `select * from memories
         where type = 'procedure'
           ${visible.sql}
           ${view.sql}
         order by coalesce(utility_q, importance) desc, importance desc, updated_at desc
         limit ?`,
        ...visible.bindings,
        ...view.bindings,
        safeLimit,
      )
      .toArray();

    const visibility = {
      includeHistorical: false,
      includeForgotten: false,
      now,
      nowMs,
    };
    const procedures: MemoryRecord[] = [];
    for (const row of rows) {
      if (isRowVisibleAtTime(row, visibility)) {
        procedures.push(rowToMemory(row));
      }
    }
    return procedures;
  }

  async getMemory(id: string) {
    return this.getMemoryById(id);
  }

  async listMemories(
    limit = 200,
    includeHistorical = false,
    offset = 0,
    lens?: string,
  ) {
    const view = this.openLensView(lens, includeHistorical);
    const safeLimit = clampPagination(limit, 200, 1, 1000);
    const safeOffset = clampPagination(offset, 0, 0, Number.MAX_SAFE_INTEGER);
    const where = memoryVisibilityWhere(includeHistorical);
    const rows = this.sqlState.storage.sql
      .exec<MemoryRow>(
        `select * from memories where ${where} ${view.sql} order by created_at desc, id desc limit ? offset ?`,
        ...view.bindings,
        safeLimit,
        safeOffset,
      )
      .toArray();

    return rows.map(rowToMemory);
  }

  async countMemories(includeHistorical = false) {
    const where = memoryVisibilityWhere(includeHistorical);
    const [{ count = 0 } = { count: 0 }] = this.sqlState.storage.sql
      .exec<{ count: number }>(
        `select count(*) as count from memories where ${where}`,
      )
      .toArray();

    return count;
  }

  /**
   * Keyset page over memories: filters, substring search and a stable
   * `(sortKey, id)` order. Never uses OFFSET, so a page costs the same at any
   * depth and inserts that land before the cursor never shift later pages.
   */
  async listMemoriesPage(request: MemoryPageRequest) {
    if (this.searchIndexWritable && !this.searchIndexReady) {
      // Advance the backfill a little on reads too, so search becomes
      // index-backed even if an alarm is delayed.
      this.backfillSearchIndex(SEARCH_BACKFILL_REQUEST_ROWS);
    }
    try {
      return this.readMemoriesPage(request, this.searchIndexReady);
    } catch (error) {
      if (!request.q || !this.searchIndexReady) throw error;
      // The scan gives the same results. If it fails too, the index was not
      // the cause and stays on.
      const page = this.readMemoriesPage(request, false);
      this.disableSearchIndex(error);
      return page;
    }
  }

  private readMemoriesPage(request: MemoryPageRequest, useIndex: boolean) {
    // Every status but `active` asks for memories that are no longer current,
    // so consolidation does not apply, as in historical recall.
    const view = this.openLensView(request.lens, request.status !== "active");
    const sortExpression = MEMORY_PAGE_SORT_SQL[request.sort];
    const direction = request.order === "asc" ? "asc" : "desc";
    const comparator = direction === "asc" ? ">" : "<";
    const where: string[] = [MEMORY_PAGE_STATUS_SQL[request.status]];
    const bindings: unknown[] = [];

    if (request.type) {
      where.push("m.type = ?");
      bindings.push(request.type);
    }
    if (request.tag) {
      where.push(
        "exists (select 1 from memory_tags t where t.memory_id = m.id and t.tag = ?)",
      );
      bindings.push(request.tag);
    }
    if (request.q) {
      const search = this.memorySearchPredicate(
        request.q,
        request.status,
        useIndex,
      );
      where.push(search.sql);
      bindings.push(...search.bindings);
    }

    const filterSql = `${where.join(" and ")} ${view.sqlFor("m")}`;
    const filterBindings = [...bindings, ...view.bindings];

    // Row-value comparison lets SQLite seek the (…, sortKey, id) index.
    const after = request.after
      ? {
          sql: `and (${sortExpression}, m.id) ${comparator} (?, ?)`,
          bindings: [request.after.key, request.after.id],
        }
      : { sql: "", bindings: [] };

    const rows = this.sqlState.storage.sql
      .exec<MemoryRow & { page_sort_key: string | number }>(
        `select m.*, ${sortExpression} as page_sort_key
         from memories m
         where ${filterSql} ${after.sql}
         order by ${sortExpression} ${direction}, m.id ${direction}
         limit ?`,
        ...filterBindings,
        ...after.bindings,
        request.limit + 1,
      )
      .toArray();

    const hasMore = rows.length > request.limit;
    const pageRows = hasMore ? rows.slice(0, request.limit) : rows;
    const last = pageRows.at(-1);
    const nextCursor =
      hasMore && last
        ? encodeMemoryCursor(request.fingerprint, {
            key: last.page_sort_key,
            id: last.id,
          })
        : null;

    let total:
      { totalEstimate: number; totalIsLowerBound: boolean } | undefined;
    if (!request.after) {
      const [{ count = 0 } = { count: 0 }] = this.sqlState.storage.sql
        .exec<{ count: number }>(
          `select count(*) as count from (
             select 1 from memories m where ${filterSql} limit ?
           )`,
          ...filterBindings,
          MEMORY_PAGE_COUNT_CAP + 1,
        )
        .toArray();
      total = cappedTotal(count);
    }

    return {
      items: pageRows.map(rowToMemory),
      nextCursor,
      ...total,
    };
  }

  /**
   * Case-insensitive (ASCII) substring match on content, the space-joined
   * tags, or `metadata.title`, each field matched separately. The `instr`
   * predicate defines the result on every path; LIKE is not usable because
   * Durable Object SQLite rejects patterns over 50 bytes. When the trigram
   * index is ready and covers the rows (3+ characters, no forgotten memories),
   * it narrows candidates first; trigram matching folds case at least as
   * broadly as `lower`, so it never drops a match.
   */
  private memorySearchPredicate(
    q: string,
    status: MemoryPageRequest["status"],
    useIndex = this.searchIndexReady,
  ): { sql: string; bindings: unknown[] } {
    const contains = `(instr(lower(m.content), lower(?)) > 0
        or instr(lower(coalesce((select group_concat(value, ' ') from json_each(m.tags_json)), '')), lower(?)) > 0
        or instr(lower(coalesce(json_extract(m.metadata_json, '$.title'), '')), lower(?)) > 0)`;
    const containsBindings = [q, q, q];
    const indexCoversStatus = status !== "forgotten" && status !== "all";
    if (useIndex && indexCoversStatus && [...q].length >= 3) {
      return {
        sql: `m.rowid in (select rowid from memories_search where memories_search match ?) and ${contains}`,
        bindings: [trigramPhrase(q), ...containsBindings],
      };
    }
    return { sql: contains, bindings: containsBindings };
  }

  /** Test and diagnostics hook: search index state and query plans. */
  async describeMemoryPageQuery(request: MemoryPageRequest) {
    const sortExpression = MEMORY_PAGE_SORT_SQL[request.sort];
    const direction = request.order === "asc" ? "asc" : "desc";
    const comparator = direction === "asc" ? ">" : "<";
    const where = [MEMORY_PAGE_STATUS_SQL[request.status]];
    const bindings: unknown[] = [];
    if (request.q) {
      const search = this.memorySearchPredicate(request.q, request.status);
      where.push(search.sql);
      bindings.push(...search.bindings);
    }
    if (request.after) {
      where.push(`(${sortExpression}, m.id) ${comparator} (?, ?)`);
      bindings.push(request.after.key, request.after.id);
    }
    const plan = this.sqlState.storage.sql
      .exec<{ detail: string }>(
        `explain query plan select m.* from memories m
         where ${where.join(" and ")}
         order by ${sortExpression} ${direction}, m.id ${direction}
         limit ?`,
        ...bindings,
        request.limit + 1,
      )
      .toArray()
      .map((row) => row.detail);
    return {
      plan,
      searchIndex: {
        writable: this.searchIndexWritable,
        ready: this.searchIndexReady,
      },
    };
  }

  /**
   * What semantic indexing needs of each memory, with the generation it was
   * read in, so a purge between the two reads cannot go unnoticed.
   */
  async getIndexSnapshot(ids: string[]) {
    const memories: Array<
      Pick<MemoryRecord, "id" | "content" | "source" | "status" | "isLatest">
    > = [];
    const batchSize = 90;
    for (let index = 0; index < ids.length; index += batchSize) {
      const batch = ids.slice(index, index + batchSize);
      const rows = this.sqlState.storage.sql
        .exec<
          Pick<MemoryRow, "id" | "content" | "source" | "status" | "is_latest">
        >(
          `select id, content, source, status, is_latest from memories
           where id in (${batch.map(() => "?").join(",")})`,
          ...batch,
        )
        .toArray();
      for (const row of rows) {
        memories.push({
          id: row.id,
          content: row.content,
          source: row.source,
          status: parseMemoryStatus(row.status),
          isLatest: row.is_latest === 1,
        });
      }
    }
    return { generation: this.currentIngestionGeneration(), memories };
  }

  async getIndexInventory(sampleLimit = 25) {
    const rows = this.sqlState.storage.sql
      .exec<{ id: string; status: string; is_latest: number }>(
        `select id, status, is_latest
         from memories
         order by updated_at desc, created_at desc`,
      )
      .toArray();
    const indexableMemoryIds: string[] = [];
    const purgeableMemoryIds: string[] = [];
    for (const row of rows) {
      if (row.status === "active" && row.is_latest === 1) {
        indexableMemoryIds.push(row.id);
      } else {
        purgeableMemoryIds.push(row.id);
      }
    }
    const safeSampleLimit = Math.max(1, Math.min(sampleLimit, 100));

    return {
      totalMemories: rows.length,
      indexableMemories: indexableMemoryIds.length,
      purgeableMemories: purgeableMemoryIds.length,
      indexableMemoryIds,
      purgeableMemoryIds,
      samples: {
        indexableMemoryIds: indexableMemoryIds.slice(0, safeSampleLimit),
        purgeableMemoryIds: purgeableMemoryIds.slice(0, safeSampleLimit),
        indexableMemoryIdsTruncated:
          indexableMemoryIds.length > safeSampleLimit,
        purgeableMemoryIdsTruncated:
          purgeableMemoryIds.length > safeSampleLimit,
      },
    };
  }

  async search(input: SearchWithSemanticIds) {
    const data = SearchSchema.parse(input);
    const effectiveAsOf =
      data.asOf !== undefined
        ? (normalizeIsoTimestamp(data.asOf) ?? data.asOf)
        : undefined;
    const effectiveNow =
      data.now !== undefined
        ? (normalizeIsoTimestamp(data.now) ?? data.now)
        : undefined;
    const now = effectiveAsOf ?? effectiveNow ?? new Date().toISOString();
    const nowMs = parseIsoMs(now);
    const asOfMs =
      effectiveAsOf !== undefined ? parseIsoMs(effectiveAsOf) : undefined;
    const isAsOfQuery = effectiveAsOf !== undefined;
    const visibilityOptions = {
      includeHistorical: data.includeHistorical,
      includeForgotten: data.includeForgotten,
      now,
      nowMs,
      asOf: effectiveAsOf,
      asOfMs,
    };

    const view = this.openLensView(
      data.lens,
      data.includeHistorical || isAsOfQuery,
    );

    const memoryById = new Map<string, MemoryRecord>();
    const vectorScores = new Map<string, number>();
    const bm25Scores = new Map<string, number>();
    const coverageById = new Map<string, number>();

    const semanticIds = Array.isArray(input.semanticIds)
      ? input.semanticIds
      : [];
    const explicitScores = input.semanticScores;
    const hasExplicitScores = Boolean(
      explicitScores && Object.keys(explicitScores).length > 0,
    );

    if (hasExplicitScores && explicitScores) {
      const candidateIds = new Set([
        ...semanticIds,
        ...Object.keys(explicitScores),
      ]);
      for (const id of candidateIds) {
        const rawScore = explicitScores[id];
        if (typeof rawScore === "number" && rawScore >= MIN_SEMANTIC_SCORE) {
          vectorScores.set(id, Math.min(1, Math.max(0, rawScore)));
        }
      }
    } else {
      for (let index = 0; index < semanticIds.length; index += 1) {
        const id = semanticIds[index];
        if (id && !vectorScores.has(id)) {
          vectorScores.set(id, 1 - index / Math.max(semanticIds.length, 1));
        }
      }
    }

    if (vectorScores.size > 0) {
      this.readMemoryRecordsBatch([...vectorScores.keys()], memoryById);
    }

    const queryTerms = extractQueryTerms(data.q);
    this.collectLexicalCandidates({
      query: data.q,
      queryTerms,
      includeForgotten: data.includeForgotten,
      // Mirrors isVisibleAtTime: only these queries can return older versions.
      liveOnly: !data.includeHistorical && !isAsOfQuery,
      now,
      asOf: effectiveAsOf,
      tags: data.tags,
      view,
      memoryById,
      bm25Scores,
      coverageById,
    });

    const directCandidateIds = new Set<string>([
      ...vectorScores.keys(),
      ...bm25Scores.keys(),
    ]);
    // Batch-check lens membership for semantic-only candidates so `view.has`
    // does not issue one SQL query per candidate.
    if (vectorScores.size > 0) {
      view.preload([...vectorScores.keys()]);
    }

    const qualifiedDirect = new Map<
      string,
      { memory: MemoryRecord; vectorScore: number; bm25Score: number }
    >();
    const seedCandidates: Array<{ id: string; score: number }> = [];

    for (const id of directCandidateIds) {
      const memory = memoryById.get(id);
      if (
        !memory ||
        !isVisibleAtTime(memory, visibilityOptions) ||
        !view.has(id)
      ) {
        continue;
      }
      const vectorScore = vectorScores.get(id) ?? 0;
      const bm25Score = bm25Scores.get(id) ?? 0;
      const coverage = coverageById.get(id) ?? 0;
      if (
        isWeakLexicalDistractor({
          queryTermCount: queryTerms.length,
          coverage,
          bm25Score,
          vectorScore,
          pprScore: 0,
        })
      ) {
        continue;
      }
      qualifiedDirect.set(id, { memory, vectorScore, bm25Score });
      const seedStrength =
        vectorScore > 0 && bm25Score > 0
          ? Math.min(1, vectorScore * 0.55 + bm25Score * 0.55 + 0.1)
          : Math.max(vectorScore, bm25Score);
      if (seedStrength > 0) {
        seedCandidates.push({ id, score: seedStrength });
      }
    }

    seedCandidates.sort((a, b) => b.score - a.score);
    const maxSeedScore = seedCandidates[0]?.score ?? 0;
    const seedWeights = new Map<string, number>();
    for (const seed of seedCandidates.slice(0, 6)) {
      if (maxSeedScore > 0 && seed.score >= maxSeedScore * 0.55) {
        seedWeights.set(seed.id, seed.score * seed.score);
      }
    }

    const pprScores = this.computeMultiHopPpr(
      seedWeights,
      memoryById,
      visibilityOptions,
      view,
      data.tuning?.hopDepth,
    );

    const allCandidateIds = new Set<string>(qualifiedDirect.keys());
    for (const [id, pprScore] of pprScores) {
      if (pprScore >= 0.08) {
        allCandidateIds.add(id);
      }
    }
    this.readMemoryRecordsBatch([...allCandidateIds], memoryById);

    const candidates: Array<
      RankCandidate & { vectorScore: number; bm25Score: number }
    > = [];
    for (const id of allCandidateIds) {
      const memory = memoryById.get(id);
      if (
        !memory ||
        !isVisibleAtTime(memory, visibilityOptions) ||
        !view.has(id)
      ) {
        continue;
      }
      if (
        data.tags.length > 0 &&
        !data.tags.some((tag) => memory.tags.includes(tag))
      ) {
        continue;
      }
      const direct = qualifiedDirect.get(id);
      const vectorScore = direct?.vectorScore ?? 0;
      const bm25Score = direct?.bm25Score ?? 0;
      const pprScore = pprScores.get(id) ?? 0;
      if (vectorScore <= 0 && bm25Score <= 0 && pprScore <= 0) {
        continue;
      }
      candidates.push({
        memory,
        vectorScore,
        bm25Score,
        directRelevance: computeDirectRelevance(
          vectorScore,
          bm25Score,
          data.tuning,
        ),
        pprScore,
        reason: classifySearchReason(vectorScore, bm25Score),
        relevance: 0,
      });
    }

    // Graph matches rank against the best direct match being returned. When a
    // tag filter removed every direct match, the seeds they were reached from
    // set the scale instead.
    let topDirectRelevance = Math.max(
      0,
      ...candidates.map((candidate) => candidate.directRelevance),
    );
    if (topDirectRelevance === 0) {
      for (const { vectorScore, bm25Score } of qualifiedDirect.values()) {
        topDirectRelevance = Math.max(
          topDirectRelevance,
          computeDirectRelevance(vectorScore, bm25Score, data.tuning),
        );
      }
    }
    for (const candidate of candidates) {
      candidate.relevance = computeRelevance({
        directRelevance: candidate.directRelevance,
        pprScore: candidate.pprScore,
        topDirectRelevance,
        graphWeight: data.tuning?.graphWeight,
      });
    }
    if (data.includeHistorical && !isAsOfQuery) {
      this.liftCurrentVersions(candidates);
    }

    const ranked = candidates.map((candidate) => {
      const hybrid = computeHybridScoreWithBreakdown({
        memory: candidate.memory,
        relevance: candidate.relevance,
        now,
        nowMs,
        isAsOfQuery,
        tuning: data.tuning,
      });
      return {
        ...candidate,
        score: hybrid.score,
        hybrid,
      };
    });
    ranked.sort((a, b) => {
      if (b.score !== a.score) {
        return b.score - a.score;
      }
      if (b.relevance !== a.relevance) {
        return b.relevance - a.relevance;
      }
      const left = a.memory;
      const right = b.memory;
      if (right.updatedAt !== left.updatedAt) {
        const rightMs = parseIsoMs(right.updatedAt);
        const leftMs = parseIsoMs(left.updatedAt);
        if (
          rightMs !== undefined &&
          leftMs !== undefined &&
          rightMs !== leftMs
        ) {
          return rightMs - leftMs;
        }
        return right.updatedAt.localeCompare(left.updatedAt);
      }
      return left.id.localeCompare(right.id);
    });

    // Search never writes: counting a result as an access would raise its own
    // rank. Only positive feedback counts (`applyMemoryReinforcement`).
    return ranked
      .slice(0, data.limit)
      .map(
        ({
          memory,
          score,
          reason,
          vectorScore,
          bm25Score,
          pprScore,
          directRelevance,
          relevance,
          hybrid,
        }): SearchResult => ({
          ...memory,
          score: Number(score.toFixed(6)),
          reason,
          ...(data.explain
            ? {
                breakdown: buildSearchBreakdown({
                  vectorScore,
                  bm25Score,
                  pprScore,
                  directRelevance,
                  relevance,
                  freshness: hybrid.freshness,
                  activation: hybrid.activation,
                  utilityQ: hybrid.utilityQ,
                  prior: hybrid.prior,
                }),
              }
            : {}),
        }),
      );
  }

  /**
   * An old version can match the query better than the version that replaced
   * it. When both match directly, the current one takes the higher relevance of
   * the two, so it ranks first. A current version reached only through the graph
   * is left alone: it must not outrank the best direct match.
   */
  private liftCurrentVersions(candidates: RankCandidate[]) {
    const currentById = new Map<string, RankCandidate>();
    const oldById = new Map<string, RankCandidate>();
    for (const candidate of candidates) {
      const { id, status, isLatest } = candidate.memory;
      if (status !== "active" || !isLatest) {
        oldById.set(id, candidate);
      } else if (candidate.directRelevance > 0) {
        currentById.set(id, candidate);
      }
    }
    if (currentById.size === 0 || oldById.size === 0) {
      return;
    }

    // Signal extraction and the edge API also write `replaces` and `updates`
    // edges between unrelated memories, so an update is read from the row's own
    // supersedes_id and an edge counts only if dreaming wrote it. The walk is
    // breadth-first: the cap drops the oldest versions first.
    const links = this.sqlState.storage.sql
      .exec<{ current_id: string; id: string }>(
        `with recursive versions(current_id, id) as (
           select value, value from json_each(?)
           union
           select v.current_id, m.supersedes_id
           from versions v cross join memories m on m.id = v.id
           where m.supersedes_id is not null
           union
           select v.current_id, e.target_id
           from versions v cross join edges e on e.source_id = v.id
           where (e.relationship = 'replaces'
               and json_extract(e.metadata_json, '$.origin') = 'dream_merge')
             or (e.relationship = 'updates'
               and json_extract(e.metadata_json, '$.origin') = 'dream_supersede')
           limit ?
         )
         select current_id, id from versions`,
        JSON.stringify([...currentById.keys()]),
        currentById.size + MAX_VERSION_LINKS,
      )
      .toArray();
    for (const link of links) {
      const current = currentById.get(link.current_id);
      const old = oldById.get(link.id);
      if (current && old) {
        current.relevance = Math.max(current.relevance, old.relevance);
      }
    }
  }

  async getProfile(asOf?: string, lens?: string) {
    const view = this.openLensView(lens, asOf !== undefined);
    const effectiveAsOf =
      asOf !== undefined ? (normalizeIsoTimestamp(asOf) ?? asOf) : undefined;
    const now = effectiveAsOf ?? new Date().toISOString();
    const nowMs = parseIsoMs(now);
    const asOfMs =
      effectiveAsOf !== undefined ? parseIsoMs(effectiveAsOf) : undefined;
    const visible = temporalVisibilitySql("memories", {
      includeHistorical: false,
      now,
      asOf: effectiveAsOf,
    });
    const visibilityOptions: TemporalVisibilityOptions = {
      includeHistorical: false,
      includeForgotten: false,
      now,
      nowMs,
      asOf: effectiveAsOf,
      asOfMs,
    };
    // Each section has its own row limit, so many important facts cannot push
    // every recent episode out of the profile. Filter raw rows before JSON
    // decoding and stop as soon as 12 visible memories are collected.
    //
    // One arm per type lets each read `memories_profile_order_idx` in order and
    // SQLite merge them, stopping at the limit. With `type in (...)` it sorts
    // every memory of those types. Durable Objects allow at most 5 arms.
    const readSection = (types: MemoryRecord["type"][]) => {
      const rows = this.sqlState.storage.sql
        .exec<MemoryRow>(
          `${types
            .map(
              () => `select * from memories indexed by memories_profile_order_idx
           where type = ?
             and status != 'forgotten'
             ${visible.sql}
             ${view.sql}`,
            )
            .join(" union all ")}
           order by importance desc, updated_at desc, id asc
           limit ?`,
          ...types.flatMap((type) => [
            type,
            ...visible.bindings,
            ...view.bindings,
          ]),
          effectiveAsOf ? 500 : 200,
        )
        .toArray();
      const selected: MemoryRecord[] = [];
      for (const row of rows) {
        if (!isRowVisibleAtTime(row, visibilityOptions)) {
          continue;
        }
        selected.push(rowToMemory(row));
        if (selected.length >= 12) {
          break;
        }
      }
      return selected;
    };

    const stable = readSection(["fact", "preference", "decision", "profile"]);
    const current = readSection(["episode", "insight"]);

    return {
      stable,
      current,
      summary: buildProfileSummary(stable, current),
      generatedAt: new Date().toISOString(),
    };
  }

  async getContext(input: unknown) {
    const data = ContextSchema.parse(input);
    const effectiveAsOf =
      data.asOf !== undefined
        ? (normalizeIsoTimestamp(data.asOf) ?? data.asOf)
        : undefined;
    const memories = await this.search({
      q: data.q,
      limit: data.limit,
      tags: [],
      includeHistorical: data.includeHistorical,
      asOf: effectiveAsOf,
      lens: data.lens,
    });
    const profile = data.includeProfile
      ? await this.getProfile(effectiveAsOf, data.lens)
      : undefined;

    return {
      query: data.q,
      profile,
      memories,
      context: assembleContext(profile?.summary, memories),
    };
  }

  async addEdge(input: unknown, generation?: number) {
    // The log entry and the edge it was taken from commit together.
    return this.runTransactionSync(() =>
      this.upsertEdgeSync(input, generation),
    );
  }

  /**
   * Saves the edge only if both memories exist, charging one daily write for it.
   * One step, so that a purge cannot land between the check and the insert and a
   * refused or failed save costs nothing. `edge` is `null` if either memory is
   * missing or forgotten. A `null` quota charges nothing here: a sandbox's edges are charged
   * to its owner by the caller.
   */
  async addEdgeBetweenMemories(
    input: unknown,
    quota: { maxMemories: number; dailyWrites: number; now?: number } | null,
  ) {
    assertQuotaOrNull(quota);
    const { sourceId, targetId } = GraphEdgeSchema.parse(input);
    return this.runTransactionSync(() => {
      for (const id of [sourceId, targetId]) {
        const memory = this.getMemoryById(id);
        if (!memory || memory.status === "forgotten") {
          return { ok: true as const, edge: null };
        }
      }
      if (quota !== null) {
        const check = this.consumeWriteQuotaSync({
          ...quota,
          memoryDelta: 0,
          writeCost: 1,
        });
        if (!check.allowed) {
          return { ok: false as const, quota: check };
        }
      }
      return { ok: true as const, edge: this.upsertEdgeSync(input) };
    });
  }

  async addEdgesBetweenMemoriesBulk(
    input: unknown,
    quota: { maxMemories: number; dailyWrites: number; now?: number } | null,
  ) {
    assertQuotaOrNull(quota);
    const { edges } = BulkGraphEdgesSchema.parse(input);
    return this.runTransactionSync(() => {
      if (edges.length === 0) {
        return { ok: true as const, added: [], skippedMissing: 0 };
      }
      const endpointIds = new Set<string>();
      for (const edge of edges) {
        endpointIds.add(edge.sourceId);
        endpointIds.add(edge.targetId);
      }
      const visibleIds = new Set(
        this.sqlState.storage.sql
          .exec<{ id: string }>(
            `select m.id
             from json_each(?) ids
             cross join memories m on m.id = ids.value
             where m.status != 'forgotten'`,
            JSON.stringify([...endpointIds]),
          )
          .toArray()
          .map((row) => row.id),
      );
      const validEdges: typeof edges = [];
      let skippedMissing = 0;
      for (const edge of edges) {
        if (!visibleIds.has(edge.sourceId) || !visibleIds.has(edge.targetId)) {
          skippedMissing += 1;
          continue;
        }
        validEdges.push(edge);
      }

      if (validEdges.length > 0 && quota !== null) {
        const check = this.consumeWriteQuotaSync({
          ...quota,
          memoryDelta: 0,
          writeCost: validEdges.length,
        });
        if (!check.allowed) {
          return { ok: false as const, quota: check };
        }
      }

      const added = validEdges.map((edge) => this.upsertEdgeSync(edge));
      return { ok: true as const, added, skippedMissing };
    });
  }

  /**
   * Saves an edge inferred in the background. One that a person, a plugin or
   * another process saved under the same key is left as it is.
   */
  private upsertDerivedEdgeSync(input: unknown, generation?: number) {
    this.assertIngestionGeneration(generation);
    const edge = GraphEdgeSchema.parse(input);
    const row = this.readEdgeRow(
      edge.sourceId,
      edge.relationship,
      edge.targetId,
    );
    if (row) {
      const existing = rowToEdge(row);
      const metadata: Record<string, unknown> = existing.metadata;
      if (metadata.createdBy !== edge.metadata.createdBy) {
        return { ...existing, relationship: edge.relationship };
      }
    }
    return this.upsertEdgeSync(input, generation, null);
  }

  /**
   * `archive` names the change in the revision log when it replaces an edge.
   * Pass null when a background step refreshes an edge it wrote itself.
   */
  private upsertEdgeSync(
    input: unknown,
    generation?: number,
    archive: { cause: GraphRevisionCause; refId?: string } | null = {
      cause: "edge_update",
    },
  ) {
    this.assertIngestionGeneration(generation);
    const edge = GraphEdgeSchema.parse(input);
    const existing = this.readEdgeRow(
      edge.sourceId,
      edge.relationship,
      edge.targetId,
    );
    const relationship = getGraphRelationshipDefinition(edge.relationship);
    const weight = edge.weight ?? relationship.defaultWeight;
    const metadata = {
      ...edge.metadata,
      relationshipCategory:
        typeof edge.metadata.relationshipCategory === "string"
          ? edge.metadata.relationshipCategory
          : relationship.category,
      relationshipDirection:
        typeof edge.metadata.relationshipDirection === "string"
          ? edge.metadata.relationshipDirection
          : relationship.direction,
    };
    const now = new Date().toISOString();
    const validUntil = normalizeIsoTimestamp(edge.validUntil);
    // Saving an edge again keeps its start, or `asOf` queries would lose it for
    // the time before. One that had already ended starts over, unless this save
    // also ends it in the past.
    const endedBy = (until: string | null | undefined) => {
      const untilMs = parseIsoMs(until ?? undefined);
      return untilMs !== undefined && untilMs <= Date.parse(now);
    };
    const startsOver =
      endedBy(existing?.valid_until) && !endedBy(edge.validUntil);
    const impliedStart = (startsOver ? undefined : existing?.valid_from) ?? now;
    // A start the caller did not give must not fall on or after the end they
    // did give. The start is then unknown, as for a memory saved that way.
    const validFrom =
      normalizeIsoTimestamp(edge.validFrom) ??
      (validUntil !== undefined && impliedStart >= validUntil
        ? undefined
        : impliedStart);
    const createdAt = existing?.created_at ?? now;
    if (
      archive &&
      existing &&
      edgeRowChanges(existing, { weight, metadata, validFrom, validUntil })
    ) {
      this.archiveEdge(existing, archive.cause, archive.refId);
    }
    this.sqlState.storage.sql.exec(
      `insert or replace into edges
       (source_id, target_id, relationship, weight, metadata_json, valid_from, valid_until, created_at, updated_at)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      edge.sourceId,
      edge.targetId,
      edge.relationship,
      weight,
      JSON.stringify(metadata),
      validFrom ?? null,
      validUntil ?? null,
      createdAt,
      now,
    );
    return {
      ...edge,
      weight,
      metadata,
      validFrom,
      validUntil,
      createdAt,
      updatedAt: now,
    };
  }

  async getNeighbors(id: string, limit = GRAPH_NEIGHBOR_DEFAULT_LIMIT) {
    return (await this.getNeighborsPage(id, limit)).items;
  }

  /**
   * One-hop edges for a memory, newest first, excluding forgotten memories. Capped at `limit` (max
   * {@link GRAPH_NEIGHBOR_MAX_LIMIT}); `truncated` reports when more exist.
   */
  async getNeighborsPage(id: string, limit = GRAPH_NEIGHBOR_DEFAULT_LIMIT) {
    const safeLimit = clampPagination(
      limit,
      GRAPH_NEIGHBOR_DEFAULT_LIMIT,
      1,
      GRAPH_NEIGHBOR_MAX_LIMIT,
    );
    const anchor = this.sqlState.storage.sql
      .exec<{ id: string }>(
        `select id from memories where id = ? and ${memoryVisibilityWhere(true)} limit 1`,
        id,
      )
      .toArray()[0];
    if (!anchor) {
      return { items: [], truncated: false };
    }
    // Split OR into two index-driven seeks (`edges_source_id_idx` and
    // `edges_target_id_idx`) with CROSS JOIN to avoid full `edges` scans.
    const rows = this.sqlState.storage.sql
      .exec<EdgeRow>(
        `select * from (
           select e.*
           from edges e
           cross join memories dst on dst.id = e.target_id
           where e.source_id = ?
             and ${memoryVisibilityWhere(true, "dst")}
           union all
           select e.*
           from edges e
           cross join memories src on src.id = e.source_id
           where e.target_id = ?
             and e.source_id != ?
             and ${memoryVisibilityWhere(true, "src")}
         )
         order by updated_at desc limit ?`,
        id,
        id,
        id,
        safeLimit + 1,
      )
      .toArray();

    return {
      items: rows.slice(0, safeLimit).map(rowToEdge),
      truncated: rows.length > safeLimit,
    };
  }

  /**
   * Keyset page over visible edges in primary-key order
   * `(source_id, relationship, target_id)`. The key never changes, so weight
   * updates during iteration cannot skip or repeat an edge.
   */
  async listEdgesPage(request: EdgePageRequest) {
    const visibility = `${memoryVisibilityWhere(request.includeHistorical, "src")} and ${memoryVisibilityWhere(request.includeHistorical, "dst")}`;
    const keyset = request.after
      ? "and (e.source_id, e.relationship, e.target_id) > (?, ?, ?)"
      : "";
    const keysetBindings = request.after
      ? [
          request.after.sourceId,
          request.after.relationship,
          request.after.targetId,
        ]
      : [];
    const rows = this.sqlState.storage.sql
      .exec<EdgeRow>(
        `select e.*
         from edges e
         join memories src on src.id = e.source_id
         join memories dst on dst.id = e.target_id
         where ${visibility} ${keyset}
         order by e.source_id asc, e.relationship asc, e.target_id asc
         limit ?`,
        ...keysetBindings,
        request.limit + 1,
      )
      .toArray();
    const hasMore = rows.length > request.limit;
    const pageRows = hasMore ? rows.slice(0, request.limit) : rows;
    const last = pageRows.at(-1);
    return {
      items: pageRows.map(rowToEdge),
      nextCursor:
        hasMore && last
          ? encodeEdgeCursor(request.fingerprint, {
              sourceId: last.source_id,
              relationship: last.relationship,
              targetId: last.target_id,
            })
          : null,
      ...(request.after
        ? {}
        : cappedTotal(
            this.countVisibleEdges(
              request.includeHistorical,
              MEMORY_PAGE_COUNT_CAP + 1,
            ),
          )),
    };
  }

  private countVisibleEdges(includeHistorical: boolean, cap: number) {
    const where = `${memoryVisibilityWhere(includeHistorical, "src")} and ${memoryVisibilityWhere(includeHistorical, "dst")}`;
    const [{ count = 0 } = { count: 0 }] = this.sqlState.storage.sql
      .exec<{ count: number }>(
        `select count(*) as count from (
           select 1
           from edges e
           join memories src on src.id = e.source_id
           join memories dst on dst.id = e.target_id
           where ${where}
           limit ?
         )`,
        cap,
      )
      .toArray();
    return count;
  }

  async listEdges(limit = 1000, offset = 0, includeHistorical = false) {
    const safeLimit = clampPagination(limit, 1000, 1, 5000);
    const safeOffset = clampPagination(offset, 0, 0, Number.MAX_SAFE_INTEGER);
    const where = `${memoryVisibilityWhere(includeHistorical, "src")} and ${memoryVisibilityWhere(includeHistorical, "dst")}`;
    const rows = this.sqlState.storage.sql
      .exec<EdgeRow>(
        `select e.*
         from edges e
         join memories src on src.id = e.source_id
         join memories dst on dst.id = e.target_id
         where ${where}
         order by e.weight desc, e.created_at desc, e.source_id asc, e.relationship asc, e.target_id asc
         limit ? offset ?`,
        safeLimit,
        safeOffset,
      )
      .toArray();

    return rows.map(rowToEdge);
  }

  async countEdges(includeHistorical = false) {
    const where = `${memoryVisibilityWhere(includeHistorical, "src")} and ${memoryVisibilityWhere(includeHistorical, "dst")}`;
    const [{ count = 0 } = { count: 0 }] = this.sqlState.storage.sql
      .exec<{ count: number }>(
        `select count(*) as count
         from edges e
         join memories src on src.id = e.source_id
         join memories dst on dst.id = e.target_id
         where ${where}`,
      )
      .toArray();

    return count;
  }

  async getStats() {
    const [memoryStats] = this.sqlState.storage.sql
      .exec<{
        total_memories: number;
        active_memories: number;
        historical_memories: number;
        forgotten_memories: number;
      }>(
        `select
          count(*) as total_memories,
          sum(case when status = 'active' and is_latest = 1 then 1 else 0 end) as active_memories,
          sum(case when status != 'active' or is_latest = 0 then 1 else 0 end) as historical_memories,
          sum(case when status = 'forgotten' then 1 else 0 end) as forgotten_memories
        from memories`,
      )
      .toArray();
    // Forgotten memories keep their rows, so graph counts must exclude them.
    const visibleEdges = `edges e
         join memories src on src.id = e.source_id
         join memories dst on dst.id = e.target_id
         where ${memoryVisibilityWhere(true, "src")} and ${memoryVisibilityWhere(true, "dst")}`;
    // Pairs, not edges, and both ends active like the memories they are divided
    // by, so that density stays between 0 and 1.
    const [linkedPairs] = this.sqlState.storage.sql
      .exec<{ count: number }>(
        `select count(*) as count from (
           select distinct e.source_id, e.target_id
           from edges e
           join memories src on src.id = e.source_id
           join memories dst on dst.id = e.target_id
           where e.source_id != e.target_id
             and src.status = 'active' and src.is_latest = 1
             and dst.status = 'active' and dst.is_latest = 1
         )`,
      )
      .toArray();
    const relationshipDistribution = this.sqlState.storage.sql
      .exec<{
        relationship: string;
        count: number;
        average_weight: number;
      }>(
        `select e.relationship as relationship, count(*) as count, avg(e.weight) as average_weight
         from ${visibleEdges}
         group by e.relationship
         order by count desc, e.relationship asc`,
      )
      .toArray()
      .map((row) => {
        const definition = getGraphRelationshipDefinition(
          normalizeGraphRelationship(row.relationship),
        );
        return {
          relationship: row.relationship,
          label: definition.label,
          category: definition.category,
          count: row.count,
          averageWeight: row.average_weight,
        };
      });
    const totalEdges = relationshipDistribution.reduce(
      (sum, row) => sum + row.count,
      0,
    );
    const relationshipCount = relationshipDistribution.length;
    const [entityStats] = this.sqlState.storage.sql
      .exec<{ entity_count: number }>(
        `select count(distinct e.entity_id) as entity_count
         from memory_entities e
         join memories m on m.id = e.memory_id
         where ${memoryVisibilityWhere(true, "m")}`,
      )
      .toArray();
    const [tagStats] = this.sqlState.storage.sql
      .exec<{ tag_count: number }>(
        `select count(distinct t.tag) as tag_count
         from memory_tags t
         join memories m on m.id = t.memory_id
         where ${memoryVisibilityWhere(true, "m")}`,
      )
      .toArray();

    return {
      totalMemories: memoryStats?.total_memories ?? 0,
      activeMemories: memoryStats?.active_memories ?? 0,
      historicalMemories: memoryStats?.historical_memories ?? 0,
      forgottenMemories: memoryStats?.forgotten_memories ?? 0,
      totalEdges,
      relationshipCount,
      relationshipDistribution,
      graphDensity: calculateGraphDensity(
        memoryStats?.active_memories ?? 0,
        linkedPairs?.count ?? 0,
      ),
      entityCount: entityStats?.entity_count ?? 0,
      tagCount: tagStats?.tag_count ?? 0,
      generatedAt: new Date().toISOString(),
    };
  }

  async getRelationshipCatalog() {
    return GraphRelationshipCatalog;
  }

  async exportGraph() {
    const memories = this.sqlState.storage.sql
      .exec<MemoryRow>(`select * from memories order by created_at asc`)
      .toArray()
      .map((row) => clampMemoryLists(rowToMemory(row)));
    const edges = this.sqlState.storage.sql
      .exec<EdgeRow>(
        `select * from edges order by created_at asc, source_id asc, relationship asc`,
      )
      .toArray()
      .map(rowToEdge);

    return {
      version: 1,
      exportedAt: new Date().toISOString(),
      stats: await this.getStats(),
      memories,
      edges,
    };
  }

  /**
   * What a sandbox changed without a newer timestamp to show it: imports keep
   * the timestamps of the file, and a dream merge keeps those of the memory.
   * Seeding fills an empty graph, so the seeded rows hold the first row ids and
   * the revision log starts empty. A later purge or replace import leaves
   * nothing of the seed.
   */
  async listChangesSinceSeed(seed: { memories: number; edges: number }) {
    const reseeded = this.currentIngestionGeneration() > 1;
    const sql = this.sqlState.storage.sql;
    return {
      memoryIds: sql
        .exec<{ id: string }>(
          `select id from memories where rowid > ?
           union
           select memory_id as id from graph_revisions where kind = 'memory'`,
          reseeded ? 0 : seed.memories,
        )
        .toArray()
        .map((row) => row.id),
      edges: sql
        .exec<Pick<EdgeRow, "source_id" | "relationship" | "target_id">>(
          `select source_id, relationship, target_id from edges where rowid > ?`,
          reseeded ? 0 : seed.edges,
        )
        .toArray()
        .map((row) => ({
          sourceId: row.source_id,
          relationship: row.relationship,
          targetId: row.target_id,
        })),
    };
  }

  async purgeTenantData(
    retire = false,
    options: { keepPlugins?: boolean } = {},
  ) {
    return this.purgeTenantDataSync(retire, options);
  }

  private purgeTenantDataSync(
    retire: boolean,
    options: { keepPlugins?: boolean },
  ) {
    const purgedGeneration = this.currentIngestionGeneration();
    if (retire)
      this.sqlState.storage.sql.exec(
        "update tenant_lifecycle set retired = 1 where id = 1",
      );
    this.sqlState.storage.sql.exec(
      "update ingestion_generation set generation = generation + 1 where id = 1",
    );
    const memoryIds = this.sqlState.storage.sql
      .exec<{ id: string }>(`select id from memories order by created_at asc`)
      .toArray()
      .map((row) => row.id);
    const [{ count: edgeCount = 0 } = { count: 0 }] = this.sqlState.storage.sql
      .exec<{ count: number }>(`select count(*) as count from edges`)
      .toArray();
    const [{ count: tagCount = 0 } = { count: 0 }] = this.sqlState.storage.sql
      .exec<{ count: number }>(`select count(*) as count from memory_tags`)
      .toArray();
    const [{ count: entityCount = 0 } = { count: 0 }] =
      this.sqlState.storage.sql
        .exec<{ count: number }>(
          `select count(*) as count from memory_entities`,
        )
        .toArray();
    const [{ count: ingestionJobCount = 0 } = { count: 0 }] =
      this.sqlState.storage.sql
        .exec<{ count: number }>(`select count(*) as count from ingestion_jobs`)
        .toArray();

    this.sqlState.storage.sql.exec(`delete from memory_shares`);
    this.sqlState.storage.sql.exec(`delete from memory_share_audit`);
    this.sqlState.storage.sql.exec(`delete from dream_proposals`);
    this.sqlState.storage.sql.exec(`delete from dream_runs`);
    // Plugin registrations hold signing secrets; a tenant purge removes them.
    // Graph restore keeps them because it only replaces memory data.
    // The revision log holds memory text, so a purge erases it as well.
    if (retire || !options.keepPlugins) {
      this.sqlState.storage.sql.exec(`delete from memory_plugins`);
      this.sqlState.storage.sql.exec(`delete from graph_revisions`);
      this.sqlState.storage.sql.exec(`delete from lens_assignments`);
      this.sqlState.storage.sql.exec(`delete from memory_lenses`);
    }
    this.sqlState.storage.sql.exec(`delete from edges`);
    this.sqlState.storage.sql.exec(`delete from memory_tags`);
    this.sqlState.storage.sql.exec(`delete from memory_entities`);
    this.sqlState.storage.sql.exec(`delete from ingestion_jobs`);
    this.sqlState.storage.sql.exec(`delete from memories`);
    this.clearFts5Index();
    if (retire) {
      this.sqlState.storage.sql.exec(`delete from daily_usage_counters`);
      // Snapshot and sandbox registries survive a tenant purge or graph
      // restore (that is what makes them a recovery path) and are cleared
      // only when the tenant is retired.
      this.sqlState.storage.sql.exec(`delete from graph_snapshots`);
      this.sqlState.storage.sql.exec(`delete from graph_sandboxes`);
    }

    return {
      purgedGeneration,
      deletedMemoryIds: memoryIds,
      memoriesDeleted: memoryIds.length,
      edgesDeleted: edgeCount,
      tagsDeleted: tagCount,
      entitiesDeleted: entityCount,
      ingestionJobsDeleted: ingestionJobCount,
      purgedAt: new Date().toISOString(),
    };
  }

  async restoreGraph(input: unknown) {
    this.assertTenantActive();
    const graphExport = GraphExportPayloadSchema.parse(input);
    assertNoDanglingEdges(
      graphExport,
      new Set(graphExport.memories.map((memory) => memory.id)),
    );

    assertUniqueMemoryIds(graphExport);

    // The purge and the inserts commit together: a failed restore must leave
    // the graph it was replacing in place.
    const purged = this.runGraphWriteSync(() => {
      const result = this.purgeTenantDataSync(false, { keepPlugins: true });
      for (const memory of graphExport.memories) {
        this.insertMemory(memory);
        this.upsertTags(memory.id, memory.tags);
        this.upsertEntities(memory.id, memory.entityIds);
      }
      for (const edge of graphExport.edges) {
        this.insertEdge(edge);
      }
      this.assignProceduresToLenses();
      return result;
    });

    return {
      importedAt: new Date().toISOString(),
      memoriesImported: graphExport.memories.length,
      edgesImported: graphExport.edges.length,
      purged,
      version: graphExport.version,
    };
  }

  async previewGraphImport(
    input: unknown,
    mode: GraphImportMode,
    conflictPolicy: GraphImportConflictPolicy = "skip",
  ) {
    this.assertTenantActive();
    const graphExport = GraphExportPayloadSchema.parse(input);
    const incomingMemoryIds = graphExport.memories.map((memory) => memory.id);
    assertNoDanglingEdges(
      graphExport,
      mode === "merge"
        ? this.readMergeEndpointIds(graphExport)
        : new Set(incomingMemoryIds),
    );
    assertUniqueMemoryIds(graphExport);
    const existingMemoryById = new Map<string, MemoryRecord>();
    this.readMemoryRecordsBatch(incomingMemoryIds, existingMemoryById);

    const existingCounts = this.getImportPreviewExistingCounts();
    const skippedExistingMemoryIds = incomingMemoryIds.filter((id) =>
      existingMemoryById.has(id),
    );
    const newMemoryIds = incomingMemoryIds.filter(
      (id) => !existingMemoryById.has(id),
    );
    const duplicateDiffs = getDuplicateMemoryDiffs(
      graphExport.memories,
      existingMemoryById,
    );
    const changedMemoryIds = duplicateDiffs
      .filter((diff) => diff.fields.length > 0)
      .map((diff) => diff.id);
    const unchangedMemoryIds = duplicateDiffs
      .filter((diff) => diff.fields.length === 0)
      .map((diff) => diff.id);
    const memoriesImported =
      mode === "merge" ? newMemoryIds.length : graphExport.memories.length;
    const memoriesOverwritten =
      mode === "merge" && conflictPolicy === "overwrite"
        ? changedMemoryIds.length
        : 0;
    const memoriesMerged =
      mode === "merge" && conflictPolicy === "semantic_merge"
        ? changedMemoryIds.length
        : 0;

    return {
      mode,
      conflictPolicy,
      version: graphExport.version,
      previewedAt: new Date().toISOString(),
      incoming: {
        memories: graphExport.memories.length,
        edges: graphExport.edges.length,
      },
      existing: existingCounts,
      impact:
        mode === "replace"
          ? {
              memoriesImported,
              memoriesSkipped: 0,
              edgesImported: graphExport.edges.length,
              wouldDelete: existingCounts,
              wouldReplace: true,
            }
          : {
              memoriesImported,
              memoriesSkipped:
                skippedExistingMemoryIds.length -
                memoriesOverwritten -
                memoriesMerged,
              memoriesOverwritten,
              memoriesMerged,
              edgesImported: graphExport.edges.length,
              wouldDelete: {
                memories: 0,
                edges: 0,
                tags: 0,
                entities: 0,
                ingestionJobs: 0,
              },
              wouldReplace: false,
            },
      conflicts: {
        duplicateMemoryIds: limitPreviewIds(skippedExistingMemoryIds),
        duplicateMemoryIdsTruncated:
          skippedExistingMemoryIds.length > IMPORT_PREVIEW_DETAIL_LIMIT,
        changedMemoryIds: limitPreviewIds(changedMemoryIds),
        changedMemoryIdsTruncated:
          changedMemoryIds.length > IMPORT_PREVIEW_DETAIL_LIMIT,
        unchangedMemoryIds: limitPreviewIds(unchangedMemoryIds),
        unchangedMemoryIdsTruncated:
          unchangedMemoryIds.length > IMPORT_PREVIEW_DETAIL_LIMIT,
        fieldConflicts: duplicateDiffs
          .filter((diff) => diff.fields.length > 0)
          .slice(0, IMPORT_PREVIEW_DETAIL_LIMIT),
        fieldConflictsTruncated:
          changedMemoryIds.length > IMPORT_PREVIEW_DETAIL_LIMIT,
      },
      candidates: {
        newMemoryIds: limitPreviewIds(newMemoryIds),
        newMemoryIdsTruncated:
          newMemoryIds.length > IMPORT_PREVIEW_DETAIL_LIMIT,
      },
    };
  }

  async mergeGraph(
    input: unknown,
    conflictPolicy: GraphImportConflictPolicy = "skip",
    maxMemoryChars = 200_000,
  ) {
    this.assertTenantActive();
    const graphExport = GraphExportPayloadSchema.parse(input);
    assertNoDanglingEdges(graphExport, this.readMergeEndpointIds(graphExport));
    assertUniqueMemoryIds(graphExport);
    const existingMemoryById = new Map<string, MemoryRecord>();
    this.readMemoryRecordsBatch(
      graphExport.memories.map((memory) => memory.id),
      existingMemoryById,
    );

    let memoriesImported = 0;
    let memoriesSkipped = 0;
    let memoriesOverwritten = 0;
    let memoriesMerged = 0;
    const importedMemoryIds: string[] = [];
    const overwrittenMemoryIds: string[] = [];
    const mergedMemoryIds: string[] = [];
    this.runGraphWriteSync(() => {
      for (const memory of graphExport.memories) {
        const existingMemory = existingMemoryById.get(memory.id);
        if (existingMemory) {
          const changedFields = diffMemoryFields(existingMemory, memory);
          if (conflictPolicy === "overwrite" && changedFields.length > 0) {
            this.archiveMemory(memory.id, "import_overwrite");
            this.upsertMemory(memory);
            this.upsertTags(memory.id, memory.tags);
            this.upsertEntities(memory.id, memory.entityIds);
            memoriesOverwritten += 1;
            overwrittenMemoryIds.push(memory.id);
            continue;
          }
          if (conflictPolicy === "semantic_merge" && changedFields.length > 0) {
            const mergedMemory = mergeDuplicateMemory(
              existingMemory,
              memory,
              changedFields,
              maxMemoryChars,
            );
            this.archiveMemory(mergedMemory.id, "import_semantic_merge");
            this.upsertMemory(mergedMemory);
            this.upsertTags(mergedMemory.id, mergedMemory.tags);
            this.upsertEntities(mergedMemory.id, mergedMemory.entityIds);
            memoriesMerged += 1;
            mergedMemoryIds.push(mergedMemory.id);
            continue;
          }
          memoriesSkipped += 1;
          continue;
        }
        this.insertMemory(memory);
        this.upsertTags(memory.id, memory.tags);
        this.upsertEntities(memory.id, memory.entityIds);
        memoriesImported += 1;
        importedMemoryIds.push(memory.id);
      }

      for (const edge of graphExport.edges) {
        const existing = this.readEdgeRow(
          edge.sourceId,
          edge.relationship,
          edge.targetId,
        );
        if (existing && edgeRowChanges(existing, edge)) {
          this.archiveEdge(existing, "import_edge");
        }
        this.insertEdge(edge);
      }
      this.assignProceduresToLenses();
    });

    return {
      importedAt: new Date().toISOString(),
      memoriesImported,
      memoriesSkipped,
      memoriesOverwritten,
      memoriesMerged,
      importedMemoryIds,
      overwrittenMemoryIds,
      mergedMemoryIds,
      edgesImported: graphExport.edges.length,
      version: graphExport.version,
    };
  }

  private getImportPreviewExistingCounts() {
    const [{ count: memories = 0 } = { count: 0 }] = this.sqlState.storage.sql
      .exec<{ count: number }>(`select count(*) as count from memories`)
      .toArray();
    const [{ count: edges = 0 } = { count: 0 }] = this.sqlState.storage.sql
      .exec<{ count: number }>(`select count(*) as count from edges`)
      .toArray();
    const [{ count: tags = 0 } = { count: 0 }] = this.sqlState.storage.sql
      .exec<{ count: number }>(`select count(*) as count from memory_tags`)
      .toArray();
    const [{ count: entities = 0 } = { count: 0 }] = this.sqlState.storage.sql
      .exec<{ count: number }>(`select count(*) as count from memory_entities`)
      .toArray();
    const [{ count: ingestionJobs = 0 } = { count: 0 }] =
      this.sqlState.storage.sql
        .exec<{ count: number }>(`select count(*) as count from ingestion_jobs`)
        .toArray();

    return {
      memories,
      edges,
      tags,
      entities,
      ingestionJobs,
    };
  }

  async linkRelatedMemories(id: string, generation?: number) {
    return this.linkRelatedMemoriesSync(id, generation);
  }

  private linkRelatedMemoriesSync(id: string, generation?: number) {
    this.assertIngestionGeneration(generation);
    const memory = this.getMemoryById(id);
    if (!memory || memory.entityIds.length === 0) {
      return [];
    }

    // Rows written before the entity cap can hold more ids than a Durable
    // Object statement can bind (100).
    const entityIds = memory.entityIds.slice(0, MEMORY_ENTITY_LIMIT);
    const rows = this.sqlState.storage.sql
      .exec<MemoryRow>(
        `select distinct m.* from memories m
         join memory_entities e on e.memory_id = m.id
         where e.entity_id in (${entityIds.map(() => "?").join(",")})
           and m.id != ?
           and m.status = 'active'
           and m.is_latest = 1
         order by m.updated_at desc
         limit 12`,
        ...entityIds,
        id,
      )
      .toArray();

    const edges = [];
    for (const related of rows.map(rowToMemory)) {
      const sharedEntities = memory.entityIds.filter((entityId) =>
        related.entityIds.includes(entityId),
      );
      if (sharedEntities.length === 0) {
        continue;
      }

      edges.push(
        this.upsertDerivedEdgeSync(
          {
            sourceId: id,
            targetId: related.id,
            relationship: "shares_entity",
            weight: Math.min(1, 0.35 + sharedEntities.length * 0.15),
            metadata: {
              createdBy: "linkRelatedMemories",
              entityIds: sharedEntities,
            },
          },
          generation,
        ),
      );
    }

    return edges;
  }

  private linkExtractedRelationshipsSync(
    id: string,
    relationships: ExtractedRelationship[],
    generation?: number,
  ) {
    const edges = [];
    for (const relationship of relationships) {
      const rows = this.sqlState.storage.sql
        .exec<MemoryRow>(
          `select distinct m.* from memories m
           join memory_entities e on e.memory_id = m.id
           where e.entity_id = ?
             and m.id != ?
             and m.status = 'active'
             and m.is_latest = 1
           order by m.importance desc, m.updated_at desc
           limit 8`,
          relationship.targetEntityId,
          id,
        )
        .toArray();

      for (const related of rows.map(rowToMemory)) {
        edges.push(
          this.upsertDerivedEdgeSync(
            {
              sourceId: id,
              targetId: related.id,
              relationship: relationship.relationship,
              weight: 0.72,
              metadata: {
                createdBy: "applyExtractedSignals",
                source: relationship.source,
                sourceEntityId: relationship.sourceEntityId,
                target: relationship.target,
                targetEntityId: relationship.targetEntityId,
              },
            },
            generation,
          ),
        );
      }
    }
    return edges;
  }

  private migrate() {
    this.sqlState.storage.sql.exec(`
      create table if not exists memories (
        id text primary key,
        content text not null,
        source text not null,
        conversation_id text,
        tags_json text not null,
        metadata_json text not null,
        created_at text not null,
        updated_at text not null
      );

      create index if not exists memories_created_at_idx on memories(created_at);
      create index if not exists memories_conversation_id_idx on memories(conversation_id);

      create table if not exists edges (
        source_id text not null,
        target_id text not null,
        relationship text not null,
        weight real not null,
        metadata_json text not null,
        created_at text not null,
        updated_at text not null,
        primary key (source_id, relationship, target_id)
      );

      create index if not exists edges_source_id_idx on edges(source_id);
      create index if not exists edges_target_id_idx on edges(target_id);
    `);

    addColumn(
      this.sqlState,
      "memories",
      "type",
      "text not null default 'fact'",
    );
    addColumn(
      this.sqlState,
      "memories",
      "status",
      "text not null default 'active'",
    );
    addColumn(
      this.sqlState,
      "memories",
      "is_latest",
      "integer not null default 1",
    );
    addColumn(
      this.sqlState,
      "memories",
      "confidence",
      "real not null default 0.8",
    );
    addColumn(
      this.sqlState,
      "memories",
      "importance",
      "real not null default 0.5",
    );
    addColumn(this.sqlState, "memories", "valid_from", "text");
    addColumn(this.sqlState, "memories", "valid_until", "text");
    addColumn(this.sqlState, "memories", "superseded_at", "text");
    addColumn(this.sqlState, "memories", "supersedes_id", "text");
    addColumn(
      this.sqlState,
      "memories",
      "access_count",
      "integer not null default 0",
    );
    addColumn(this.sqlState, "memories", "last_accessed_at", "text");
    addColumn(this.sqlState, "memories", "utility_q", "real");
    addColumn(
      this.sqlState,
      "memories",
      "entity_ids_json",
      "text not null default '[]'",
    );
    addColumn(this.sqlState, "memories", "forgotten_at", "text");
    addColumn(this.sqlState, "memories", "forget_reason", "text");

    // Virtual generated column: always in sync with the tag and entity JSON,
    // stored only in the indexes below. Backs `sort=signals`.
    addColumn(
      this.sqlState,
      "memories",
      "signals_count",
      "integer generated always as (json_array_length(tags_json) + json_array_length(entity_ids_json)) virtual",
    );

    addColumn(this.sqlState, "edges", "valid_from", "text");
    addColumn(this.sqlState, "edges", "valid_until", "text");

    this.sqlState.storage.sql.exec(`
      create index if not exists memories_status_latest_idx on memories(status, is_latest);
      drop index if exists memories_visible_order_idx;
      drop index if exists memories_type_idx;
      create index if not exists memories_valid_until_idx on memories(valid_until);
      create index if not exists memories_superseded_at_idx on memories(superseded_at);
      create index if not exists edges_valid_until_idx on edges(valid_until);
      create index if not exists edges_weight_order_idx on edges(weight desc, created_at desc, source_id asc, relationship asc, target_id asc);
      create index if not exists memories_updated_order_idx on memories(updated_at, id);
      create index if not exists memories_created_order_idx on memories(created_at, id);
      create index if not exists memories_type_order_idx on memories(type, id);
      create index if not exists memories_signals_order_idx on memories(signals_count, id);
      create index if not exists memories_active_updated_idx on memories(status, is_latest, updated_at, id);
      create index if not exists memories_active_created_idx on memories(status, is_latest, created_at, id);
      create index if not exists memories_active_type_idx on memories(status, is_latest, type, id);
      create index if not exists memories_active_signals_idx on memories(status, is_latest, signals_count, id);
      create index if not exists memories_content_length_idx on memories(length(content));
      create index if not exists memories_profile_order_idx on memories(type, importance desc, updated_at desc, id, status, is_latest);

      create table if not exists memory_tags (
        memory_id text not null,
        tag text not null,
        primary key (memory_id, tag)
      );

      create index if not exists memory_tags_tag_idx on memory_tags(tag);

      create table if not exists memory_entities (
        memory_id text not null,
        entity_id text not null,
        primary key (memory_id, entity_id)
      );

      create index if not exists memory_entities_entity_idx on memory_entities(entity_id);

      create table if not exists rate_limit_buckets (
        key text primary key,
        count integer not null,
        reset_at integer not null,
        updated_at integer not null
      );

      create index if not exists rate_limit_buckets_reset_idx on rate_limit_buckets(reset_at);

      create table if not exists tenant_lifecycle (
        id integer primary key check (id = 1),
        retired integer not null default 0
      );
      insert or ignore into tenant_lifecycle (id, retired) values (1, 0);

      create table if not exists ingestion_generation (
        id integer primary key check (id = 1),
        generation integer not null
      );
      insert or ignore into ingestion_generation (id, generation) values (1, 0);

      create table if not exists memory_shares (
        share_id text primary key,
        memory_id text not null,
        workspace_id text not null,
        owner_membership_id text not null,
        generation integer not null,
        request_id text not null unique,
        created_at text not null,
        revoked_at text
      );
      create index if not exists memory_shares_memory_idx on memory_shares(memory_id);
      create table if not exists consumed_share_intents (
        request_id text primary key
      );
      insert or ignore into consumed_share_intents (request_id)
        select request_id from memory_shares;
      create table if not exists memory_share_audit (
        id integer primary key autoincrement,
        share_id text not null,
        workspace_id text not null,
        memory_id text not null,
        event text not null,
        created_at text not null
      );

      create table if not exists ingestion_jobs (
        source_id text primary key,
        status text not null,
        input_json text not null,
        metadata_json text not null,
        result_json text,
        error_json text,
        created_at text not null,
        updated_at text not null,
        completed_at text
      );

      create index if not exists ingestion_jobs_status_updated_idx on ingestion_jobs(status, updated_at);

      create table if not exists daily_usage_counters (
        day_utc text not null,
        metric text not null,
        count integer not null default 0,
        updated_at text not null,
        primary key (day_utc, metric)
      );

      create table if not exists dream_runs (
        id text primary key,
        status text not null default 'pending',
        use_ai integer not null default 0,
        ai_used integer not null default 0,
        ai_model text,
        ai_fallback_reason text,
        analyzed_memory_count integer not null default 0,
        created_at text not null,
        applied_at text,
        reverted_at text
      );

      create index if not exists dream_runs_created_at_idx on dream_runs(created_at desc);

      create table if not exists dream_proposals (
        id text primary key,
        run_id text not null,
        kind text not null,
        status text not null default 'pending',
        origin text not null default 'deterministic',
        confidence real not null default 0.8,
        summary text not null,
        payload_json text not null,
        rollback_json text,
        created_at text not null,
        applied_at text,
        reverted_at text
      );

      create index if not exists dream_proposals_run_idx on dream_proposals(run_id, created_at asc);

      create table if not exists graph_revisions (
        id integer primary key autoincrement,
        kind text not null,
        memory_id text not null,
        target_id text,
        relationship text,
        cause text not null,
        ref_id text,
        record_json text not null,
        created_at text not null
      );

      create index if not exists graph_revisions_memory_idx on graph_revisions(memory_id, id);
      create index if not exists graph_revisions_target_idx on graph_revisions(target_id, id);

      create table if not exists memory_lenses (
        id text primary key,
        rules_json text not null,
        created_at text not null,
        updated_at text not null
      );

      create table if not exists lens_assignments (
        lens_id text not null,
        memory_id text not null,
        included integer not null,
        created_at text not null,
        primary key (lens_id, memory_id)
      );

      create index if not exists lens_assignments_memory_idx on lens_assignments(memory_id);

      create table if not exists memory_plugins (
        id text primary key,
        name text not null,
        description text,
        runtime text not null,
        endpoint_url text,
        worker_script text,
        hooks_json text not null default '[]',
        enabled integer not null default 1,
        signing_secret text not null,
        timeout_ms integer not null default 2000,
        last_invoked_at text,
        last_status text,
        last_error text,
        failure_count integer not null default 0,
        created_at text not null,
        updated_at text not null
      );

      create index if not exists memory_plugins_created_at_idx on memory_plugins(created_at asc);

      create table if not exists graph_snapshots (
        id text primary key,
        label text,
        reason text not null,
        trigger text,
        r2_key text not null,
        memory_count integer not null,
        edge_count integer not null,
        bytes integer not null,
        graph_version text,
        created_at text not null
      );

      create index if not exists graph_snapshots_reason_created_idx on graph_snapshots(reason, created_at desc);

      create table if not exists graph_sandboxes (
        id text primary key,
        name text not null,
        seeded_memory_count integer not null default 0,
        seeded_edge_count integer not null default 0,
        forked_at text,
        created_at text not null
      );
    `);

    addColumn(this.sqlState, "dream_runs", "lens_id", "text");
    addColumn(
      this.sqlState,
      "dream_runs",
      "non_destructive",
      "integer not null default 0",
    );
    // 1 when set from the sources of a distilled procedure, not by hand.
    addColumn(
      this.sqlState,
      "lens_assignments",
      "derived",
      "integer not null default 0",
    );

    this.initFts5();
    this.initSearchIndex();
  }

  /**
   * `memories_search` is a contentless trigram FTS5 table over content,
   * space-joined tags and `metadata.title` (no third copy of the text). A
   * meta row tracks its version and backfill progress, so startup only reads
   * one row: a new or changed index is filled in rowid batches by a DO alarm
   * (and small slices on listing reads). Until it is ready, `q` uses the
   * scan path. Write hooks keep the index current during and after backfill.
   */
  private initSearchIndex() {
    try {
      this.sqlState.storage.sql.exec(`
        create table if not exists memory_search_index_state (
          id integer primary key check (id = 1),
          version integer not null,
          status text not null,
          last_rowid integer not null
        );
      `);
      const saved = this.readSearchIndexState();
      // A state row can outlive its table. A new, empty table is not ready.
      const state = this.hasTable("memories_search") ? saved : undefined;
      if (state?.version !== SEARCH_INDEX_VERSION) {
        this.sqlState.storage.sql.exec(`drop table if exists memories_search`);
      }
      this.sqlState.storage.sql.exec(`
        create virtual table if not exists memories_search using fts5(
          content,
          tags,
          title,
          content='',
          contentless_delete=1,
          tokenize='trigram'
        );
      `);
      this.searchIndexWritable = true;
      if (state?.version === SEARCH_INDEX_VERSION && state.status === "ready") {
        this.searchIndexReady = true;
        return;
      }
      if (state?.version !== SEARCH_INDEX_VERSION) {
        this.writeSearchIndexState("building", 0);
      }
      const hasMemories =
        this.sqlState.storage.sql
          .exec<{ one: number }>(`select 1 as one from memories limit 1`)
          .toArray().length > 0;
      if (!hasMemories) {
        this.writeSearchIndexState("ready", 0);
        this.searchIndexReady = true;
        return;
      }
      this.scheduleSearchBackfill();
    } catch (error) {
      // Writes skip the index from here on, so its state must not say ready.
      this.disableSearchIndex(error);
    }
  }

  private hasTable(name: string) {
    return (
      this.sqlState.storage.sql
        .exec(
          `select 1 as one from sqlite_master where type = 'table' and name = ?`,
          name,
        )
        .toArray().length > 0
    );
  }

  private readSearchIndexState() {
    return this.sqlState.storage.sql
      .exec<SearchIndexState>(
        `select version, status, last_rowid from memory_search_index_state where id = 1`,
      )
      .toArray()[0];
  }

  private writeSearchIndexState(
    status: SearchIndexState["status"],
    lastRowId: number,
  ) {
    this.sqlState.storage.sql.exec(
      `insert into memory_search_index_state (id, version, status, last_rowid)
       values (1, ?, ?, ?)
       on conflict(id) do update set version = excluded.version, status = excluded.status, last_rowid = excluded.last_rowid`,
      SEARCH_INDEX_VERSION,
      status,
      lastRowId,
    );
  }

  private scheduleSearchBackfill() {
    const storage = this.ctx.storage as {
      setAlarm?: (scheduledTime: number) => Promise<void> | void;
    };
    if (typeof storage.setAlarm === "function") {
      void storage.setAlarm(Date.now());
    }
  }

  async alarm() {
    const done = this.backfillSearchIndex(SEARCH_BACKFILL_ALARM_ROWS);
    // A failed backfill turns the index off until the next start, so another
    // alarm would only fail again, immediately and forever.
    if (!done && this.searchIndexWritable) {
      this.scheduleSearchBackfill();
    }
  }

  /**
   * Indexes up to `maxRows` memories past the saved rowid. Returns true once
   * the index is ready. Each batch first deletes its rowid range, so rows the
   * write hooks already indexed are not duplicated.
   */
  backfillSearchIndex(maxRows: number) {
    if (!this.searchIndexWritable) return false;
    if (this.searchIndexReady) return true;
    try {
      let lastRowId = this.readSearchIndexState()?.last_rowid ?? 0;
      for (let done = 0; done < maxRows; done += SEARCH_BACKFILL_BATCH) {
        const [{ upper = null } = { upper: null }] = this.sqlState.storage.sql
          .exec<{ upper: number | null }>(
            `select max(rowid) as upper from (
               select rowid from memories where rowid > ? order by rowid limit ?
             )`,
            lastRowId,
            SEARCH_BACKFILL_BATCH,
          )
          .toArray();
        if (upper === null) {
          this.writeSearchIndexState("ready", lastRowId);
          this.searchIndexReady = true;
          return true;
        }
        this.sqlState.storage.sql.exec(
          `delete from memories_search where rowid > ? and rowid <= ?`,
          lastRowId,
          upper,
        );
        this.sqlState.storage.sql.exec(
          `insert into memories_search (rowid, content, tags, title)
           select m.rowid, m.content,
             coalesce((select group_concat(value, ' ') from json_each(m.tags_json)), ''),
             coalesce(json_extract(m.metadata_json, '$.title'), '')
           from memories m
           where m.rowid > ? and m.rowid <= ? and m.status != 'forgotten'`,
          lastRowId,
          upper,
        );
        lastRowId = upper;
        this.writeSearchIndexState("building", lastRowId);
      }
      return false;
    } catch (error) {
      this.disableSearchIndex(error, "openmemory.search_backfill_error");
      return false;
    }
  }

  /** Stops using the index and forces a rebuild on the next start. */
  private disableSearchIndex(
    error: unknown,
    event = "openmemory.search_index_disabled",
  ) {
    logSearchIndexError(event, "memories_search", error);
    this.searchIndexWritable = false;
    this.searchIndexReady = false;
    try {
      this.sqlState.storage.sql.exec(
        `update memory_search_index_state set version = 0 where id = 1`,
      );
    } catch {
      // The next start rebuilds if the meta row is unreadable too.
    }
  }

  private syncSearchIndex(rowid: number, tags: string[]) {
    if (!this.searchIndexWritable) {
      return;
    }
    try {
      this.sqlState.storage.sql.exec(
        `delete from memories_search where rowid = ?`,
        rowid,
      );
      this.sqlState.storage.sql.exec(
        `insert into memories_search (rowid, content, tags, title)
         select rowid, content, ?, coalesce(json_extract(metadata_json, '$.title'), '')
         from memories where rowid = ?`,
        tags.join(" "),
        rowid,
      );
    } catch (error) {
      this.disableSearchIndex(error);
    }
  }

  private deleteSearchIndexRow(rowid: number | undefined) {
    if (rowid !== undefined) {
      this.deleteSearchIndexRows([rowid]);
    }
  }

  private deleteSearchIndexRows(rowids: number[]) {
    if (!this.searchIndexWritable || rowids.length === 0) {
      return;
    }
    try {
      this.sqlState.storage.sql.exec(
        `delete from memories_search
         where rowid in (select value from json_each(?))`,
        JSON.stringify(rowids),
      );
    } catch (error) {
      this.disableSearchIndex(error);
    }
  }

  /**
   * `memories_fts` ranks recall. While it is unavailable, writes skip it and
   * recall scans, so `memories_fts_state` holds a row that makes the next start
   * rebuild it: row counts alone cannot show an entry with old text.
   */
  private initFts5() {
    try {
      this.sqlState.storage.sql.exec(`
        create table if not exists memories_fts_state (
          id integer primary key check (id = 1),
          stale integer not null
        );
      `);
      if (this.isFts5Stale()) {
        // Dropped, not emptied: a damaged index can refuse deletes.
        this.sqlState.storage.sql.exec(`drop table if exists memories_fts`);
      }
      this.createFts5Table();
      if (this.hasFts5Drift()) {
        this.sqlState.storage.sql.exec(`drop table if exists memories_fts`);
        this.createFts5Table();
        this.fillFts5();
      }
      this.markFts5Current();
    } catch (error) {
      this.disableFts5(error);
    }
  }

  private createFts5Table() {
    this.sqlState.storage.sql.exec(`
      create virtual table if not exists memories_fts using fts5(
        memory_id unindexed,
        content,
        tags,
        tokenize='porter unicode61'
      );
    `);
  }

  private isFts5Stale() {
    return (
      this.sqlState.storage.sql
        .exec(`select 1 as one from memories_fts_state where stale = 1`)
        .toArray().length > 0
    );
  }

  /** Whether the entries are not exactly one per memory that is not forgotten. */
  private hasFts5Drift() {
    const sql = this.sqlState.storage.sql;
    const [{ count: ftsCount = 0 } = { count: 0 }] = sql
      .exec<{ count: number }>(`select count(*) as count from memories_fts`)
      .toArray();
    const [{ count: memCount = 0 } = { count: 0 }] = sql
      .exec<{ count: number }>(
        `select count(*) as count from memories where status != 'forgotten'`,
      )
      .toArray();
    if (ftsCount !== memCount) return true;
    // Equal counts can hide one memory missing and another left behind.
    return (
      sql
        .exec(
          `select 1 as one
           from memories_fts f
           left join memories m on m.rowid = f.rowid and m.status != 'forgotten'
           where m.id is null or m.id != f.memory_id
           limit 1`,
        )
        .toArray().length > 0
    );
  }

  private fillFts5() {
    const chunkSize = 500;
    let lastRowId = 0;
    while (true) {
      const rows = this.sqlState.storage.sql
        .exec<{
          rowid: number;
          id: string;
          content: string;
          tags_json: string;
        }>(
          `select rowid, id, content, tags_json
           from memories
           where status != 'forgotten' and rowid > ?
           order by rowid asc
           limit ?`,
          lastRowId,
          chunkSize,
        )
        .toArray();
      for (const row of rows) {
        const tags = parseJson<string[]>(row.tags_json, []);
        this.sqlState.storage.sql.exec(
          `insert into memories_fts (rowid, memory_id, content, tags) values (?, ?, ?, ?)`,
          row.rowid,
          row.id,
          row.content,
          tags.join(" "),
        );
        lastRowId = row.rowid;
      }
      if (rows.length < chunkSize) {
        return;
      }
    }
  }

  private markFts5Current() {
    this.sqlState.storage.sql.exec(`delete from memories_fts_state`);
    this.fts5Available = true;
  }

  /** Stops using the index and forces a rebuild on the next start. */
  private disableFts5(error: unknown) {
    logSearchIndexError(
      "openmemory.search_index_disabled",
      "memories_fts",
      error,
    );
    this.fts5Available = false;
    try {
      this.sqlState.storage.sql.exec(
        `insert or replace into memories_fts_state (id, stale) values (1, 1)`,
      );
    } catch {
      // The next start still rebuilds if the rows no longer line up.
    }
  }

  private getMemoryRowId(memoryId: string): number | undefined {
    const row = this.sqlState.storage.sql
      .exec<{ rowid: number }>(
        `select rowid from memories where id = ? limit 1`,
        memoryId,
      )
      .toArray()[0];
    return typeof row?.rowid === "number" ? row.rowid : undefined;
  }

  private syncFts5Memory(
    memoryId: string,
    content: string,
    tags: string[],
    rowid?: number,
  ) {
    if (this.searchIndexWritable) {
      const searchRowId = rowid ?? this.getMemoryRowId(memoryId);
      if (searchRowId !== undefined) {
        this.syncSearchIndex(searchRowId, tags);
      }
    }
    if (!this.fts5Available) {
      return;
    }
    try {
      const targetRowId = rowid ?? this.getMemoryRowId(memoryId);
      if (targetRowId === undefined) {
        return;
      }
      this.sqlState.storage.sql.exec(
        `delete from memories_fts where rowid = ?`,
        targetRowId,
      );
      this.sqlState.storage.sql.exec(
        `insert into memories_fts (rowid, memory_id, content, tags) values (?, ?, ?, ?)`,
        targetRowId,
        memoryId,
        content,
        tags.join(" "),
      );
    } catch (error) {
      this.disableFts5(error);
    }
  }

  private deleteFts5ByRowId(rowid: number) {
    this.deleteSearchIndexRow(rowid);
    if (!this.fts5Available) {
      return;
    }
    try {
      this.sqlState.storage.sql.exec(
        `delete from memories_fts where rowid = ?`,
        rowid,
      );
    } catch (error) {
      this.disableFts5(error);
    }
  }

  private deleteFts5ByRowIds(rowids: number[]) {
    if (rowids.length === 0) return;
    const rowidsJson = JSON.stringify(rowids);
    if (this.searchIndexWritable) {
      try {
        this.sqlState.storage.sql.exec(
          `delete from memories_search
           where rowid in (select value from json_each(?))`,
          rowidsJson,
        );
      } catch (error) {
        this.disableSearchIndex(error);
      }
    }
    if (!this.fts5Available) {
      return;
    }
    try {
      this.sqlState.storage.sql.exec(
        `delete from memories_fts
         where rowid in (select value from json_each(?))`,
        rowidsJson,
      );
    } catch (error) {
      this.disableFts5(error);
    }
  }

  private deleteFts5Memory(memoryId: string, rowid?: number) {
    if (this.searchIndexWritable) {
      this.deleteSearchIndexRow(rowid ?? this.getMemoryRowId(memoryId));
    }
    if (!this.fts5Available) {
      return;
    }
    try {
      const targetRowId = rowid ?? this.getMemoryRowId(memoryId);
      if (targetRowId === undefined) {
        return;
      }
      this.sqlState.storage.sql.exec(
        `delete from memories_fts where rowid = ?`,
        targetRowId,
      );
    } catch (error) {
      this.disableFts5(error);
    }
  }

  private clearFts5Index() {
    if (this.searchIndexWritable) {
      try {
        this.sqlState.storage.sql.exec(
          `insert into memories_search (memories_search) values ('delete-all')`,
        );
        // An empty graph has a complete index.
        this.writeSearchIndexState("ready", 0);
        this.searchIndexReady = true;
      } catch (error) {
        this.disableSearchIndex(error);
      }
    }
    // An index that was turned off still holds text. With no memories left, a
    // new one costs nothing and is complete.
    if (!this.searchIndexWritable) {
      this.dropSearchTable("memories_search");
      this.initSearchIndex();
    }
    try {
      this.sqlState.storage.sql.exec(`delete from memories_fts`);
      // Deleting rows only marks their words as deleted; this drops them.
      this.sqlState.storage.sql.exec(
        `insert into memories_fts (memories_fts) values ('rebuild')`,
      );
      // Empty matches the graph again, even if writes had skipped the index.
      this.markFts5Current();
    } catch (error) {
      this.disableFts5(error);
      this.dropSearchTable("memories_fts");
    }
  }

  private dropSearchTable(table: "memories_search" | "memories_fts") {
    try {
      this.sqlState.storage.sql.exec(`drop table if exists ${table}`);
    } catch {
      // Without FTS5 there is no such table to erase.
    }
  }

  /** Copies a memory to the append-only revision log before a rewrite. */
  private archiveMemory(id: string, cause: GraphRevisionCause, refId?: string) {
    const record = this.readMemoryRecord(id);
    if (!record) return;
    this.sqlState.storage.sql.exec(
      `insert into graph_revisions (kind, memory_id, cause, ref_id, record_json, created_at)
       values ('memory', ?, ?, ?, ?, ?)`,
      id,
      cause,
      refId ?? null,
      JSON.stringify(record),
      new Date().toISOString(),
    );
  }

  /** Copies an edge to the revision log before it is replaced or unlinked. */
  private archiveEdge(row: EdgeRow, cause: GraphRevisionCause, refId?: string) {
    this.sqlState.storage.sql.exec(
      `insert into graph_revisions (kind, memory_id, target_id, relationship, cause, ref_id, record_json, created_at)
       values ('edge', ?, ?, ?, ?, ?, ?, ?)`,
      row.source_id,
      row.target_id,
      row.relationship,
      cause,
      refId ?? null,
      JSON.stringify(rowToEdge(row)),
      new Date().toISOString(),
    );
  }

  /**
   * The current row of a memory, the record as it was first stored, and the
   * archived states in between, oldest first. The current row is the view that
   * recall reads; `raw` never changes once written.
   */
  async getMemoryHistory(
    id: string,
    limit = MEMORY_HISTORY_DEFAULT_LIMIT,
  ): Promise<MemoryHistory | undefined> {
    const current = this.readMemoryRecord(id);
    if (!current) return undefined;
    const safeLimit = clampPagination(
      limit,
      MEMORY_HISTORY_DEFAULT_LIMIT,
      1,
      MEMORY_HISTORY_MAX_LIMIT,
    );
    const first = this.sqlState.storage.sql
      .exec<GraphRevisionRow>(
        `select * from graph_revisions
         where memory_id = ? and kind = 'memory' order by id asc limit 1`,
        id,
      )
      .toArray()[0];
    // Newest are kept when there are more than fit.
    const rows = this.sqlState.storage.sql
      .exec<GraphRevisionRow>(
        `select * from (
           select * from graph_revisions where memory_id = ?
           union
           select * from graph_revisions where target_id = ?
         ) order by id desc limit ?`,
        id,
        id,
        safeLimit + 1,
      )
      .toArray();
    return {
      current,
      raw: withoutExtractedSignals(
        first ? parseJson<MemoryRecord>(first.record_json, current) : current,
      ),
      revisions: rows.slice(0, safeLimit).reverse().map(rowToGraphRevision),
      truncated: rows.length > safeLimit,
    };
  }

  private insertMemory(memory: MemoryRecord) {
    this.writeMemory("insert", memory);
  }

  private upsertMemory(memory: MemoryRecord) {
    this.writeMemory("insert or replace", memory);
  }

  private writeMemory(
    statement: "insert" | "insert or replace",
    memory: MemoryRecord,
  ) {
    let previousRowId: number | undefined;
    if (statement === "insert or replace") {
      previousRowId = this.getMemoryRowId(memory.id);
      this.invalidateMemoryShares(memory.id);
    }
    const normalizedValidFrom =
      normalizeIsoTimestamp(memory.validFrom) ?? memory.validFrom ?? null;
    const normalizedValidUntil =
      normalizeIsoTimestamp(memory.validUntil) ?? memory.validUntil ?? null;
    const normalizedSupersededAt =
      normalizeIsoTimestamp(memory.supersededAt) ?? memory.supersededAt ?? null;
    const normalizedLastAccessedAt =
      normalizeIsoTimestamp(memory.lastAccessedAt) ??
      memory.lastAccessedAt ??
      null;
    const normalizedForgottenAt =
      normalizeIsoTimestamp(memory.forgottenAt) ?? memory.forgottenAt ?? null;
    const normalizedCreatedAt =
      normalizeIsoTimestamp(memory.createdAt) ?? memory.createdAt;
    const normalizedUpdatedAt =
      normalizeIsoTimestamp(memory.updatedAt) ?? memory.updatedAt;
    this.sqlState.storage.sql.exec(
      `${statement} into memories (
        id, content, source, conversation_id, tags_json, metadata_json, type, status,
        is_latest, confidence, importance, valid_from, valid_until, superseded_at, supersedes_id,
        access_count, last_accessed_at, utility_q,
        entity_ids_json, forgotten_at, forget_reason, created_at, updated_at
      ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      memory.id,
      memory.content,
      memory.source,
      memory.conversationId ?? null,
      JSON.stringify(memory.tags),
      JSON.stringify(memory.metadata),
      memory.type,
      memory.status,
      memory.isLatest ? 1 : 0,
      memory.confidence,
      memory.importance,
      normalizedValidFrom,
      normalizedValidUntil,
      normalizedSupersededAt,
      memory.supersedesId ?? null,
      memory.accessCount ?? 0,
      normalizedLastAccessedAt,
      memory.utilityQ ?? memory.importance ?? 0.5,
      JSON.stringify(memory.entityIds),
      normalizedForgottenAt,
      memory.forgetReason ?? null,
      normalizedCreatedAt,
      normalizedUpdatedAt,
    );
    if (previousRowId !== undefined) {
      this.deleteFts5ByRowId(previousRowId);
    }
    if (memory.status === "forgotten") {
      if (previousRowId === undefined) {
        this.deleteFts5Memory(memory.id);
      }
    } else {
      this.syncFts5Memory(memory.id, memory.content, memory.tags);
    }
  }

  private insertEdge(edge: GraphExportPayload["edges"][number]) {
    this.sqlState.storage.sql.exec(
      `insert or replace into edges
       (source_id, target_id, relationship, weight, metadata_json, valid_from, valid_until, created_at, updated_at)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      edge.sourceId,
      edge.targetId,
      edge.relationship,
      edge.weight,
      JSON.stringify(edge.metadata),
      normalizeIsoTimestamp(edge.validFrom) ?? edge.validFrom ?? null,
      normalizeIsoTimestamp(edge.validUntil) ?? edge.validUntil ?? null,
      normalizeIsoTimestamp(edge.createdAt) ?? edge.createdAt,
      normalizeIsoTimestamp(edge.updatedAt) ?? edge.updatedAt,
    );
  }

  private upsertTags(memoryId: string, tags: string[]) {
    this.sqlState.storage.sql.exec(
      `delete from memory_tags where memory_id = ?`,
      memoryId,
    );
    if (tags.length === 0) return;
    this.sqlState.storage.sql.exec(
      `insert or ignore into memory_tags (memory_id, tag)
       select ?, value from json_each(?)`,
      memoryId,
      JSON.stringify(tags),
    );
  }

  private upsertEntities(memoryId: string, entityIds: string[]) {
    this.sqlState.storage.sql.exec(
      `delete from memory_entities where memory_id = ?`,
      memoryId,
    );
    if (entityIds.length === 0) return;
    this.sqlState.storage.sql.exec(
      `insert or ignore into memory_entities (memory_id, entity_id)
       select ?, value from json_each(?)`,
      memoryId,
      JSON.stringify(entityIds),
    );
  }

  private readMemoryRecord(id: string): MemoryRecord | undefined {
    const row = this.sqlState.storage.sql
      .exec<MemoryRow>(`select * from memories where id = ? limit 1`, id)
      .toArray()[0];
    return row ? rowToMemory(row) : undefined;
  }

  /**
   * Which of `ids` are stored, forgotten ones included, without reading the
   * memories themselves.
   */
  private readStoredMemoryIds(ids: Iterable<string>): Set<string> {
    const wanted = [...new Set(ids)];
    const found = new Set<string>();
    // Batched so the bound list stays far below the 2 MB value limit.
    const batchSize = 1_000;
    for (let index = 0; index < wanted.length; index += batchSize) {
      const rows = this.sqlState.storage.sql
        .exec<{ id: string }>(
          `select id from memories
           where id in (select value from json_each(?))`,
          JSON.stringify(wanted.slice(index, index + batchSize)),
        )
        .toArray();
      for (const row of rows) found.add(row.id);
    }
    return found;
  }

  /**
   * Every id an edge of a merge may name: the incoming memories, and those
   * already stored. Only endpoints the file does not bring itself are looked up.
   */
  private readMergeEndpointIds(graphExport: GraphExportPayload): Set<string> {
    const allowed = new Set(graphExport.memories.map((memory) => memory.id));
    const outside = graphExport.edges
      .flatMap((edge) => [edge.sourceId, edge.targetId])
      .filter((id) => !allowed.has(id));
    for (const id of this.readStoredMemoryIds(outside)) {
      allowed.add(id);
    }
    return allowed;
  }

  private readMemoryRecordsBatch(
    ids: readonly string[],
    memoryById: Map<string, MemoryRecord>,
  ): void {
    const missing: string[] = [];
    const seen = new Set<string>();
    for (const id of ids) {
      if (!memoryById.has(id) && !seen.has(id)) {
        seen.add(id);
        missing.push(id);
      }
    }
    const BATCH_SIZE = 90;
    for (let i = 0; i < missing.length; i += BATCH_SIZE) {
      const chunk = missing.slice(i, i + BATCH_SIZE);
      const placeholders = chunk.map(() => "?").join(",");
      const rows = this.sqlState.storage.sql
        .exec<MemoryRow>(
          `select * from memories where id in (${placeholders})`,
          ...chunk,
        )
        .toArray();
      for (const row of rows) {
        const record = rowToMemory(row);
        memoryById.set(record.id, record);
      }
    }
  }

  private getMemoryById(id: string, score = 1): SearchResult | undefined {
    const memory = this.readMemoryRecord(id);
    if (!memory) {
      return undefined;
    }
    return { ...memory, score, reason: "semantic" };
  }

  async listLenses(): Promise<Lens[]> {
    return this.sqlState.storage.sql
      .exec<LensRow>(`select * from memory_lenses order by id asc`)
      .toArray()
      .map(rowToLens);
  }

  async getLens(id: string): Promise<Lens | undefined> {
    return this.readLens(id);
  }

  private readLens(id: string): Lens | undefined {
    const row = this.sqlState.storage.sql
      .exec<LensRow>(`select * from memory_lenses where id = ?`, id)
      .toArray()[0];
    return row ? rowToLens(row) : undefined;
  }

  /** Creates or replaces a lens. Returns undefined at the lens limit. */
  async saveLens(id: string, input: unknown): Promise<Lens | undefined> {
    this.assertTenantActive();
    const lensId = LensIdSchema.parse(id);
    const rules = LensInputSchema.parse(input);
    const existing = this.readLens(lensId);
    if (!existing && (await this.listLenses()).length >= MAX_LENSES) {
      return undefined;
    }
    const now = new Date().toISOString();
    const createdAt = existing?.createdAt ?? now;
    const lens = { ...rules, id: lensId, createdAt, updatedAt: now };
    this.runTransactionSync(() => {
      this.sqlState.storage.sql.exec(
        `insert or replace into memory_lenses (id, rules_json, created_at, updated_at)
         values (?, ?, ?, ?)`,
        lensId,
        JSON.stringify(rules),
        createdAt,
        now,
      );
      this.assignDistilledProcedures(lens, now);
    });
    return lens;
  }

  /** Removes the view and its assignments. No memory changes. */
  async deleteLens(id: string): Promise<boolean> {
    if (!this.readLens(id)) return false;
    this.runTransactionSync(() => {
      this.sqlState.storage.sql.exec(
        `delete from lens_assignments where lens_id = ?`,
        id,
      );
      this.sqlState.storage.sql.exec(
        `delete from memory_lenses where id = ?`,
        id,
      );
    });
    return true;
  }

  /** Puts memories in or out of a lens by hand, overriding its rules. */
  async assignLens(id: string, input: unknown) {
    this.assertTenantActive();
    const data = LensAssignmentSchema.parse(input);
    const lens = this.readLens(id);
    if (!lens) return undefined;
    const now = new Date().toISOString();
    const notFound: string[] = [];
    this.runTransactionSync(() => {
      const requested = [...new Set([...data.include, ...data.exclude])];
      const existing = new Set<string>();
      if (requested.length > 0) {
        const rows = this.sqlState.storage.sql
          .exec<{ id: string }>(
            `select id from memories
             where id in (select value from json_each(?))`,
            JSON.stringify(requested),
          )
          .toArray();
        for (const row of rows) existing.add(row.id);
      }
      for (const [ids, included] of [
        [data.include, 1],
        [data.exclude, 0],
      ] as const) {
        const found: string[] = [];
        const seen = new Set<string>();
        for (const memoryId of ids) {
          if (existing.has(memoryId)) {
            if (!seen.has(memoryId)) {
              seen.add(memoryId);
              found.push(memoryId);
            }
          } else {
            notFound.push(memoryId);
          }
        }
        if (found.length > 0) {
          this.writeLensAssignments(id, found, included, now);
        }
      }
      if (data.clear.length > 0) {
        this.sqlState.storage.sql.exec(
          `delete from lens_assignments
           where lens_id = ?
             and memory_id in (select value from json_each(?))`,
          id,
          JSON.stringify(data.clear),
        );
      }
      this.assignDistilledProcedures(lens, now);
    });
    return { lensId: id, notFound };
  }

  private writeLensAssignments(
    lensId: string,
    memoryIds: string[],
    included: 0 | 1,
    now: string,
  ) {
    this.sqlState.storage.sql.exec(
      `insert or replace into lens_assignments
         (lens_id, memory_id, included, derived, created_at)
       select ?, value, ?, 0, ? from json_each(?)`,
      lensId,
      included,
      now,
      JSON.stringify(memoryIds),
    );
  }

  private writeLensAssignment(
    lensId: string,
    memoryId: string,
    included: 0 | 1,
    now: string,
    derived: 0 | 1 = 0,
  ) {
    this.sqlState.storage.sql.exec(
      `insert or replace into lens_assignments (lens_id, memory_id, included, derived, created_at)
       values (?, ?, ?, ?, ?)`,
      lensId,
      memoryId,
      included,
      derived,
      now,
    );
  }

  /** Lenses and assignments, for snapshots and for seeding a sandbox fork. */
  async exportLenses() {
    return {
      lenses: this.sqlState.storage.sql
        .exec<LensRow>(`select * from memory_lenses`)
        .toArray(),
      assignments: this.sqlState.storage.sql
        .exec<LensAssignmentRow>(`select * from lens_assignments`)
        .toArray(),
    };
  }

  async importLenses(data: Awaited<ReturnType<MemoryGraph["exportLenses"]>>) {
    this.assertTenantActive();
    this.runTransactionSync(() => {
      for (const row of data.lenses) {
        this.sqlState.storage.sql.exec(
          `insert or replace into memory_lenses (id, rules_json, created_at, updated_at)
           values (?, ?, ?, ?)`,
          row.id,
          row.rules_json,
          row.created_at,
          row.updated_at,
        );
      }
      for (const row of data.assignments) {
        this.writeLensAssignment(
          row.lens_id,
          row.memory_id,
          row.included ? 1 : 0,
          row.created_at,
          row.derived ? 1 : 0,
        );
      }
    });
  }

  /**
   * Adds back the lenses of a snapshot that no longer exist, with their
   * assignments. One that still exists stays as it is.
   */
  async restoreLenses(
    data: Awaited<ReturnType<MemoryGraph["exportLenses"]>>,
    options: { dryRun?: boolean } = {},
  ) {
    const current = new Set((await this.listLenses()).map((lens) => lens.id));
    const missing = data.lenses.filter((row) => !current.has(row.id));
    const room = Math.max(0, MAX_LENSES - current.size);
    const added = missing.slice(0, room);
    if (!options.dryRun && added.length > 0) {
      const addedIds = new Set(added.map((row) => row.id));
      await this.importLenses({
        lenses: added,
        assignments: data.assignments.filter((row) =>
          addedIds.has(row.lens_id),
        ),
      });
    }
    const describe = (row: LensRow) => ({
      id: row.id,
      name: rowToLens(row).name ?? row.id,
    });
    return {
      lensesRestored: added.map(describe),
      lensesNotRestored: missing.slice(room).map(describe),
    };
  }

  /** Whether a memory can be read through a lens. */
  async isMemoryInLens(memoryId: string, lens: string) {
    return this.openLensView(lens, true).has(memoryId);
  }

  /** The active memories a lens shows and the edges between them. */
  async getLensGraph(id: string, limit = 200) {
    const lens = this.readLens(id);
    if (!lens) return undefined;
    const safeLimit = clampPagination(limit, 200, 1, 500);
    const memories = await this.listMemories(safeLimit + 1, false, 0, id);
    const shown = memories.slice(0, safeLimit);
    const ids = JSON.stringify(shown.map((memory) => memory.id));
    const edges = this.sqlState.storage.sql
      .exec<EdgeRow>(
        `select * from edges e
         where source_id in (select value from json_each(?))
           and target_id in (select value from json_each(?))
           ${LENS_EDGE_SQL}
         order by weight desc, source_id asc, relationship asc, target_id asc
         limit ?`,
        ids,
        ids,
        id,
        LENS_GRAPH_EDGE_LIMIT + 1,
      )
      .toArray()
      .map(rowToEdge);
    return {
      lens,
      memories: shown,
      edges: edges.slice(0, LENS_GRAPH_EDGE_LIMIT),
      truncated:
        memories.length > safeLimit || edges.length > LENS_GRAPH_EDGE_LIMIT,
    };
  }

  /**
   * What a lens with these rules would show, without saving it. `id` names the
   * saved lens being edited, so that its assignments count.
   */
  async previewLens(input: unknown) {
    const { id = "", ...rules } = LensPreviewSchema.parse(input);
    const lens = { ...rules, id };
    const view = this.withoutRedundant(
      lens,
      this.lensScopeView(lens, this.judgeDistilledProcedures(lens)),
    );
    const where = `${memoryVisibilityWhere(false)} ${view.sql}`;
    const [{ total = 0 } = { total: 0 }] = this.sqlState.storage.sql
      .exec<{ total: number }>(
        `select count(*) as total from memories where ${where}`,
        ...view.bindings,
      )
      .toArray();
    const sample = this.sqlState.storage.sql
      .exec<MemoryRow>(
        `select * from memories where ${where}
         order by updated_at desc, id desc limit ?`,
        ...view.bindings,
        LENS_PREVIEW_SAMPLE,
      )
      .toArray()
      .map(rowToMemory);
    return { total, sample };
  }

  /** The active memories a consolidated lens leaves out, and why. */
  async getLensHidden(id: string) {
    const lens = this.readLens(id);
    if (!lens) return undefined;
    if (!lens.consolidated) return { items: [], truncated: false };
    const scope = this.lensScopeView(lens);
    const hidden = this.findRedundantMemories(lens.id, scope);
    const rows = this.sqlState.storage.sql
      .exec<MemoryRow>(
        `select * from memories
         where ${memoryVisibilityWhere(false)} ${scope.sql}
           and id in (select value from json_each(?))
         order by updated_at desc, id desc limit ?`,
        ...scope.bindings,
        JSON.stringify([...hidden.keys()]),
        LENS_HIDDEN_LIMIT + 1,
      )
      .toArray();
    const items = rows.slice(0, LENS_HIDDEN_LIMIT).flatMap((row) => {
      const why = hidden.get(row.id);
      if (!why) return [];
      // What stands in may be hidden itself; name the one the lens shows.
      let { standInId } = why;
      for (
        let next = hidden.get(standInId);
        next;
        next = hidden.get(standInId)
      ) {
        standInId = next.standInId;
      }
      return [{ row, standInId, reason: why.reason }];
    });
    const standIns = new Map(
      this.sqlState.storage.sql
        .exec<MemoryRow>(
          `select * from memories where id in (select value from json_each(?))`,
          JSON.stringify([...new Set(items.map((item) => item.standInId))]),
        )
        .toArray()
        .map((row) => [row.id, rowToMemory(row)]),
    );
    return {
      items: items.flatMap(({ row, standInId, reason }) => {
        const standIn = standIns.get(standInId);
        return standIn ? [{ memory: rowToMemory(row), standIn, reason }] : [];
      }),
      truncated: rows.length > LENS_HIDDEN_LIMIT,
    };
  }

  /**
   * Opens a lens for one read. An unknown lens throws: reading everything
   * instead would leak what the lens was meant to keep out. `wholeHistory`
   * reads ask for old versions, so consolidation does not apply to them.
   */
  private openLensView(id: string | undefined, wholeHistory = false): LensView {
    if (id === undefined) return NO_LENS;
    const lens = this.readLens(id);
    if (!lens) throw new Error("lens_not_found");
    const scope = this.lensScopeView(lens);
    return wholeHistory ? scope : this.withoutRedundant(lens, scope);
  }

  /** `scope` without what consolidation hides, if the lens asks for that. */
  private withoutRedundant(lens: LensRules, scope: LensView): LensView {
    if (!lens.consolidated) return scope;
    const hidden = this.findRedundantMemories(lens.id, scope);
    if (hidden.size === 0) return scope;
    const sqlFor = (alias: string) =>
      `${scope.sqlFor(alias)} and ${alias}.id not in (select value from json_each(?))`;
    return {
      lensId: lens.id,
      sql: sqlFor("memories"),
      sqlFor,
      bindings: [...scope.bindings, JSON.stringify([...hidden.keys()])],
      has: (memoryId) => !hidden.has(memoryId) && scope.has(memoryId),
      markIncluded: (memoryId) => {
        if (!hidden.has(memoryId)) {
          scope.markIncluded(memoryId);
        }
      },
      preload: (ids) => {
        const unhidden = ids.filter((id) => !hidden.has(id));
        if (unhidden.length > 0) {
          scope.preload(unhidden);
        }
      },
    };
  }

  /** `unsavedVerdicts` on distilled procedures replace the saved ones. */
  private lensScopeView(
    lens: LensRules,
    unsavedVerdicts?: { included: string[]; excluded: string[] },
  ): LensView {
    // SQLite's lower() only changes ASCII letters, so for other tags the
    // spellings in use are listed as well: "École" is stored as it was typed.
    const lower = (tags: string[]) => {
      const wanted = new Set(tags.map((tag) => tag.toLowerCase()));
      if ([...wanted].some((tag) => /[^ -~]/.test(tag))) {
        const used = this.sqlState.storage.sql
          .exec<{ tag: string }>(
            `select distinct lower(tag) as tag from memory_tags`,
          )
          .toArray();
        for (const { tag } of used) {
          if (wanted.has(tag.toLowerCase())) wanted.add(tag);
        }
      }
      return JSON.stringify([...wanted]);
    };
    const bindings = unsavedVerdicts
      ? [
          JSON.stringify(unsavedVerdicts.included),
          JSON.stringify(unsavedVerdicts.excluded),
          lens.id,
        ]
      : [lens.id];
    const rules: string[] = [];
    const tagMatch = (alias: string) =>
      `exists (select 1 from memory_tags lt where lt.memory_id = ${alias}.id
         and lower(lt.tag) in (select value from json_each(?)))`;
    if (lens.match === "any") {
      if (lens.includeTags.length > 0) {
        rules.push("include");
        bindings.push(lower(lens.includeTags));
      }
      if (lens.excludeTags.length > 0) {
        rules.push("exclude");
        bindings.push(lower(lens.excludeTags));
      }
      if (lens.types.length > 0) {
        rules.push("types");
        bindings.push(JSON.stringify(lens.types));
      }
    }
    const sqlFor = (alias: string) => {
      const matches =
        lens.match === "assigned"
          ? "0"
          : `(${[
              "1",
              ...rules.map((rule) =>
                rule === "types"
                  ? `${alias}.type in (select value from json_each(?))`
                  : `${rule === "exclude" ? "not " : ""}${tagMatch(alias)}`,
              ),
            ].join(" and ")})`;
      const verdict = unsavedVerdicts
        ? `case when ${alias}.id in (select value from json_each(?)) then 1
             when ${alias}.id in (select value from json_each(?)) then 0 end,`
        : "";
      return `and coalesce(
        ${verdict}
        (select la.included from lens_assignments la
         where la.lens_id = ? and la.memory_id = ${alias}.id),
        ${matches}
      ) = 1`;
    };
    const known = new Map<string, boolean>();
    return {
      lensId: lens.id,
      sql: sqlFor("memories"),
      sqlFor,
      bindings,
      has: (memoryId) => {
        let inside = known.get(memoryId);
        if (inside === undefined) {
          inside =
            this.sqlState.storage.sql
              .exec<{ id: string }>(
                `select id from memories where id = ? ${sqlFor("memories")}`,
                memoryId,
                ...bindings,
              )
              .toArray().length > 0;
          known.set(memoryId, inside);
        }
        return inside;
      },
      markIncluded: (memoryId) => {
        known.set(memoryId, true);
      },
      preload: (ids) => {
        const unchecked: string[] = [];
        for (const id of ids) {
          if (!known.has(id)) {
            known.set(id, false);
            unchecked.push(id);
          }
        }
        if (unchecked.length === 0) {
          return;
        }
        const rows = this.sqlState.storage.sql
          .exec<{ id: string }>(
            `select id from memories where id in (select value from json_each(?)) ${sqlFor("memories")}`,
            JSON.stringify(unchecked),
            ...bindings,
          )
          .toArray();
        for (const row of rows) {
          known.set(row.id, true);
        }
      },
    };
  }

  /**
   * Memories a consolidated lens leaves out: duplicates and outdated facts
   * from the newest dream run that is still open, those an applied
   * non-destructive run marked, and episodes an active procedure was distilled
   * from. Runs of another lens do not count. Nothing is written. A memory is
   * hidden only while the one that stands in for it is current and shown by the
   * same lens. Reads and their explanation both use this.
   */
  private findRedundantMemories(lensId: string, scope: LensView) {
    const pairs = this.readMarkedPairs(lensId);
    const proposals = this.sqlState.storage.sql
      .exec<DreamProposalRow>(
        `select p.* from dream_proposals p
         where p.status = 'pending'
           and p.kind in ('merge_duplicate', 'supersede_outdated')
           and p.run_id = (
             select id from dream_runs
             where lens_id is null or lens_id = ?
             order by created_at desc, id desc limit 1
           )
         order by p.rowid asc`,
        lensId,
      )
      .toArray()
      .map(rowToDreamProposal);
    pairs.push(...proposals.flatMap(redundantPair));
    // `cross join` keeps this order. Left to choose, SQLite pairs every episode
    // with every active memory before it looks at an edge.
    const distilled = this.sqlState.storage.sql
      .exec<{ id: string; procedure_id: string }>(
        `select e.target_id as id, e.source_id as procedure_id
         from memories p
         cross join edges e on e.source_id = p.id
         cross join memories m on m.id = e.target_id
         where p.type = 'procedure' and e.relationship = 'derived_from'
           and json_extract(e.metadata_json, '$.origin') = 'dream_distill'
           and p.status = 'active' and p.is_latest = 1
           and m.type = 'episode' and m.status = 'active' and m.is_latest = 1`,
      )
      .toArray();
    for (const row of distilled) {
      pairs.push([row.id, row.procedure_id, "distilled"]);
    }
    return this.hideBehindStandIns(pairs, scope);
  }

  /**
   * Pairs that applied non-destructive runs marked redundant, for a lens or,
   * without one, for the whole graph. Marks of a lens stay in that lens.
   */
  private readMarkedPairs(lensId?: string) {
    return this.sqlState.storage.sql
      .exec<DreamProposalRow>(
        `select p.* from dream_runs r
         join dream_proposals p on p.run_id = r.id
         where r.non_destructive = 1
           and (r.lens_id is null or r.lens_id = ?)
           and p.status = 'applied'
           and p.kind in ('merge_duplicate', 'supersede_outdated')
         order by p.rowid asc`,
        lensId ?? null,
      )
      .toArray()
      .map(rowToDreamProposal)
      .flatMap(redundantPair);
  }

  /**
   * The redundant half of each pair whose other half is current in `scope`, with
   * that other half. Following the stand-ins always ends at a visible memory.
   */
  private hideBehindStandIns(pairs: RedundantPair[], scope: LensView) {
    const hidden = new Map<
      string,
      { standInId: string; reason: LensHiddenReason }
    >();
    if (pairs.length === 0) return hidden;
    // Recall leaves out a memory outside its validity window, so one of those
    // cannot stand in for another. One query, however many pairs there are.
    const now = new Date().toISOString();
    const standIns = new Set(
      this.sqlState.storage.sql
        .exec<{ id: string }>(
          `select id from memories
           where id in (select value from json_each(?))
             and status = 'active' and is_latest = 1
             and (valid_from is null or valid_from <= ?)
             and (valid_until is null or valid_until > ?)
             ${scope.sql}`,
          JSON.stringify([...new Set(pairs.map(([, standInId]) => standInId))]),
          now,
          now,
          ...scope.bindings,
        )
        .toArray()
        .map((row) => row.id),
    );
    for (const [id, standInId, reason] of pairs) {
      if (
        id !== standInId &&
        !hidden.has(id) &&
        !hidden.has(standInId) &&
        standIns.has(standInId)
      ) {
        hidden.set(id, { standInId, reason });
      }
    }
    return hidden;
  }

  /**
   * What one dream run may read: the newest memories valid now, in the lens if
   * one is named, and the edges between them. It ignores `consolidated`, or a run
   * would lose sight of what the one before it found. An unknown lens throws.
   */
  async readDreamScope(limit: number, lensId?: string) {
    const lens = lensId === undefined ? undefined : this.readLens(lensId);
    if (lensId !== undefined && !lens) throw new Error("lens_not_found");
    const scope = lens ? this.lensScopeView(lens) : NO_LENS;
    const valid = temporalVisibilitySql("memories", {
      includeHistorical: false,
      now: new Date().toISOString(),
    });
    const memories = this.sqlState.storage.sql
      .exec<MemoryRow>(
        `select * from memories
         where ${memoryVisibilityWhere(false)} ${valid.sql} ${scope.sql}
         order by created_at desc, id desc limit ?`,
        ...valid.bindings,
        ...scope.bindings,
        clampPagination(limit, 100, 1, 200),
      )
      .toArray()
      .map(rowToMemory);
    const ids = JSON.stringify(memories.map((memory) => memory.id));
    // Includes edges another lens derived: only one edge can hold a key, so
    // proposing it again could not succeed.
    const edges = this.sqlState.storage.sql
      .exec<EdgeRow>(
        `select * from edges
         where source_id in (select value from json_each(?))
           and target_id in (select value from json_each(?))
         order by weight desc, source_id asc, relationship asc, target_id asc
         limit ?`,
        ids,
        ids,
        LENS_GRAPH_EDGE_LIMIT,
      )
      .toArray()
      .map(rowToEdge);
    return {
      memories,
      edges,
      redundantIds: [
        ...this.hideBehindStandIns(this.readMarkedPairs(lensId), scope).keys(),
      ],
    };
  }

  private readLensScopes() {
    return this.sqlState.storage.sql
      .exec<LensRow>(`select * from memory_lenses`)
      .toArray()
      .map(rowToLens)
      .map((lens) => ({ lens, scope: this.lensScopeView(lens) }));
  }

  /**
   * Applies the rule of `inheritLensScope` to the procedures that exist when a
   * lens is made or changed. Choices made by hand stay. The sources are read
   * from the metadata, which a new version of a procedure keeps, unlike its
   * `derived_from` edges. One distilled inside a lens stays in that lens.
   */
  private assignDistilledProcedures(lens: LensRules, now: string) {
    const judged = this.distilledProcedureVerdicts(lens);
    this.sqlState.storage.sql.exec(
      `insert into lens_assignments (lens_id, memory_id, included, derived, created_at)
       select ?, v.id, v.included, 1, ? from (${judged.sql}) v where true
       on conflict (lens_id, memory_id) do update set included = excluded.included
       where lens_assignments.derived = 1`,
      lens.id,
      now,
      ...judged.bindings,
    );
  }

  /**
   * After an import. The lenses did not see the procedures it brought in, and
   * one distilled from memories outside a lens must not show their text there.
   */
  private assignProceduresToLenses() {
    const now = new Date().toISOString();
    for (const { lens } of this.readLensScopes()) {
      this.assignDistilledProcedures(lens, now);
    }
  }

  /** What `assignDistilledProcedures` would save, read only. */
  private judgeDistilledProcedures(lens: LensRules) {
    const judged = this.distilledProcedureVerdicts(lens);
    const rows = this.sqlState.storage.sql
      .exec<{ id: string; included: number }>(
        `select v.id, v.included from (${judged.sql}) v
         where not exists (
           select 1 from lens_assignments la
           where la.lens_id = ? and la.memory_id = v.id and la.derived = 0
         )`,
        ...judged.bindings,
        lens.id,
      )
      .toArray();
    const idsWith = (included: number) =>
      rows.filter((row) => row.included === included).map((row) => row.id);
    return { included: idsWith(1), excluded: idsWith(0) };
  }

  private distilledProcedureVerdicts(lens: LensRules) {
    const scope = this.lensScopeView(lens);
    return {
      sql: `select p.id as id, min(case when
           coalesce(json_extract(p.metadata_json, '$.dreamLens'), ?) = ?
           ${scope.sqlFor("s")} then 1 else 0 end) as included
         from memories p
         join json_each(p.metadata_json, '$.sourceIds') source
         join memories s on s.id = source.value
         where p.type = 'procedure'
           and json_extract(p.metadata_json, '$.origin') = 'dream_distill'
         group by p.id`,
      bindings: [lens.id, lens.id, ...scope.bindings],
    };
  }

  /**
   * Text distilled from several memories belongs only where all of them do, so
   * a lens that leaves out any source leaves out the result. A run inside a
   * lens may have used any memory of it, so its result stays in that lens.
   */
  private inheritLensScope(
    id: string,
    sourceIds: string[],
    now: string,
    dreamLens?: string,
  ) {
    for (const { lens, scope } of this.readLensScopes()) {
      const inside =
        (dreamLens === undefined || dreamLens === lens.id) &&
        sourceIds.every((sourceId) => scope.has(sourceId));
      this.writeLensAssignment(lens.id, id, inside ? 1 : 0, now, 1);
    }
  }

  private collectLexicalCandidates(options: {
    query: string;
    queryTerms: string[];
    includeForgotten: boolean;
    liveOnly: boolean;
    now: string;
    asOf?: string;
    tags: string[];
    view: LensView;
    memoryById: Map<string, MemoryRecord>;
    bm25Scores: Map<string, number>;
    coverageById: Map<string, number>;
  }) {
    if (options.queryTerms.length === 0) {
      return;
    }

    // Filter before the cutoff, or superseded versions, memories outside their
    // validity window and untagged matches can use up every row and hide the
    // ones asked for.
    const visible = temporalVisibilitySql("m", {
      includeHistorical: !options.liveOnly,
      now: options.now,
      asOf: options.asOf,
    });
    const visibleSql = `${visible.sql} ${options.view.sqlFor("m")}`;
    const visibleBindings = [...visible.bindings, ...options.view.bindings];
    // Untagged matches stay in: they can seed graph hops to tagged ones.
    const readWithTagged = <T>(
      limit: number,
      read: (filterSql: string, bindings: string[]) => T[],
    ) => {
      const rows = read("", []);
      if (options.tags.length > 0 && rows.length === limit) {
        rows.push(
          ...read(
            `and exists (
               select 1 from memory_tags t
               where t.memory_id = m.id
                 and t.tag in (${options.tags.map(() => "?").join(",")})
             )`,
            options.tags,
          ),
        );
      }
      return rows;
    };

    let usedFts5 = false;
    if (this.fts5Available) {
      const ftsQuery = buildFts5MatchQuery(options.query, options.queryTerms);
      if (ftsQuery) {
        try {
          const rows = readWithTagged(120, (filterSql, bindings) =>
            this.sqlState.storage.sql
              .exec<MemoryRow & { bm25_score: number }>(
                // `rank` is bm25() that FTS5 can return in order, so only the
                // rows kept are joined. Ordering by bm25() itself makes SQLite
                // join and sort every match.
                `select m.*, memories_fts.rank as bm25_score
                 from memories_fts
                 join memories m on m.rowid = memories_fts.rowid and m.id = memories_fts.memory_id
                 where memories_fts match ? ${visibleSql} ${filterSql}
                 order by memories_fts.rank
                 limit 120`,
                ftsQuery,
                ...visibleBindings,
                ...bindings,
              )
              .toArray(),
          );
          for (const row of rows) {
            if (options.bm25Scores.has(row.id)) {
              continue;
            }
            const memory = rowToMemory(row);
            const coverage = computeTermCoverage(
              options.queryTerms,
              memory.content,
              memory.tags,
            );
            const score = normalizeFts5Bm25(
              row.bm25_score,
              coverage,
              options.queryTerms.length,
            );
            options.memoryById.set(memory.id, memory);
            options.bm25Scores.set(memory.id, score);
            options.coverageById.set(memory.id, coverage);
            options.view.markIncluded(memory.id);
          }
          usedFts5 = true;
        } catch {
          usedFts5 = false;
        }
      }
    }

    const scoreByCoverage = (rows: MemoryRow[]) => {
      const seen = new Set<string>();
      for (const row of rows) {
        if (seen.has(row.id)) {
          continue;
        }
        seen.add(row.id);
        const memory = rowToMemory(row);
        const coverage = computeTermCoverage(
          options.queryTerms,
          memory.content,
          memory.tags,
        );
        if (coverage > 0) {
          options.memoryById.set(memory.id, memory);
          options.bm25Scores.set(memory.id, coverage);
          options.coverageById.set(memory.id, coverage);
          options.view.markIncluded(memory.id);
        }
      }
    };

    if (!usedFts5) {
      scoreByCoverage(
        readWithTagged(LEXICAL_SCAN_ROWS, (filterSql, bindings) =>
          this.sqlState.storage.sql
            .exec<MemoryRow>(
              `select m.* from memories m
               where m.status != 'forgotten' ${visibleSql} ${filterSql}
               order by m.created_at desc
               limit ?`,
              ...visibleBindings,
              ...bindings,
              LEXICAL_SCAN_ROWS,
            )
            .toArray(),
        ),
      );
    }

    // Neither read above covers forgotten memories: they are not indexed.
    if (options.includeForgotten) {
      scoreByCoverage(
        this.sqlState.storage.sql
          .exec<MemoryRow>(
            `select * from memories where status = 'forgotten' ${options.view.sql} order by updated_at desc limit 200`,
            ...options.view.bindings,
          )
          .toArray(),
      );
    }
  }

  private computeMultiHopPpr(
    seedWeights: Map<string, number>,
    memoryById: Map<string, MemoryRecord>,
    visibilityOptions: {
      includeHistorical: boolean;
      includeForgotten: boolean;
      now: string;
      nowMs?: number;
      asOf?: string;
      asOfMs?: number;
    },
    view: LensView,
    hopDepth?: number,
  ): Map<string, number> {
    if (seedWeights.size === 0) {
      return new Map();
    }

    const edgeByKey = new Map<string, PprEdge>();
    const expandedNodes = new Set<string>();
    const hop1Frontier = new Map<string, number>();
    const hop2Frontier = new Map<string, number>();
    const isLiveQuery =
      !visibilityOptions.asOf && !visibilityOptions.includeHistorical;
    // A live search follows only the links that hold now.
    const edgesAt =
      visibilityOptions.asOf ??
      (isLiveQuery ? visibilityOptions.now : undefined);
    const edgesAtMs =
      visibilityOptions.asOf !== undefined
        ? visibilityOptions.asOfMs
        : isLiveQuery
          ? visibilityOptions.nowMs
          : undefined;
    const visible = temporalVisibilitySql("other", visibilityOptions);
    const edgeFilterSql = `
      ${isLiveQuery ? "and e.relationship != 'updates'" : ""}
      ${
        edgesAt === undefined
          ? ""
          : `and coalesce(e.valid_from, e.created_at) <= ?
             and (e.valid_until is null or e.valid_until > ?)`
      }
      ${visible.sql}
      ${view.sqlFor("other")}
      ${view.lensId === undefined ? "" : LENS_EDGE_SQL}
    `;
    const edgeFilterBindings = [
      ...(edgesAt === undefined ? [] : [edgesAt, edgesAt]),
      ...visible.bindings,
      ...view.bindings,
      ...(view.lensId === undefined ? [] : [view.lensId]),
    ];

    type FrontierEdgeRow = {
      anchor_id: string;
      other_id: string;
      source_id: string;
      target_id: string;
      relationship: string;
      weight: number;
      valid_from: string | null;
      valid_until: string | null;
      created_at: string;
      updated_at: string;
    };

    const collectEdgesForNodes = (
      nodeIds: readonly string[],
      limit: number,
      onNeighbor?: (
        sourceNodeId: string,
        neighborId: string,
        weight: number,
      ) => void,
    ) => {
      const uniqueNodeIds = [...new Set(nodeIds)];
      if (uniqueNodeIds.length === 0) {
        return;
      }
      const fetchLimit = Math.max(limit * 3, limit);

      // Two index-driven CROSS JOIN queries per hop (outgoing via edges_source_id_idx,
      // incoming via edges_target_id_idx) force SQLite to start from the tiny frontier,
      // seek edges by index, and look up `other` by primary key — zero table scans on
      // `memories` and O(hops) round-trips instead of N per-node OR queries.
      const frontierJson = JSON.stringify(uniqueNodeIds);
      const outgoingRows = this.sqlState.storage.sql
        .exec<FrontierEdgeRow>(
          `with ranked as (
             select
               e.source_id as anchor_id,
               e.target_id as other_id,
               e.source_id,
               e.target_id,
               e.relationship,
               e.weight,
               e.valid_from,
               e.valid_until,
               e.created_at,
               e.updated_at,
               row_number() over (
                 partition by e.source_id
                 order by e.weight desc, e.updated_at desc, e.relationship asc, e.target_id asc
               ) as rn
             from json_each(?) f
             cross join edges e on e.source_id = f.value
             cross join memories other on other.id = e.target_id
             where e.source_id != e.target_id
               ${edgeFilterSql}
           )
           select
             anchor_id,
             other_id,
             source_id,
             target_id,
             relationship,
             weight,
             valid_from,
             valid_until,
             created_at,
             updated_at
           from ranked
           where rn <= ?`,
          frontierJson,
          ...edgeFilterBindings,
          fetchLimit,
        )
        .toArray();
      const incomingRows = this.sqlState.storage.sql
        .exec<FrontierEdgeRow>(
          `with ranked as (
             select
               e.target_id as anchor_id,
               e.source_id as other_id,
               e.source_id,
               e.target_id,
               e.relationship,
               e.weight,
               e.valid_from,
               e.valid_until,
               e.created_at,
               e.updated_at,
               row_number() over (
                 partition by e.target_id
                 order by e.weight desc, e.updated_at desc, e.relationship asc, e.source_id asc
               ) as rn
             from json_each(?) f
             cross join edges e on e.target_id = f.value
             cross join memories other on other.id = e.source_id
             where e.source_id != e.target_id
               ${edgeFilterSql}
           )
           select
             anchor_id,
             other_id,
             source_id,
             target_id,
             relationship,
             weight,
             valid_from,
             valid_until,
             created_at,
             updated_at
           from ranked
           where rn <= ?`,
          frontierJson,
          ...edgeFilterBindings,
          fetchLimit,
        )
        .toArray();

      const rowsByAnchor = new Map<string, FrontierEdgeRow[]>();
      const candidateOtherIds: string[] = [];
      const addFetchedRows = (batch: FrontierEdgeRow[]) => {
        for (const row of batch) {
          view.markIncluded(row.other_id);
          if (!memoryById.has(row.other_id)) {
            candidateOtherIds.push(row.other_id);
          }
          let list = rowsByAnchor.get(row.anchor_id);
          if (!list) {
            list = [];
            rowsByAnchor.set(row.anchor_id, list);
          }
          list.push(row);
        }
      };
      addFetchedRows(outgoingRows);
      addFetchedRows(incomingRows);

      // Batch-load all missing neighbor memories once per hop instead of N+1 queries.
      if (candidateOtherIds.length > 0) {
        this.readMemoryRecordsBatch(candidateOtherIds, memoryById);
      }

      for (const [anchorId, rows] of rowsByAnchor) {
        rows.sort((a, b) => {
          if (b.weight !== a.weight) {
            return b.weight - a.weight;
          }
          if (b.updated_at !== a.updated_at) {
            return b.updated_at.localeCompare(a.updated_at);
          }
          if (a.source_id !== b.source_id) {
            return a.source_id.localeCompare(b.source_id);
          }
          if (a.relationship !== b.relationship) {
            return a.relationship.localeCompare(b.relationship);
          }
          return a.target_id.localeCompare(b.target_id);
        });
        let collected = 0;
        for (const row of rows) {
          if (collected >= limit) {
            break;
          }
          const edge: PprEdge = {
            sourceId: row.source_id,
            targetId: row.target_id,
            relationship: row.relationship,
            weight: row.weight,
            createdAt: row.created_at,
            validFrom: row.valid_from ?? undefined,
            validUntil: row.valid_until ?? undefined,
          };
          if (!isEdgeVisibleAtTime(edge, edgesAt, edgesAtMs)) {
            continue;
          }
          const otherMemory = memoryById.get(row.other_id);
          if (
            !otherMemory ||
            !isVisibleAtTime(otherMemory, visibilityOptions) ||
            !view.has(row.other_id)
          ) {
            continue;
          }
          const key = `${edge.sourceId}|${edge.relationship}|${edge.targetId}`;
          edgeByKey.set(key, edge);
          collected += 1;
          if (onNeighbor) {
            onNeighbor(anchorId, row.other_id, edge.weight);
          }
        }
      }
    };

    const seedIds = [...seedWeights.keys()];
    for (const id of seedIds) {
      expandedNodes.add(id);
    }

    // Hop 1: bounded fan-out from top seeds
    collectEdgesForNodes(seedIds, 12, (seedId, neighborId, edgeWeight) => {
      const seedWeight = seedWeights.get(seedId) ?? 0;
      if (seedWeight > 0 && !expandedNodes.has(neighborId)) {
        const prev = hop1Frontier.get(neighborId) ?? 0;
        const nextWeight = seedWeight * edgeWeight;
        if (nextWeight > prev) {
          hop1Frontier.set(neighborId, nextWeight);
        }
      }
    });

    const effectiveIterations = Math.max(1, Math.min(hopDepth ?? 2, 3));
    if (effectiveIterations > 1 && hop1Frontier.size > 0) {
      // Hop 2: bounded fan-out from top hop-1 frontier neighbors
      const topHop1Ids = [...hop1Frontier.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 24)
        .map(([hop1Id]) => hop1Id);
      for (const id of topHop1Ids) {
        expandedNodes.add(id);
      }
      collectEdgesForNodes(
        topHop1Ids,
        10,
        effectiveIterations >= 3
          ? (hop1Id, neighborId, edgeWeight) => {
              const hop1Weight = hop1Frontier.get(hop1Id) ?? 0;
              if (hop1Weight > 0 && !expandedNodes.has(neighborId)) {
                const prev = hop2Frontier.get(neighborId) ?? 0;
                const nextWeight = hop1Weight * edgeWeight;
                if (nextWeight > prev) {
                  hop2Frontier.set(neighborId, nextWeight);
                }
              }
            }
          : undefined,
      );
    }

    if (effectiveIterations >= 3 && hop2Frontier.size > 0) {
      // Hop 3: bounded fan-out from top hop-2 frontier neighbors so hopDepth=3
      // actually discovers 3-hop paths instead of stopping at a 2-hop subgraph.
      const topHop2Ids = [...hop2Frontier.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 16)
        .map(([hop2Id]) => hop2Id);
      collectEdgesForNodes(topHop2Ids, 8);
    }

    if (edgeByKey.size === 0) {
      return new Map();
    }

    return runBoundedPpr(seedWeights, [...edgeByKey.values()], {
      damping: 0.85,
      iterations: effectiveIterations,
    });
  }

  async saveDreamRun(input: unknown): Promise<DreamRun> {
    this.assertTenantActive();
    const run = DreamRunSchema.parse(input);
    this.runTransactionSync(() => {
      this.sqlState.storage.sql.exec(
        `insert or replace into dream_runs (
          id, status, use_ai, ai_used, ai_model, ai_fallback_reason,
          analyzed_memory_count, created_at, applied_at, reverted_at,
          lens_id, non_destructive
        ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        run.id,
        run.status,
        run.useAi ? 1 : 0,
        run.aiUsed ? 1 : 0,
        run.aiModel ?? null,
        run.aiFallbackReason ?? null,
        run.analyzedMemoryCount,
        run.createdAt,
        run.appliedAt ?? null,
        run.revertedAt ?? null,
        run.lens ?? null,
        run.nonDestructive ? 1 : 0,
      );
      this.sqlState.storage.sql.exec(
        `delete from dream_proposals where run_id = ?`,
        run.id,
      );
      for (const proposal of run.proposals) {
        this.sqlState.storage.sql.exec(
          `insert into dream_proposals (
            id, run_id, kind, status, origin, confidence, summary,
            payload_json, rollback_json, created_at, applied_at, reverted_at
          ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          proposal.id,
          run.id,
          proposal.kind,
          proposal.status,
          proposal.origin,
          proposal.confidence,
          proposal.summary,
          JSON.stringify(proposal.payload),
          proposal.rollback ? JSON.stringify(proposal.rollback) : null,
          proposal.createdAt,
          proposal.appliedAt ?? null,
          proposal.revertedAt ?? null,
        );
      }

      // An applied or partial run holds the only rollback data for its
      // changes, so retention drops only runs with nothing left to revert.
      const staleRunIds = this.sqlState.storage.sql
        .exec<{ id: string }>(
          `select id from (
             select id, status from dream_runs
             where id != ?
             order by created_at desc, id desc
             limit -1 offset ?
           ) where status in ('pending', 'rejected', 'reverted')`,
          run.id,
          MAX_RETAINED_DREAM_RUNS - 1,
        )
        .toArray()
        .map((row) => row.id);
      if (staleRunIds.length > 0) {
        const placeholders = staleRunIds.map(() => "?").join(",");
        this.sqlState.storage.sql.exec(
          `delete from dream_proposals where run_id in (${placeholders})`,
          ...staleRunIds,
        );
        this.sqlState.storage.sql.exec(
          `delete from dream_runs where id in (${placeholders})`,
          ...staleRunIds,
        );
      }
    });

    const saved = this.readDreamRun(run.id);
    if (!saved) {
      throw new Error("dream_run_save_failed");
    }
    return saved;
  }

  /** Newest first: every run, or only those made inside `lens`. */
  async listDreamRuns(limit = 20, lens?: string): Promise<DreamRun[]> {
    const safeLimit = clampPagination(limit, 20, 1, 100);
    const rows = this.sqlState.storage.sql
      .exec<DreamRunRow>(
        `select * from dream_runs ${lens === undefined ? "" : "where lens_id = ?"}
         order by created_at desc, id desc limit ?`,
        ...(lens === undefined ? [] : [lens]),
        safeLimit,
      )
      .toArray();
    return rows.map((row) => this.hydrateDreamRunRow(row));
  }

  async getDreamRun(runId: string): Promise<DreamRun | undefined> {
    return this.readDreamRun(runId);
  }

  async applyDreamRun(
    runId: string,
    proposalIds?: string[],
  ): Promise<
    | {
        run: DreamRun;
        appliedProposalIds: string[];
        createdMemoryIds: string[];
        supersededMemoryIds: string[];
        updatedMemoryIds: string[];
      }
    | undefined
  > {
    this.assertTenantActive();
    const existingRun = this.readDreamRunRow(runId);
    if (!existingRun) {
      return undefined;
    }
    if (existingRun.status === "reverted") {
      return {
        run: this.hydrateDreamRunRow(existingRun),
        appliedProposalIds: [],
        createdMemoryIds: [],
        supersededMemoryIds: [],
        updatedMemoryIds: [],
      };
    }

    const filterIds =
      proposalIds !== undefined ? new Set(proposalIds) : undefined;
    const now = new Date().toISOString();
    const appliedProposalIds: string[] = [];
    const createdMemoryIds: string[] = [];
    const supersededMemoryIds: string[] = [];
    const updatedMemoryIds: string[] = [];
    const lensId = existingRun.lens_id ?? undefined;
    const lens = lensId === undefined ? undefined : this.readLens(lensId);
    if (lensId !== undefined && !lens) throw new Error("lens_not_found");
    // The lens or its memories may have changed since the run was analyzed.
    const scope = lens ? this.lensScopeView(lens) : NO_LENS;

    this.runGraphWriteSync(() => {
      const rows = this.sqlState.storage.sql
        .exec<DreamProposalRow>(
          `select * from dream_proposals where run_id = ? order by rowid asc`,
          runId,
        )
        .toArray();

      for (const row of rows) {
        if (row.status !== "pending") {
          continue;
        }
        if (filterIds && !filterIds.has(row.id)) {
          continue;
        }

        const proposal = rowToDreamProposal(row);
        const applied = dreamProposalMemoryIds(proposal).every(scope.has)
          ? this.applySingleDreamProposal(proposal, runId, now, {
              lens: lensId,
              nonDestructive: existingRun.non_destructive === 1,
            })
          : undefined;
        if (!applied) {
          this.sqlState.storage.sql.exec(
            `update dream_proposals set status = 'rejected' where id = ?`,
            row.id,
          );
          continue;
        }

        this.sqlState.storage.sql.exec(
          `update dream_proposals
           set status = 'applied', rollback_json = ?, applied_at = ?, reverted_at = null
           where id = ?`,
          JSON.stringify(applied.rollback),
          now,
          row.id,
        );
        appliedProposalIds.push(row.id);
        if (applied.createdMemoryId) {
          createdMemoryIds.push(applied.createdMemoryId);
        }
        if (applied.supersededMemoryId) {
          supersededMemoryIds.push(applied.supersededMemoryId);
        }
        if (applied.updatedMemoryId) {
          updatedMemoryIds.push(applied.updatedMemoryId);
        }
      }

      const updatedRows = this.sqlState.storage.sql
        .exec<{ status: string }>(
          `select status from dream_proposals where run_id = ?`,
          runId,
        )
        .toArray();
      const pendingCount = updatedRows.filter(
        (item) => item.status === "pending",
      ).length;
      const appliedCount = updatedRows.filter(
        (item) => item.status === "applied",
      ).length;
      const nextRunStatus =
        appliedCount > 0 && pendingCount > 0
          ? "partial"
          : appliedCount > 0
            ? "applied"
            : updatedRows.length > 0 && pendingCount === 0
              ? "rejected"
              : existingRun.status;
      const nextAppliedAt =
        appliedCount > 0
          ? (existingRun.applied_at ?? now)
          : existingRun.applied_at;
      const nextRevertedAt =
        appliedProposalIds.length > 0 ? null : existingRun.reverted_at;

      this.sqlState.storage.sql.exec(
        `update dream_runs set status = ?, applied_at = ?, reverted_at = ? where id = ?`,
        nextRunStatus,
        nextAppliedAt,
        nextRevertedAt,
        runId,
      );
    });

    const run = this.readDreamRun(runId);
    if (!run) {
      return undefined;
    }
    return {
      run,
      appliedProposalIds,
      createdMemoryIds,
      supersededMemoryIds,
      updatedMemoryIds,
    };
  }

  /** How many active memories the undo of a run would take away. */
  async countDreamRevertRemovals(runId: string): Promise<number> {
    this.assertTenantActive();
    return this.sqlState.storage.sql
      .exec<DreamProposalRow>(
        `select * from dream_proposals
         where run_id = ? and status = 'applied' and kind = 'distill_procedure'`,
        runId,
      )
      .toArray()
      .filter((row) => {
        const rollback = parseDreamRollback(row);
        const created =
          rollback?.kind === "distill_procedure"
            ? this.readRevertibleProcedure(rollback.createdMemoryId, row.id)
            : undefined;
        return created?.status === "active" && created.isLatest;
      }).length;
  }

  async revertDreamRun(runId: string): Promise<
    | {
        run: DreamRun;
        revertedProposalIds: string[];
        restoredMemoryIds: string[];
        deletedMemoryIds: string[];
        updatedMemoryIds: string[];
      }
    | undefined
  > {
    this.assertTenantActive();
    const existingRun = this.readDreamRunRow(runId);
    if (!existingRun) {
      return undefined;
    }
    if (existingRun.status === "reverted") {
      return {
        run: this.hydrateDreamRunRow(existingRun),
        revertedProposalIds: [],
        restoredMemoryIds: [],
        deletedMemoryIds: [],
        updatedMemoryIds: [],
      };
    }

    const now = new Date().toISOString();
    const revertedProposalIds: string[] = [];
    const restoredMemoryIds: string[] = [];
    const deletedMemoryIds: string[] = [];
    const updatedMemoryIds: string[] = [];

    this.runGraphWriteSync(() => {
      const appliedRows = this.sqlState.storage.sql
        .exec<DreamProposalRow>(
          `select * from dream_proposals
           where run_id = ? and status = 'applied'
           order by rowid desc`,
          runId,
        )
        .toArray();

      for (const row of appliedRows) {
        const rollback = parseDreamRollback(row);
        if (rollback) {
          const effect = this.revertSingleDreamProposal(rollback, row.id);
          if (effect.restoredMemoryId) {
            restoredMemoryIds.push(effect.restoredMemoryId);
          }
          if (effect.deletedMemoryId) {
            deletedMemoryIds.push(effect.deletedMemoryId);
          }
          if (effect.updatedMemoryId) {
            updatedMemoryIds.push(effect.updatedMemoryId);
          }
        }
        this.sqlState.storage.sql.exec(
          `update dream_proposals set status = 'reverted', reverted_at = ? where id = ?`,
          now,
          row.id,
        );
        revertedProposalIds.push(row.id);
      }

      this.sqlState.storage.sql.exec(
        `update dream_proposals
         set status = 'rejected'
         where run_id = ? and status = 'pending'`,
        runId,
      );

      this.sqlState.storage.sql.exec(
        `update dream_runs set status = 'reverted', reverted_at = ? where id = ?`,
        now,
        runId,
      );
    });

    const run = this.readDreamRun(runId);
    if (!run) {
      return undefined;
    }
    return {
      run,
      revertedProposalIds,
      restoredMemoryIds,
      deletedMemoryIds,
      updatedMemoryIds,
    };
  }

  async recordSnapshot(
    input: GraphSnapshotRecord,
    options: { maxManual?: number; autoRetention?: number } = {},
  ): Promise<
    | { ok: true; snapshot: GraphSnapshotRecord; pruned: GraphSnapshotRecord[] }
    | { ok: false; error: "snapshot_limit_exceeded"; used: number }
  > {
    this.assertTenantActive();
    if (input.reason === "manual" && options.maxManual !== undefined) {
      const used = this.countSnapshotsByReason("manual");
      if (used >= options.maxManual) {
        return { ok: false, error: "snapshot_limit_exceeded", used };
      }
    }
    this.sqlState.storage.sql.exec(
      `insert into graph_snapshots
        (id, label, reason, trigger, r2_key, memory_count, edge_count, bytes, graph_version, created_at)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      input.id,
      input.label ?? null,
      input.reason,
      input.trigger ?? null,
      input.r2Key,
      input.memoryCount,
      input.edgeCount,
      input.bytes,
      input.graphVersion ?? null,
      input.createdAt,
    );
    let pruned: GraphSnapshotRecord[] = [];
    if (input.reason === "auto" && options.autoRetention !== undefined) {
      const keep = Math.max(1, Math.trunc(options.autoRetention));
      pruned = this.sqlState.storage.sql
        .exec<GraphSnapshotRow>(
          `select * from graph_snapshots where reason = 'auto'
           order by created_at desc, id desc limit -1 offset ?`,
          keep,
        )
        .toArray()
        .map(rowToGraphSnapshot);
      for (const row of pruned) {
        this.sqlState.storage.sql.exec(
          `delete from graph_snapshots where id = ?`,
          row.id,
        );
      }
    }
    return { ok: true, snapshot: input, pruned };
  }

  async listSnapshots(): Promise<GraphSnapshotRecord[]> {
    return this.sqlState.storage.sql
      .exec<GraphSnapshotRow>(
        `select * from graph_snapshots order by created_at desc, id desc`,
      )
      .toArray()
      .map(rowToGraphSnapshot);
  }

  async getSnapshot(id: string): Promise<GraphSnapshotRecord | undefined> {
    const row = this.sqlState.storage.sql
      .exec<GraphSnapshotRow>(`select * from graph_snapshots where id = ?`, id)
      .toArray()[0];
    return row ? rowToGraphSnapshot(row) : undefined;
  }

  async deleteSnapshotRecord(
    id: string,
  ): Promise<GraphSnapshotRecord | undefined> {
    const existing = await this.getSnapshot(id);
    if (!existing) return undefined;
    this.sqlState.storage.sql.exec(
      `delete from graph_snapshots where id = ?`,
      id,
    );
    return existing;
  }

  /**
   * Latest automatic snapshot created at or after `sinceIso` whose recorded
   * graph version still matches the live graph, if any.
   */
  async findRecentAutoSnapshot(
    sinceIso: string,
    graphVersion: string,
  ): Promise<GraphSnapshotRecord | undefined> {
    const row = this.sqlState.storage.sql
      .exec<GraphSnapshotRow>(
        `select * from graph_snapshots
         where reason = 'auto' and created_at >= ? and graph_version = ?
         order by created_at desc, id desc limit 1`,
        sinceIso,
        graphVersion,
      )
      .toArray()[0];
    return row ? rowToGraphSnapshot(row) : undefined;
  }

  /**
   * Cheap fingerprint of snapshot content. Any insert, delete, or user-visible
   * update that touches `updated_at` (memory edits, edges, and plugins), plus
   * purges and restores (generation bump), changes it. Background extraction
   * only rewrites tags, entities, and metadata, so metadata-only enrichment
   * may not change it.
   */
  async getGraphVersion(): Promise<string> {
    const sql = this.sqlState.storage.sql;
    const memories = sql
      .exec<{ count: number; latest: string | null }>(
        `select count(*) as count, max(updated_at) as latest from memories`,
      )
      .toArray()[0];
    const edges = sql
      .exec<{ count: number; latest: string | null }>(
        `select count(*) as count, max(updated_at) as latest from edges`,
      )
      .toArray()[0];
    const tags =
      sql
        .exec<{ count: number }>(`select count(*) as count from memory_tags`)
        .toArray()[0]?.count ?? 0;
    const entities =
      sql
        .exec<{ count: number }>(
          `select count(*) as count from memory_entities`,
        )
        .toArray()[0]?.count ?? 0;
    const plugins = sql
      .exec<{ count: number; latest: string | null }>(
        `select count(*) as count, max(updated_at) as latest from memory_plugins`,
      )
      .toArray()[0];
    const lenses = sql
      .exec<{ count: number; latest: string | null }>(
        `select count(*) as count, max(updated_at) as latest from memory_lenses`,
      )
      .toArray()[0];
    const assignments = sql
      .exec<{ count: number; latest: string | null }>(
        `select count(*) as count, max(created_at) as latest from lens_assignments`,
      )
      .toArray()[0];
    // Imports keep the timestamps of the file, but log each row they replace.
    const lastRevision =
      sql
        .exec<{ id: number | null }>(
          `select max(id) as id from graph_revisions`,
        )
        .toArray()[0]?.id ?? 0;
    return JSON.stringify([
      lastRevision,
      this.currentIngestionGeneration(),
      plugins?.count ?? 0,
      plugins?.latest ?? null,
      lenses?.count ?? 0,
      lenses?.latest ?? null,
      assignments?.count ?? 0,
      assignments?.latest ?? null,
      memories?.count ?? 0,
      memories?.latest ?? null,
      edges?.count ?? 0,
      edges?.latest ?? null,
      tags,
      entities,
    ]);
  }

  private countSnapshotsByReason(reason: GraphSnapshotRecord["reason"]) {
    return (
      this.sqlState.storage.sql
        .exec<{ count: number }>(
          `select count(*) as count from graph_snapshots where reason = ?`,
          reason,
        )
        .toArray()[0]?.count ?? 0
    );
  }

  async createSandboxRecord(
    input: { id: string; name: string; createdAt: string },
    maxSandboxes: number,
  ): Promise<
    | { ok: true; sandbox: GraphSandboxRecord }
    | { ok: false; error: "sandbox_limit_exceeded"; used: number }
  > {
    this.assertTenantActive();
    const used =
      this.sqlState.storage.sql
        .exec<{ count: number }>(
          `select count(*) as count from graph_sandboxes`,
        )
        .toArray()[0]?.count ?? 0;
    if (used >= maxSandboxes) {
      return { ok: false, error: "sandbox_limit_exceeded", used };
    }
    this.sqlState.storage.sql.exec(
      `insert into graph_sandboxes (id, name, created_at) values (?, ?, ?)`,
      input.id,
      input.name,
      input.createdAt,
    );
    return {
      ok: true,
      sandbox: {
        id: input.id,
        name: input.name,
        seededMemoryCount: 0,
        seededEdgeCount: 0,
        forkedAt: null,
        createdAt: input.createdAt,
      },
    };
  }

  async updateSandboxSeed(
    id: string,
    seeded: { memories: number; edges: number; forkedAt: string },
  ): Promise<boolean> {
    const existing = await this.getSandbox(id);
    if (!existing) return false;
    this.sqlState.storage.sql.exec(
      `update graph_sandboxes set seeded_memory_count = ?, seeded_edge_count = ?, forked_at = ? where id = ?`,
      seeded.memories,
      seeded.edges,
      seeded.forkedAt,
      id,
    );
    return true;
  }

  async listSandboxes(): Promise<GraphSandboxRecord[]> {
    return this.sqlState.storage.sql
      .exec<GraphSandboxRow>(
        `select * from graph_sandboxes order by created_at asc, id asc`,
      )
      .toArray()
      .map(rowToGraphSandbox);
  }

  async getSandbox(id: string): Promise<GraphSandboxRecord | undefined> {
    const row = this.sqlState.storage.sql
      .exec<GraphSandboxRow>(`select * from graph_sandboxes where id = ?`, id)
      .toArray()[0];
    return row ? rowToGraphSandbox(row) : undefined;
  }

  async deleteSandboxRecord(id: string): Promise<boolean> {
    const existing = await this.getSandbox(id);
    if (!existing) return false;
    this.sqlState.storage.sql.exec(
      `delete from graph_sandboxes where id = ?`,
      id,
    );
    return true;
  }

  async listPlugins(): Promise<PluginRecord[]> {
    return this.readPluginRows().map(rowToPluginRecord);
  }

  async getPlugin(pluginId: string): Promise<PluginRecord | undefined> {
    const row = this.readPluginRow(pluginId);
    return row ? rowToPluginRecord(row) : undefined;
  }

  /** Internal: includes the signing secret. Never return this to clients. */
  async getPluginForInvocation(
    pluginId: string,
  ): Promise<StoredPlugin | undefined> {
    const row = this.readPluginRow(pluginId);
    return row ? rowToStoredPlugin(row) : undefined;
  }

  /**
   * Internal: enabled plugins subscribed to `hook`, with signing secrets.
   * Only the oldest `maxPlugins` enabled plugins run, so a plan downgrade
   * takes effect without deleting registrations. Plugins whose circuit
   * breaker tripped are skipped.
   */
  async listActivePluginsForHook(
    hook: PluginHook,
    maxPlugins?: number,
  ): Promise<StoredPlugin[]> {
    const parsedHook = PluginHookSchema.parse(hook);
    const limit =
      typeof maxPlugins === "number" && Number.isFinite(maxPlugins)
        ? Math.max(0, Math.trunc(maxPlugins))
        : Number.POSITIVE_INFINITY;
    return this.readPluginRows()
      .map(rowToStoredPlugin)
      .filter(
        (plugin) =>
          plugin.enabled &&
          plugin.failureCount <= PLUGIN_LIMITS.maxConsecutiveFailures,
      )
      .slice(0, limit)
      .filter((plugin) => plugin.hooks.includes(parsedHook));
  }

  async createPlugin(
    input: unknown,
    maxPlugins: number,
  ): Promise<
    | { ok: true; plugin: PluginRecord; signingSecret?: string }
    | { ok: false; error: "plugin_limit_exceeded"; limit: number; used: number }
  > {
    this.assertTenantActive();
    const parsed = CreatePluginSchema.parse(input);
    const generatedSecret = parsed.signingSecret
      ? undefined
      : generatePluginSigningSecret();
    const signingSecret = parsed.signingSecret ?? generatedSecret ?? "";
    const id = createPluginId();
    const now = new Date().toISOString();

    const result = this.runTransactionSync(() => {
      const [{ count = 0 } = { count: 0 }] = this.sqlState.storage.sql
        .exec<{ count: number }>(`select count(*) as count from memory_plugins`)
        .toArray();
      if (count >= maxPlugins) {
        return { ok: false as const, used: count };
      }
      this.sqlState.storage.sql.exec(
        `insert into memory_plugins (
          id, name, description, runtime, endpoint_url, worker_script,
          hooks_json, enabled, signing_secret, timeout_ms, failure_count,
          created_at, updated_at
        ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
        id,
        parsed.name,
        parsed.description ?? null,
        parsed.runtime,
        parsed.runtime === "webhook" ? (parsed.endpointUrl ?? null) : null,
        parsed.runtime === "dynamic_worker"
          ? (parsed.workerScript ?? null)
          : null,
        JSON.stringify(parsed.hooks),
        parsed.enabled ? 1 : 0,
        signingSecret,
        parsed.timeoutMs,
        now,
        now,
      );
      return { ok: true as const };
    });

    if (!result.ok) {
      return {
        ok: false,
        error: "plugin_limit_exceeded",
        limit: maxPlugins,
        used: result.used,
      };
    }
    const row = this.readPluginRow(id);
    if (!row) throw new Error("plugin_create_failed");
    return {
      ok: true,
      plugin: rowToPluginRecord(row),
      ...(generatedSecret ? { signingSecret: generatedSecret } : {}),
    };
  }

  async updatePlugin(
    pluginId: string,
    patch: unknown,
  ): Promise<
    | { ok: true; plugin: PluginRecord; signingSecret?: string }
    | { ok: false; error: "not_found" }
    | { ok: false; error: "invalid_plugin"; message: string }
  > {
    this.assertTenantActive();
    const parsed = UpdatePluginSchema.parse(patch);
    const existing = this.readPluginRow(pluginId);
    if (!existing) return { ok: false, error: "not_found" };
    const current = rowToStoredPlugin(existing);

    const pick = <T>(value: T | null | undefined, fallback: T | undefined) =>
      value === null ? undefined : value === undefined ? fallback : value;
    const mergedResult = PluginConfigSchema.safeParse({
      name: parsed.name ?? current.name,
      description: pick(parsed.description, current.description),
      runtime: parsed.runtime ?? current.runtime,
      endpointUrl: pick(parsed.endpointUrl, current.endpointUrl),
      workerScript: pick(parsed.workerScript, current.workerScript),
      hooks: parsed.hooks ?? current.hooks,
      enabled: parsed.enabled ?? current.enabled,
      timeoutMs: parsed.timeoutMs ?? current.timeoutMs,
    });
    if (!mergedResult.success) {
      const issue = mergedResult.error.issues[0];
      return {
        ok: false,
        error: "invalid_plugin",
        message: `${issue?.path.join(".") || "plugin"}: ${issue?.message ?? "invalid"}`,
      };
    }
    const merged = mergedResult.data;
    const rotatedSecret =
      parsed.rotateSigningSecret && !parsed.signingSecret
        ? generatePluginSigningSecret()
        : undefined;
    const signingSecret =
      parsed.signingSecret ?? rotatedSecret ?? current.signingSecret;
    const reenabled = merged.enabled && !current.enabled;

    this.sqlState.storage.sql.exec(
      `update memory_plugins set
         name = ?, description = ?, runtime = ?, endpoint_url = ?,
         worker_script = ?, hooks_json = ?, enabled = ?, signing_secret = ?,
         timeout_ms = ?, failure_count = ?, updated_at = ?
       where id = ?`,
      merged.name,
      merged.description ?? null,
      merged.runtime,
      merged.runtime === "webhook" ? (merged.endpointUrl ?? null) : null,
      merged.runtime === "dynamic_worker"
        ? (merged.workerScript ?? null)
        : null,
      JSON.stringify(merged.hooks),
      merged.enabled ? 1 : 0,
      signingSecret,
      merged.timeoutMs,
      reenabled ? 0 : current.failureCount,
      new Date().toISOString(),
      pluginId,
    );
    const row = this.readPluginRow(pluginId);
    if (!row) return { ok: false, error: "not_found" };
    return {
      ok: true,
      plugin: rowToPluginRecord(row),
      ...(rotatedSecret ? { signingSecret: rotatedSecret } : {}),
    };
  }

  async deletePlugin(pluginId: string): Promise<boolean> {
    this.assertTenantActive();
    const existing = this.readPluginRow(pluginId);
    if (!existing) return false;
    this.sqlState.storage.sql.exec(
      `delete from memory_plugins where id = ?`,
      pluginId,
    );
    return true;
  }

  async recordPluginOutcome(
    pluginId: string,
    outcome: { status: PluginOutcomeStatus; error?: string; at?: string },
  ): Promise<void> {
    const status = PluginOutcomeStatusSchema.parse(outcome.status);
    const at = outcome.at ?? new Date().toISOString();
    const error =
      status === "ok"
        ? null
        : (outcome.error ?? status).slice(0, PLUGIN_LIMITS.maxErrorChars);
    // Consecutive failures reset on success; past the threshold the plugin
    // is auto-disabled (circuit open) until re-enabled via PATCH.
    const threshold = PLUGIN_LIMITS.maxConsecutiveFailures;
    this.sqlState.storage.sql.exec(
      `update memory_plugins set
         last_invoked_at = ?, last_status = ?,
         last_error = case when ? <> 'ok' and failure_count + 1 > ?
           then 'circuit_open: ' || ? else ? end,
         enabled = case when ? <> 'ok' and failure_count + 1 > ?
           then 0 else enabled end,
         failure_count = case when ? = 'ok' then 0 else failure_count + 1 end
       where id = ?`,
      at,
      status,
      status,
      threshold,
      error ?? "",
      error,
      status,
      threshold,
      status,
      pluginId,
    );
  }

  /** Plugin registrations for snapshots. Never includes signing secrets. */
  async exportPluginConfigs(): Promise<PluginSnapshotEntry[]> {
    return this.readPluginRows().map((row) => {
      const stored = rowToStoredPlugin(row);
      return {
        id: stored.id,
        name: stored.name,
        description: stored.description ?? null,
        runtime: stored.runtime,
        endpointUrl: stored.endpointUrl ?? null,
        workerScript: stored.workerScript ?? null,
        hooks: stored.hooks,
        enabled: stored.enabled,
        timeoutMs: stored.timeoutMs,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      };
    });
  }

  /**
   * Makes the plugin set match a snapshot, reversibly: plugins in both get
   * their snapshot config and enabled state back (current secret kept);
   * plugins created since are disabled, never deleted; plugins deleted since
   * cannot be recreated (their secrets are gone) and are reported.
   * `dryRun` computes the same plan without writing.
   */
  async restorePluginConfigs(
    input: unknown,
    snapshotId: string,
    options: { dryRun?: boolean } = {},
  ): Promise<PluginRestorePlan> {
    if (!options.dryRun) this.assertTenantActive();
    const entries = PluginSnapshotEntrySchema.array().parse(input);
    const snapshotById = new Map(entries.map((entry) => [entry.id, entry]));
    const current = this.readPluginRows();
    const currentIds = new Set(current.map((row) => row.id));
    const now = new Date().toISOString();
    const plan: PluginRestorePlan = {
      restored: [],
      disabled: [],
      unchanged: [],
      pluginsNotRestored: entries
        .filter((entry) => !currentIds.has(entry.id))
        .map((entry) => ({ id: entry.id, name: entry.name })),
    };
    for (const row of current) {
      const stored = rowToStoredPlugin(row);
      const target = snapshotById.get(row.id);
      if (!target) {
        if (!stored.enabled) {
          plan.unchanged.push(row.id);
          continue;
        }
        plan.disabled.push(row.id);
        if (!options.dryRun) {
          this.sqlState.storage.sql.exec(
            `update memory_plugins set enabled = 0, last_error = ?, updated_at = ? where id = ?`,
            `disabled_by_restore:${snapshotId}`.slice(
              0,
              PLUGIN_LIMITS.maxErrorChars,
            ),
            now,
            row.id,
          );
        }
        continue;
      }
      const same =
        stored.name === target.name &&
        (stored.description ?? null) === target.description &&
        stored.runtime === target.runtime &&
        (stored.endpointUrl ?? null) === target.endpointUrl &&
        (stored.workerScript ?? null) === target.workerScript &&
        JSON.stringify(stored.hooks) === JSON.stringify(target.hooks) &&
        stored.enabled === target.enabled &&
        stored.timeoutMs === target.timeoutMs;
      if (same) {
        plan.unchanged.push(row.id);
        continue;
      }
      plan.restored.push(row.id);
      if (!options.dryRun) {
        this.sqlState.storage.sql.exec(
          `update memory_plugins
           set name = ?, description = ?, runtime = ?, endpoint_url = ?, worker_script = ?,
               hooks_json = ?, enabled = ?, timeout_ms = ?, failure_count = 0, updated_at = ?
           where id = ?`,
          target.name,
          target.description,
          target.runtime,
          target.endpointUrl,
          target.workerScript,
          JSON.stringify(target.hooks),
          target.enabled ? 1 : 0,
          target.timeoutMs,
          now,
          row.id,
        );
      }
    }
    return plan;
  }

  private readPluginRows(): MemoryPluginRow[] {
    return this.sqlState.storage.sql
      .exec<MemoryPluginRow>(
        `select * from memory_plugins order by created_at asc, id asc`,
      )
      .toArray();
  }

  private readPluginRow(pluginId: string): MemoryPluginRow | undefined {
    return this.sqlState.storage.sql
      .exec<MemoryPluginRow>(
        `select * from memory_plugins where id = ? limit 1`,
        pluginId,
      )
      .toArray()[0];
  }

  private readDreamRunRow(runId: string): DreamRunRow | undefined {
    return this.sqlState.storage.sql
      .exec<DreamRunRow>(`select * from dream_runs where id = ? limit 1`, runId)
      .toArray()[0];
  }

  private readDreamRun(runId: string): DreamRun | undefined {
    const row = this.readDreamRunRow(runId);
    return row ? this.hydrateDreamRunRow(row) : undefined;
  }

  private hydrateDreamRunRow(row: DreamRunRow): DreamRun {
    const proposalRows = this.sqlState.storage.sql
      .exec<DreamProposalRow>(
        `select * from dream_proposals where run_id = ? order by rowid asc`,
        row.id,
      )
      .toArray();
    const proposals = proposalRows.map(rowToDreamProposal);
    const summary = {
      total: proposals.length,
      pending: proposals.filter((item) => item.status === "pending").length,
      applied: proposals.filter((item) => item.status === "applied").length,
      rejected: proposals.filter((item) => item.status === "rejected").length,
      reverted: proposals.filter((item) => item.status === "reverted").length,
    };
    return DreamRunSchema.parse({
      id: row.id,
      status: row.status,
      useAi: Boolean(row.use_ai),
      aiUsed: Boolean(row.ai_used),
      aiModel: row.ai_model ?? undefined,
      aiFallbackReason: row.ai_fallback_reason ?? undefined,
      lens: row.lens_id ?? undefined,
      nonDestructive: row.non_destructive === 1,
      analyzedMemoryCount: row.analyzed_memory_count,
      proposals,
      summary,
      createdAt: row.created_at,
      appliedAt: row.applied_at ?? undefined,
      revertedAt: row.reverted_at ?? undefined,
    });
  }

  private readEdgeRow(
    sourceId: string,
    relationship: string,
    targetId: string,
  ): EdgeRow | undefined {
    return this.sqlState.storage.sql
      .exec<EdgeRow>(
        `select * from edges
         where source_id = ? and relationship = ? and target_id = ?
         limit 1`,
        sourceId,
        relationship,
        targetId,
      )
      .toArray()[0];
  }

  private applySingleDreamProposal(
    proposal: DreamProposal,
    runId: string,
    now: string,
    run: { lens?: string; nonDestructive: boolean },
  ):
    | {
        rollback: DreamProposalRollback;
        createdMemoryId?: string;
        supersededMemoryId?: string;
        updatedMemoryId?: string;
      }
    | undefined {
    const dreamArchive = {
      cause: "dream_apply" as const,
      refId: proposal.id,
    };
    // Reads through another lens leave out what carries this.
    const lensMetadata = run.lens === undefined ? {} : { dreamLens: run.lens };
    if (run.nonDestructive) {
      const pair = redundantPair(proposal)[0];
      if (pair) {
        return this.markRedundantForDream(pair, now, {
          origin:
            proposal.kind === "merge_duplicate"
              ? "dream_duplicate"
              : "dream_outdated",
          dreamRunId: runId,
          dreamProposalId: proposal.id,
          rationale: proposal.payload.rationale,
          ...lensMetadata,
        });
      }
    }
    if (proposal.kind === "link_memories") {
      const { sourceId, targetId, relationship, weight, rationale } =
        proposal.payload;
      const source = this.readMemoryRecord(sourceId);
      const target = this.readMemoryRecord(targetId);
      if (
        !source ||
        !target ||
        source.status !== "active" ||
        !source.isLatest ||
        target.status !== "active" ||
        !target.isLatest
      ) {
        return undefined;
      }
      const existingEdge = this.readEdgeRow(sourceId, relationship, targetId);
      // Replacing an edge would hide it from the other lenses that show it.
      if (existingEdge && run.nonDestructive) {
        return undefined;
      }
      this.upsertEdgeSync(
        {
          sourceId,
          targetId,
          relationship,
          weight,
          metadata: {
            origin: "dream_weaver",
            dreamRunId: runId,
            dreamProposalId: proposal.id,
            rationale,
            ...lensMetadata,
          },
        },
        undefined,
        dreamArchive,
      );
      return {
        rollback: {
          kind: "link_memories",
          edgeKey: { sourceId, relationship, targetId },
          previousEdge: existingEdge ? rowToEdge(existingEdge) : null,
        },
      };
    }

    if (proposal.kind === "merge_duplicate") {
      const { keepId, duplicateId, mergedTags, mergedEntityIds, rationale } =
        proposal.payload;
      const keep = this.readMemoryRecord(keepId);
      const duplicate = this.readMemoryRecord(duplicateId);
      if (
        !keep ||
        !duplicate ||
        !isCurrentAt(keep, now) ||
        duplicate.status !== "active" ||
        !duplicate.isLatest
      ) {
        return undefined;
      }
      // A merge across a lens boundary would either show one lens what only
      // the other may see, or drop the fact from one of them.
      const scopes = this.readLensScopes().map(({ lens, scope }) => ({
        lens,
        inside: scope.has(keep.id),
        crosses: scope.has(keep.id) !== scope.has(duplicate.id),
      }));
      if (scopes.some(({ crosses }) => crosses)) {
        return undefined;
      }
      const existingEdge = this.readEdgeRow(keepId, "replaces", duplicateId);
      const rollback: DreamProposalRollback = {
        kind: "merge_duplicate",
        keepSnapshot: {
          id: keep.id,
          tags: keep.tags,
          entityIds: keep.entityIds,
          metadata: keep.metadata,
          updatedAt: keep.updatedAt,
        },
        // Merge updates tags, entities, and metadata without bumping
        // updated_at, so the guard compares against the unchanged timestamp.
        keepAfterUpdatedAt: keep.updatedAt,
        duplicateSnapshot: {
          id: duplicate.id,
          status: duplicate.status,
          isLatest: duplicate.isLatest,
          validUntil: duplicate.validUntil ?? null,
          supersededAt: duplicate.supersededAt ?? null,
          updatedAt: duplicate.updatedAt,
        },
        edgeKey: {
          sourceId: keepId,
          relationship: "replaces",
          targetId: duplicateId,
        },
        previousEdge: existingEdge ? rowToEdge(existingEdge) : null,
      };

      const nextTags = mergeUnique([
        ...keep.tags,
        ...duplicate.tags,
        ...mergedTags,
      ]).slice(0, 50);
      const nextEntities = mergeUnique([
        ...keep.entityIds,
        ...duplicate.entityIds,
        ...mergedEntityIds,
      ]).slice(0, 50);
      const nextMetadata = {
        ...keep.metadata,
        dreamMerge: {
          dreamRunId: runId,
          dreamProposalId: proposal.id,
          mergedFromId: duplicate.id,
          mergedAt: now,
          rationale,
        },
      };

      this.archiveMemory(keep.id, dreamArchive.cause, dreamArchive.refId);
      this.sqlState.storage.sql.exec(
        `update memories
         set tags_json = ?, entity_ids_json = ?, metadata_json = ?
         where id = ?`,
        JSON.stringify(nextTags),
        JSON.stringify(nextEntities),
        JSON.stringify(nextMetadata),
        keep.id,
      );
      this.upsertTags(keep.id, nextTags);
      this.upsertEntities(keep.id, nextEntities);
      this.syncFts5Memory(keep.id, keep.content, nextTags);
      // The merged tags must not move the kept memory into or out of a lens.
      for (const { lens, inside } of scopes) {
        if (this.lensScopeView(lens).has(keep.id) !== inside) {
          this.writeLensAssignment(lens.id, keep.id, inside ? 1 : 0, now);
        }
      }

      this.invalidateMemoryShares(duplicate.id);
      this.supersedeForDream(duplicate, now, dreamArchive);

      this.upsertEdgeSync(
        {
          sourceId: keep.id,
          targetId: duplicate.id,
          relationship: "replaces",
          weight: 0.9,
          metadata: {
            origin: "dream_merge",
            dreamRunId: runId,
            dreamProposalId: proposal.id,
            rationale,
          },
        },
        undefined,
        dreamArchive,
      );

      return {
        rollback,
        supersededMemoryId: duplicate.id,
        updatedMemoryId: keep.id,
      };
    }

    if (proposal.kind === "supersede_outdated") {
      const { newerId, outdatedId, rationale } = proposal.payload;
      const newer = this.readMemoryRecord(newerId);
      const outdated = this.readMemoryRecord(outdatedId);
      if (
        !newer ||
        !outdated ||
        !isCurrentAt(newer, now) ||
        outdated.status !== "active" ||
        !outdated.isLatest
      ) {
        return undefined;
      }
      const existingEdge = this.readEdgeRow(newerId, "updates", outdatedId);
      const rollback: DreamProposalRollback = {
        kind: "supersede_outdated",
        outdatedSnapshot: {
          id: outdated.id,
          status: outdated.status,
          isLatest: outdated.isLatest,
          validUntil: outdated.validUntil ?? null,
          supersededAt: outdated.supersededAt ?? null,
          updatedAt: outdated.updatedAt,
        },
        edgeKey: {
          sourceId: newerId,
          relationship: "updates",
          targetId: outdatedId,
        },
        previousEdge: existingEdge ? rowToEdge(existingEdge) : null,
      };

      this.invalidateMemoryShares(outdated.id);
      this.supersedeForDream(outdated, now, dreamArchive);

      this.upsertEdgeSync(
        {
          sourceId: newer.id,
          targetId: outdated.id,
          relationship: "updates",
          weight: 1,
          metadata: {
            origin: "dream_supersede",
            dreamRunId: runId,
            dreamProposalId: proposal.id,
            rationale,
          },
        },
        undefined,
        dreamArchive,
      );

      return {
        rollback,
        supersededMemoryId: outdated.id,
      };
    }

    // distill_procedure
    const { sourceIds, content, tags, importance, confidence, rationale } =
      proposal.payload;
    // The text was written from every source, so it still holds what a source
    // forgotten since then said.
    const hasAllSources = sourceIds.every((id) => {
      const record = this.readMemoryRecord(id);
      return record !== undefined && record.status !== "forgotten";
    });
    if (sourceIds.length === 0 || !hasAllSources) {
      return undefined;
    }

    const signals = extractMemorySignals(content);
    const created = this.insertParsedMemory(
      CreateMemorySchema.parse({
        content,
        source: "dream-engine",
        type: "procedure",
        tags: mergeUnique([...tags, ...signals.tags]).slice(0, 50),
        entityIds: signals.entityIds.slice(0, 50),
        importance,
        confidence,
        metadata: {
          origin: "dream_distill",
          dreamRunId: runId,
          dreamProposalId: proposal.id,
          sourceIds,
          rationale,
          ...lensMetadata,
        },
      }),
    );

    this.inheritLensScope(created.id, sourceIds, now, run.lens);

    const createdEdges: DreamEdgeKey[] = [];
    for (const sourceId of sourceIds) {
      this.upsertEdgeSync({
        sourceId: created.id,
        targetId: sourceId,
        relationship: "derived_from",
        weight: 0.78,
        metadata: {
          origin: "dream_distill",
          dreamRunId: runId,
          dreamProposalId: proposal.id,
          ...lensMetadata,
        },
      });
      createdEdges.push({
        sourceId: created.id,
        relationship: "derived_from",
        targetId: sourceId,
      });
    }

    return {
      rollback: {
        kind: "distill_procedure",
        createdMemoryId: created.id,
        createdEdges,
      },
      createdMemoryId: created.id,
    };
  }

  /**
   * Records that one memory stands in for another without changing either: an
   * edge between them, and the applied proposal, which consolidated lenses read.
   */
  private markRedundantForDream(
    [redundantId, standInId]: RedundantPair,
    now: string,
    metadata: Record<string, unknown>,
  ) {
    const redundant = this.readMemoryRecord(redundantId);
    const standIn = this.readMemoryRecord(standInId);
    if (
      !standIn ||
      !isCurrentAt(standIn, now) ||
      redundant?.status !== "active" ||
      !redundant.isLatest
    ) {
      return undefined;
    }
    const edgeKey: DreamEdgeKey = {
      sourceId: standInId,
      relationship: "relates_to",
      targetId: redundantId,
    };
    // An edge already there stays as it is; the undo then leaves it alone too.
    if (!this.readEdgeRow(standInId, edgeKey.relationship, redundantId)) {
      this.upsertEdgeSync({ ...edgeKey, weight: 0.9, metadata });
    }
    return {
      rollback: {
        kind: "link_memories" as const,
        edgeKey,
        previousEdge: null,
      },
    };
  }

  /** Ends a memory now, archiving a later expiry that this replaces. */
  private supersedeForDream(
    memory: MemoryRecord,
    now: string,
    archive: { cause: GraphRevisionCause; refId: string },
  ) {
    if (memory.validUntil && memory.validUntil > now) {
      this.archiveMemory(memory.id, archive.cause, archive.refId);
    }
    this.sqlState.storage.sql.exec(
      `update memories
       set status = 'superseded', is_latest = 0, valid_until = min(coalesce(valid_until, ?), ?), superseded_at = ?, updated_at = ?
       where id = ?`,
      now,
      now,
      now,
      now,
      memory.id,
    );
  }

  /**
   * Whether an update replaced this memory. Dreams only retire a memory that
   * has no newer version, so one found while undoing a dream came afterwards.
   */
  private hasReplacement(id: string) {
    return (
      this.sqlState.storage.sql
        .exec(`select 1 from memories where supersedes_id = ? limit 1`, id)
        .toArray().length > 0
    );
  }

  private revertSingleDreamProposal(
    rollback: DreamProposalRollback,
    proposalId: string,
  ): {
    restoredMemoryId?: string;
    deletedMemoryId?: string;
    updatedMemoryId?: string;
  } {
    if (rollback.kind === "link_memories") {
      this.restoreOrDeleteEdge(
        rollback.edgeKey,
        rollback.previousEdge,
        proposalId,
      );
      return {};
    }

    if (rollback.kind === "merge_duplicate") {
      this.restoreOrDeleteEdge(
        rollback.edgeKey,
        rollback.previousEdge,
        proposalId,
      );

      const keep = this.readMemoryRecord(rollback.keepSnapshot.id);
      let updatedKeepId: string | undefined;
      if (
        keep &&
        keep.status !== "forgotten" &&
        (rollback.keepAfterUpdatedAt === undefined ||
          keep.updatedAt === rollback.keepAfterUpdatedAt) &&
        !this.handDownKeepSnapshot(keep, rollback.keepSnapshot, proposalId)
      ) {
        // Merges no longer bump updated_at, so only restore the snapshot
        // timestamp for legacy rollbacks that recorded a newer applied value.
        // Current merges keep updated_at untouched (the guard above proves it
        // still matches keepAfterUpdatedAt).
        this.archiveMemory(keep.id, "dream_revert", proposalId);
        const restoreUpdatedAt =
          rollback.keepAfterUpdatedAt === undefined ||
          rollback.keepAfterUpdatedAt !== rollback.keepSnapshot.updatedAt;
        if (restoreUpdatedAt) {
          this.sqlState.storage.sql.exec(
            `update memories
             set tags_json = ?, entity_ids_json = ?, metadata_json = ?, updated_at = ?
             where id = ?`,
            JSON.stringify(rollback.keepSnapshot.tags),
            JSON.stringify(rollback.keepSnapshot.entityIds),
            JSON.stringify(rollback.keepSnapshot.metadata),
            rollback.keepSnapshot.updatedAt,
            keep.id,
          );
        } else {
          this.sqlState.storage.sql.exec(
            `update memories
             set tags_json = ?, entity_ids_json = ?, metadata_json = ?
             where id = ?`,
            JSON.stringify(rollback.keepSnapshot.tags),
            JSON.stringify(rollback.keepSnapshot.entityIds),
            JSON.stringify(rollback.keepSnapshot.metadata),
            keep.id,
          );
        }
        this.upsertTags(keep.id, rollback.keepSnapshot.tags);
        this.upsertEntities(keep.id, rollback.keepSnapshot.entityIds);
        this.syncFts5Memory(keep.id, keep.content, rollback.keepSnapshot.tags);
        updatedKeepId = keep.id;
      }

      const duplicate = this.readMemoryRecord(rollback.duplicateSnapshot.id);
      let restoredDuplicateId: string | undefined;
      if (
        duplicate &&
        duplicate.status !== "forgotten" &&
        !this.hasReplacement(duplicate.id)
      ) {
        this.sqlState.storage.sql.exec(
          `update memories
           set status = ?, is_latest = ?, valid_until = ?, superseded_at = ?, updated_at = ?
           where id = ?`,
          rollback.duplicateSnapshot.status,
          rollback.duplicateSnapshot.isLatest ? 1 : 0,
          rollback.duplicateSnapshot.validUntil,
          rollback.duplicateSnapshot.supersededAt,
          rollback.duplicateSnapshot.updatedAt,
          duplicate.id,
        );
        if (rollback.duplicateSnapshot.status !== "forgotten") {
          this.syncFts5Memory(duplicate.id, duplicate.content, duplicate.tags);
        }
        restoredDuplicateId = duplicate.id;
      }

      return {
        restoredMemoryId: restoredDuplicateId,
        updatedMemoryId: updatedKeepId,
      };
    }

    if (rollback.kind === "supersede_outdated") {
      this.restoreOrDeleteEdge(
        rollback.edgeKey,
        rollback.previousEdge,
        proposalId,
      );

      const outdated = this.readMemoryRecord(rollback.outdatedSnapshot.id);
      let restoredOutdatedId: string | undefined;
      if (
        outdated &&
        outdated.status !== "forgotten" &&
        !this.hasReplacement(outdated.id)
      ) {
        this.sqlState.storage.sql.exec(
          `update memories
           set status = ?, is_latest = ?, valid_until = ?, superseded_at = ?, updated_at = ?
           where id = ?`,
          rollback.outdatedSnapshot.status,
          rollback.outdatedSnapshot.isLatest ? 1 : 0,
          rollback.outdatedSnapshot.validUntil,
          rollback.outdatedSnapshot.supersededAt,
          rollback.outdatedSnapshot.updatedAt,
          outdated.id,
        );
        if (rollback.outdatedSnapshot.status !== "forgotten") {
          this.syncFts5Memory(outdated.id, outdated.content, outdated.tags);
        }
        restoredOutdatedId = outdated.id;
      }

      return {
        restoredMemoryId: restoredOutdatedId,
      };
    }

    // distill_procedure: the procedure is soft-forgotten, never deleted, so its
    // text and its derived_from provenance survive the undo. Edges of a
    // forgotten memory are hidden from every graph read.
    const createdId = rollback.createdMemoryId;
    if (!this.readRevertibleProcedure(createdId, proposalId)) {
      return {};
    }
    this.invalidateMemoryShares(createdId);
    this.markMemoryForgottenSync(
      createdId,
      DREAM_REVERT_FORGET_REASON,
      new Date().toISOString(),
    );

    return {
      deletedMemoryId: createdId,
    };
  }

  /**
   * The procedure a distill proposal created, unless it is already forgotten or
   * something outside the run has replaced it since.
   */
  private readRevertibleProcedure(createdId: string, proposalId: string) {
    const hasExternalSupersession = this.sqlState.storage.sql
      .exec<EdgeRow>(
        `select * from edges where target_id = ? and relationship = 'updates'`,
        createdId,
      )
      .toArray()
      .some(
        (edgeRow) =>
          readDreamProposalId(rowToEdge(edgeRow).metadata) !== proposalId,
      );
    if (hasExternalSupersession) {
      return undefined;
    }
    const created = this.readMemoryRecord(createdId);
    return created?.status === "forgotten" ? undefined : created;
  }

  /**
   * Undoing a merge under a newer one into the same memory must not drop what
   * the newer one added. The newer merge takes over the older snapshot instead,
   * so undoing it later restores the memory from before both. Returns whether a
   * newer merge did.
   */
  private handDownKeepSnapshot(
    keep: MemoryRecord,
    snapshot: DreamKeepSnapshot,
    proposalId: string,
  ): boolean {
    const seen = new Set<string>();
    let newerId = readDreamProposalId(keep.metadata.dreamMerge);
    while (newerId && newerId !== proposalId && !seen.has(newerId)) {
      seen.add(newerId);
      const row = this.sqlState.storage.sql
        .exec<DreamProposalRow>(
          `select * from dream_proposals where id = ? and status = 'applied'`,
          newerId,
        )
        .toArray()[0];
      const newer = row && parseDreamRollback(row);
      if (newer?.kind !== "merge_duplicate") {
        return false;
      }
      const olderId = readDreamProposalId(
        newer.keepSnapshot.metadata.dreamMerge,
      );
      if (olderId === proposalId) {
        this.sqlState.storage.sql.exec(
          `update dream_proposals set rollback_json = ? where id = ?`,
          JSON.stringify({ ...newer, keepSnapshot: snapshot }),
          newerId,
        );
        return true;
      }
      newerId = olderId;
    }
    return false;
  }

  private restoreOrDeleteEdge(
    edgeKey: DreamEdgeKey,
    previousEdge: ReturnType<typeof rowToEdge> | null,
    proposalId: string,
  ) {
    const currentEdgeRow = this.readEdgeRow(
      edgeKey.sourceId,
      edgeKey.relationship,
      edgeKey.targetId,
    );
    if (!currentEdgeRow) {
      return;
    }
    const currentMetadata = rowToEdge(currentEdgeRow).metadata;
    if (readDreamProposalId(currentMetadata) !== proposalId) {
      return;
    }
    this.archiveEdge(currentEdgeRow, "dream_revert", proposalId);
    if (previousEdge) {
      this.insertEdge({
        ...previousEdge,
        relationship: normalizeGraphRelationship(previousEdge.relationship),
      });
      return;
    }
    this.sqlState.storage.sql.exec(
      `delete from edges where source_id = ? and relationship = ? and target_id = ?`,
      edgeKey.sourceId,
      edgeKey.relationship,
      edgeKey.targetId,
    );
  }
}

type MemoryPluginRow = {
  id: string;
  name: string;
  description: string | null;
  runtime: string;
  endpoint_url: string | null;
  worker_script: string | null;
  hooks_json: string;
  enabled: number;
  signing_secret: string;
  timeout_ms: number;
  last_invoked_at: string | null;
  last_status: string | null;
  last_error: string | null;
  failure_count: number;
  created_at: string;
  updated_at: string;
};

export type PluginRestorePlan = {
  /** Plugins whose config/enabled state was set back to the snapshot. */
  restored: string[];
  /** Plugins created after the snapshot, now disabled (not deleted). */
  disabled: string[];
  unchanged: string[];
  /** Snapshot plugins deleted since; not recreated because secrets are gone. */
  pluginsNotRestored: Array<{ id: string; name: string }>;
};

export type GraphSnapshotRecord = {
  id: string;
  label: string | null;
  reason: "manual" | "auto";
  /** Operation that caused an automatic snapshot, e.g. `import_replace`. */
  trigger: string | null;
  r2Key: string;
  memoryCount: number;
  edgeCount: number;
  bytes: number;
  /** Graph fingerprint when the snapshot was taken (debounce guard). */
  graphVersion?: string | null;
  createdAt: string;
};

type GraphSnapshotRow = {
  id: string;
  label: string | null;
  reason: string;
  trigger: string | null;
  r2_key: string;
  memory_count: number;
  edge_count: number;
  bytes: number;
  graph_version: string | null;
  created_at: string;
};

function rowToGraphSnapshot(row: GraphSnapshotRow): GraphSnapshotRecord {
  return {
    id: row.id,
    label: row.label,
    reason: row.reason === "auto" ? "auto" : "manual",
    trigger: row.trigger,
    r2Key: row.r2_key,
    memoryCount: Number(row.memory_count),
    edgeCount: Number(row.edge_count),
    bytes: Number(row.bytes),
    graphVersion: row.graph_version,
    createdAt: row.created_at,
  };
}

export type GraphSandboxRecord = {
  id: string;
  name: string;
  seededMemoryCount: number;
  seededEdgeCount: number;
  /** `exportedAt` of the parent graph the sandbox was seeded from. */
  forkedAt: string | null;
  createdAt: string;
};

type GraphSandboxRow = {
  id: string;
  name: string;
  seeded_memory_count: number;
  seeded_edge_count: number;
  forked_at: string | null;
  created_at: string;
};

function rowToGraphSandbox(row: GraphSandboxRow): GraphSandboxRecord {
  return {
    id: row.id,
    name: row.name,
    seededMemoryCount: Number(row.seeded_memory_count),
    seededEdgeCount: Number(row.seeded_edge_count),
    forkedAt: row.forked_at,
    createdAt: row.created_at,
  };
}

/** Internal plugin shape including the signing secret. */
export type StoredPlugin = {
  id: string;
  name: string;
  description?: string;
  runtime: "webhook" | "dynamic_worker";
  endpointUrl?: string;
  workerScript?: string;
  hooks: PluginHook[];
  enabled: boolean;
  signingSecret: string;
  timeoutMs: number;
  failureCount: number;
};

function parsePluginHooks(value: string): PluginHook[] {
  const raw = parseJson<unknown[]>(value, []);
  return Array.isArray(raw)
    ? raw.flatMap((hook) => {
        const parsed = PluginHookSchema.safeParse(hook);
        return parsed.success ? [parsed.data] : [];
      })
    : [];
}

function rowToStoredPlugin(row: MemoryPluginRow): StoredPlugin {
  return {
    id: row.id,
    name: row.name,
    ...(row.description ? { description: row.description } : {}),
    runtime: row.runtime === "dynamic_worker" ? "dynamic_worker" : "webhook",
    ...(row.endpoint_url ? { endpointUrl: row.endpoint_url } : {}),
    ...(row.worker_script ? { workerScript: row.worker_script } : {}),
    hooks: parsePluginHooks(row.hooks_json),
    enabled: Boolean(row.enabled),
    signingSecret: row.signing_secret,
    timeoutMs: Math.min(
      PLUGIN_LIMITS.maxTimeoutMs,
      Math.max(PLUGIN_LIMITS.minTimeoutMs, Number(row.timeout_ms)),
    ),
    failureCount: Number(row.failure_count ?? 0),
  };
}

function rowToPluginRecord(row: MemoryPluginRow): PluginRecord {
  const stored = rowToStoredPlugin(row);
  const lastStatus = PluginOutcomeStatusSchema.safeParse(row.last_status);
  const secretHint = pluginSecretHint(row.signing_secret);
  return {
    id: stored.id,
    name: stored.name,
    ...(stored.description ? { description: stored.description } : {}),
    runtime: stored.runtime,
    ...(stored.endpointUrl ? { endpointUrl: stored.endpointUrl } : {}),
    ...(stored.workerScript ? { workerScript: stored.workerScript } : {}),
    hooks: stored.hooks,
    enabled: stored.enabled,
    hasSigningSecret: Boolean(row.signing_secret),
    ...(secretHint ? { secretHint } : {}),
    timeoutMs: stored.timeoutMs,
    ...(row.last_invoked_at ? { lastInvokedAt: row.last_invoked_at } : {}),
    ...(lastStatus.success ? { lastStatus: lastStatus.data } : {}),
    ...(row.last_error ? { lastError: row.last_error } : {}),
    failureCount: stored.failureCount,
    sdkVersion: PLUGIN_SDK_VERSION,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

type DreamRunRow = {
  id: string;
  status: string;
  use_ai: number;
  ai_used: number;
  ai_model: string | null;
  ai_fallback_reason: string | null;
  analyzed_memory_count: number;
  created_at: string;
  applied_at: string | null;
  reverted_at: string | null;
  lens_id: string | null;
  non_destructive: number;
};

type DreamProposalRow = {
  id: string;
  run_id: string;
  kind: string;
  status: string;
  origin: string;
  confidence: number;
  summary: string;
  payload_json: string;
  rollback_json: string | null;
  created_at: string;
  applied_at: string | null;
  reverted_at: string | null;
};

type DreamEdgeKey = {
  sourceId: string;
  relationship: string;
  targetId: string;
};

export type DedupeScope = {
  /** Only a memory this lens shows counts, so a hidden one is never revealed. */
  lens?: string;
};

/** A live read at `now` would return this memory. */
function isCurrentAt(memory: MemoryRecord, now: string) {
  return (
    memory.status === "active" &&
    isVisibleAtTime(memory, {
      includeHistorical: false,
      includeForgotten: false,
      now,
    })
  );
}

/** Teammates see a memory only while the owner's own reads would return it. */
function isShareable(memory: MemoryRecord) {
  return memory.isLatest && isCurrentAt(memory, new Date().toISOString());
}

/**
 * The SQL form of `isVisibleAtTime`, for reads with a row limit: rows filtered
 * out only afterwards would use the limit up and hide the ones asked for. It
 * leaves forgotten memories and historical reads to the caller.
 */
function temporalVisibilitySql(
  alias: string,
  options: { includeHistorical: boolean; now: string; asOf?: string },
): { sql: string; bindings: string[] } {
  if (options.asOf !== undefined) {
    return {
      sql: `and coalesce(${alias}.valid_from, ${alias}.created_at) <= ?
        and coalesce(${alias}.valid_until, ${alias}.superseded_at, '9999') > ?`,
      bindings: [options.asOf, options.asOf],
    };
  }
  if (options.includeHistorical) return { sql: "", bindings: [] };
  return {
    sql: `and ((${alias}.status = 'active' and ${alias}.is_latest = 1)
          or (${alias}.status = 'superseded' and ${alias}.valid_until is not null))
        and (${alias}.valid_from is null or ${alias}.valid_from <= ?)
        and (${alias}.valid_until is null or ${alias}.valid_until > ?)`,
    bindings: [options.now, options.now],
  };
}

export type GraphRevisionCause =
  | "supersede"
  | "edge_update"
  | "import_overwrite"
  | "import_semantic_merge"
  | "import_edge"
  | "dream_apply"
  | "dream_revert";

type GraphRevisionRow = {
  id: number;
  kind: string;
  memory_id: string;
  target_id: string | null;
  relationship: string | null;
  cause: string;
  ref_id: string | null;
  record_json: string;
  created_at: string;
};

export type GraphRevision = {
  id: number;
  cause: GraphRevisionCause;
  /** The dream proposal or newer memory that caused the change. */
  refId?: string;
  archivedAt: string;
} & (
  | { kind: "memory"; record: MemoryRecord }
  | { kind: "edge"; record: ReturnType<typeof rowToEdge> }
);

export type MemoryHistory = {
  current: MemoryRecord;
  raw: MemoryRecord;
  revisions: GraphRevision[];
  truncated: boolean;
};

const DREAM_REVERT_FORGET_REASON = "dream_reverted";
const LENS_GRAPH_EDGE_LIMIT = 5_000;
const LENS_PREVIEW_SAMPLE = 10;
const LENS_HIDDEN_LIMIT = 200;
/** Drops edges a dream derived inside another lens. Binds the lens id once. */
const LENS_EDGE_SQL = `and ifnull(json_extract(e.metadata_json, '$.dreamLens') = ?, 1)`;
const MEMORY_HISTORY_DEFAULT_LIMIT = 50;
const MEMORY_HISTORY_MAX_LIMIT = 200;

function rowToGraphRevision(row: GraphRevisionRow): GraphRevision {
  return {
    id: row.id,
    kind: row.kind,
    cause: row.cause,
    refId: row.ref_id ?? undefined,
    archivedAt: row.created_at,
    record: parseJson<unknown>(row.record_json, {}),
  } as GraphRevision;
}

/** Takes off the tags and entities that background extraction added. */
function withoutExtractedSignals(memory: MemoryRecord): MemoryRecord {
  const extraction = memory.metadata.extraction;
  if (!isRecord(extraction)) return memory;
  const addedTags = new Set(readStringArray(extraction.addedTags));
  const addedEntityIds = new Set(readStringArray(extraction.addedEntityIds));
  return {
    ...memory,
    tags: memory.tags.filter((tag) => !addedTags.has(tag)),
    entityIds: memory.entityIds.filter((id) => !addedEntityIds.has(id)),
  };
}

function edgeRowChanges(
  row: EdgeRow,
  next: {
    weight: number;
    metadata: Record<string, unknown>;
    validFrom?: string | null;
    validUntil?: string | null;
  },
) {
  return (
    row.weight !== next.weight ||
    row.metadata_json !== JSON.stringify(next.metadata) ||
    parseIsoMs(row.valid_from ?? undefined) !==
      parseIsoMs(next.validFrom ?? undefined) ||
    parseIsoMs(row.valid_until ?? undefined) !==
      parseIsoMs(next.validUntil ?? undefined)
  );
}

type LensRow = {
  id: string;
  rules_json: string;
  created_at: string;
  updated_at: string;
};

type LensRules = LensInput & { id: string };

type LensAssignmentRow = {
  lens_id: string;
  memory_id: string;
  included: number;
  created_at: string;
  derived: number;
};

function rowToLens(row: LensRow): Lens {
  return {
    ...LensInputSchema.parse(parseJson<unknown>(row.rules_json, {})),
    id: row.id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** A lens as an SQL condition and a per-memory check. */
type LensView = {
  /** Undefined when everything is read. */
  lensId?: string;
  /** Condition on a table named `memories`, starting with `and`. */
  sql: string;
  sqlFor: (alias: string) => string;
  bindings: string[];
  has: (memoryId: string) => boolean;
  markIncluded: (memoryId: string) => void;
  preload: (ids: readonly string[]) => void;
};

const NO_LENS: LensView = {
  sql: "",
  sqlFor: () => "",
  bindings: [],
  has: () => true,
  markIncluded: () => {},
  preload: () => {},
};

/** A redundant memory, the one that stands in for it, and why. */
type RedundantPair = [
  redundantId: string,
  standInId: string,
  reason: LensHiddenReason,
];

function redundantPair(proposal: DreamProposal): RedundantPair[] {
  if (proposal.kind === "merge_duplicate") {
    return [
      [proposal.payload.duplicateId, proposal.payload.keepId, "duplicate"],
    ];
  }
  if (proposal.kind === "supersede_outdated") {
    return [
      [proposal.payload.outdatedId, proposal.payload.newerId, "outdated"],
    ];
  }
  return [];
}

function dreamProposalMemoryIds(proposal: DreamProposal): string[] {
  if (proposal.kind === "link_memories") {
    return [proposal.payload.sourceId, proposal.payload.targetId];
  }
  if (proposal.kind === "distill_procedure") return proposal.payload.sourceIds;
  return redundantPair(proposal).flatMap(([id, standInId]) => [id, standInId]);
}

type DreamKeepSnapshot = Pick<
  MemoryRecord,
  "entityIds" | "id" | "metadata" | "tags" | "updatedAt"
>;

type DreamProposalRollback =
  | {
      kind: "link_memories";
      edgeKey: DreamEdgeKey;
      previousEdge: ReturnType<typeof rowToEdge> | null;
    }
  | {
      kind: "merge_duplicate";
      keepSnapshot: DreamKeepSnapshot;
      keepAfterUpdatedAt?: string;
      duplicateSnapshot: {
        id: string;
        status: MemoryRecord["status"];
        isLatest: boolean;
        validUntil: string | null;
        supersededAt: string | null;
        updatedAt: string;
      };
      edgeKey: DreamEdgeKey;
      previousEdge: ReturnType<typeof rowToEdge> | null;
    }
  | {
      kind: "supersede_outdated";
      outdatedSnapshot: {
        id: string;
        status: MemoryRecord["status"];
        isLatest: boolean;
        validUntil: string | null;
        supersededAt: string | null;
        updatedAt: string;
      };
      edgeKey: DreamEdgeKey;
      previousEdge: ReturnType<typeof rowToEdge> | null;
    }
  | {
      kind: "distill_procedure";
      createdMemoryId: string;
      createdEdges: DreamEdgeKey[];
    };

function parseDreamRollback(
  row: Pick<DreamProposalRow, "rollback_json">,
): DreamProposalRollback | undefined {
  return row.rollback_json
    ? parseJson<DreamProposalRollback | undefined>(row.rollback_json, undefined)
    : undefined;
}

function readDreamProposalId(metadata: unknown): string | undefined {
  return isRecord(metadata) && typeof metadata.dreamProposalId === "string"
    ? metadata.dreamProposalId
    : undefined;
}

function rowToDreamProposal(row: DreamProposalRow): DreamProposal {
  return DreamProposalSchema.parse({
    id: row.id,
    runId: row.run_id,
    kind: row.kind,
    status: row.status,
    origin: row.origin,
    confidence: row.confidence,
    summary: row.summary,
    payload: parseJson(row.payload_json, {}),
    rollback: row.rollback_json
      ? parseJson<Record<string, unknown> | undefined>(
          row.rollback_json,
          undefined,
        )
      : undefined,
    createdAt: row.created_at,
    appliedAt: row.applied_at ?? undefined,
    revertedAt: row.reverted_at ?? undefined,
  });
}

function isRowVisibleAtTime(
  row: MemoryRow,
  options: TemporalVisibilityOptions,
): boolean {
  return isVisibleAtTime(
    {
      status: row.status as MemoryRecord["status"],
      isLatest: row.is_latest === 1,
      validFrom: row.valid_from ?? undefined,
      validUntil: row.valid_until ?? undefined,
      supersededAt: row.superseded_at ?? undefined,
      createdAt: row.created_at,
    } as MemoryRecord,
    options,
  );
}

type MemoryRow = {
  id: string;
  content: string;
  source: string;
  conversation_id: string | null;
  tags_json: string;
  metadata_json: string;
  type: string;
  status: string;
  is_latest: number;
  confidence: number;
  importance: number;
  valid_from: string | null;
  valid_until: string | null;
  superseded_at: string | null;
  supersedes_id: string | null;
  access_count: number | null;
  last_accessed_at: string | null;
  utility_q: number | null;
  entity_ids_json: string;
  forgotten_at: string | null;
  forget_reason: string | null;
  created_at: string;
  updated_at: string;
};

type EdgeRow = {
  source_id: string;
  target_id: string;
  relationship: string;
  weight: number;
  metadata_json: string;
  valid_from: string | null;
  valid_until: string | null;
  created_at: string;
  updated_at: string;
};

type RateLimitBucketRow = {
  key: string;
  count: number;
  reset_at: number;
};

type IngestionJobRow = {
  source_id: string;
  status: string;
  input_json: string;
  metadata_json: string;
  result_json: string | null;
  error_json: string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
};

function rowToMemory(row: MemoryRow): MemoryRecord {
  return {
    id: row.id,
    content: row.content,
    source: row.source,
    conversationId: row.conversation_id ?? undefined,
    tags: parseJson(row.tags_json, []),
    metadata: parseJson(row.metadata_json, {}),
    type: parseMemoryType(row.type),
    status: parseMemoryStatus(row.status),
    isLatest: Boolean(row.is_latest),
    confidence: row.confidence,
    importance: row.importance,
    validFrom: row.valid_from ?? undefined,
    validUntil: row.valid_until ?? undefined,
    supersededAt: row.superseded_at ?? undefined,
    supersedesId: row.supersedes_id ?? undefined,
    accessCount: row.access_count ?? 0,
    lastAccessedAt: row.last_accessed_at ?? undefined,
    utilityQ: row.utility_q ?? row.importance ?? 0.5,
    entityIds: parseJson(row.entity_ids_json, []),
    forgottenAt: row.forgotten_at ?? undefined,
    forgetReason: row.forget_reason ?? undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function rowToEdge(row: EdgeRow) {
  return {
    sourceId: row.source_id,
    targetId: row.target_id,
    relationship: row.relationship,
    weight: row.weight,
    metadata: parseJson(row.metadata_json, {}),
    ...(row.valid_from ? { validFrom: row.valid_from } : {}),
    ...(row.valid_until ? { validUntil: row.valid_until } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function assertNoDanglingEdges(
  graphExport: GraphExportPayload,
  allowedMemoryIds: Set<string>,
) {
  const danglingEdges = graphExport.edges.filter(
    (edge) =>
      !allowedMemoryIds.has(edge.sourceId) ||
      !allowedMemoryIds.has(edge.targetId),
  );
  if (danglingEdges.length > 0) {
    throw new Error("graph_export_contains_dangling_edges");
  }
}

function assertUniqueMemoryIds(graphExport: GraphExportPayload) {
  const ids = new Set(graphExport.memories.map((memory) => memory.id));
  if (ids.size !== graphExport.memories.length) {
    throw new Error("graph_export_contains_duplicate_memory_ids");
  }
}

function limitPreviewIds(ids: string[]) {
  return ids.slice(0, IMPORT_PREVIEW_DETAIL_LIMIT);
}

function getDuplicateMemoryDiffs(
  incomingMemories: ImportMemory[],
  existingMemoryById: Map<string, ImportMemory>,
) {
  return incomingMemories.flatMap((incoming) => {
    const existing = existingMemoryById.get(incoming.id);
    if (!existing) {
      return [];
    }

    return [
      {
        id: incoming.id,
        fields: diffMemoryFields(existing, incoming),
      },
    ];
  });
}

function diffMemoryFields(existing: ImportMemory, incoming: ImportMemory) {
  const fields: string[] = [];
  for (const field of MEMORY_IMPORT_COMPARE_FIELDS) {
    if (
      canonicalMemoryField(field, existing[field]) !==
      canonicalMemoryField(field, incoming[field])
    ) {
      fields.push(field);
    }
  }
  return fields;
}

const MEMORY_DATE_FIELDS = new Set(["validFrom", "validUntil", "forgottenAt"]);

function canonicalMemoryField(field: string, value: unknown) {
  // Stored dates are normalized; "…00Z" and "…00.000Z" are the same moment.
  if (MEMORY_DATE_FIELDS.has(field) && typeof value === "string") {
    return JSON.stringify(normalizeIsoTimestamp(value) ?? value);
  }
  return JSON.stringify(value ?? null);
}

function mergeDuplicateMemory(
  existing: ImportMemory,
  incoming: ImportMemory,
  changedFields: string[],
  maxMemoryChars = 200_000,
): ImportMemory {
  const mergedAt = new Date().toISOString();
  const content = mergeMemoryContent(
    existing.content,
    incoming.content,
    maxMemoryChars,
  );
  const tags = mergeUnique([...existing.tags, ...incoming.tags]).slice(0, 50);
  const entityIds = mergeUnique([
    ...existing.entityIds,
    ...incoming.entityIds,
  ]).slice(0, 50);

  return {
    ...existing,
    content,
    source:
      existing.source === incoming.source
        ? existing.source
        : "openmemory-import-merge",
    conversationId: existing.conversationId ?? incoming.conversationId,
    tags,
    metadata: {
      ...existing.metadata,
      ...incoming.metadata,
      openmemoryImportMerge: {
        strategy: "semantic_merge",
        mergedAt,
        changedFields,
        existingUpdatedAt: existing.updatedAt,
        incomingUpdatedAt: incoming.updatedAt,
        existingSource: existing.source,
        incomingSource: incoming.source,
      },
    },
    type: existing.type === "fact" ? incoming.type : existing.type,
    status: existing.status,
    isLatest: existing.isLatest,
    confidence: Math.max(existing.confidence, incoming.confidence),
    importance: Math.max(existing.importance, incoming.importance),
    validFrom: earliestDate(existing.validFrom, incoming.validFrom),
    validUntil: latestDate(existing.validUntil, incoming.validUntil),
    entityIds,
    forgottenAt: existing.forgottenAt,
    forgetReason: existing.forgetReason,
    createdAt: existing.createdAt,
    updatedAt: mergedAt,
  };
}

function mergeMemoryContent(
  existingContent: string,
  incomingContent: string,
  maxMemoryChars = 200_000,
) {
  // Text that is already here, from the original or an earlier import of the
  // same file, is not added again. Stored text is never cut, even when it is
  // over the limit of a plan the tenant has since moved to.
  const separator = "\n\nImported update:\n";
  const incoming = incomingContent.trim();
  if (
    existingContent.trim() === incoming ||
    existingContent.trim().split(separator).includes(incoming) ||
    existingContent.length >= maxMemoryChars
  ) {
    return existingContent;
  }

  const merged = `${existingContent.trim()}${separator}${incoming}`;
  return merged.length <= maxMemoryChars
    ? merged
    : merged.slice(0, maxMemoryChars);
}

/** The start of both windows together. No date means no limit, so it wins. */
function earliestDate(left?: string, right?: string) {
  if (!left || !right) {
    return undefined;
  }
  const leftMs = parseIsoMs(left);
  const rightMs = parseIsoMs(right);
  if (leftMs !== undefined && rightMs !== undefined) {
    return leftMs <= rightMs ? left : right;
  }
  return left <= right ? left : right;
}

/** The end of both windows together. No date means no limit, so it wins. */
function latestDate(left?: string, right?: string) {
  if (!left || !right) {
    return undefined;
  }
  const leftMs = parseIsoMs(left);
  const rightMs = parseIsoMs(right);
  if (leftMs !== undefined && rightMs !== undefined) {
    return leftMs >= rightMs ? left : right;
  }
  return left >= right ? left : right;
}

const MEMORY_IMPORT_COMPARE_FIELDS = [
  "content",
  "source",
  "conversationId",
  "tags",
  "metadata",
  "type",
  "status",
  "isLatest",
  "confidence",
  "importance",
  "validFrom",
  "validUntil",
  "supersedesId",
  "entityIds",
  "forgottenAt",
  "forgetReason",
] as const satisfies ReadonlyArray<keyof ImportMemory>;

function rowToIngestionJob(row: IngestionJobRow) {
  return {
    sourceId: row.source_id,
    status: parseIngestionStatus(row.status),
    input: parseJson(row.input_json, {}),
    metadata: parseJson(row.metadata_json, {}),
    result: row.result_json ? parseJson(row.result_json, undefined) : undefined,
    error: row.error_json ? parseJson(row.error_json, undefined) : undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    completedAt: row.completed_at ?? undefined,
  };
}

function parseIngestionStatus(value: string) {
  if (
    value === "queued" ||
    value === "processing" ||
    value === "completed" ||
    value === "failed"
  ) {
    return value;
  }
  return "failed";
}

function summarizeIngestionResult(value: unknown) {
  if (!isRecord(value)) {
    return value;
  }

  const memories = Array.isArray(value.memories) ? value.memories : [];
  const edges = Array.isArray(value.edges) ? value.edges : [];

  return {
    sourceId: typeof value.sourceId === "string" ? value.sourceId : undefined,
    chunkCount:
      typeof value.chunkCount === "number" ? value.chunkCount : memories.length,
    memoryIds: memories
      .map((memory) =>
        isRecord(memory) && typeof memory.id === "string"
          ? memory.id
          : undefined,
      )
      .filter(Boolean),
    edgeCount: edges.length,
  };
}

function buildProfileSummary(stable: MemoryRecord[], current: MemoryRecord[]) {
  const lines = [
    ...stable.map((memory) => `- ${memory.content}`),
    ...current.map((memory) => `- Current: ${memory.content}`),
  ];
  return lines.length
    ? lines.join("\n")
    : "No durable profile has been established yet.";
}

function assembleContext(
  profileSummary: string | undefined,
  memories: SearchResult[],
) {
  const sections = [];
  if (profileSummary) {
    sections.push(`Profile\n${profileSummary}`);
  }
  if (memories.length) {
    sections.push(
      `Relevant memories\n${memories
        .map(
          (memory, index) =>
            `${index + 1}. (${memory.reason}, ${memory.score.toFixed(2)}) [${memory.id}] ${memory.content}`,
        )
        .join("\n")}`,
    );
  }
  return sections.join("\n\n");
}

function parseMemoryType(value: string): MemoryRecord["type"] {
  if (
    value === "fact" ||
    value === "preference" ||
    value === "decision" ||
    value === "episode" ||
    value === "insight" ||
    value === "profile" ||
    value === "procedure"
  ) {
    return value;
  }
  return "fact";
}

function parseMemoryStatus(value: string): MemoryRecord["status"] {
  if (
    value === "active" ||
    value === "superseded" ||
    value === "forgotten" ||
    value === "archived"
  ) {
    return value;
  }
  return "active";
}

function parseJson<T>(value: string, fallback: T): T {
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

function mergeUnique(values: string[]) {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
}

/** Adds derived values up to `cap` without changing the stored ones. */
function appendDerived(stored: string[], derived: string[], cap: number) {
  const known = new Set(stored.map((value) => value.trim()));
  const added = mergeUnique(derived).filter((value) => !known.has(value));
  return [...stored, ...added.slice(0, Math.max(0, cap - stored.length))];
}

function readStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

function extractedTagsFromMetadata(metadata: Record<string, unknown>) {
  const extraction = metadata.extraction;
  if (!extraction || typeof extraction !== "object") {
    return [];
  }
  const tags = (extraction as { tags?: unknown }).tags;
  if (!Array.isArray(tags)) {
    return [];
  }
  return tags.filter((tag): tag is string => typeof tag === "string");
}

function mergeUpdateTags(existing: string[], extracted: string[]) {
  return extracted.length > 0
    ? mergeCapped(existing, extracted, MEMORY_TAG_LIMIT)
    : existing;
}

function calculateGraphDensity(activeMemories: number, linkedPairs: number) {
  if (activeMemories <= 1) {
    return 0;
  }

  return Number(
    (linkedPairs / (activeMemories * (activeMemories - 1))).toFixed(4),
  );
}

function addColumn(
  ctx: SqlState,
  table: string,
  column: string,
  definition: string,
) {
  const existing = ctx.storage.sql
    .exec<{ name: string }>(`pragma table_info(${table})`)
    .toArray();
  if (existing.some((col) => col.name === column)) {
    return;
  }
  try {
    ctx.storage.sql.exec(
      `alter table ${table} add column ${column} ${definition}`,
    );
  } catch (error) {
    if (!String(error).toLowerCase().includes("duplicate column")) {
      throw error;
    }
  }
}

function cappedTotal(count: number) {
  return count > MEMORY_PAGE_COUNT_CAP
    ? { totalEstimate: MEMORY_PAGE_COUNT_CAP, totalIsLowerBound: true }
    : { totalEstimate: count, totalIsLowerBound: false };
}
