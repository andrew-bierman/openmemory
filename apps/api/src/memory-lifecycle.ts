import {
  CreateMemorySchema,
  ForgetMemorySchema,
  type MemoryRecord,
  type OpenMemoryPlan,
  type PlanLimits,
} from "@openmemory/core";
import type { Env } from "./env";
import { isVisibleAtTime } from "./frontier-ranking";
import { enqueueSavedMemoryExtraction } from "./extraction-worker";
import type { DedupeScope, MemoryGraph } from "./memory-graph";
import { enrichMemoryInput } from "./memory-signals";
import {
  assertMemoryContentLength,
  enforceWriteQuota,
  throwWriteQuotaFailure,
} from "./plans";
import {
  applyPluginLinks,
  type RememberInput,
  runRememberPlugins,
  stripPluginEnrichment,
} from "./plugins";
import {
  autoLinkSemanticNeighbors,
  deleteTenantVectors,
  indexMemories,
  indexMemory,
  type SemanticIndexResult,
} from "./semantic-index";
import { indexMemoryWithGeneration } from "./source-ingestion";

export type CreateMemoryLifecycleGraph = Pick<MemoryGraph, "createMemory"> &
  Partial<
    Pick<
      MemoryGraph,
      | "addEdge"
      | "consumeWriteQuota"
      | "createMemoryWithQuota"
      | "getIngestionGeneration"
      | "getMemory"
      | "getNeighbors"
      | "getUsageSnapshot"
      | "linkRelatedMemories"
      | "listActivePluginsForHook"
      | "recordPluginOutcome"
    >
  >;

export type ForgetMemoryLifecycleGraph = Pick<MemoryGraph, "forgetMemory"> &
  Partial<Pick<MemoryGraph, "getIngestionGeneration">>;

export type BulkForgetMemoryLifecycleGraph = Pick<
  MemoryGraph,
  "forgetMemories"
> &
  Partial<Pick<MemoryGraph, "getIngestionGeneration">>;

export async function createAndIndexMemory(options: {
  env: Env;
  tenantId: string;
  graph: CreateMemoryLifecycleGraph;
  input: Record<string, unknown> & { content: string };
  plan: OpenMemoryPlan;
  limits: PlanLimits;
  /** Return an existing memory that makes the same statement, not a copy. */
  dedupe?: DedupeScope;
  /** Test seam for `on_remember` webhook plugins. */
  pluginFetch?: typeof fetch;
}) {
  // Only validated plugin output may populate `metadata.pluginEnrichment`.
  // CreateMemorySchema validates the caller fields just below.
  const input = stripPluginEnrichment(options.input) as RememberInput;
  let parsed = CreateMemorySchema.parse(enrichMemoryInput(input));
  assertMemoryContentLength(options.plan, options.limits, parsed.content);

  // on_remember plugins run after the cheap content-length check and a quota
  // pre-check, so rejected writes never reach third parties. They fail open:
  // plugin output that would not validate is dropped, never the write.
  const enriched = await runRememberPlugins({
    env: options.env,
    graph: options.graph,
    input,
    fetchImpl: options.pluginFetch,
    scope: {
      tenantId: options.tenantId,
      maxPlugins: options.limits.maxPlugins,
    },
    beforeInvoke: () => precheckWriteQuota(options),
  });
  if (enriched.results.length > 0) {
    const withPlugins = CreateMemorySchema.safeParse(
      enrichMemoryInput(enriched.input),
    );
    if (withPlugins.success) parsed = withPlugins.data;
  }

  const hasGeneration =
    typeof options.graph.getIngestionGeneration === "function";
  const generation = await readIngestionGeneration(options.graph);

  let memory: MemoryRecord;
  let duplicate = false;
  if (typeof options.graph.createMemoryWithQuota === "function") {
    const created = await options.graph.createMemoryWithQuota(
      parsed,
      generation,
      {
        maxMemories: options.limits.maxMemories,
        dailyWrites: options.limits.dailyWrites,
        ...(options.dedupe ? { dedupe: options.dedupe } : {}),
      },
    );
    if (!created.ok) {
      throwWriteQuotaFailure(options.plan, created.quota);
    }
    memory = created.memory;
    duplicate = created.duplicate === true;
    if (duplicate && !isRetryCandidate(memory)) {
      return { memory, edges: [], generation, duplicate };
    }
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

  // Expired and scheduled memories cannot surface in live recall, so indexing
  // them only uses up the limited semantic top-K slots.
  const [indexResult, relatedEdges] = await Promise.all([
    isMemoryIndexableNow(memory)
      ? hasGeneration
        ? indexMemoryWithGeneration(
            options.env,
            options.tenantId,
            options.graph as Pick<MemoryGraph, "getIngestionGeneration">,
            memory,
            generation,
          )
        : indexMemory(options.env, options.tenantId, memory, generation)
      : Promise.resolve<SemanticIndexResult>({
          attempted: false,
          indexed: false,
          error: "memory_not_current",
        }),
    typeof options.graph.linkRelatedMemories === "function"
      ? options.graph.linkRelatedMemories(memory.id, generation)
      : Promise.resolve([]),
  ]);
  const autoLinkedEdges =
    indexResult.indexed && indexResult.embedding
      ? await autoLinkSemanticNeighbors(
          options.env,
          options.tenantId,
          options.graph,
          memory,
          indexResult.embedding,
          { generation },
        )
      : [];
  const edges = [...relatedEdges, ...autoLinkedEdges];
  await Promise.all([
    applyPluginLinks(options.graph, memory.id, enriched.links),
    enqueueSavedMemoryExtraction(options.env, {
      memoryId: memory.id,
      generation,
      reason: "create",
      tenantId: options.tenantId,
    }),
  ]);

  return { memory, edges, generation, duplicate };
}

const RETRY_WINDOW_MS = 10 * 60_000;

/**
 * A duplicate of a memory this new may be a client retrying a request that
 * stored the row and then died, so it is indexed and linked again. Every step
 * after the insert is safe to repeat.
 */
function isRetryCandidate(memory: MemoryRecord) {
  return Date.now() - Date.parse(memory.createdAt) < RETRY_WINDOW_MS;
}

/** Read-only quota check used before invoking third-party plugins. */
async function precheckWriteQuota(options: {
  graph: CreateMemoryLifecycleGraph;
  plan: OpenMemoryPlan;
  limits: PlanLimits;
}) {
  if (typeof options.graph.getUsageSnapshot !== "function") return;
  const usage = await options.graph.getUsageSnapshot();
  const check = {
    activeMemories: usage.activeMemories,
    maxMemories: options.limits.maxMemories,
    dailyWrites: usage.dailyWrites,
    dailyWriteLimit: options.limits.dailyWrites,
    resetsAt: usage.resetsAt,
  };
  if (usage.activeMemories + 1 > options.limits.maxMemories) {
    throwWriteQuotaFailure(options.plan, {
      ...check,
      reason: "memory_limit_exceeded",
    });
  }
  if (usage.dailyWrites + 1 > options.limits.dailyWrites) {
    throwWriteQuotaFailure(options.plan, {
      ...check,
      reason: "daily_write_limit_exceeded",
    });
  }
}

async function readIngestionGeneration(
  graph: Partial<Pick<MemoryGraph, "getIngestionGeneration">>,
): Promise<number> {
  return typeof graph.getIngestionGeneration === "function"
    ? await graph.getIngestionGeneration()
    : 0;
}

export async function forgetAndDeindexMemory(options: {
  env: Env;
  tenantId: string;
  graph: ForgetMemoryLifecycleGraph;
  memoryId: string;
  input: unknown;
}) {
  const generation = await readIngestionGeneration(options.graph);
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

export async function forgetAndDeindexMemories(options: {
  env: Env;
  tenantId: string;
  graph: BulkForgetMemoryLifecycleGraph;
  memoryIds: string[];
  input: unknown;
}) {
  const generation = await readIngestionGeneration(options.graph);
  const result = await options.graph.forgetMemories(
    options.memoryIds,
    ForgetMemorySchema.parse(options.input),
  );
  const vectorIndex = await deleteTenantVectors(
    options.env,
    options.tenantId,
    result.forgotten,
    generation,
  );
  return { ...result, vectorIndex };
}

export async function syncDreamVectorChanges(options: {
  env: Env;
  tenantId: string;
  graph: Pick<MemoryGraph, "getMemory"> &
    Partial<Pick<MemoryGraph, "getIngestionGeneration">>;
  indexMemoryIds: string[];
  deindexMemoryIds: string[];
  generation?: number;
}) {
  const generation =
    options.generation ?? (await readIngestionGeneration(options.graph));

  const uniqueDeindex = [...new Set(options.deindexMemoryIds.filter(Boolean))];
  const uniqueIndex = [...new Set(options.indexMemoryIds.filter(Boolean))];

  const [, loadedMemories] = await Promise.all([
    uniqueDeindex.length > 0
      ? deleteTenantVectors(
          options.env,
          options.tenantId,
          uniqueDeindex,
          generation,
        )
      : Promise.resolve(undefined),
    Promise.all(
      uniqueIndex.map((memoryId) => options.graph.getMemory(memoryId)),
    ),
  ]);

  const indexableMemories = loadedMemories.filter(
    (memory): memory is NonNullable<typeof memory> =>
      memory !== undefined && isMemoryIndexableNow(memory),
  );
  const indexResults = await indexMemories(
    options.env,
    options.tenantId,
    indexableMemories.map((memory) => memory.id),
    generation,
  );
  const indexed = indexResults.filter((result) => result.indexed).length;

  return {
    indexed,
    deindexedAttempted: uniqueDeindex.length,
  };
}

/** Whether a live recall could return this memory right now. */
function isMemoryIndexableNow(
  memory: MemoryRecord,
  now = new Date().toISOString(),
) {
  return isVisibleAtTime(memory, {
    includeHistorical: false,
    includeForgotten: false,
    now,
  });
}
