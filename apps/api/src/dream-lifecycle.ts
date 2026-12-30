import type { DreamRun, OpenMemoryPlan, PlanLimits } from "@openmemory/core";
import { computeDreamApplyQuota, computeDreamRevertQuota } from "./dreaming";
import type { Env } from "./env";
import type { MemoryGraph } from "./memory-graph";
import { syncDreamVectorChanges } from "./memory-lifecycle";
import { assertMemoryContentLength, enforceWriteQuota } from "./plans";

type DreamLifecycleGraph = Pick<
  MemoryGraph,
  | "applyDreamRun"
  | "consumeWriteQuota"
  | "countDreamRevertRemovals"
  | "getIngestionGeneration"
  | "getMemory"
  | "revertDreamRun"
> &
  Partial<Pick<MemoryGraph, "getDreamRun">>;

const dreamRunLocks = new Map<string, Promise<void>>();

async function withDreamRunLock<T>(
  tenantId: string,
  runId: string,
  fn: () => Promise<T>,
): Promise<T> {
  const key = `${tenantId}:${runId}`;
  const previous = dreamRunLocks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = previous.then(() => current);
  dreamRunLocks.set(key, tail);
  await previous;
  try {
    return await fn();
  } finally {
    release();
    if (dreamRunLocks.get(key) === tail) {
      dreamRunLocks.delete(key);
    }
  }
}

type DreamRunContext = {
  env: Env;
  tenantId: string;
  graph: DreamLifecycleGraph;
  plan: OpenMemoryPlan;
  limits: PlanLimits;
  run: DreamRun;
};

/** Charges for a run, applies it and updates the vector index. */
export async function applyAndIndexDreamRun(
  options: DreamRunContext & {
    proposalIds?: string[];
    /** Runs once the quota has passed and before anything is written. */
    beforeApply?: (proposals: DreamRun["proposals"]) => Promise<void>;
  },
) {
  const { env, tenantId, graph, plan, limits, run, proposalIds } = options;
  return withDreamRunLock(tenantId, run.id, async () => {
    const currentRun =
      typeof graph.getDreamRun === "function"
        ? ((await graph.getDreamRun(run.id)) ?? run)
        : run;
    const quota = computeDreamApplyQuota(currentRun, proposalIds);
    for (const proposal of quota.targetProposals) {
      if (proposal.kind === "distill_procedure") {
        assertMemoryContentLength(plan, limits, proposal.payload.content);
      }
    }
    if (quota.writeCost > 0) {
      await enforceWriteQuota(graph, plan, limits, {
        memoryDelta: quota.memoryDelta,
        writeCost: quota.writeCost,
      });
      await options.beforeApply?.(quota.targetProposals);
    }
    const applied = await graph.applyDreamRun(run.id, proposalIds);
    if (applied) {
      await syncDreamVectorChanges({
        env,
        tenantId,
        graph,
        indexMemoryIds: applied.createdMemoryIds,
        deindexMemoryIds: applied.supersededMemoryIds,
      });
    }
    return applied;
  });
}

/** Charges for the undo of a run, reverts it and updates the vector index. */
export async function revertAndIndexDreamRun(options: DreamRunContext) {
  const { env, tenantId, graph, plan, limits, run } = options;
  return withDreamRunLock(tenantId, run.id, async () => {
    const [fetchedRun, removedCount] = await Promise.all([
      typeof graph.getDreamRun === "function"
        ? graph.getDreamRun(run.id)
        : Promise.resolve(undefined),
      graph.countDreamRevertRemovals(run.id),
    ]);
    const currentRun = fetchedRun ?? run;
    const quota = computeDreamRevertQuota(currentRun, removedCount);
    if (quota.writeCost > 0) {
      await enforceWriteQuota(graph, plan, limits, {
        memoryDelta: quota.memoryDelta,
        writeCost: quota.writeCost,
      });
    }
    const reverted = await graph.revertDreamRun(run.id);
    if (reverted) {
      await syncDreamVectorChanges({
        env,
        tenantId,
        graph,
        indexMemoryIds: reverted.restoredMemoryIds,
        deindexMemoryIds: reverted.deletedMemoryIds,
      });
    }
    return reverted;
  });
}
