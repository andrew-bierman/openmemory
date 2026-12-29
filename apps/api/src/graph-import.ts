import type {
  GraphExportPayload,
  OpenMemoryPlan,
  PlanLimits,
} from "@openmemory/core";
import type { Env } from "./env";
import type { MemoryGraph } from "./memory-graph";
import {
  assertMemoryContentLength,
  enforceWriteQuota,
  PlanQuotaError,
} from "./plans";
import type { SafetySnapshotOutcome } from "./snapshots";
import { deleteTenantVectors, indexMemory } from "./semantic-index";
import { mapBoundedConcurrency } from "./utils";

export type GraphImportMode = "replace" | "merge";
export type GraphImportConflictPolicy = "skip" | "overwrite" | "semantic_merge";

type ImportGraph = Pick<
  MemoryGraph,
  | "consumeWriteQuota"
  | "getIndexInventory"
  | "getIngestionGeneration"
  | "getMemory"
  | "mergeGraph"
  | "previewGraphImport"
  | "restoreGraph"
>;

type GraphImportContext = {
  env: Env;
  tenantId: string;
  graph: ImportGraph;
  plan: OpenMemoryPlan;
  limits: PlanLimits;
  graphExport: GraphExportPayload;
  mode: GraphImportMode;
  conflictPolicy: GraphImportConflictPolicy;
};

/**
 * Typed HTTP failure raised by shared route helpers. The Elysia error hook
 * turns it into `{ error, message }` with the given status.
 */
export class RouteError extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 409 | 410 | 500 | 503,
    readonly code: string,
    message?: string,
    /** Set when a destructive operation failed after its safety snapshot. */
    readonly safetySnapshot?: SafetySnapshotOutcome,
    /** The underlying failure, for the server log only. */
    cause?: unknown,
  ) {
    super(message ?? code, { cause });
    this.name = "RouteError";
  }
}

export type GraphImportPreview = Awaited<
  ReturnType<MemoryGraph["previewGraphImport"]>
>;

export async function previewGraphImport(
  context: Pick<
    GraphImportContext,
    "graph" | "graphExport" | "mode" | "conflictPolicy"
  >,
): Promise<GraphImportPreview> {
  try {
    return await context.graph.previewGraphImport(
      context.graphExport,
      context.mode,
      context.conflictPolicy,
    );
  } catch (error) {
    throw new RouteError(
      400,
      "graph_import_failed",
      error instanceof Error ? error.message : "unknown_error",
    );
  }
}

/** Matches the active-memory accounting used by memory-graph quota checks. */
function isActiveLatestMemory(
  memory: GraphExportPayload["memories"][number],
): boolean {
  return memory.status === "active" && memory.isLatest;
}

/**
 * Validates an import against plan limits and charges the write quota.
 * Call it before any safety snapshot so a rejected import never snapshots.
 */
export async function prepareGraphImport(
  context: GraphImportContext,
): Promise<GraphImportPreview> {
  const { graph, graphExport, plan, limits, mode, conflictPolicy } = context;
  for (const memory of graphExport.memories) {
    assertMemoryContentLength(plan, limits, memory.content);
  }
  const maxEdges = plan === "pro" ? 50_000 : 2_500;
  if (graphExport.edges.length > maxEdges) {
    throw new PlanQuotaError({
      status: 429,
      code: "memory_limit_exceeded",
      message: `Graph edge import limit (${maxEdges}) reached for ${plan} plan.`,
      plan,
      limit: maxEdges,
      used: graphExport.edges.length,
    });
  }

  const preview = await previewGraphImport(context);
  // `maxMemories` counts only active, latest memories (`status = 'active'
  // and is_latest = 1`), not superseded/forgotten history.
  let resultingActiveMemories: number;
  if (mode === "replace") {
    resultingActiveMemories =
      graphExport.memories.filter(isActiveLatestMemory).length;
  } else {
    const inventory = await graph.getIndexInventory();
    const activeExistingIds = new Set(inventory.indexableMemoryIds);
    const inactiveExistingIds = new Set(inventory.purgeableMemoryIds);
    resultingActiveMemories = inventory.indexableMemories;
    for (const memory of graphExport.memories) {
      const incomingActive = isActiveLatestMemory(memory);
      const existingActive = activeExistingIds.has(memory.id);
      const existing = existingActive || inactiveExistingIds.has(memory.id);
      if (!existing) {
        if (incomingActive) resultingActiveMemories += 1;
      } else if (
        conflictPolicy === "overwrite" &&
        incomingActive !== existingActive
      ) {
        // Overwrite replaces the row; skip and semantic_merge keep its status.
        resultingActiveMemories += incomingActive ? 1 : -1;
      }
    }
  }
  if (resultingActiveMemories > limits.maxMemories) {
    throw new PlanQuotaError({
      status: 429,
      code: "memory_limit_exceeded",
      message: `Memory limit (${limits.maxMemories}) reached for ${plan} plan.`,
      plan,
      limit: limits.maxMemories,
      used: resultingActiveMemories,
    });
  }
  const writtenCount =
    mode === "replace"
      ? graphExport.memories.length
      : preview.impact.memoriesImported +
        (preview.impact.memoriesOverwritten ?? 0) +
        (preview.impact.memoriesMerged ?? 0);
  await enforceWriteQuota(graph, plan, limits, {
    memoryDelta: 0,
    writeCost: Math.max(1, writtenCount),
  });
  return preview;
}

/**
 * Applies a prepared import and re-indexes the affected active memories.
 * A failure carries `safetySnapshot` so the caller can still recover from it.
 */
export async function executeGraphImport(
  context: GraphImportContext,
  safetySnapshot?: SafetySnapshotOutcome,
) {
  const { env, tenantId, graph, graphExport, limits, mode, conflictPolicy } =
    context;
  try {
    if (mode === "merge") {
      const generation = await graph.getIngestionGeneration();
      const merged = await graph.mergeGraph(
        graphExport,
        conflictPolicy,
        limits.maxMemoryChars,
      );
      const indexedMemoryIds = new Set([
        ...merged.importedMemoryIds,
        ...merged.overwrittenMemoryIds,
        ...merged.mergedMemoryIds,
      ]);
      // An overwrite can retire a live memory, whose vector must go too.
      const overwrittenIds = new Set(merged.overwrittenMemoryIds);
      await deleteTenantVectors(
        env,
        tenantId,
        graphExport.memories
          .filter(
            (memory) =>
              overwrittenIds.has(memory.id) && !isActiveLatestMemory(memory),
          )
          .map((memory) => memory.id),
        generation,
      );
      const activeMemories =
        merged.mergedMemoryIds.length > 0
          ? (
              await Promise.all(
                [...indexedMemoryIds].map((id) => graph.getMemory(id)),
              )
            ).filter(
              (memory): memory is NonNullable<typeof memory> =>
                memory !== undefined && isActiveLatestMemory(memory),
            )
          : graphExport.memories.filter(
              (memory) =>
                indexedMemoryIds.has(memory.id) && isActiveLatestMemory(memory),
            );
      await mapBoundedConcurrency(activeMemories, 6, (memory) =>
        indexMemory(env, tenantId, memory, generation),
      );

      return {
        tenantId,
        mode,
        version: merged.version,
        memoriesImported: merged.memoriesImported,
        memoriesSkipped: merged.memoriesSkipped,
        memoriesOverwritten: merged.memoriesOverwritten,
        memoriesMerged: merged.memoriesMerged,
        edgesImported: merged.edgesImported,
        activeMemoriesIndexed: activeMemories.length,
        merged: {
          memoriesSkipped: merged.memoriesSkipped,
          memoriesOverwritten: merged.memoriesOverwritten,
          memoriesMerged: merged.memoriesMerged,
        },
        importedAt: merged.importedAt,
      };
    }

    const restored = await graph.restoreGraph(graphExport);
    const vectorIndex = await deleteTenantVectors(
      env,
      tenantId,
      restored.purged.deletedMemoryIds,
      restored.purged.purgedGeneration,
    );
    const activeMemories = graphExport.memories.filter(isActiveLatestMemory);
    await mapBoundedConcurrency(activeMemories, 6, (memory) =>
      indexMemory(
        env,
        tenantId,
        memory,
        restored.purged.purgedGeneration,
      ),
    );

    return {
      tenantId,
      mode,
      version: restored.version,
      memoriesImported: restored.memoriesImported,
      edgesImported: restored.edgesImported,
      activeMemoriesIndexed: activeMemories.length,
      replaced: {
        memoriesDeleted: restored.purged.memoriesDeleted,
        edgesDeleted: restored.purged.edgesDeleted,
        tagsDeleted: restored.purged.tagsDeleted,
        entitiesDeleted: restored.purged.entitiesDeleted,
        ingestionJobsDeleted: restored.purged.ingestionJobsDeleted,
        vectorIndex,
        purgedAt: restored.purged.purgedAt,
      },
      importedAt: restored.importedAt,
    };
  } catch (error) {
    if (error instanceof PlanQuotaError) {
      throw error;
    }
    if (error instanceof RouteError) {
      throw new RouteError(
        error.status,
        error.code,
        error.message,
        error.safetySnapshot ?? safetySnapshot,
        error.cause,
      );
    }
    throw new RouteError(
      400,
      "graph_import_failed",
      error instanceof Error ? error.message : "unknown_error",
      safetySnapshot,
    );
  }
}
