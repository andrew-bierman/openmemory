import {
  createSandboxId,
  createSnapshotId,
  type GraphExportPayload,
  GraphExportPayloadSchema,
  isValidSandboxId,
  isValidSnapshotId,
  type OpenMemoryPlan,
  type PlanLimits,
  sandboxTenantId,
} from "@openmemory/core";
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
import { PlanQuotaError } from "./plans";
import { deleteTenantVectors, indexMemory } from "./semantic-index";

/** Automatic snapshots within this window are reused instead of retaken. */
export const AUTO_SNAPSHOT_DEBOUNCE_MS = 60_000;
/** Dream applies with at least this many proposals take a safety snapshot. */
export const DREAM_SNAPSHOT_PROPOSAL_THRESHOLD = 10;
/**
 * Active memories embedded synchronously when a sandbox is seeded. The rest
 * stay lexically searchable; `POST /v1/index/repair` with the sandbox header
 * finishes semantic indexing.
 */
export const SANDBOX_SEED_INDEX_LIMIT = 500;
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
  | "sandbox_promote";

export type SafetySnapshotOutcome =
  | {
      status: "created" | "reused";
      snapshotId: string;
      createdAt: string;
    }
  | { status: "skipped"; reason: "sandbox" | "empty_graph" }
  | {
      status: "failed";
      warning: "snapshot_storage_unavailable" | "snapshot_write_failed";
    };

type SnapshotGraph = Pick<
  MemoryGraph,
  | "exportGraph"
  | "recordSnapshot"
  | "listSnapshots"
  | "getSnapshot"
  | "deleteSnapshotRecord"
  | "findRecentAutoSnapshot"
>;

export type PublicSnapshot = Omit<GraphSnapshotRecord, "r2Key">;

export function toPublicSnapshot(record: GraphSnapshotRecord): PublicSnapshot {
  const { r2Key: _r2Key, ...rest } = record;
  return rest;
}

async function writeSnapshotObject(
  env: Env,
  tenantId: string,
  graph: Pick<MemoryGraph, "exportGraph">,
  options: { allowEmpty: boolean },
) {
  const bucket = env.MEMORY_EXPORTS;
  if (!bucket) return { status: "no_storage" as const };
  const graphExport = await graph.exportGraph();
  if (
    !options.allowEmpty &&
    graphExport.memories.length === 0 &&
    graphExport.edges.length === 0
  ) {
    return { status: "empty" as const };
  }
  const id = createSnapshotId();
  const key = snapshotObjectKey(tenantId, id);
  const body = JSON.stringify(graphExport);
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
    edgeCount: graphExport.edges.length,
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
  /** Runs after the cap check, before any storage work (quota charging). */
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
  await input.beforeWrite?.();

  const written = await writeSnapshotObject(env, tenantId, graph, {
    allowEmpty: true,
  });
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
 * Fails open: when R2 is missing or the write fails the caller proceeds and
 * surfaces the returned warning. Snapshots taken within
 * {@link AUTO_SNAPSHOT_DEBOUNCE_MS} are reused.
 */
export async function takeSafetySnapshot(input: {
  env: Env;
  tenantId: string;
  graph: SnapshotGraph;
  limits: PlanLimits;
  trigger: SafetySnapshotTrigger;
  isSandbox?: boolean;
  now?: number;
}): Promise<SafetySnapshotOutcome> {
  const { env, tenantId, graph, limits, trigger } = input;
  if (input.isSandbox) return { status: "skipped", reason: "sandbox" };
  const now = input.now ?? Date.now();
  try {
    const recent = await graph.findRecentAutoSnapshot(
      new Date(now - AUTO_SNAPSHOT_DEBOUNCE_MS).toISOString(),
    );
    if (recent) {
      return {
        status: "reused",
        snapshotId: recent.id,
        createdAt: recent.createdAt,
      };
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
): Promise<GraphExportPayload> {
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
  const parsed = GraphExportPayloadSchema.safeParse(raw);
  if (!parsed.success) {
    throw new RouteError(
      400,
      "invalid_graph_export",
      "The stored snapshot is not a restorable OpenMemory graph export.",
    );
  }
  return parsed.data;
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
  graph: SnapshotGraph & Parameters<typeof prepareGraphImport>[0]["graph"];
  plan: OpenMemoryPlan;
  limits: PlanLimits;
  snapshotId: string;
  preview: boolean;
  mode: GraphImportMode;
  conflictPolicy: GraphImportConflictPolicy;
}) {
  const record = await getSnapshotRecord(input.graph, input.snapshotId);
  const graphExport = await loadSnapshotExport(input.env, record);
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
    return {
      kind: "preview" as const,
      body: {
        tenantId: input.tenantId,
        snapshot: toPublicSnapshot(record),
        preview: true as const,
        ...preview,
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
  const result = await executeGraphImport(context);
  return {
    kind: "applied" as const,
    safetySnapshot,
    body: {
      ...result,
      snapshot: toPublicSnapshot(record),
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
>;

function getTenantGraph(env: Env, tenantId: string) {
  return env.MEMORY_GRAPHS.get(env.MEMORY_GRAPHS.idFromName(tenantId));
}

export type SandboxTarget = {
  sandbox: GraphSandboxRecord;
  tenantId: string;
  graph: MemoryGraph;
};

/**
 * Resolves `x-openmemory-sandbox` against the caller's own registry. The
 * registry lives in the parent tenant's Durable Object, so a sandbox id is
 * only reachable by the tenant that created it.
 */
export async function resolveSandboxTarget(
  env: Env,
  parentGraph: Pick<MemoryGraph, "getSandbox">,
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
    graph: getTenantGraph(env, tenantId),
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
  const graphExport = await graph.exportGraph();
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
  } catch (error) {
    logSnapshotError("openmemory.sandbox_seed_error", error);
    await graph.deleteSandboxRecord(id);
    await child.purgeTenantData(true).catch(() => undefined);
    throw new RouteError(400, "sandbox_seed_failed");
  }
  await graph.updateSandboxSeed(id, {
    memories: graphExport.memories.length,
    edges: graphExport.edges.length,
  });

  const indexable = graphExport.memories.filter(
    (memory) => memory.status === "active" && memory.isLatest,
  );
  const seeded = indexable.slice(0, SANDBOX_SEED_INDEX_LIMIT);
  for (const memory of seeded) {
    await indexMemory(env, childTenantId, memory);
  }

  return {
    ...toPublicSandbox(tenantId, {
      ...recorded.sandbox,
      seededMemoryCount: graphExport.memories.length,
      seededEdgeCount: graphExport.edges.length,
    }),
    semanticIndex: {
      indexed: seeded.length,
      pending: indexable.length - seeded.length,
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
  const rawExport = await target.graph.exportGraph();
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
    graphExport: parsed.data,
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
  const result = await executeGraphImport(context);
  return {
    kind: "applied" as const,
    safetySnapshot,
    body: { ...result, sandbox, safetySnapshot },
  };
}

/**
 * Account deletion: removes every sandbox tenant and every snapshot object.
 * Tenant purge deliberately does not call this.
 */
export async function deleteTenantSnapshotsAndSandboxes(
  env: Env,
  graph: Pick<MemoryGraph, "listSandboxes">,
  tenantId: string,
): Promise<{
  sandboxesDeleted: number;
  sandboxErrors: number;
  snapshots: TenantExportCleanupResult;
}> {
  let sandboxesDeleted = 0;
  let sandboxErrors = 0;
  for (const sandbox of await graph.listSandboxes()) {
    try {
      await purgeSandboxTenant(env, sandboxTenantId(tenantId, sandbox.id));
      sandboxesDeleted += 1;
    } catch (error) {
      sandboxErrors += 1;
      logSnapshotError("openmemory.sandbox_account_delete_error", error);
    }
  }
  const snapshots = await deleteTenantSnapshots(env, tenantId);
  return { sandboxesDeleted, sandboxErrors, snapshots };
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
