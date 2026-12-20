import {
  CreateMemorySchema,
  ForgetMemorySchema,
  type MemoryRecord,
  type OpenMemoryPlan,
  type PlanLimits,
} from "@openmemory/core";
import type { Env } from "./env";
import { enqueueMemoryExtraction } from "./extraction-worker";
import type { MemoryGraph } from "./memory-graph";
import { enrichMemoryInput } from "./memory-signals";
import {
  assertMemoryContentLength,
  enforceWriteQuota,
  throwWriteQuotaFailure,
} from "./plans";
import { deleteTenantVectors, indexMemory } from "./semantic-index";
import { indexMemoryWithGeneration } from "./source-ingestion";

export type CreateMemoryLifecycleGraph = Pick<MemoryGraph, "createMemory"> &
  Partial<
    Pick<
      MemoryGraph,
      | "consumeWriteQuota"
      | "createMemoryWithQuota"
      | "getIngestionGeneration"
      | "linkRelatedMemories"
    >
  >;

export type ForgetMemoryLifecycleGraph = Pick<MemoryGraph, "forgetMemory"> &
  Partial<Pick<MemoryGraph, "getIngestionGeneration">>;

export async function createAndIndexMemory(options: {
  env: Env;
  tenantId: string;
  graph: CreateMemoryLifecycleGraph;
  input: Record<string, unknown> & { content: string };
  plan: OpenMemoryPlan;
  limits: PlanLimits;
}) {
  const parsed = CreateMemorySchema.parse(enrichMemoryInput(options.input));
  assertMemoryContentLength(options.plan, options.limits, parsed.content);

  const hasGeneration =
    typeof options.graph.getIngestionGeneration === "function";
  const generation = options.graph.getIngestionGeneration
    ? await options.graph.getIngestionGeneration()
    : 0;

  let memory: MemoryRecord;
  if (typeof options.graph.createMemoryWithQuota === "function") {
    const created = await options.graph.createMemoryWithQuota(
      parsed,
      generation,
      {
        maxMemories: options.limits.maxMemories,
        dailyWrites: options.limits.dailyWrites,
      },
    );
    if (!created.ok) {
      throwWriteQuotaFailure(options.plan, created.quota);
    }
    memory = created.memory;
  } else {
    if (typeof options.graph.consumeWriteQuota === "function") {
      await enforceWriteQuota(
        {
          consumeWriteQuota: (input) => {
            if (!options.graph.consumeWriteQuota) {
              throw new Error("consumeWriteQuota unavailable");
            }
            return options.graph.consumeWriteQuota(input);
          },
        },
        options.plan,
        options.limits,
        {
          memoryDelta: 1,
          writeCost: 1,
        },
      );
    }
    memory = await options.graph.createMemory(parsed, generation);
  }

  if (hasGeneration) {
    await indexMemoryWithGeneration(
      options.env,
      options.tenantId,
      options.graph as Pick<MemoryGraph, "getIngestionGeneration">,
      memory,
      generation,
    );
  } else {
    await indexMemory(options.env, options.tenantId, memory, generation);
  }

  const edges =
    typeof options.graph.linkRelatedMemories === "function"
      ? await options.graph.linkRelatedMemories(memory.id, generation)
      : [];

  try {
    await enqueueMemoryExtraction(options.env, {
      memoryId: memory.id,
      generation,
      reason: "create",
      tenantId: options.tenantId,
    });
  } catch (error) {
    if (
      error instanceof Error &&
      error.message === "ingestion_cancelled_by_purge"
    ) {
      throw error;
    }
    console.error(
      JSON.stringify({
        event: "openmemory.memory_extraction_enqueue_error",
        memoryId: memory.id,
        message: error instanceof Error ? error.message : String(error),
      }),
    );
  }

  return { memory, edges, generation };
}

export async function forgetAndDeindexMemory(options: {
  env: Env;
  tenantId: string;
  graph: ForgetMemoryLifecycleGraph;
  memoryId: string;
  input: unknown;
}) {
  const generation =
    typeof options.graph.getIngestionGeneration === "function"
      ? await options.graph.getIngestionGeneration()
      : 0;
  const memory = await options.graph.forgetMemory(
    options.memoryId,
    ForgetMemorySchema.parse(options.input),
  );
  if (!memory) {
    return undefined;
  }

  await deleteTenantVectors(
    options.env,
    options.tenantId,
    [memory.id],
    generation,
  );
  return memory;
}
