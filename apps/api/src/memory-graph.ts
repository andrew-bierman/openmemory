// biome-ignore lint/suspicious/noTsIgnore: Cloudflare provides this runtime-only module inside workerd.
// @ts-ignore
import { DurableObject } from "cloudflare:workers";
import {
  ContextSchema,
  CreateMemorySchema,
  createMemoryId,
  ForgetMemorySchema,
  GraphEdgeSchema,
  type GraphExportPayload,
  GraphExportPayloadSchema,
  GraphRelationshipCatalog,
  getGraphRelationshipDefinition,
  type MemoryRecord,
  type PlanUsageSnapshot,
  type SearchInput,
  type SearchResult,
  SearchSchema,
  UpdateMemorySchema,
} from "@openmemory/core";
import type { ExtractedRelationship } from "./memory-signals";
import type { RateLimitResult } from "./operational-controls";
import { clampPagination, memoryVisibilityWhere } from "./pagination";
import { nextUtcMidnightIso, utcDayKey } from "./plans";
import { isRecord } from "./utils";

const RATE_LIMIT_WINDOW_MS = 60_000;
const IMPORT_PREVIEW_DETAIL_LIMIT = 25;

type GraphImportMode = "replace" | "merge";
type GraphImportConflictPolicy = "skip" | "overwrite" | "semantic_merge";
type ImportMemory = GraphExportPayload["memories"][number];

type SearchWithSemanticIds = Partial<SearchInput> & {
  q: string;
  semanticIds?: string[];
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
  };
};
type DurableObjectRuntimeState = ConstructorParameters<
  typeof DurableObject
>[0] &
  SqlState;

export class MemoryGraph extends DurableObject<MemoryGraphEnv, unknown> {
  declare protected ctx: DurableObjectRuntimeState;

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
    const now = input.now ?? Date.now();
    const dayUtc = utcDayKey(now);
    const resetsAt = nextUtcMidnightIso(now);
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
    if (memory?.status !== "active" || !memory.isLatest)
      throw new Error("share_unavailable");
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
    if (memory?.status !== "active" || !memory.isLatest) return undefined;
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
    const grants = this.sqlState.storage.sql
      .exec<MemoryShareRow>(
        "select * from memory_shares where memory_id = ? and revoked_at is null",
        memoryId,
      )
      .toArray();
    this.sqlState.storage.sql.exec(
      "update memory_shares set revoked_at = ? where memory_id = ? and revoked_at is null",
      new Date().toISOString(),
      memoryId,
    );
    for (const grant of grants)
      this.auditMemoryShare(
        grant.share_id,
        grant.workspace_id,
        memoryId,
        "memory_invalidated",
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
       where source_id = ?`,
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

    const entityIds = mergeUnique([...memory.entityIds, ...input.entityIds]);
    const tags = mergeUnique([...memory.tags, ...input.tags]);
    const metadata = {
      ...memory.metadata,
      extraction: {
        ...(isRecord(memory.metadata.extraction)
          ? memory.metadata.extraction
          : {}),
        strategy: "deterministic-worker-v1",
        entityIds: input.entityIds,
        relationships: input.relationships,
        tags: input.tags,
      },
    };
    const now = new Date().toISOString();

    this.sqlState.storage.sql.exec(
      `update memories
       set tags_json = ?, metadata_json = ?, entity_ids_json = ?, updated_at = ?
       where id = ?`,
      JSON.stringify(tags),
      JSON.stringify(metadata),
      JSON.stringify(entityIds),
      now,
      id,
    );
    this.upsertTags(id, tags);
    this.upsertEntities(id, entityIds);

    const edges = [
      ...(await this.linkRelatedMemories(id, generation)),
      ...(await this.linkExtractedRelationships(
        id,
        input.relationships,
        generation,
      )),
    ];

    return {
      applied: true,
      edges,
      memory: this.getMemoryById(id),
    };
  }

  private get sqlState(): SqlState {
    return this.ctx as unknown as SqlState;
  }

  async createMemory(input: unknown, generation?: number) {
    this.assertIngestionGeneration(generation);
    const data = CreateMemorySchema.parse(input);
    return this.insertParsedMemory(data);
  }

  async createMemoryWithQuota(
    input: unknown,
    generation: number | undefined,
    quota: { maxMemories: number; dailyWrites: number; now?: number },
  ): Promise<
    | { ok: true; memory: MemoryRecord }
    | { ok: false; quota: WriteQuotaCheckResult }
  > {
    this.assertIngestionGeneration(generation);
    const data = CreateMemorySchema.parse(input);
    const check = await this.consumeWriteQuota({
      maxMemories: quota.maxMemories,
      dailyWrites: quota.dailyWrites,
      memoryDelta: 1,
      writeCost: 1,
      now: quota.now,
    });
    if (!check.allowed) {
      return { ok: false, quota: check };
    }
    return { ok: true, memory: this.insertParsedMemory(data) };
  }

  private insertParsedMemory(
    data: ReturnType<typeof CreateMemorySchema.parse>,
  ) {
    const now = new Date().toISOString();
    const memory: MemoryRecord = {
      id: createMemoryId(),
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
      validFrom: data.validFrom,
      validUntil: data.validUntil,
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
    return this.applyParsedMemoryUpdate(current, data, generation);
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
    const check = await this.consumeWriteQuota({
      maxMemories: quota.maxMemories,
      dailyWrites: quota.dailyWrites,
      memoryDelta: replacesActiveLatest ? 0 : 1,
      writeCost: 1,
      now: quota.now,
    });
    if (!check.allowed) {
      return { ok: false, quota: check };
    }
    return {
      ok: true,
      memory: await this.applyParsedMemoryUpdate(current, data, generation),
    };
  }

  private async applyParsedMemoryUpdate(
    current: MemoryRecord,
    data: ReturnType<typeof UpdateMemorySchema.parse>,
    generation?: number,
  ) {
    const now = new Date().toISOString();
    const next: MemoryRecord = {
      ...current,
      id: createMemoryId(),
      content: data.content,
      source: data.source,
      tags: data.tags ?? current.tags,
      metadata: { ...current.metadata, ...data.metadata },
      status: "active",
      isLatest: true,
      confidence: data.confidence ?? current.confidence,
      importance: data.importance ?? current.importance,
      validFrom: data.validFrom ?? current.validFrom,
      validUntil: data.validUntil ?? current.validUntil,
      supersedesId: data.relationship === "updates" ? current.id : undefined,
      createdAt: now,
      updatedAt: now,
    };

    this.insertMemory(next);
    this.upsertTags(next.id, next.tags);
    this.upsertEntities(next.id, next.entityIds);

    if (data.relationship === "updates") {
      this.invalidateMemoryShares(current.id);
      this.sqlState.storage.sql.exec(
        `update memories set status = 'superseded', is_latest = 0, updated_at = ? where id = ?`,
        now,
        current.id,
      );
    }

    await this.addEdge(
      {
        sourceId: next.id,
        targetId: current.id,
        relationship: data.relationship,
        weight: data.relationship === "updates" ? 1 : 0.8,
        metadata: {
          createdBy: "updateMemory",
        },
      },
      generation,
    );

    return next;
  }

  async forgetMemory(id: string, input: unknown) {
    const data = ForgetMemorySchema.parse(input);
    this.invalidateMemoryShares(id);
    const memory = this.getMemoryById(id);
    if (!memory) {
      return undefined;
    }

    const now = new Date().toISOString();
    this.sqlState.storage.sql.exec(
      `update memories
       set status = 'forgotten', is_latest = 0, forgotten_at = ?, forget_reason = ?, updated_at = ?
       where id = ?`,
      now,
      data.reason ?? null,
      now,
      id,
    );

    return this.getMemoryById(id);
  }

  async getMemory(id: string) {
    return this.getMemoryById(id);
  }

  async listMemories(limit = 200, includeHistorical = false, offset = 0) {
    const safeLimit = clampPagination(limit, 200, 1, 1000);
    const safeOffset = clampPagination(offset, 0, 0, Number.MAX_SAFE_INTEGER);
    const where = memoryVisibilityWhere(includeHistorical);
    const rows = this.sqlState.storage.sql
      .exec<MemoryRow>(
        `select * from memories where ${where} order by created_at desc, id desc limit ? offset ?`,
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

  async listIndexableMemories() {
    const rows = this.sqlState.storage.sql
      .exec<MemoryRow>(
        `select * from memories
         where status = 'active' and is_latest = 1
         order by created_at desc`,
      )
      .toArray();

    return rows.map(rowToMemory);
  }

  async getIndexInventory(sampleLimit = 25) {
    const rows = this.sqlState.storage.sql
      .exec<{ id: string; status: string; is_latest: number }>(
        `select id, status, is_latest
         from memories
         order by updated_at desc, created_at desc`,
      )
      .toArray();
    const indexableMemoryIds = rows
      .filter((row) => row.status === "active" && row.is_latest === 1)
      .map((row) => row.id);
    const purgeableMemoryIds = rows
      .filter((row) => row.status !== "active" || row.is_latest === 0)
      .map((row) => row.id);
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
    const semanticIds = Array.isArray(input.semanticIds)
      ? input.semanticIds
      : [];
    const bySemantic = semanticIds
      .map((id, index) =>
        this.getMemoryById(id, 1 - index / Math.max(semanticIds.length, 1)),
      )
      .filter((memory): memory is SearchResult => Boolean(memory));

    const keywordRows: MemoryRow[] = this.sqlState.storage.sql
      .exec<MemoryRow>(
        `select * from memories order by created_at desc limit 1000`,
      )
      .toArray();

    const queryTerms = tokenize(data.q);
    const keywordScores: Array<{ memory: MemoryRecord; score: number }> =
      keywordRows.map((row) => {
        const memory = rowToMemory(row);
        const contentTerms = new Set(tokenize(memory.content));
        const tagTerms = new Set(memory.tags.flatMap(tokenize));
        const matches = queryTerms.filter(
          (term) => contentTerms.has(term) || tagTerms.has(term),
        );
        return {
          memory,
          score:
            queryTerms.length === 0 ? 0 : matches.length / queryTerms.length,
        };
      });

    const byKeyword: SearchResult[] = keywordScores
      .filter(({ score }) => score > 0)
      .sort((a, b) => b.score - a.score)
      .map(({ memory, score }) => ({
        ...memory,
        score: score * 0.5,
        reason: "keyword",
      }));

    const now = data.now ?? new Date().toISOString();
    const seen = new Set<string>();
    const baseResults = [...bySemantic, ...byKeyword]
      .filter((memory) => {
        if (seen.has(memory.id)) {
          return false;
        }
        seen.add(memory.id);
        return (
          isVisibleForRecall(memory, {
            includeHistorical: data.includeHistorical,
            includeForgotten: data.includeForgotten,
            now,
          }) &&
          (data.tags.length === 0 ||
            data.tags.some((tag) => memory.tags.includes(tag)))
        );
      })
      .sort((a, b) => rankResult(b, now) - rankResult(a, now));

    const graphResults = this.expandGraphResults(baseResults, now, {
      includeHistorical: data.includeHistorical,
      includeForgotten: data.includeForgotten,
    });

    const bestById = new Map<string, SearchResult>();
    for (const result of [...baseResults, ...graphResults]) {
      const existing = bestById.get(result.id);
      if (!existing || rankResult(result, now) > rankResult(existing, now)) {
        bestById.set(result.id, result);
      }
    }

    return [...bestById.values()]
      .sort((a, b) => rankResult(b, now) - rankResult(a, now))
      .slice(0, data.limit);
  }

  async getProfile() {
    const rows: MemoryRecord[] = this.sqlState.storage.sql
      .exec<MemoryRow>(
        `select * from memories
         where status = 'active' and is_latest = 1
         order by importance desc, updated_at desc
         limit 200`,
      )
      .toArray()
      .map(rowToMemory);

    const stable = rows
      .filter((memory) =>
        ["fact", "preference", "decision"].includes(memory.type),
      )
      .slice(0, 12);
    const current = rows
      .filter((memory) => ["episode", "insight"].includes(memory.type))
      .slice(0, 12);

    return {
      stable,
      current,
      summary: buildProfileSummary(stable, current),
      generatedAt: new Date().toISOString(),
    };
  }

  async getContext(input: unknown) {
    const data = ContextSchema.parse(input);
    const memories = await this.search({
      q: data.q,
      limit: data.limit,
      tags: [],
      includeHistorical: data.includeHistorical,
    });
    const profile = data.includeProfile ? await this.getProfile() : undefined;

    return {
      query: data.q,
      profile,
      memories,
      context: assembleContext(profile?.summary, memories),
    };
  }

  async addEdge(input: unknown, generation?: number) {
    this.assertIngestionGeneration(generation);
    const edge = GraphEdgeSchema.parse(input);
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
    this.sqlState.storage.sql.exec(
      `insert or replace into edges
       (source_id, target_id, relationship, weight, metadata_json, created_at, updated_at)
       values (?, ?, ?, ?, ?, coalesce((select created_at from edges where source_id = ? and relationship = ? and target_id = ?), ?), ?)`,
      edge.sourceId,
      edge.targetId,
      edge.relationship,
      weight,
      JSON.stringify(metadata),
      edge.sourceId,
      edge.relationship,
      edge.targetId,
      now,
      now,
    );
    return { ...edge, weight, metadata, createdAt: now, updatedAt: now };
  }

  async getNeighbors(id: string) {
    const rows = this.sqlState.storage.sql
      .exec<EdgeRow>(
        `select * from edges where source_id = ? or target_id = ? order by updated_at desc limit 100`,
        id,
        id,
      )
      .toArray();

    return rows.map(rowToEdge);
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
    const [edgeStats] = this.sqlState.storage.sql
      .exec<{ total_edges: number; relationship_count: number }>(
        `select
          count(*) as total_edges,
          count(distinct relationship) as relationship_count
        from edges`,
      )
      .toArray();
    const relationshipDistribution = this.sqlState.storage.sql
      .exec<{
        relationship: string;
        count: number;
        average_weight: number;
      }>(
        `select relationship, count(*) as count, avg(weight) as average_weight
         from edges
         group by relationship
         order by count desc, relationship asc`,
      )
      .toArray()
      .map((row) => {
        const definition = getGraphRelationshipDefinition(
          GraphEdgeSchema.shape.relationship.parse(row.relationship),
        );
        return {
          relationship: row.relationship,
          label: definition.label,
          category: definition.category,
          count: row.count,
          averageWeight: row.average_weight,
        };
      });
    const [entityStats] = this.sqlState.storage.sql
      .exec<{ entity_count: number }>(
        `select count(distinct entity_id) as entity_count from memory_entities`,
      )
      .toArray();
    const [tagStats] = this.sqlState.storage.sql
      .exec<{ tag_count: number }>(
        `select count(distinct tag) as tag_count from memory_tags`,
      )
      .toArray();

    return {
      totalMemories: memoryStats?.total_memories ?? 0,
      activeMemories: memoryStats?.active_memories ?? 0,
      historicalMemories: memoryStats?.historical_memories ?? 0,
      forgottenMemories: memoryStats?.forgotten_memories ?? 0,
      totalEdges: edgeStats?.total_edges ?? 0,
      relationshipCount: edgeStats?.relationship_count ?? 0,
      relationshipDistribution,
      graphDensity: calculateGraphDensity(
        memoryStats?.active_memories ?? 0,
        edgeStats?.total_edges ?? 0,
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
      .map(rowToMemory);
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

  async purgeTenantData(retire = false) {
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
    this.sqlState.storage.sql.exec(`delete from edges`);
    this.sqlState.storage.sql.exec(`delete from memory_tags`);
    this.sqlState.storage.sql.exec(`delete from memory_entities`);
    this.sqlState.storage.sql.exec(`delete from ingestion_jobs`);
    this.sqlState.storage.sql.exec(`delete from memories`);
    if (retire) {
      this.sqlState.storage.sql.exec(`delete from daily_usage_counters`);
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

    const purged = await this.purgeTenantData();
    this.assertIngestionGeneration(purged.purgedGeneration + 1);
    for (const memory of graphExport.memories) {
      this.insertMemory(memory);
      this.upsertTags(memory.id, memory.tags);
      this.upsertEntities(memory.id, memory.entityIds);
    }
    for (const edge of graphExport.edges) {
      this.insertEdge(edge);
    }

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
    const existingMemories = this.sqlState.storage.sql
      .exec<MemoryRow>(`select * from memories order by created_at asc`)
      .toArray()
      .map(rowToMemory);
    const existingMemoryIds = existingMemories.map((memory) => memory.id);
    const existingMemoryById = new Map(
      existingMemories.map((memory) => [memory.id, memory]),
    );
    const existingMemoryIdSet = new Set(existingMemoryIds);
    const incomingMemoryIds = graphExport.memories.map((memory) => memory.id);
    const incomingMemoryIdSet = new Set(incomingMemoryIds);
    const allowedMemoryIds =
      mode === "merge"
        ? new Set([...existingMemoryIds, ...incomingMemoryIds])
        : incomingMemoryIdSet;
    assertNoDanglingEdges(graphExport, allowedMemoryIds);

    const existingCounts = this.getImportPreviewExistingCounts();
    const skippedExistingMemoryIds = incomingMemoryIds.filter((id) =>
      existingMemoryIdSet.has(id),
    );
    const newMemoryIds = incomingMemoryIds.filter(
      (id) => !existingMemoryIdSet.has(id),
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
    const existingMemories = this.sqlState.storage.sql
      .exec<MemoryRow>(`select * from memories`)
      .toArray()
      .map(rowToMemory);
    const existingMemoryIds = new Set(
      existingMemories.map((memory) => memory.id),
    );
    const existingMemoryById = new Map(
      existingMemories.map((memory) => [memory.id, memory]),
    );
    const allowedMemoryIds = new Set([
      ...existingMemoryIds,
      ...graphExport.memories.map((memory) => memory.id),
    ]);
    assertNoDanglingEdges(graphExport, allowedMemoryIds);

    let memoriesImported = 0;
    let memoriesSkipped = 0;
    let memoriesOverwritten = 0;
    let memoriesMerged = 0;
    const importedMemoryIds: string[] = [];
    const overwrittenMemoryIds: string[] = [];
    const mergedMemoryIds: string[] = [];
    for (const memory of graphExport.memories) {
      if (existingMemoryIds.has(memory.id)) {
        const existingMemory = existingMemoryById.get(memory.id);
        const changedFields = existingMemory
          ? diffMemoryFields(existingMemory, memory)
          : [];
        if (conflictPolicy === "overwrite" && changedFields.length > 0) {
          this.upsertMemory(memory);
          this.upsertTags(memory.id, memory.tags);
          this.upsertEntities(memory.id, memory.entityIds);
          memoriesOverwritten += 1;
          overwrittenMemoryIds.push(memory.id);
          continue;
        }
        if (conflictPolicy === "semantic_merge" && changedFields.length > 0) {
          if (!existingMemory) {
            memoriesSkipped += 1;
            continue;
          }
          const mergedMemory = mergeDuplicateMemory(
            existingMemory,
            memory,
            changedFields,
            maxMemoryChars,
          );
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
      existingMemoryIds.add(memory.id);
      memoriesImported += 1;
      importedMemoryIds.push(memory.id);
    }

    for (const edge of graphExport.edges) {
      this.insertEdge(edge);
    }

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
    this.assertIngestionGeneration(generation);
    const memory = this.getMemoryById(id);
    if (!memory || memory.entityIds.length === 0) {
      return [];
    }

    const rows = this.sqlState.storage.sql
      .exec<MemoryRow>(
        `select distinct m.* from memories m
         join memory_entities e on e.memory_id = m.id
         where e.entity_id in (${memory.entityIds.map(() => "?").join(",")})
           and m.id != ?
           and m.status = 'active'
           and m.is_latest = 1
         order by m.updated_at desc
         limit 12`,
        ...memory.entityIds,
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
        await this.addEdge(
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

  private async linkExtractedRelationships(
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
          await this.addEdge(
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
    addColumn(this.sqlState, "memories", "supersedes_id", "text");
    addColumn(
      this.sqlState,
      "memories",
      "entity_ids_json",
      "text not null default '[]'",
    );
    addColumn(this.sqlState, "memories", "forgotten_at", "text");
    addColumn(this.sqlState, "memories", "forget_reason", "text");

    this.sqlState.storage.sql.exec(`
      create index if not exists memories_status_latest_idx on memories(status, is_latest);
      create index if not exists memories_visible_order_idx on memories(status, is_latest, created_at desc, id desc);
      create index if not exists memories_type_idx on memories(type);
      create index if not exists memories_valid_until_idx on memories(valid_until);
      create index if not exists edges_weight_order_idx on edges(weight desc, created_at desc, source_id asc, relationship asc, target_id asc);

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
    `);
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
    if (statement === "insert or replace")
      this.invalidateMemoryShares(memory.id);
    this.sqlState.storage.sql.exec(
      `${statement} into memories (
        id, content, source, conversation_id, tags_json, metadata_json, type, status,
        is_latest, confidence, importance, valid_from, valid_until, supersedes_id,
        entity_ids_json, forgotten_at, forget_reason, created_at, updated_at
      ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
      memory.validFrom ?? null,
      memory.validUntil ?? null,
      memory.supersedesId ?? null,
      JSON.stringify(memory.entityIds),
      memory.forgottenAt ?? null,
      memory.forgetReason ?? null,
      memory.createdAt,
      memory.updatedAt,
    );
  }

  private insertEdge(edge: GraphExportPayload["edges"][number]) {
    this.sqlState.storage.sql.exec(
      `insert or replace into edges
       (source_id, target_id, relationship, weight, metadata_json, created_at, updated_at)
       values (?, ?, ?, ?, ?, ?, ?)`,
      edge.sourceId,
      edge.targetId,
      edge.relationship,
      edge.weight,
      JSON.stringify(edge.metadata),
      edge.createdAt,
      edge.updatedAt,
    );
  }

  private upsertTags(memoryId: string, tags: string[]) {
    this.sqlState.storage.sql.exec(
      `delete from memory_tags where memory_id = ?`,
      memoryId,
    );
    for (const tag of tags) {
      this.sqlState.storage.sql.exec(
        `insert or ignore into memory_tags (memory_id, tag) values (?, ?)`,
        memoryId,
        tag,
      );
    }
  }

  private upsertEntities(memoryId: string, entityIds: string[]) {
    this.sqlState.storage.sql.exec(
      `delete from memory_entities where memory_id = ?`,
      memoryId,
    );
    for (const entityId of entityIds) {
      this.sqlState.storage.sql.exec(
        `insert or ignore into memory_entities (memory_id, entity_id) values (?, ?)`,
        memoryId,
        entityId,
      );
    }
  }

  private getMemoryById(id: string, score = 1): SearchResult | undefined {
    const row = this.sqlState.storage.sql
      .exec<MemoryRow>(`select * from memories where id = ? limit 1`, id)
      .toArray()[0];
    if (!row) {
      return undefined;
    }
    return { ...rowToMemory(row), score, reason: "semantic" };
  }

  private expandGraphResults(
    baseResults: SearchResult[],
    now: string,
    options: {
      includeHistorical: boolean;
      includeForgotten: boolean;
    },
  ) {
    const graphResults: SearchResult[] = [];
    for (const result of baseResults.slice(0, 10)) {
      const edges = this.sqlState.storage.sql
        .exec<EdgeRow>(
          `select * from edges where source_id = ? or target_id = ? order by weight desc, updated_at desc limit 12`,
          result.id,
          result.id,
        )
        .toArray();

      for (const edge of edges) {
        const otherId =
          edge.source_id === result.id ? edge.target_id : edge.source_id;
        const neighbor = this.getMemoryById(
          otherId,
          Math.max(0.05, result.score * edge.weight * 0.65),
        );
        if (neighbor && isVisibleForRecall(neighbor, { ...options, now })) {
          graphResults.push({ ...neighbor, reason: "graph" });
        }
      }
    }

    return graphResults;
  }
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
  supersedes_id: string | null;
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
    supersedesId: row.supersedes_id ?? undefined,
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
      canonicalMemoryField(existing[field]) !==
      canonicalMemoryField(incoming[field])
    ) {
      fields.push(field);
    }
  }
  return fields;
}

function canonicalMemoryField(value: unknown) {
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
  if (existingContent.trim() === incomingContent.trim()) {
    return existingContent.length <= maxMemoryChars
      ? existingContent
      : existingContent.slice(0, maxMemoryChars);
  }

  const merged = `${existingContent.trim()}\n\nImported update:\n${incomingContent.trim()}`;
  return merged.length <= maxMemoryChars
    ? merged
    : merged.slice(0, maxMemoryChars);
}

function earliestDate(left?: string, right?: string) {
  if (!left) {
    return right;
  }
  if (!right) {
    return left;
  }
  return left <= right ? left : right;
}

function latestDate(left?: string, right?: string) {
  if (!left) {
    return right;
  }
  if (!right) {
    return left;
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

function isVisibleForRecall(
  memory: MemoryRecord,
  options: {
    includeHistorical: boolean;
    includeForgotten: boolean;
    now: string;
  },
) {
  if (!options.includeForgotten && memory.status === "forgotten") {
    return false;
  }
  if (
    !options.includeHistorical &&
    (memory.status !== "active" || !memory.isLatest)
  ) {
    return false;
  }
  if (
    !options.includeHistorical &&
    memory.validUntil &&
    memory.validUntil < options.now
  ) {
    return false;
  }
  return true;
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

function rankResult(result: SearchResult, now: string) {
  return (
    result.score * 0.62 +
    reasonBoost(result.reason) +
    result.importance * 0.16 +
    result.confidence * 0.12 +
    recencyBoost(result.updatedAt, now) +
    currentnessBoost(result)
  );
}

function reasonBoost(reason: SearchResult["reason"]) {
  if (reason === "semantic") {
    return 0.08;
  }
  if (reason === "keyword") {
    return 0.05;
  }
  return 0.03;
}

function recencyBoost(updatedAt: string, now: string) {
  const ageMs = Date.parse(now) - Date.parse(updatedAt);
  if (!Number.isFinite(ageMs) || ageMs <= 0) {
    return 0.05;
  }

  const ageDays = ageMs / 86_400_000;
  return Math.max(0, 0.05 * (1 - ageDays / 30));
}

function currentnessBoost(result: SearchResult) {
  if (result.status === "active" && result.isLatest) {
    return 0.04;
  }
  if (result.status === "forgotten") {
    return -0.3;
  }
  return -0.08;
}

function parseMemoryType(value: string): MemoryRecord["type"] {
  if (
    value === "fact" ||
    value === "preference" ||
    value === "decision" ||
    value === "episode" ||
    value === "insight" ||
    value === "profile"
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

function calculateGraphDensity(activeMemories: number, totalEdges: number) {
  if (activeMemories <= 1) {
    return 0;
  }

  return Number(
    (totalEdges / (activeMemories * (activeMemories - 1))).toFixed(4),
  );
}

function addColumn(
  ctx: SqlState,
  table: string,
  column: string,
  definition: string,
) {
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

function tokenize(value: string) {
  return value
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}
