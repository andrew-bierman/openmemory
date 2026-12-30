import {
  createSnapshotId,
  isValidSnapshotId,
  type OpenMemoryPlan,
  type PlanLimits,
} from "@openmemory/core";
import type { Env } from "./env";
import { snapshotObjectKey } from "./export-storage";
import {
  executeGraphImport,
  type GraphImportConflictPolicy,
  type GraphImportMode,
  prepareGraphImport,
  previewGraphImport,
  RouteError,
} from "./graph-import";
import type { GraphSnapshotRecord, MemoryGraph } from "./memory-graph";
import { clampMemoryLists } from "./memory-signals";
import { assertDailyQuotaAvailable, PlanQuotaError } from "./plans";
import { invalidatePluginCache } from "./plugins";
import {
  AUTO_SNAPSHOT_DEBOUNCE_MS,
  DREAM_SNAPSHOT_PROPOSAL_THRESHOLD,
  logSnapshotError,
  parseSnapshot,
  type PublicSnapshot,
  readGraphExport,
  SAFETY_SNAPSHOT_HEADER,
  SAFETY_SNAPSHOT_TIMEOUT_MS,
  SAFETY_SNAPSHOT_WARNING_HEADER,
  type SafetySnapshotOutcome,
  type SafetySnapshotTrigger,
  type SnapshotContents,
  type SnapshotGraph,
  TEXT_ENCODER,
  toPublicSnapshot,
  unrestorableReason,
  withinRpcCap,
  withoutDanglingEdges,
  withPlaceableEdges,
} from "./snapshot-validation";
import { isRecord } from "./utils";

/**
 * Triggers that may reuse a recent snapshot. Purges and replace-style
 * imports/restores always take a fresh one.
 */
const DEBOUNCED_TRIGGERS: ReadonlySet<SafetySnapshotTrigger> = new Set([
  "dream_apply",
  "sandbox_promote",
]);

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
    bytes: TEXT_ENCODER.encode(body).byteLength,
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
    const [preview, pluginPlan, lensPreview] = await Promise.all([
      previewGraphImport(context),
      restoresPlugins
        ? input.graph.restorePluginConfigs(plugins, record.id, {
            dryRun: true,
          })
        : Promise.resolve(null),
      restoreLenses(true),
    ]);
    return {
      kind: "preview" as const,
      body: {
        tenantId: input.tenantId,
        snapshot: toPublicSnapshot(record),
        preview: true as const,
        ...preview,
        plugins: pluginPlan,
        pluginsNotRestored: pluginPlan?.pluginsNotRestored ?? [],
        ...lensPreview,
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
