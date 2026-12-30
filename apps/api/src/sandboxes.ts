import {
  createSandboxId,
  GraphEdgeSchema,
  GraphExportPayloadSchema,
  isValidSandboxId,
  type OpenMemoryPlan,
  type PlanLimits,
  sandboxTenantId,
} from "@openmemory/core";
import type { Env } from "./env";
import {
  deleteTenantExports,
  deleteTenantSnapshots,
  type TenantExportCleanupResult,
} from "./export-storage";
import {
  executeGraphImport,
  type GraphImportConflictPolicy,
  prepareGraphImport,
  previewGraphImport,
  RouteError,
} from "./graph-import";
import type { GraphSandboxRecord, MemoryGraph } from "./memory-graph";
import { PlanQuotaError } from "./plans";
import {
  assertFiniteQuotaAmount,
  assertQuotaOrNull,
  assertWriteQuotaLimits,
} from "./quota-limits";
import { deleteTenantVectors, indexMemories } from "./semantic-index";
import { takeSafetySnapshot } from "./snapshot-store";
import {
  assertRestorableSize,
  changedSinceFork,
  logSnapshotError,
  readGraphExport,
  type SnapshotGraph,
  withoutDanglingEdges,
  withPlaceableEdges,
} from "./snapshot-validation";
import { mapBoundedConcurrency } from "./utils";

/**
 * Active memories embedded synchronously when a sandbox is seeded. The rest
 * stay lexically searchable; `POST /v1/index/repair` with the sandbox header
 * finishes semantic indexing.
 */
export const SANDBOX_SEED_INDEX_LIMIT = 500;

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
    // Overlap restoring memories on the child DO with reading lenses from the parent DO.
    const [, lenses] = await Promise.all([
      child.restoreGraph(graphExport),
      // Without these a lens would show the fork's agents what it hides here.
      graph.exportLenses(),
    ]);
    await child.importLenses(lenses);
  } catch (error) {
    logSnapshotError("openmemory.sandbox_seed_error", error);
    await Promise.all([
      graph.deleteSandboxRecord(id),
      child.purgeTenantData(true).catch(() => undefined),
    ]);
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
  await indexMemories(
    env,
    childTenantId,
    seeded.map((memory) => memory.id),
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
  const [vectorIndex, exports] = await Promise.all([
    deleteTenantVectors(
      env,
      childTenantId,
      purged.deletedMemoryIds,
      purged.purgedGeneration,
    ),
    deleteTenantExports(env, childTenantId),
  ]);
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
  const [exported, changesSinceSeed] = await Promise.all([
    readGraphExport(target.graph),
    target.graph.listChangesSinceSeed({
      memories: seededMemoryCount,
      edges: seededEdgeCount,
    }),
  ]);
  const rawExport = changedSinceFork(exported, forkedAt, changesSinceSeed);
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
