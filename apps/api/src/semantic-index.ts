import type { Env } from "./env";
import type { MemoryGraph } from "./memory-graph";
import { embedQuery } from "./query-embedding-cache";
import { isRecord, mapBoundedConcurrency } from "./utils";

type IndexInventory = {
  indexableMemories: number;
  purgeableMemories: number;
  indexableMemoryIds: string[];
  purgeableMemoryIds: string[];
};

export type SemanticIndexResult = {
  attempted: boolean;
  indexed: boolean;
  vectorId?: string;
  embedding?: number[];
  error?: string;
};

export type SemanticAutoLinkGraph = Partial<
  Pick<
    MemoryGraph,
    | "addEdge"
    | "getIndexSnapshot"
    | "getIngestionGeneration"
    | "getMemory"
    | "getNeighbors"
  >
>;

export type SemanticAutoLinkOptions = {
  generation?: number;
  minScore?: number;
  topK?: number;
  maxLinks?: number;
  timeoutMs?: number;
};

export const DEFAULT_SEMANTIC_AUTOLINK_MIN_SCORE = 0.78;
export const DEFAULT_SEMANTIC_AUTOLINK_TOP_K = 6;
export const DEFAULT_SEMANTIC_AUTOLINK_MAX_LINKS = 3;
export const DEFAULT_SEMANTIC_AUTOLINK_TIMEOUT_MS = 1_500;
/** Recall answers from keyword and graph results after this long. */
export const SEMANTIC_SEARCH_TIMEOUT_MS = 3_000;

export type SemanticIndexDiagnostic = {
  configured: boolean;
  workersAiConfigured: boolean;
  vectorizeConfigured: boolean;
  expectedVectors: number;
  staleVectorCandidates: number;
  checkedVectorSample: number;
  missingVectorSample: string[];
  staleVectorSample: string[];
  repairRecommended: boolean;
  status: "current" | "needs_repair" | "unchecked" | "unconfigured";
};

/**
 * Memories embedded and upserted together. Bulk paths used to spend about eight
 * subrequests per memory, so a few hundred memories hit the Worker's limit.
 */
export const SEMANTIC_INDEX_BATCH_SIZE = 50;
const SEMANTIC_INDEX_BATCH_CONCURRENCY = 3;
/** Concurrent Vectorize batch delete/lookup requests (100 IDs per batch). */
const VECTOR_BATCH_CONCURRENCY = 4;
/** In-flight calls when a rejected batch is embedded one text at a time. */
const EMBED_FALLBACK_CONCURRENCY = 6;
const TENANT_HASH_CACHE_MAX = 256;
const tenantHashCache = new Map<string, string>();

type IndexSnapshot = Awaited<ReturnType<MemoryGraph["getIndexSnapshot"]>>;
type IndexableRow = IndexSnapshot["memories"][number];

export async function indexMemory(
  env: Env,
  tenantId: string,
  memory: unknown,
  expectedGeneration?: number,
): Promise<SemanticIndexResult> {
  if (!isMemoryForIndex(memory)) {
    return {
      attempted: false,
      indexed: false,
      error: "invalid_memory_shape",
    };
  }
  const [result] = await indexMemoryBatch(
    env,
    tenantId,
    [memory.id],
    expectedGeneration,
  );
  return result as SemanticIndexResult;
}

/**
 * Indexes many memories with one embedding call and one upsert per batch.
 * Results are in input order and omit the embeddings.
 */
export async function indexMemories(
  env: Env,
  tenantId: string,
  memoryIds: readonly string[],
  expectedGeneration?: number,
): Promise<SemanticIndexResult[]> {
  const batches: string[][] = [];
  for (
    let index = 0;
    index < memoryIds.length;
    index += SEMANTIC_INDEX_BATCH_SIZE
  ) {
    batches.push(memoryIds.slice(index, index + SEMANTIC_INDEX_BATCH_SIZE));
  }
  const results = await mapBoundedConcurrency(
    batches,
    SEMANTIC_INDEX_BATCH_CONCURRENCY,
    async (batch) =>
      (await indexMemoryBatch(env, tenantId, batch, expectedGeneration)).map(
        ({ embedding: _embedding, ...result }) => result,
      ),
  );
  return results.flat();
}

/**
 * Content is always read from the graph, never from the caller. The graph is
 * read again after the embedding and after the upsert, so a memory that was
 * edited, forgotten or purged meanwhile does not keep a vector.
 */
async function indexMemoryBatch(
  env: Env,
  tenantId: string,
  memoryIds: readonly string[],
  expectedGeneration?: number,
): Promise<SemanticIndexResult[]> {
  let generation = expectedGeneration ?? 0;
  const results = new Map<string, SemanticIndexResult>();
  const settle = (
    memoryId: string,
    result: Omit<SemanticIndexResult, "vectorId">,
  ) =>
    results.set(memoryId, {
      ...result,
      vectorId: semanticVectorId(tenantId, memoryId, generation),
    });
  const unsettled = () => memoryIds.filter((id) => !results.has(id));
  const inOrder = () =>
    memoryIds.map((id) => results.get(id) as SemanticIndexResult);

  try {
    if (!env.AI || !env.MEMORY_VECTORS) {
      for (const id of memoryIds) {
        settle(id, {
          attempted: false,
          indexed: false,
          error: "semantic_bindings_unavailable",
        });
      }
      return inOrder();
    }
    const graph = env.MEMORY_GRAPHS.get(env.MEMORY_GRAPHS.idFromName(tenantId));
    const canonical = await graph.getIndexSnapshot([...memoryIds]);
    generation = expectedGeneration ?? canonical.generation;
    const isCurrentGeneration = canonical.generation === generation;
    const rows = canonical.memories.filter(
      (row) => isCurrentGeneration && isIndexableRow(row),
    );
    const rowIds = new Set(rows.map((row) => row.id));
    for (const id of memoryIds) {
      if (rowIds.has(id)) continue;
      settle(id, {
        attempted: false,
        indexed: false,
        error: "stale_memory_generation",
      });
    }
    if (rows.length === 0) return inOrder();

    const embeddings = await embedMany(
      env,
      rows.map((row) => row.content),
    );
    const embedded: Array<{ row: IndexableRow; values: number[] }> = [];
    for (const [index, row] of rows.entries()) {
      const embedding = embeddings[index];
      if (embedding && "values" in embedding) {
        embedded.push({ row, values: embedding.values });
      } else {
        settle(row.id, {
          attempted: true,
          indexed: false,
          error: embedding?.error ?? "embedding_unavailable",
        });
      }
    }

    // Drops, and deletes the vectors of, rows that changed since `canonical`.
    const keepUnchanged = async (items: typeof embedded) => {
      if (items.length === 0) return items;
      const latest = await graph.getIndexSnapshot(
        items.map((item) => item.row.id),
      );
      const latestById = new Map(latest.memories.map((row) => [row.id, row]));
      const isUnchanged = ({ row }: (typeof items)[number]) => {
        const current = latestById.get(row.id);
        return (
          latest.generation === generation &&
          current !== undefined &&
          isIndexableRow(current) &&
          current.content === row.content
        );
      };
      const stale = items.filter((item) => !isUnchanged(item));
      if (stale.length > 0) {
        await deleteTenantVectors(
          env,
          tenantId,
          stale.map((item) => item.row.id),
          generation,
        );
        for (const { row } of stale) {
          settle(row.id, {
            attempted: true,
            indexed: false,
            error: "stale_memory_generation",
          });
        }
      }
      return items.filter(isUnchanged);
    };

    const ready = await keepUnchanged(embedded);
    if (ready.length === 0) return inOrder();
    await env.MEMORY_VECTORS.upsert(
      ready.map(({ row, values }) => ({
        id: semanticVectorId(tenantId, row.id, generation),
        values,
        metadata: {
          // tenantId is the indexed partition key. Generation zero preserves legacy vectors.
          tenantId: semanticTenantPartition(tenantId, generation),
          generation,
          memoryId: row.id,
          source: row.source,
          status: row.status,
          isLatest: row.isLatest,
        },
      })),
    );
    for (const { row, values } of await keepUnchanged(ready)) {
      settle(row.id, { attempted: true, indexed: true, embedding: values });
    }
    return inOrder();
  } catch (error) {
    const failed = unsettled();
    logSemanticIndexError(error, {
      vectorId: semanticVectorId(tenantId, failed[0] ?? "", generation),
      batchSize: failed.length,
    });
    for (const id of failed) {
      settle(id, {
        attempted: true,
        indexed: false,
        error: "semantic_index_failed",
      });
    }
    return inOrder();
  }
}

function isIndexableRow(row: IndexableRow) {
  return row.status === "active" && row.isLatest;
}

function logSemanticIndexError(
  error: unknown,
  extra: Record<string, unknown> = {},
) {
  console.error(
    JSON.stringify({
      event: "openmemory.semantic_index_error",
      ...extra,
      message: error instanceof Error ? error.message : "unknown_error",
    }),
  );
}

export async function autoLinkSemanticNeighbors(
  env: Env,
  tenantId: string,
  graph: SemanticAutoLinkGraph,
  memory: { id: string },
  embedding: number[] | undefined,
  options: SemanticAutoLinkOptions = {},
): Promise<Awaited<ReturnType<MemoryGraph["addEdge"]>>[]> {
  if (
    !env.MEMORY_VECTORS ||
    !Array.isArray(embedding) ||
    embedding.length === 0 ||
    typeof graph.addEdge !== "function" ||
    (typeof graph.getMemory !== "function" &&
      typeof graph.getIndexSnapshot !== "function")
  ) {
    return [];
  }

  try {
    const generation =
      options.generation ??
      (typeof graph.getIngestionGeneration === "function"
        ? await graph.getIngestionGeneration()
        : 0);
    const minScore = Number.isFinite(options.minScore)
      ? (options.minScore as number)
      : DEFAULT_SEMANTIC_AUTOLINK_MIN_SCORE;
    const topK = options.topK ?? DEFAULT_SEMANTIC_AUTOLINK_TOP_K;
    const maxLinks = options.maxLinks ?? DEFAULT_SEMANTIC_AUTOLINK_MAX_LINKS;
    const timeoutMs = Number.isFinite(options.timeoutMs)
      ? (options.timeoutMs as number)
      : DEFAULT_SEMANTIC_AUTOLINK_TIMEOUT_MS;

    if (
      !Number.isFinite(maxLinks) ||
      !Number.isFinite(topK) ||
      maxLinks <= 0 ||
      topK <= 0
    ) {
      return [];
    }

    const expectedPartition = semanticTenantPartition(tenantId, generation);
    const queryResult = await raceVectorTimeout(
      env.MEMORY_VECTORS.query(embedding, {
        topK,
        filter: {
          tenantId: expectedPartition,
          status: "active",
          isLatest: true,
        },
        returnMetadata: "all",
      }),
      timeoutMs,
      "semantic_autolink_timeout",
    );

    const [postGeneration, existingNeighbors] = await Promise.all([
      typeof graph.getIngestionGeneration === "function"
        ? graph.getIngestionGeneration()
        : Promise.resolve(generation),
      typeof graph.getNeighbors === "function"
        ? graph.getNeighbors(memory.id)
        : Promise.resolve([]),
    ]);
    if (postGeneration !== generation) {
      return [];
    }
    const linkedMemoryIds = new Set<string>();
    for (const edge of existingNeighbors) {
      if (edge.sourceId === memory.id) {
        linkedMemoryIds.add(edge.targetId);
      }
      if (edge.targetId === memory.id) {
        linkedMemoryIds.add(edge.sourceId);
      }
    }

    const sortedMatches = [...(queryResult.matches ?? [])].sort(
      (a, b) => (b.score ?? -1) - (a.score ?? -1),
    );
    const seenCandidateIds = new Set<string>();
    const candidateMatches: Array<{ candidateId: string; score: number }> = [];

    for (const match of sortedMatches) {
      const score = match.score;
      if (
        typeof score !== "number" ||
        !Number.isFinite(score) ||
        score < minScore
      ) {
        continue;
      }
      if (match.metadata?.tenantId !== expectedPartition) {
        continue;
      }
      const candidateId = match.metadata?.memoryId;
      if (
        typeof candidateId !== "string" ||
        !candidateId ||
        candidateId === memory.id ||
        seenCandidateIds.has(candidateId) ||
        linkedMemoryIds.has(candidateId)
      ) {
        continue;
      }
      seenCandidateIds.add(candidateId);
      candidateMatches.push({ candidateId, score });
    }

    let selectedCandidates: Array<{ candidateId: string; score: number }>;
    if (candidateMatches.length === 0) {
      selectedCandidates = [];
    } else if (typeof graph.getIndexSnapshot === "function") {
      const snapshot = await graph.getIndexSnapshot(
        candidateMatches.map((item) => item.candidateId),
      );
      if (snapshot.generation !== generation) {
        return [];
      }
      const activeIds = new Set(
        snapshot.memories
          .filter((row) => isIndexableRow(row))
          .map((row) => row.id),
      );
      selectedCandidates = candidateMatches
        .filter((item) => activeIds.has(item.candidateId))
        .slice(0, maxLinks);
    } else {
      const resolvedCandidates = await Promise.all(
        candidateMatches.map(async (item) => ({
          ...item,
          memory: await graph.getMemory?.(item.candidateId),
        })),
      );
      selectedCandidates = resolvedCandidates
        .filter((item) =>
          Boolean(
            item.memory &&
              item.memory.status === "active" &&
              item.memory.isLatest,
          ),
        )
        .slice(0, maxLinks);
    }

    const addEdge = graph.addEdge?.bind(graph);
    if (!addEdge) {
      return [];
    }

    const createdEdges = await Promise.all(
      selectedCandidates.map(async (item) => {
        const weight = Math.min(
          0.95,
          Math.max(0.5, Number(item.score.toFixed(3))),
        );
        const edge = await addEdge(
          {
            sourceId: memory.id,
            targetId: item.candidateId,
            relationship: "relates_to",
            weight,
            metadata: {
              origin: "semantic_autolink",
              cosineScore: item.score,
            },
          },
          generation,
        );
        linkedMemoryIds.add(item.candidateId);
        return edge;
      }),
    );

    return createdEdges;
  } catch (error) {
    console.error(
      JSON.stringify({
        event: "openmemory.semantic_autolink_error",
        memoryId: memory.id,
        message: error instanceof Error ? error.message : "unknown_error",
      }),
    );
    return [];
  }
}

export async function semanticSearchMatches(
  env: Env,
  tenantId: string,
  q: string,
  limit: number,
  expectedGeneration?: number,
): Promise<Array<{ id: string; score?: number }>> {
  try {
    const vectors = env.MEMORY_VECTORS;
    if (!env.AI || !vectors) {
      return [];
    }

    const graph = env.MEMORY_GRAPHS.get(env.MEMORY_GRAPHS.idFromName(tenantId));
    const queryVectors = async () => {
      const [embedding, generation] = await Promise.all([
        embedQuery(env, tenantId, q, embed),
        expectedGeneration !== undefined
          ? Promise.resolve(expectedGeneration)
          : graph.getIngestionGeneration(),
      ]);
      if (!embedding) return undefined;
      const matches = await vectors.query(embedding, {
        topK: Math.min(limit * 3, 50),
        filter: {
          tenantId: semanticTenantPartition(tenantId, generation),
          status: "active",
          isLatest: true,
        },
        returnMetadata: true,
      });
      return { generation, matches };
    };
    const result = await raceVectorTimeout(
      queryVectors(),
      SEMANTIC_SEARCH_TIMEOUT_MS,
      "semantic_search_timeout",
    );
    if (!result) {
      return [];
    }
    const { generation, matches } = result;

    if ((await graph.getIngestionGeneration()) !== generation) return [];
    const results: Array<{ id: string; score?: number }> = [];
    for (const match of matches.matches) {
      const memoryId = match.metadata?.memoryId;
      if (typeof memoryId === "string") {
        results.push({
          id: memoryId,
          score: typeof match.score === "number" ? match.score : undefined,
        });
      }
    }
    return results;
  } catch (error) {
    console.error(
      JSON.stringify({
        event: "openmemory.semantic_search_error",
        message: error instanceof Error ? error.message : "unknown_error",
      }),
    );
    return [];
  }
}

export async function semanticSearch(
  env: Env,
  tenantId: string,
  q: string,
  limit: number,
  expectedGeneration?: number,
) {
  const matches = await semanticSearchMatches(
    env,
    tenantId,
    q,
    limit,
    expectedGeneration,
  );
  return matches.map((match) => match.id);
}

export async function deleteTenantVectors(
  env: Env,
  tenantId: string,
  memoryIds: string[],
  generation = 0,
) {
  if (!env.MEMORY_VECTORS || memoryIds.length === 0) {
    return {
      attempted: memoryIds.length,
      deleted: 0,
      vectorizeConfigured: Boolean(env.MEMORY_VECTORS),
    };
  }

  const vectors = env.MEMORY_VECTORS;
  const batches: string[][] = [];
  for (let index = 0; index < memoryIds.length; index += 100) {
    batches.push(
      memoryIds
        .slice(index, index + 100)
        .map((memoryId) => semanticVectorId(tenantId, memoryId, generation)),
    );
  }
  const counts = await mapBoundedConcurrency(
    batches,
    VECTOR_BATCH_CONCURRENCY,
    async (ids) => {
      try {
        const result = await vectors.deleteByIds(ids);
        return deleteCount(result, ids.length);
      } catch (error) {
        // Vectorize is an eventually consistent index. Canonical graph deletion already succeeded.
        console.error(
          JSON.stringify({
            event: "openmemory.semantic_delete_error",
            batchSize: ids.length,
            message: error instanceof Error ? error.message : "unknown_error",
          }),
        );
        return 0;
      }
    },
  );
  const deleted = counts.reduce((sum, count) => sum + count, 0);

  return {
    attempted: memoryIds.length,
    deleted,
    vectorizeConfigured: true,
  };
}

function deleteCount(result: unknown, fallback: number) {
  return typeof result === "object" &&
    result !== null &&
    "count" in result &&
    typeof result.count === "number"
    ? result.count
    : fallback;
}

export async function getSemanticIndexDiagnostic(
  env: Env,
  tenantId: string,
  inventory: IndexInventory,
): Promise<SemanticIndexDiagnostic> {
  const configured = Boolean(env.AI && env.MEMORY_VECTORS);
  const base = {
    configured,
    workersAiConfigured: Boolean(env.AI),
    vectorizeConfigured: Boolean(env.MEMORY_VECTORS),
    expectedVectors: inventory.indexableMemories,
    staleVectorCandidates: inventory.purgeableMemories,
  };

  if (!configured) {
    return {
      ...base,
      checkedVectorSample: 0,
      missingVectorSample: [],
      staleVectorSample: [],
      repairRecommended: inventory.indexableMemories > 0,
      status: "unconfigured",
    };
  }

  const expectedSample = inventory.indexableMemoryIds.slice(0, 25);
  const staleSample = inventory.purgeableMemoryIds.slice(0, 25);

  try {
    const graph = env.MEMORY_GRAPHS.get(env.MEMORY_GRAPHS.idFromName(tenantId));
    const generation = await graph.getIngestionGeneration();
    const [existingExpectedVectors, existingStaleVectors] = await Promise.all([
      getVectorsByMemoryIds(env, tenantId, expectedSample, generation),
      getVectorsByMemoryIds(env, tenantId, staleSample, generation),
    ]);
    const expectedVectorIds = new Set(
      existingExpectedVectors.map((vector) => vector.id),
    );
    const staleVectorIds = existingStaleVectors.map(
      (vector) =>
        semanticMemoryIdFromVectorId(tenantId, vector.id, generation) ??
        vector.id,
    );
    const missingVectorSample = expectedSample.filter(
      (memoryId) =>
        !expectedVectorIds.has(
          semanticVectorId(tenantId, memoryId, generation),
        ),
    );
    const repairRecommended =
      missingVectorSample.length > 0 || staleVectorIds.length > 0;

    return {
      ...base,
      checkedVectorSample: expectedSample.length,
      missingVectorSample,
      staleVectorSample: staleVectorIds,
      repairRecommended,
      status: repairRecommended ? "needs_repair" : "current",
    };
  } catch (error) {
    console.error(
      JSON.stringify({
        event: "openmemory.semantic_diagnostic_error",
        message: error instanceof Error ? error.message : "unknown_error",
      }),
    );
    return {
      ...base,
      checkedVectorSample: 0,
      missingVectorSample: [],
      staleVectorSample: [],
      repairRecommended: inventory.purgeableMemories > 0,
      status: "unchecked",
    };
  }
}

async function getVectorsByMemoryIds(
  env: Env,
  tenantId: string,
  memoryIds: string[],
  generation = 0,
) {
  const vectorsBinding = env.MEMORY_VECTORS;
  if (!vectorsBinding || memoryIds.length === 0) {
    return [];
  }

  const batches: string[][] = [];
  for (let index = 0; index < memoryIds.length; index += 100) {
    batches.push(
      memoryIds
        .slice(index, index + 100)
        .map((memoryId) => semanticVectorId(tenantId, memoryId, generation)),
    );
  }
  const chunks = await mapBoundedConcurrency(
    batches,
    VECTOR_BATCH_CONCURRENCY,
    (ids) => vectorsBinding.getByIds(ids),
  );
  return chunks.flat();
}

// Reuse the existing tenantId metadata index; no new remote metadata index is required.
export function semanticTenantPartition(tenantId: string, generation = 0) {
  return generation === 0 ? tenantId : JSON.stringify([tenantId, generation]);
}

export function semanticVectorId(
  tenantId: string,
  memoryId: string,
  generation = 0,
) {
  return `t_${hashTenantId(semanticTenantPartition(tenantId, generation))}:${memoryId}`;
}

function semanticMemoryIdFromVectorId(
  tenantId: string,
  vectorId: string,
  generation = 0,
) {
  const prefix = `t_${hashTenantId(semanticTenantPartition(tenantId, generation))}:`;
  return vectorId.startsWith(prefix)
    ? vectorId.slice(prefix.length)
    : undefined;
}

function hashTenantId(tenantId: string) {
  const cached = tenantHashCache.get(tenantId);
  if (cached !== undefined) return cached;

  let hash = 0xcbf29ce484222325n;
  for (let index = 0; index < tenantId.length; index += 1) {
    hash ^= BigInt(tenantId.charCodeAt(index));
    hash *= 0x100000001b3n;
    hash &= 0xffffffffffffffffn;
  }

  const encoded = hash.toString(16).padStart(16, "0");
  if (tenantHashCache.size >= TENANT_HASH_CACHE_MAX) {
    const oldest = tenantHashCache.keys().next().value;
    if (oldest !== undefined) tenantHashCache.delete(oldest);
  }
  tenantHashCache.set(tenantId, encoded);
  return encoded;
}

export async function embed(env: Env, text: string) {
  const response = await env.AI?.run(env.EMBEDDING_MODEL, { text });
  const data = response as { data?: number[][] };
  return data.data?.[0];
}

type EmbeddingOutcome = { values: number[] } | { error: string };

/**
 * One provider call for all texts. When the provider rejects the batch or
 * answers with the wrong number of vectors, each text is embedded on its own,
 * so one bad text cannot keep the others out of the index.
 */
async function embedMany(
  env: Env,
  texts: string[],
): Promise<EmbeddingOutcome[]> {
  if (texts.length > 1) {
    try {
      const response = (await env.AI?.run(env.EMBEDDING_MODEL, {
        text: texts,
      })) as { data?: number[][] } | undefined;
      const data = response?.data;
      if (
        Array.isArray(data) &&
        data.length === texts.length &&
        data.every((values) => Array.isArray(values) && values.length > 0)
      ) {
        return data.map((values) => ({ values }));
      }
    } catch (error) {
      logSemanticIndexError(error, {
        stage: "embed_batch",
        batchSize: texts.length,
      });
    }
  }
  return mapBoundedConcurrency(
    texts,
    EMBED_FALLBACK_CONCURRENCY,
    async (text): Promise<EmbeddingOutcome> => {
      try {
        const values = await embed(env, text);
        return values ? { values } : { error: "embedding_unavailable" };
      } catch (error) {
        logSemanticIndexError(error, { stage: "embed" });
        return { error: "semantic_index_failed" };
      }
    },
  );
}

export function isMemoryForIndex(value: unknown): value is {
  id: string;
  content: string;
  source: string;
  tags: string[];
  status: string;
  isLatest: boolean;
} {
  if (!isRecord(value)) {
    return false;
  }
  return (
    typeof value.id === "string" &&
    value.id.length > 0 &&
    typeof value.content === "string" &&
    typeof value.source === "string" &&
    Array.isArray(value.tags) &&
    value.tags.every((tag) => typeof tag === "string") &&
    typeof value.status === "string" &&
    typeof value.isLatest === "boolean"
  );
}

async function raceVectorTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  message: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(message)),
          Math.max(1, timeoutMs),
        );
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}
