import {
  createSandboxId,
  createSnapshotId,
  type GraphExportPayload,
  GraphExportPayloadSchema,
  isValidSandboxId,
  isValidSnapshotId,
  LensIdSchema,
  LensInputSchema,
  type PluginSnapshotEntry,
  PluginSnapshotEntrySchema,
  type OpenMemoryPlan,
  type PlanLimits,
  sandboxTenantId,
  GraphEdgeSchema,
} from "@openmemory/core";
import { z } from "zod";
import type { Env } from "./env";
import {
  deleteTenantExports,
  deleteTenantSnapshots,
  snapshotObjectKey,
  type TenantExportCleanupResult,
} from "./export-storage";
import {
  executeGraphImport,
  type GraphImportConflictPolicy,
  type GraphImportMode,
  prepareGraphImport,
  previewGraphImport,
  RouteError,
} from "./graph-import";
import type {
  GraphSandboxRecord,
  GraphSnapshotRecord,
  MemoryGraph,
} from "./memory-graph";
import { clampMemoryLists } from "./memory-signals";
import { assertDailyQuotaAvailable, PlanQuotaError } from "./plans";
import { invalidatePluginCache } from "./plugins";
import {
  assertFiniteQuotaAmount,
  assertQuotaOrNull,
  assertWriteQuotaLimits,
} from "./quota-limits";
import { isRecord, mapBoundedConcurrency } from "./utils";
import { deleteTenantVectors, indexMemory } from "./semantic-index";

/**
 * Automatic snapshots within this window are reused instead of retaken, but
 * only when the graph has not changed since and the trigger is debounceable.
 */
export const AUTO_SNAPSHOT_DEBOUNCE_MS = 60_000;
/** Time budget for a safety snapshot before the operation proceeds without one. */
export const SAFETY_SNAPSHOT_TIMEOUT_MS = 10_000;
/**
 * Triggers that may reuse a recent snapshot. Purges and replace-style
 * imports/restores always take a fresh one.
 */
const DEBOUNCED_TRIGGERS: ReadonlySet<SafetySnapshotTrigger> = new Set([
  "dream_apply",
  "sandbox_promote",
]);
/** Dream applies with at least this many proposals take a safety snapshot. */
export const DREAM_SNAPSHOT_PROPOSAL_THRESHOLD = 10;
/**
 * Active memories embedded synchronously when a sandbox is seeded. The rest
 * stay lexically searchable; `POST /v1/index/repair` with the sandbox header
 * finishes semantic indexing.
 */
export const SANDBOX_SEED_INDEX_LIMIT = 50;
/** Import/restore payload bounds enforced by `GraphExportPayloadSchema`. */
const MAX_RESTORABLE_MEMORIES = 10_000;
const MAX_RESTORABLE_EDGES = 50_000;

export const SAFETY_SNAPSHOT_HEADER = "x-openmemory-safety-snapshot";
export const SAFETY_SNAPSHOT_WARNING_HEADER =
  "x-openmemory-safety-snapshot-warning";

export type SafetySnapshotTrigger =
  | "import_replace"
  | "snapshot_restore"
  | "dream_apply"
  | "tenant_purge"
  | "sandbox_promote"
  | "bulk_forget";

export type SafetySnapshotOutcome =
  | {
      status: "created" | "reused";
      snapshotId: string;
      createdAt: string;
    }
  | {
      status: "skipped";
      reason: "sandbox" | "empty_graph" | "nothing_to_forget";
    }
  | {
      status: "failed";
      warning:
        | "snapshot_storage_unavailable"
        | "snapshot_write_failed"
        | "snapshot_timeout"
        | "snapshot_not_restorable";
    };

type SnapshotGraph = Pick<
  MemoryGraph,
  | "exportGraph"
  | "recordSnapshot"
  | "listSnapshots"
  | "getSnapshot"
  | "deleteSnapshotRecord"
  | "findRecentAutoSnapshot"
  | "getGraphVersion"
  | "exportPluginConfigs"
  | "exportLenses"
  | "getUsageSnapshot"
>;

export type PublicSnapshot = Omit<
  GraphSnapshotRecord,
  "r2Key" | "graphVersion"
>;

export function toPublicSnapshot(record: GraphSnapshotRecord): PublicSnapshot {
  const { r2Key: _r2Key, graphVersion: _graphVersion, ...rest } = record;
  return rest;
}

/** The stored rows of `MemoryGraph.exportLenses`. */
const LensSnapshotSchema = z.object({
  lenses: z.array(
    z.object({
      id: LensIdSchema,
      rules_json: z.string().refine((value) => {
        try {
          return LensInputSchema.safeParse(JSON.parse(value)).success;
        } catch {
          return false;
        }
      }, "not the rules of a lens"),
      created_at: z.string(),
      updated_at: z.string(),
    }),
  ),
  assignments: z.array(
    z.object({
      lens_id: LensIdSchema,
      memory_id: z.string().min(1),
      included: z.number(),
      derived: z.number(),
      created_at: z.string(),
    }),
  ),
});
type LensSnapshot = z.infer<typeof LensSnapshotSchema>;

type SnapshotContents = {
  graphExport: GraphExportPayload;
  /** Plugin registrations, or `null` for snapshots taken without them. */
  plugins: PluginSnapshotEntry[] | null;
  /** Lenses, or `null` for snapshots taken without them. */
  lenses: LensSnapshot | null;
};

type ParsedSnapshot =
  ({ ok: true } & SnapshotContents) | { ok: false; message: string };

/** The shape a stored snapshot must have for a restore to accept it. */
function parseSnapshot(raw: unknown): ParsedSnapshot {
  const parsed = GraphExportPayloadSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      message:
        "The stored snapshot is not a restorable OpenMemory graph export.",
    };
  }
  // Older snapshots have neither section.
  const { plugins: rawPlugins, lenses: rawLenses } = isRecord(raw) ? raw : {};
  const plugins = PluginSnapshotEntrySchema.array()
    .optional()
    .safeParse(rawPlugins);
  if (!plugins.success) {
    return {
      ok: false,
      message: "The stored snapshot has an invalid plugin section.",
    };
  }
  const lenses = LensSnapshotSchema.optional().safeParse(rawLenses);
  if (!lenses.success) {
    return {
      ok: false,
      message: "The stored snapshot has an invalid lens section.",
    };
  }
  return {
    ok: true,
    graphExport: parsed.data,
    plugins: plugins.data ?? null,
    lenses: lenses.data ?? null,
  };
}

/**
 * Drops edges that point to a memory the graph no longer holds. Restore rejects
 * them, and no route can delete one, so keeping them would block the graph.
 */
function withoutDanglingEdges<
  T extends {
    memories: Array<{ id: string }>;
    edges: Array<{ sourceId: string; targetId: string }>;
  },
>(graphExport: T, alsoPresent: Iterable<string> = []): T {
  const ids = new Set(graphExport.memories.map(({ id }) => id));
  for (const id of alsoPresent) ids.add(id);
  return {
    ...graphExport,
    edges: graphExport.edges.filter(
      (edge) => ids.has(edge.sourceId) && ids.has(edge.targetId),
    ),
  };
}

/**
 * An import's edges with those it could never place left out. A merge can also
 * link to a memory the target graph already holds; a replace cannot.
 */
async function withPlaceableEdges(
  graph: Pick<MemoryGraph, "exportGraph">,
  graphExport: GraphExportPayload,
  mode: GraphImportMode,
): Promise<GraphExportPayload> {
  const selfContained = withoutDanglingEdges(graphExport);
  if (
    mode === "replace" ||
    selfContained.edges.length === graphExport.edges.length
  ) {
    return selfContained;
  }
  const live = await readGraphExport(graph);
  return withoutDanglingEdges(
    graphExport,
    live.memories.map(({ id }) => id),
  );
}

/** `exportGraph`, with a clear error for a graph over the Durable Object RPC cap. */
export async function readGraphExport(graph: Pick<MemoryGraph, "exportGraph">) {
  return withinRpcCap(() => graph.exportGraph());
}

async function withinRpcCap<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (!/limited to 32\s?MiB/i.test(String(error))) throw error;
    throw new RouteError(
      409,
      "graph_too_large",
      "This graph holds more than 32 MiB of data, which is the most that can be exported, snapshotted or forked. Nothing was changed.",
      undefined,
      error,
    );
  }
}

/**
 * Why this snapshot is outside what restore accepts from any account, or `null`.
 * A restore must also fit the caller's plan (daily writes, memories, edges),
 * which is not checked here.
 */
function unrestorableReason(snapshot: {
  memories: unknown[];
  edges: unknown[];
  plugins: unknown[];
}): string | null {
  if (snapshot.memories.length > MAX_RESTORABLE_MEMORIES) {
    return `The graph holds ${snapshot.memories.length} memories including history, and a restore accepts at most ${MAX_RESTORABLE_MEMORIES}.`;
  }
  if (snapshot.edges.length > MAX_RESTORABLE_EDGES) {
    return `The graph holds ${snapshot.edges.length} edges, and a restore accepts at most ${MAX_RESTORABLE_EDGES}.`;
  }
  return parseSnapshot(snapshot).ok
    ? null
    : "Some stored records would fail restore validation.";
}

async function writeSnapshotObject(
  env: Env,
  tenantId: string,
  graph: Pick<
    MemoryGraph,
    "exportGraph" | "exportPluginConfigs" | "exportLenses"
  >,
  options: {
    allowEmpty: boolean;
    /** Runs once the graph has passed the check, before anything is stored. */
    beforeStore?: () => Promise<unknown>;
  },
) {
  const bucket = env.MEMORY_EXPORTS;
  if (!bucket) return { status: "no_storage" as const };
  let graphExport: Awaited<ReturnType<typeof readGraphExport>>;
  let plugins: Awaited<ReturnType<typeof graph.exportPluginConfigs>>;
  let lenses: Awaited<ReturnType<typeof graph.exportLenses>>;
  try {
    [graphExport, plugins, lenses] = await Promise.all([
      readGraphExport(graph),
      graph.exportPluginConfigs(),
      withinRpcCap(() => graph.exportLenses()),
    ]);
  } catch (error) {
    // Unlike a failed write, trying again cannot help, so callers must not go
    // on to change data that no snapshot can bring back.
    if (error instanceof RouteError) {
      return { status: "unrestorable" as const, reason: error.message };
    }
    throw error;
  }
  const snapshot = { ...withoutDanglingEdges(graphExport), plugins, lenses };
  if (
    !options.allowEmpty &&
    snapshot.memories.length === 0 &&
    snapshot.edges.length === 0 &&
    plugins.length === 0 &&
    lenses.lenses.length === 0
  ) {
    return { status: "empty" as const };
  }
  const reason = unrestorableReason(snapshot);
  if (reason) return { status: "unrestorable" as const, reason };
  const id = createSnapshotId();
  const key = snapshotObjectKey(tenantId, id);
  // Snapshots carry lenses and plugin config (never secrets) so a restore is
  // true history; plain exports do not.
  await options.beforeStore?.();
  const body = JSON.stringify(snapshot);
  await bucket.put(key, body, {
    httpMetadata: { contentType: "application/json" },
    customMetadata: {
      tenantId,
      snapshotId: id,
      exportedAt: graphExport.exportedAt,
      version: String(graphExport.version),
    },
  });
  return {
    status: "written" as const,
    id,
    key,
    bytes: new TextEncoder().encode(body).byteLength,
    memoryCount: graphExport.memories.length,
    edgeCount: snapshot.edges.length,
  };
}

async function deleteSnapshotObjects(env: Env, keys: string[]) {
  if (!env.MEMORY_EXPORTS || keys.length === 0) return;
  try {
    await env.MEMORY_EXPORTS.delete(keys);
  } catch (error) {
    logSnapshotError("openmemory.snapshot_prune_error", error);
  }
}

/** Creates a named (manual) snapshot. Requires R2; counts against plan cap. */
export async function createManualSnapshot(input: {
  env: Env;
  tenantId: string;
  graph: SnapshotGraph;
  plan: OpenMemoryPlan;
  limits: PlanLimits;
  label?: string;
  /** Runs after the cap and restore checks, before storing (quota charging). */
  beforeWrite?: () => Promise<unknown>;
}): Promise<PublicSnapshot> {
  const { env, tenantId, graph, plan, limits } = input;
  if (!env.MEMORY_EXPORTS) {
    throw new RouteError(
      503,
      "snapshot_storage_unavailable",
      "Snapshots need the MEMORY_EXPORTS R2 binding.",
    );
  }
  const existing = await graph.listSnapshots();
  const manualCount = existing.filter((row) => row.reason === "manual").length;
  if (manualCount >= limits.maxSnapshots) {
    throw snapshotLimitError(plan, limits.maxSnapshots, manualCount);
  }
  // Refuse before the export, which is the expensive part. `beforeWrite` still
  // does the charging.
  await assertDailyQuotaAvailable(graph, plan, limits, "exports");
  const written = await writeSnapshotObject(env, tenantId, graph, {
    allowEmpty: true,
    beforeStore: input.beforeWrite,
  });
  if (written.status === "unrestorable") {
    throw new RouteError(
      409,
      "snapshot_unrestorable",
      `No snapshot was saved because it could not be restored. ${written.reason}`,
    );
  }
  if (written.status !== "written") {
    throw new RouteError(503, "snapshot_storage_unavailable");
  }
  const recorded = await graph.recordSnapshot(
    {
      id: written.id,
      label: input.label ?? null,
      reason: "manual",
      trigger: null,
      r2Key: written.key,
      memoryCount: written.memoryCount,
      edgeCount: written.edgeCount,
      bytes: written.bytes,
      createdAt: new Date().toISOString(),
    },
    { maxManual: limits.maxSnapshots },
  );
  if (!recorded.ok) {
    await deleteSnapshotObjects(env, [written.key]);
    throw snapshotLimitError(plan, limits.maxSnapshots, recorded.used);
  }
  return toPublicSnapshot(recorded.snapshot);
}

function snapshotLimitError(plan: OpenMemoryPlan, limit: number, used: number) {
  return new PlanQuotaError({
    status: 429,
    code: "snapshot_limit_exceeded",
    message: `Snapshot limit (${limit}) reached for ${plan} plan. Delete a snapshot first.`,
    plan,
    limit,
    used,
  });
}

/**
 * Takes an automatic safety snapshot before a destructive operation.
 *
 * Fails open: when R2 is missing, the write fails, or it exceeds
 * {@link SAFETY_SNAPSHOT_TIMEOUT_MS}, the caller proceeds and surfaces the
 * returned warning. A graph whose snapshot could not be restored is different:
 * only a tenant purge proceeds, and every other trigger throws
 * `409 safety_snapshot_unrestorable` before anything changes. Debounceable triggers reuse a snapshot from the last
 * {@link AUTO_SNAPSHOT_DEBOUNCE_MS} only if the graph version is unchanged.
 */
export async function takeSafetySnapshot(input: {
  env: Env;
  tenantId: string;
  graph: SnapshotGraph;
  limits: PlanLimits;
  trigger: SafetySnapshotTrigger;
  isSandbox?: boolean;
  now?: number;
  timeoutMs?: number;
}): Promise<SafetySnapshotOutcome> {
  if (input.isSandbox) return { status: "skipped", reason: "sandbox" };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<SafetySnapshotOutcome>((resolve) => {
    timer = setTimeout(() => {
      logSnapshotError(
        "openmemory.safety_snapshot_timeout",
        new Error("snapshot_timeout"),
        { trigger: input.trigger },
      );
      resolve({ status: "failed", warning: "snapshot_timeout" });
    }, input.timeoutMs ?? SAFETY_SNAPSHOT_TIMEOUT_MS);
  });
  try {
    return await Promise.race([runSafetySnapshot(input), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function runSafetySnapshot(input: {
  env: Env;
  tenantId: string;
  graph: SnapshotGraph;
  limits: PlanLimits;
  trigger: SafetySnapshotTrigger;
  now?: number;
}): Promise<SafetySnapshotOutcome> {
  const { env, tenantId, graph, limits, trigger } = input;
  const now = input.now ?? Date.now();
  try {
    // Read the version before exporting: a concurrent write makes the stored
    // version stale, which only ever forces a fresh snapshot next time.
    const graphVersion = await graph.getGraphVersion();
    if (DEBOUNCED_TRIGGERS.has(trigger)) {
      const recent = await graph.findRecentAutoSnapshot(
        new Date(now - AUTO_SNAPSHOT_DEBOUNCE_MS).toISOString(),
        graphVersion,
      );
      if (recent) {
        return {
          status: "reused",
          snapshotId: recent.id,
          createdAt: recent.createdAt,
        };
      }
    }
    const written = await writeSnapshotObject(env, tenantId, graph, {
      allowEmpty: false,
    });
    if (written.status === "no_storage") {
      return { status: "failed", warning: "snapshot_storage_unavailable" };
    }
    if (written.status === "empty") {
      return { status: "skipped", reason: "empty_graph" };
    }
    if (written.status === "unrestorable") {
      logSnapshotError(
        "openmemory.safety_snapshot_unrestorable",
        new Error(written.reason),
        { trigger },
      );
      // Deleting your own data must stay possible.
      if (trigger === "tenant_purge") {
        return { status: "failed", warning: "snapshot_not_restorable" };
      }
      throw new RouteError(
        409,
        "safety_snapshot_unrestorable",
        `Nothing was changed: a safety snapshot of the current graph could not be restored later. ${written.reason}`,
      );
    }
    const createdAt = new Date(now).toISOString();
    const recorded = await graph.recordSnapshot(
      {
        id: written.id,
        label: null,
        reason: "auto",
        trigger,
        r2Key: written.key,
        memoryCount: written.memoryCount,
        edgeCount: written.edgeCount,
        bytes: written.bytes,
        graphVersion,
        createdAt,
      },
      { autoRetention: limits.autoSnapshotRetention },
    );
    if (!recorded.ok) {
      await deleteSnapshotObjects(env, [written.key]);
      return { status: "failed", warning: "snapshot_write_failed" };
    }
    await deleteSnapshotObjects(
      env,
      recorded.pruned.map((row) => row.r2Key),
    );
    return { status: "created", snapshotId: written.id, createdAt };
  } catch (error) {
    if (error instanceof RouteError) throw error;
    logSnapshotError("openmemory.safety_snapshot_error", error, { trigger });
    return { status: "failed", warning: "snapshot_write_failed" };
  }
}

export function safetySnapshotHeaders(
  outcome: SafetySnapshotOutcome,
): Record<string, string> {
  if (outcome.status === "created" || outcome.status === "reused") {
    return { [SAFETY_SNAPSHOT_HEADER]: outcome.snapshotId };
  }
  if (outcome.status === "failed") {
    return { [SAFETY_SNAPSHOT_WARNING_HEADER]: outcome.warning };
  }
  return {};
}

export function shouldSnapshotDreamApply(
  proposals: ReadonlyArray<{ kind: string }>,
) {
  return (
    proposals.length >= DREAM_SNAPSHOT_PROPOSAL_THRESHOLD ||
    proposals.some(
      (proposal) =>
        proposal.kind === "merge_duplicate" ||
        proposal.kind === "supersede_outdated",
    )
  );
}

export async function getSnapshotRecord(
  graph: Pick<MemoryGraph, "getSnapshot">,
  snapshotId: string,
) {
  const record = isValidSnapshotId(snapshotId)
    ? await graph.getSnapshot(snapshotId)
    : undefined;
  if (!record) throw new RouteError(404, "not_found");
  return record;
}

export async function loadSnapshotExport(
  env: Env,
  record: GraphSnapshotRecord,
): Promise<SnapshotContents> {
  if (!env.MEMORY_EXPORTS) {
    throw new RouteError(503, "snapshot_storage_unavailable");
  }
  const object = await env.MEMORY_EXPORTS.get(record.r2Key);
  if (!object) {
    throw new RouteError(
      410,
      "snapshot_object_missing",
      "The snapshot metadata exists but its stored export is gone.",
    );
  }
  let raw: unknown;
  try {
    raw = JSON.parse(await object.text());
  } catch {
    throw new RouteError(400, "invalid_graph_export");
  }
  // Snapshots stored before the list caps can hold oversized memories.
  if (isRecord(raw) && Array.isArray(raw.memories)) {
    raw.memories = raw.memories.map((memory: unknown) =>
      isRecord(memory) ? clampMemoryLists(memory) : memory,
    );
  }
  const parsed = parseSnapshot(raw);
  if (!parsed.ok) {
    throw new RouteError(400, "invalid_graph_export", parsed.message);
  }
  return parsed;
}

export async function deleteSnapshot(
  env: Env,
  graph: Pick<MemoryGraph, "deleteSnapshotRecord">,
  snapshotId: string,
) {
  const removed = isValidSnapshotId(snapshotId)
    ? await graph.deleteSnapshotRecord(snapshotId)
    : undefined;
  if (!removed) throw new RouteError(404, "not_found");
  await deleteSnapshotObjects(env, [removed.r2Key]);
  return { deleted: true as const, id: removed.id };
}

/**
 * Restores a snapshot through the same validate → quota → (safety snapshot)
 * → import path as `POST /v1/imports`.
 */
export async function restoreSnapshot(input: {
  env: Env;
  tenantId: string;
  graph: SnapshotGraph &
    Pick<MemoryGraph, "restorePluginConfigs" | "restoreLenses"> &
    Parameters<typeof prepareGraphImport>[0]["graph"];
  plan: OpenMemoryPlan;
  limits: PlanLimits;
  snapshotId: string;
  preview: boolean;
  mode: GraphImportMode;
  conflictPolicy: GraphImportConflictPolicy;
}) {
  const record = await getSnapshotRecord(input.graph, input.snapshotId);
  const loaded = await loadSnapshotExport(input.env, record);
  const { plugins } = loaded;
  // Only a replace restore is time travel; merges never touch lenses or plugins.
  const lenses = input.mode === "replace" ? loaded.lenses : null;
  const restoreLenses = (dryRun: boolean) =>
    lenses
      ? input.graph.restoreLenses(lenses, { dryRun })
      : { lensesRestored: [], lensesNotRestored: [] };
  const graphExport = await withPlaceableEdges(
    input.graph,
    loaded.graphExport,
    input.mode,
  );
  const restoresPlugins = input.mode === "replace" && plugins !== null;
  const context = {
    env: input.env,
    tenantId: input.tenantId,
    graph: input.graph,
    plan: input.plan,
    limits: input.limits,
    graphExport,
    mode: input.mode,
    conflictPolicy: input.conflictPolicy,
  };
  if (input.preview) {
    const preview = await previewGraphImport(context);
    const pluginPlan = restoresPlugins
      ? await input.graph.restorePluginConfigs(plugins, record.id, {
          dryRun: true,
        })
      : null;
    return {
      kind: "preview" as const,
      body: {
        tenantId: input.tenantId,
        snapshot: toPublicSnapshot(record),
        preview: true as const,
        ...preview,
        plugins: pluginPlan,
        pluginsNotRestored: pluginPlan?.pluginsNotRestored ?? [],
        ...(await restoreLenses(true)),
      },
    };
  }
  await prepareGraphImport(context);
  const safetySnapshot =
    input.mode === "replace" || input.conflictPolicy !== "skip"
      ? await takeSafetySnapshot({
          env: input.env,
          tenantId: input.tenantId,
          graph: input.graph,
          limits: input.limits,
          trigger: "snapshot_restore",
        })
      : undefined;
  const result = await executeGraphImport(context, safetySnapshot);
  const snapshotAdvice =
    safetySnapshot?.status === "created" || safetySnapshot?.status === "reused"
      ? "Keep this safety snapshot ID: retrying the restore takes another automatic snapshot and can prune it."
      : "No safety snapshot of the replaced graph was taken.";
  let lensPlan;
  try {
    lensPlan = await restoreLenses(false);
  } catch (error) {
    throw new RouteError(
      500,
      "lens_restore_failed",
      `The memory graph was restored, but its lenses and plugin settings were not. ${snapshotAdvice}`,
      safetySnapshot,
      error,
    );
  }
  let pluginPlan = null;
  if (restoresPlugins) {
    try {
      pluginPlan = await input.graph.restorePluginConfigs(plugins, record.id);
    } catch (error) {
      throw new RouteError(
        500,
        "plugin_restore_failed",
        `The memory graph was restored, but plugin settings were not fully restored. Check your plugins directly. ${snapshotAdvice}`,
        safetySnapshot,
        error,
      );
    } finally {
      // A partial restore may still have re-enabled plugins.
      invalidatePluginCache(input.tenantId);
    }
  }
  return {
    kind: "applied" as const,
    safetySnapshot,
    body: {
      ...result,
      snapshot: toPublicSnapshot(record),
      plugins: pluginPlan,
      pluginsNotRestored: pluginPlan?.pluginsNotRestored ?? [],
      ...lensPlan,
      ...(safetySnapshot ? { safetySnapshot } : {}),
    },
  };
}

type SandboxParentGraph = Pick<
  MemoryGraph,
  | "createSandboxRecord"
  | "updateSandboxSeed"
  | "listSandboxes"
  | "getSandbox"
  | "deleteSandboxRecord"
  | "exportGraph"
  | "exportLenses"
>;

function getTenantGraph(env: Env, tenantId: string) {
  return env.MEMORY_GRAPHS.get(env.MEMORY_GRAPHS.idFromName(tenantId));
}

export type SandboxTarget = {
  sandbox: GraphSandboxRecord;
  tenantId: string;
  graph: MemoryGraph;
};

/** Quota methods charged to the owner when a request targets a sandbox. */
type OwnerQuotaGraph = Pick<
  MemoryGraph,
  | "checkRateLimit"
  | "consumeDailyQuota"
  | "consumeWriteQuota"
  | "getUsageSnapshot"
>;

const UNLIMITED = Number.MAX_SAFE_INTEGER;

/**
 * Wraps a sandbox graph so every daily counter (writes, recalls, exports) and
 * the per-minute rate limit are charged to the owner's Durable Object. Only
 * the active-memory cap is checked against the sandbox itself. Wrapping the
 * graph, rather than each call site, also covers quota checks made inside
 * shared helpers (memory lifecycle, imports, plugins).
 */
export function ownerChargedSandboxGraph(
  sandbox: MemoryGraph,
  owner: OwnerQuotaGraph,
): MemoryGraph {
  // The whole quota is checked before the owner is charged: the owner is not
  // given the memory cap, so would not notice a missing one.
  const chargeOwnerWrite = async (quota: {
    maxMemories: number;
    dailyWrites: number;
  }) => {
    assertWriteQuotaLimits(quota);
    return owner.consumeWriteQuota({
      maxMemories: UNLIMITED,
      dailyWrites: quota.dailyWrites,
      memoryDelta: 0,
      writeCost: 1,
    });
  };
  const overrides: Partial<Record<keyof MemoryGraph, unknown>> = {
    checkRateLimit: (input: Parameters<MemoryGraph["checkRateLimit"]>[0]) =>
      owner.checkRateLimit(input),
    consumeDailyQuota: (
      input: Parameters<MemoryGraph["consumeDailyQuota"]>[0],
    ) => owner.consumeDailyQuota(input),
    consumeWriteQuota: async (
      input: Parameters<MemoryGraph["consumeWriteQuota"]>[0],
    ) => {
      assertWriteQuotaLimits(input);
      // A NaN delta would skip the sandbox cap and not reach the owner.
      assertFiniteQuotaAmount("memoryDelta", input.memoryDelta ?? 1);
      if ((input.memoryDelta ?? 1) > 0) {
        const cap = await sandbox.consumeWriteQuota({
          ...input,
          dailyWrites: UNLIMITED,
        });
        if (!cap.allowed) return cap;
      }
      return owner.consumeWriteQuota({
        ...input,
        maxMemories: UNLIMITED,
        memoryDelta: 0,
      });
    },
    createMemoryWithQuota: async (
      memoryInput: unknown,
      generation: number | undefined,
      quota: { maxMemories: number; dailyWrites: number; now?: number },
    ) => {
      const charged = await chargeOwnerWrite(quota);
      if (!charged.allowed) return { ok: false, quota: charged };
      return sandbox.createMemoryWithQuota(memoryInput, generation, {
        ...quota,
        dailyWrites: UNLIMITED,
      });
    },
    updateMemoryWithQuota: async (
      id: string,
      memoryInput: unknown,
      generation: number | undefined,
      quota: { maxMemories: number; dailyWrites: number; now?: number },
    ) => {
      const charged = await chargeOwnerWrite(quota);
      if (!charged.allowed) return { ok: false, quota: charged };
      return sandbox.updateMemoryWithQuota(id, memoryInput, generation, {
        ...quota,
        dailyWrites: UNLIMITED,
      });
    },
    reinforceMemoryWithQuota: async (
      id: string,
      feedback: unknown,
      quota: { maxMemories: number; dailyWrites: number; now?: number },
    ) => {
      const charged = await chargeOwnerWrite(quota);
      if (!charged.allowed) return { ok: false, quota: charged };
      return sandbox.reinforceMemoryWithQuota(id, feedback, {
        ...quota,
        dailyWrites: UNLIMITED,
      });
    },
    addEdgeBetweenMemories: async (
      input: unknown,
      quota: { maxMemories: number; dailyWrites: number; now?: number } | null,
    ) => {
      // Null means the caller has already charged, as on the class itself.
      if (quota === null) return sandbox.addEdgeBetweenMemories(input, null);
      assertQuotaOrNull(quota);
      // Checked first, so that a bad quota fails whether or not the ends exist.
      assertWriteQuotaLimits(quota);
      // The owner is charged first, as for other sandbox writes, but only for
      // an edge whose ends exist.
      const { sourceId, targetId } = GraphEdgeSchema.parse(input);
      const ends = await Promise.all([
        sandbox.getMemory(sourceId),
        sandbox.getMemory(targetId),
      ]);
      if (ends.some((memory) => !memory)) return { ok: true, edge: null };
      const charged = await chargeOwnerWrite(quota);
      if (!charged.allowed) return { ok: false, quota: charged };
      return sandbox.addEdgeBetweenMemories(input, null);
    },
    getUsageSnapshot: async (now?: number) => {
      const [ownerUsage, sandboxUsage] = await Promise.all([
        owner.getUsageSnapshot(now),
        sandbox.getUsageSnapshot(now),
      ]);
      return { ...ownerUsage, activeMemories: sandboxUsage.activeMemories };
    },
  };
  return new Proxy(sandbox, {
    get(target, property) {
      // Never look like a thenable when returned from an async function.
      if (property === "then") return undefined;
      if (typeof property === "string" && Object.hasOwn(overrides, property)) {
        return overrides[property as keyof MemoryGraph];
      }
      const value = (target as unknown as Record<PropertyKey, unknown>)[
        property
      ];
      // Reflect.apply, not value.apply: on an RPC stub, `.apply` would be
      // pipelined as a remote property and serialize the stub itself.
      return typeof value === "function"
        ? (...args: unknown[]) => Reflect.apply(value, target, args)
        : value;
    },
  });
}

/**
 * Resolves `x-openmemory-sandbox` against the caller's own registry. The
 * registry lives in the parent tenant's Durable Object, so a sandbox id is
 * only reachable by the tenant that created it.
 */
export async function resolveSandboxTarget(
  env: Env,
  parentGraph: Pick<MemoryGraph, "getSandbox"> & OwnerQuotaGraph,
  parentTenantId: string,
  rawSandboxId: string,
): Promise<
  | ({ ok: true } & SandboxTarget)
  | { ok: false; error: "invalid_sandbox" | "sandbox_not_found" }
> {
  const sandboxId = rawSandboxId.trim().toLowerCase();
  if (!isValidSandboxId(sandboxId)) {
    return { ok: false, error: "invalid_sandbox" };
  }
  const sandbox = await parentGraph.getSandbox(sandboxId);
  if (!sandbox) return { ok: false, error: "sandbox_not_found" };
  const tenantId = sandboxTenantId(parentTenantId, sandbox.id);
  return {
    ok: true,
    sandbox,
    tenantId,
    graph: ownerChargedSandboxGraph(getTenantGraph(env, tenantId), parentGraph),
  };
}

export function toPublicSandbox(
  parentTenantId: string,
  sandbox: GraphSandboxRecord,
) {
  return {
    ...sandbox,
    tenantId: sandboxTenantId(parentTenantId, sandbox.id),
  };
}

export async function listSandboxes(
  graph: Pick<MemoryGraph, "listSandboxes">,
  parentTenantId: string,
) {
  return (await graph.listSandboxes()).map((sandbox) =>
    toPublicSandbox(parentTenantId, sandbox),
  );
}

function assertRestorableSize(graphExport: {
  memories: unknown[];
  edges: unknown[];
}) {
  if (
    graphExport.memories.length > MAX_RESTORABLE_MEMORIES ||
    graphExport.edges.length > MAX_RESTORABLE_EDGES
  ) {
    throw new RouteError(
      409,
      "graph_too_large",
      `Sandboxes can be seeded from graphs up to ${MAX_RESTORABLE_MEMORIES} memories and ${MAX_RESTORABLE_EDGES} edges.`,
    );
  }
}

/** Forks the parent graph into a new isolated sandbox tenant. */
export async function createSandbox(input: {
  env: Env;
  tenantId: string;
  graph: SandboxParentGraph;
  plan: OpenMemoryPlan;
  limits: PlanLimits;
  name: string;
  /** Runs after the cap check, before the graph is copied (quota charging). */
  beforeSeed?: () => Promise<unknown>;
}) {
  const { env, tenantId, graph, plan, limits } = input;
  const existing = await graph.listSandboxes();
  if (existing.length >= limits.maxSandboxes) {
    throw sandboxLimitError(plan, limits.maxSandboxes, existing.length);
  }
  await input.beforeSeed?.();
  const graphExport = withoutDanglingEdges(await readGraphExport(graph));
  assertRestorableSize(graphExport);

  const id = createSandboxId();
  const recorded = await graph.createSandboxRecord(
    { id, name: input.name, createdAt: new Date().toISOString() },
    limits.maxSandboxes,
  );
  if (!recorded.ok) {
    throw sandboxLimitError(plan, limits.maxSandboxes, recorded.used);
  }

  const childTenantId = sandboxTenantId(tenantId, id);
  const child = getTenantGraph(env, childTenantId);
  try {
    await child.restoreGraph(graphExport);
    // Without these a lens would show the fork's agents what it hides here.
    await child.importLenses(await graph.exportLenses());
  } catch (error) {
    logSnapshotError("openmemory.sandbox_seed_error", error);
    await graph.deleteSandboxRecord(id);
    await child.purgeTenantData(true).catch(() => undefined);
    throw new RouteError(400, "sandbox_seed_failed");
  }
  const seededRecord = await graph.updateSandboxSeed(id, {
    memories: graphExport.memories.length,
    edges: graphExport.edges.length,
    forkedAt: graphExport.exportedAt,
  });
  if (!seededRecord) {
    // The owner was deleted (or the sandbox removed) while seeding: never
    // leave an orphaned sandbox graph behind.
    await child.purgeTenantData(true).catch(() => undefined);
    throw new RouteError(409, "sandbox_seed_aborted");
  }

  const indexable = graphExport.memories.filter(
    (memory) => memory.status === "active" && memory.isLatest,
  );
  const seeded = indexable.slice(0, SANDBOX_SEED_INDEX_LIMIT);
  await mapBoundedConcurrency(seeded, 6, (memory) =>
    indexMemory(env, childTenantId, memory),
  );

  return {
    ...toPublicSandbox(tenantId, {
      ...recorded.sandbox,
      seededMemoryCount: graphExport.memories.length,
      seededEdgeCount: graphExport.edges.length,
      forkedAt: graphExport.exportedAt,
    }),
    semanticIndex: {
      indexed: seeded.length,
      pending: indexable.length - seeded.length,
      ...(indexable.length > seeded.length
        ? {
            repair: {
              method: "POST",
              path: "/v1/index/repair",
              headers: { "x-openmemory-sandbox": id },
            },
          }
        : {}),
    },
  };
}

function sandboxLimitError(plan: OpenMemoryPlan, limit: number, used: number) {
  return new PlanQuotaError({
    status: 429,
    code: "sandbox_limit_exceeded",
    message: `Sandbox limit (${limit}) reached for ${plan} plan. Delete a sandbox first.`,
    plan,
    limit,
    used,
  });
}

async function purgeSandboxTenant(env: Env, childTenantId: string) {
  const child = getTenantGraph(env, childTenantId);
  const purged = await child.purgeTenantData(true);
  const vectorIndex = await deleteTenantVectors(
    env,
    childTenantId,
    purged.deletedMemoryIds,
    purged.purgedGeneration,
  );
  const exports = await deleteTenantExports(env, childTenantId);
  return {
    memoriesDeleted: purged.memoriesDeleted,
    edgesDeleted: purged.edgesDeleted,
    vectorIndex,
    exports,
  };
}

export async function deleteSandbox(input: {
  env: Env;
  tenantId: string;
  graph: Pick<MemoryGraph, "getSandbox" | "deleteSandboxRecord">;
  sandboxId: string;
}) {
  const sandboxId = input.sandboxId.trim().toLowerCase();
  const sandbox = isValidSandboxId(sandboxId)
    ? await input.graph.getSandbox(sandboxId)
    : undefined;
  if (!sandbox) throw new RouteError(404, "not_found");
  const purged = await purgeSandboxTenant(
    input.env,
    sandboxTenantId(input.tenantId, sandbox.id),
  );
  await input.graph.deleteSandboxRecord(sandbox.id);
  return { deleted: true as const, id: sandbox.id, ...purged };
}

/**
 * Merges a sandbox back into its parent through the existing merge import.
 * `preview` returns the import preview without mutating the parent.
 */
export async function promoteSandbox(input: {
  env: Env;
  tenantId: string;
  graph: SnapshotGraph &
    Pick<MemoryGraph, "getSandbox"> &
    OwnerQuotaGraph &
    Parameters<typeof prepareGraphImport>[0]["graph"];
  plan: OpenMemoryPlan;
  limits: PlanLimits;
  sandboxId: string;
  preview: boolean;
  conflictPolicy: GraphImportConflictPolicy;
}) {
  const target = await resolveSandboxTarget(
    input.env,
    input.graph,
    input.tenantId,
    input.sandboxId,
  );
  if (!target.ok) throw new RouteError(404, "not_found");
  const { forkedAt, seededMemoryCount, seededEdgeCount } = target.sandbox;
  const rawExport = changedSinceFork(
    await readGraphExport(target.graph),
    forkedAt,
    await target.graph.listChangesSinceSeed({
      memories: seededMemoryCount,
      edges: seededEdgeCount,
    }),
  );
  const parsed = GraphExportPayloadSchema.safeParse(rawExport);
  if (!parsed.success) {
    throw new RouteError(409, "graph_too_large");
  }
  const context = {
    env: input.env,
    tenantId: input.tenantId,
    graph: input.graph,
    plan: input.plan,
    limits: input.limits,
    // The parent may have dropped a memory the sandbox still links to.
    graphExport: await withPlaceableEdges(input.graph, parsed.data, "merge"),
    mode: "merge" as const,
    conflictPolicy: input.conflictPolicy,
  };
  const sandbox = toPublicSandbox(input.tenantId, target.sandbox);
  if (input.preview) {
    return {
      kind: "preview" as const,
      body: {
        sandbox,
        preview: true as const,
        ...(await previewGraphImport(context)),
      },
    };
  }
  await prepareGraphImport(context);
  const safetySnapshot = await takeSafetySnapshot({
    env: input.env,
    tenantId: input.tenantId,
    graph: input.graph,
    limits: input.limits,
    trigger: "sandbox_promote",
  });
  const result = await executeGraphImport(context, safetySnapshot);
  return {
    kind: "applied" as const,
    safetySnapshot,
    body: { ...result, sandbox, safetySnapshot },
  };
}

/**
 * Keeps only memories and edges created or changed in the sandbox after it
 * was forked, so promote never replays the parent's own (possibly older)
 * copies back into it. Seeded rows keep their parent timestamps, which are
 * at or before `forkedAt`. Forgets and supersessions bump `updatedAt`, so
 * they are included and surface as conflicts. `untimed` names the changes the
 * timestamps do not show, such as imported rows. Background extraction updates
 * tags, entities, and metadata without bumping `updatedAt`, so enriching a
 * seeded memory does not by itself make it a sandbox change.
 */
export function changedSinceFork<
  T extends {
    memories: Array<{ id: string; createdAt: string; updatedAt: string }>;
    edges: Array<EdgeKey & { createdAt: string; updatedAt: string }>;
  },
>(
  graphExport: T,
  forkedAt: string | null,
  untimed: { memoryIds: string[]; edges: EdgeKey[] } = {
    memoryIds: [],
    edges: [],
  },
): T {
  if (!forkedAt) return graphExport;
  const since = Date.parse(forkedAt);
  if (!Number.isFinite(since)) return graphExport;
  const changed = (row: { createdAt: string; updatedAt: string }) =>
    Date.parse(row.createdAt) > since || Date.parse(row.updatedAt) > since;
  const memoryIds = new Set(untimed.memoryIds);
  const edgeKeys = new Set(untimed.edges.map(edgeKey));
  return {
    ...graphExport,
    memories: graphExport.memories.filter(
      (memory) => memoryIds.has(memory.id) || changed(memory),
    ),
    edges: graphExport.edges.filter(
      (edge) => edgeKeys.has(edgeKey(edge)) || changed(edge),
    ),
  };
}

type EdgeKey = { sourceId: string; relationship: string; targetId: string };

function edgeKey(edge: EdgeKey) {
  return JSON.stringify([edge.sourceId, edge.relationship, edge.targetId]);
}

/** Rounds of re-listing so a sandbox created mid-deletion is still caught. */
const ACCOUNT_SANDBOX_CLEANUP_ROUNDS = 3;

/**
 * Account deletion: removes every sandbox tenant and every snapshot object.
 * Returns `sandboxErrors > 0` (and leaves the registry rows in place) when a
 * sandbox could not be purged; the caller must then abort before purging the
 * owner, so nothing is orphaned. Tenant purge deliberately does not call this.
 */
export async function deleteTenantSnapshotsAndSandboxes(
  env: Env,
  graph: Pick<MemoryGraph, "listSandboxes" | "deleteSandboxRecord">,
  tenantId: string,
): Promise<{
  sandboxesDeleted: number;
  sandboxErrors: number;
  snapshots?: TenantExportCleanupResult;
}> {
  let sandboxesDeleted = 0;
  for (let round = 0; round < ACCOUNT_SANDBOX_CLEANUP_ROUNDS; round += 1) {
    const remaining = await graph.listSandboxes();
    if (remaining.length === 0) break;
    const results = await mapBoundedConcurrency(
      remaining,
      4,
      async (sandbox) => {
        try {
          await purgeSandboxTenant(env, sandboxTenantId(tenantId, sandbox.id));
          await graph.deleteSandboxRecord(sandbox.id);
          return true;
        } catch (error) {
          logSnapshotError("openmemory.sandbox_account_delete_error", error);
          return false;
        }
      },
    );
    let sandboxErrors = 0;
    for (const deleted of results) {
      if (deleted) {
        sandboxesDeleted += 1;
      } else {
        sandboxErrors += 1;
      }
    }
    if (sandboxErrors > 0) return { sandboxesDeleted, sandboxErrors };
  }
  const leftover = (await graph.listSandboxes()).length;
  if (leftover > 0) return { sandboxesDeleted, sandboxErrors: leftover };
  const snapshots = await deleteTenantSnapshots(env, tenantId);
  return { sandboxesDeleted, sandboxErrors: 0, snapshots };
}

function logSnapshotError(
  event: string,
  error: unknown,
  extra: Record<string, unknown> = {},
) {
  console.error(
    JSON.stringify({
      event,
      ...extra,
      message: error instanceof Error ? error.message : "unknown_error",
    }),
  );
}
