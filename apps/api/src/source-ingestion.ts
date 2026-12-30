import {
  type ConversationMessageInput,
  CreateMemorySchema,
  type IngestConversationInput,
  IngestConversationSchema,
  type IngestSourceInput,
  IngestSourceSchema,
} from "@openmemory/core";
import type { Env } from "./env";
import {
  enqueueMemoryExtraction,
  enqueueSavedMemoryExtraction,
  type MemoryExtractionMessage,
} from "./extraction-worker";
import type { MemoryGraph } from "./memory-graph";
import {
  enrichMemoryInput,
  MEMORY_TAG_LIMIT,
  mergeCapped,
} from "./memory-signals";
import { stripPluginEnrichment } from "./plugins";
import {
  deleteTenantVectors,
  indexMemories,
  indexMemory,
  SEMANTIC_INDEX_BATCH_SIZE,
  type SemanticIndexResult,
} from "./semantic-index";
import { ServiceUnavailableError } from "./service-errors";

export const SOURCE_INGESTION_QUEUE_NAME = "openmemory-source-ingestion";

export type SourceIngestionMessage = {
  kind?: "source";
  version: 1;
  generation?: number;
  sourceId: string;
  tenantId: string;
  /** Only on messages queued by older versions; the job row holds the input. */
  input?: IngestSourceInput;
  requestedAt: string;
};

export type ConversationIngestionMessage = {
  kind: "conversation";
  version: 1;
  generation?: number;
  sourceId: string;
  tenantId: string;
  /** Only on messages queued by older versions; the job row holds the input. */
  input?: IngestConversationInput;
  requestedAt: string;
};

export type IngestionQueueMessage =
  SourceIngestionMessage | ConversationIngestionMessage;

export type SourceIngestionResult = {
  sourceId: string;
  chunkCount: number;
  memories: Awaited<ReturnType<MemoryGraph["createMemory"]>>[];
  edges: Awaited<ReturnType<MemoryGraph["linkRelatedMemories"]>>;
};

/**
 * Queues a stored ingestion job. The message carries only identifiers, because
 * Queues rejects messages over 128 KB and sources can be larger than that.
 */
export async function enqueueSourceIngestion(
  queue: NonNullable<Env["SOURCE_INGESTION_QUEUE"]>,
  graph: Pick<MemoryGraph, "failIngestionJob">,
  message: IngestionQueueMessage,
) {
  try {
    await queue.send(message, { contentType: "json" });
  } catch (error) {
    // Nothing will pick the job up, so do not leave it "queued" forever.
    await graph
      .failIngestionJob(
        message.sourceId,
        { message: "source_ingestion_queue_unavailable" },
        message.generation,
      )
      .catch(() => undefined);
    throw new ServiceUnavailableError("source_ingestion_queue_unavailable", {
      cause: error,
    });
  }
}

const UTF8_ENCODER = new TextEncoder();
const HEX_BYTES = Array.from({ length: 256 }, (_, byte) =>
  byte.toString(16).padStart(2, "0"),
);

/**
 * Ingestion jobs are retried from the first chunk. A stable id per chunk makes
 * a retry reuse the memories that the failed attempt already wrote.
 */
async function chunkMemoryId(
  sourceId: string,
  generation: number,
  chunkIndex: number,
) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    UTF8_ENCODER.encode(JSON.stringify([sourceId, generation, chunkIndex])),
  );
  const bytes = new Uint8Array(digest);
  return `mem_${HEX_BYTES[bytes[0]!]!}${HEX_BYTES[bytes[1]!]!}${HEX_BYTES[bytes[2]!]!}${HEX_BYTES[bytes[3]!]!}-${HEX_BYTES[bytes[4]!]!}${HEX_BYTES[bytes[5]!]!}-${HEX_BYTES[bytes[6]!]!}${HEX_BYTES[bytes[7]!]!}-${HEX_BYTES[bytes[8]!]!}${HEX_BYTES[bytes[9]!]!}-${HEX_BYTES[bytes[10]!]!}${HEX_BYTES[bytes[11]!]!}${HEX_BYTES[bytes[12]!]!}${HEX_BYTES[bytes[13]!]!}${HEX_BYTES[bytes[14]!]!}${HEX_BYTES[bytes[15]!]!}`;
}

/**
 * A retried job reuses the chunks it already wrote, so it can fail and enqueue
 * them again. A direct request cannot: its client would store a second copy.
 */
function extractionEnqueuer({ retried }: { retried?: boolean }) {
  return retried ? enqueueMemoryExtraction : enqueueSavedMemoryExtraction;
}

/**
 * Runs `ingest`, indexing the memory ids it reports in batches rather than one
 * provider round trip per chunk. When `ingest` fails, the chunks it already
 * wrote are still indexed: a direct request is not retried.
 */
async function withBatchedIndexing(
  target: {
    env: Env;
    graph: MemoryGraph;
    tenantId: string;
    generation: number;
  },
  ingest: (index: (memoryId: string) => Promise<void>) => Promise<void>,
) {
  let pending: string[] = [];
  const flush = async () => {
    const memoryIds = pending;
    pending = [];
    if (memoryIds.length === 0) return;
    await indexMemoriesWithGeneration(
      target.env,
      target.tenantId,
      target.graph,
      memoryIds,
      target.generation,
    );
  };
  try {
    await ingest(async (memoryId) => {
      pending.push(memoryId);
      if (pending.length >= SEMANTIC_INDEX_BATCH_SIZE) await flush();
    });
  } catch (error) {
    await flush().catch(() => undefined);
    throw error;
  }
  await flush();
}

/**
 * Parallelizes extraction enqueueing and chunk/related graph edge creation for
 * a single ingested chunk.
 */
async function finalizeIngestedChunk(options: {
  env: Env;
  graph: MemoryGraph;
  tenantId: string;
  generation: number;
  extractionReason: MemoryExtractionMessage["reason"];
  enqueueExtraction: ReturnType<typeof extractionEnqueuer>;
  memory: SourceIngestionResult["memories"][number];
  previousMemoryId?: string;
  chunkEdgeWeight: number;
  chunkEdgeMetadata: Record<string, unknown>;
}): Promise<SourceIngestionResult["edges"]> {
  const edgePromises: Array<Promise<SourceIngestionResult["edges"]>> = [
    options.graph.linkRelatedMemories(options.memory.id, options.generation),
  ];
  if (options.previousMemoryId) {
    edgePromises.push(
      options.graph
        .addEdge(
          {
            sourceId: options.previousMemoryId,
            targetId: options.memory.id,
            relationship: "next_chunk",
            weight: options.chunkEdgeWeight,
            metadata: options.chunkEdgeMetadata,
          },
          options.generation,
        )
        .then((edge) => [edge]),
      options.graph
        .addEdge(
          {
            sourceId: options.memory.id,
            targetId: options.previousMemoryId,
            relationship: "previous_chunk",
            weight: options.chunkEdgeWeight,
            metadata: options.chunkEdgeMetadata,
          },
          options.generation,
        )
        .then((edge) => [edge]),
    );
  }
  const [, ...edgeGroups] = await Promise.all([
    options.enqueueExtraction(options.env, {
      generation: options.generation,
      memoryId: options.memory.id,
      reason: options.extractionReason,
      tenantId: options.tenantId,
    }),
    ...edgePromises,
  ]);
  return edgeGroups.flat();
}

export async function ingestSourceDocument(options: {
  env: Env;
  graph: MemoryGraph;
  input: IngestSourceInput;
  extractionReason?: MemoryExtractionMessage["reason"];
  generation?: number;
  sourceId: string;
  tenantId: string;
  /** The caller retries a failure with the same source id, as a queued job does. */
  retried?: boolean;
}): Promise<SourceIngestionResult> {
  const generation =
    options.generation ?? (await options.graph.getIngestionGeneration());
  const input = IngestSourceSchema.parse(options.input);
  const chunks = chunkSourceContent(input.content, {
    chunkSize: input.chunkSize,
    overlap: input.overlap,
  });
  const enqueueExtraction = extractionEnqueuer(options);
  const baseMetadata = stripPluginEnrichment({
    metadata: input.metadata,
  }).metadata;
  const memories: SourceIngestionResult["memories"] = [];
  const edges: SourceIngestionResult["edges"] = [];

  await withBatchedIndexing(
    {
      env: options.env,
      graph: options.graph,
      tenantId: options.tenantId,
      generation,
    },
    async (index) => {
      for (const chunk of chunks) {
        const memory = await options.graph.createMemory(
          CreateMemorySchema.parse(
            enrichMemoryInput({
              content: chunk.content,
              source: input.source,
              conversationId: input.conversationId,
              tags: input.tags,
              metadata: {
                ...baseMetadata,
                sourceId: options.sourceId,
                title: input.title,
                chunkIndex: chunk.index,
                chunkCount: chunks.length,
                chunkStart: chunk.start,
                chunkEnd: chunk.end,
                ingestion: {
                  strategy: "chunked-source-v1",
                  mode: "source-ingestion-pipeline",
                  chunkSize: input.chunkSize,
                  overlap: input.overlap,
                },
              },
              type: "insight",
            }),
          ),
          generation,
          await chunkMemoryId(options.sourceId, generation, chunk.index),
        );
        memories.push(memory);
        await index(memory.id);
        const previous = memories.at(-2);
        edges.push(
          ...(await finalizeIngestedChunk({
            env: options.env,
            graph: options.graph,
            tenantId: options.tenantId,
            generation,
            extractionReason: options.extractionReason ?? "source",
            enqueueExtraction,
            memory,
            previousMemoryId: previous?.id,
            chunkEdgeWeight: 0.9,
            chunkEdgeMetadata: {
              sourceId: options.sourceId,
              createdBy: "ingestSource",
            },
          })),
        );
      }
    },
  );

  return {
    sourceId: options.sourceId,
    chunkCount: memories.length,
    memories,
    edges,
  };
}

export async function ingestConversationTranscript(options: {
  env: Env;
  graph: MemoryGraph;
  input: IngestConversationInput;
  extractionReason?: MemoryExtractionMessage["reason"];
  generation?: number;
  sourceId: string;
  tenantId: string;
  /** The caller retries a failure with the same source id, as a queued job does. */
  retried?: boolean;
}): Promise<SourceIngestionResult> {
  const generation =
    options.generation ?? (await options.graph.getIngestionGeneration());
  const input = IngestConversationSchema.parse(options.input);
  const chunks = chunkConversationMessages(input.messages, {
    chunkSize: input.chunkSize,
    overlap: input.overlap,
  });
  const enqueueExtraction = extractionEnqueuer(options);
  const baseMetadata = stripPluginEnrichment({
    metadata: input.metadata,
  }).metadata;
  // A caller may already use every tag a memory can hold.
  const conversationTags = mergeCapped(
    input.tags,
    ["conversation"],
    MEMORY_TAG_LIMIT,
  );
  const memories: SourceIngestionResult["memories"] = [];
  const edges: SourceIngestionResult["edges"] = [];

  await withBatchedIndexing(
    {
      env: options.env,
      graph: options.graph,
      tenantId: options.tenantId,
      generation,
    },
    async (index) => {
      for (const [chunkIndex, chunk] of chunks.entries()) {
        const memory = await options.graph.createMemory(
          CreateMemorySchema.parse(
            enrichMemoryInput({
              content: chunk.content,
              source: input.source,
              conversationId: input.conversationId,
              tags: conversationTags,
              metadata: {
                ...baseMetadata,
                sourceId: options.sourceId,
                title: input.title,
                conversationId: input.conversationId,
                messageStartIndex: chunk.messageStartIndex,
                messageEndIndex: chunk.messageEndIndex,
                messageCount: input.messages.length,
                roles: chunk.roles,
                startedAt: chunk.startedAt,
                endedAt: chunk.endedAt,
                ingestion: {
                  strategy: "conversation-transcript-v1",
                  mode: "conversation-ingestion-pipeline",
                  chunkSize: input.chunkSize,
                  overlap: input.overlap,
                },
              },
              type: "episode",
              importance: 0.64,
            }),
          ),
          generation,
          await chunkMemoryId(options.sourceId, generation, chunkIndex),
        );
        memories.push(memory);
        await index(memory.id);
        const previous = memories.at(-2);
        edges.push(
          ...(await finalizeIngestedChunk({
            env: options.env,
            graph: options.graph,
            tenantId: options.tenantId,
            generation,
            extractionReason: options.extractionReason ?? "source",
            enqueueExtraction,
            memory,
            previousMemoryId: previous?.id,
            chunkEdgeWeight: 0.92,
            chunkEdgeMetadata: {
              sourceId: options.sourceId,
              conversationId: input.conversationId,
              createdBy: "ingestConversation",
            },
          })),
        );
      }
    },
  );

  return {
    sourceId: options.sourceId,
    chunkCount: memories.length,
    memories,
    edges,
  };
}

// Vectorize cannot participate in the graph SQL transaction. Check on both sides
// of the provider call and compensate a late upsert with a tenant-scoped delete.
// Provider failure/eventual consistency can delay physical deletion; recall still
// hydrates through the canonical graph, whose mutations are generation-fenced.
export async function indexMemoryWithGeneration(
  env: Env,
  tenantId: string,
  graph: Pick<MemoryGraph, "getIngestionGeneration">,
  memory: { id: string },
  generation: number,
) {
  return fenceIndexing(env, tenantId, graph, [memory.id], generation, () =>
    indexMemory(env, tenantId, memory, generation),
  );
}

async function indexMemoriesWithGeneration(
  env: Env,
  tenantId: string,
  graph: Pick<MemoryGraph, "getIngestionGeneration">,
  memoryIds: string[],
  generation: number,
) {
  return fenceIndexing(env, tenantId, graph, memoryIds, generation, () =>
    indexMemories(env, tenantId, memoryIds, generation),
  );
}

async function fenceIndexing<
  T extends SemanticIndexResult | SemanticIndexResult[],
>(
  env: Env,
  tenantId: string,
  graph: Pick<MemoryGraph, "getIngestionGeneration">,
  memoryIds: string[],
  generation: number,
  index: () => Promise<T>,
): Promise<T> {
  if ((await graph.getIngestionGeneration()) !== generation) {
    throw new Error("ingestion_cancelled_by_purge");
  }
  const indexed = await index();
  if ((await graph.getIngestionGeneration()) !== generation) {
    // A stale result already deleted its own vector.
    const results = [indexed].flat() as SemanticIndexResult[];
    await deleteTenantVectors(
      env,
      tenantId,
      memoryIds.filter(
        (_id, position) =>
          results[position]?.error !== "stale_memory_generation",
      ),
      generation,
    );
    throw new Error("ingestion_cancelled_by_purge");
  }
  return indexed;
}

export async function processSourceIngestionMessage(
  env: Env,
  message: IngestionQueueMessage,
) {
  const graph = getGraphForTenant(env, message.tenantId);
  const job = await graph.startIngestionJob(
    message.sourceId,
    message.generation,
  );
  // Purging a tenant also removes its ingestion jobs. A delayed delivery must
  // not recreate that tenant's data from the content retained in the message.
  if (!job) {
    return {
      sourceId: message.sourceId,
      chunkCount: 0,
      memories: [],
      edges: [],
    } satisfies SourceIngestionResult;
  }

  try {
    const result =
      message.kind === "conversation"
        ? await ingestConversationTranscript({
            env,
            graph,
            input: IngestConversationSchema.parse(message.input ?? job.input),
            sourceId: message.sourceId,
            tenantId: message.tenantId,
            generation: job.generation,
            retried: true,
          })
        : await ingestSourceDocument({
            env,
            graph,
            input: IngestSourceSchema.parse(message.input ?? job.input),
            sourceId: message.sourceId,
            tenantId: message.tenantId,
            generation: job.generation,
            retried: true,
          });
    await graph.completeIngestionJob(message.sourceId, result, job.generation);
    return result;
  } catch (error) {
    if ((await graph.getIngestionGeneration()) !== job.generation) {
      return {
        sourceId: message.sourceId,
        chunkCount: 0,
        memories: [],
        edges: [],
      } satisfies SourceIngestionResult;
    }
    await graph.failIngestionJob(
      message.sourceId,
      {
        message: error instanceof Error ? error.message : "unknown error",
      },
      job.generation,
    );
    throw error;
  }
}

const MIN_CHUNK_ADVANCE_RATIO = 0.15;

type ResolvedChunkOptions = {
  chunkSize: number;
  overlap: number;
  minAdvance: number;
};

/**
 * Clamps chunking options at the boundary so direct callers and schema callers
 * behave the same way. Overlap above half of chunkSize is capped explicitly:
 * an overlap equal to chunkSize would advance by one character (or zero) and
 * turn one document into one memory per character.
 */
function resolveChunkOptions(options: {
  chunkSize: number;
  overlap: number;
}): ResolvedChunkOptions {
  const chunkSize = Math.floor(options.chunkSize);
  if (!Number.isFinite(chunkSize) || chunkSize < 1) {
    throw new Error("invalid_chunk_size");
  }
  const maxOverlap = Math.floor(chunkSize / 2);
  const requestedOverlap = Number.isFinite(options.overlap)
    ? Math.floor(options.overlap)
    : 0;
  const overlap = Math.min(Math.max(requestedOverlap, 0), maxOverlap);
  // Boundary search can fall back to 65% of the window. With overlap capped at
  // 50%, a full window advances by at least ~15% of chunkSize; keep a one
  // character floor for tiny chunk sizes used by direct callers.
  const minAdvance = Math.max(
    1,
    Math.floor(chunkSize * MIN_CHUNK_ADVANCE_RATIO),
  );
  return { chunkSize, overlap, minAdvance };
}

type RenderedConversationMessage = ConversationMessageInput & {
  index: number;
  rendered: string;
};

export function chunkConversationMessages(
  messages: ConversationMessageInput[],
  options: { chunkSize: number; overlap: number },
) {
  const { chunkSize, overlap } = resolveChunkOptions(options);
  const normalizedMessages: RenderedConversationMessage[] = [];
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index]!;
    const content = message.content.replace(/\s+/g, " ").trim();
    if (content.length === 0) continue;
    const normalized = { ...message, content, index };
    normalizedMessages.push({
      ...normalized,
      rendered: renderConversationMessage(normalized),
    });
  }
  const chunks: Array<{
    content: string;
    messageStartIndex: number;
    messageEndIndex: number;
    roles: string[];
    startedAt?: string;
    endedAt?: string;
  }> = [];
  let currentMessages: RenderedConversationMessage[] = [];
  let currentLength = 0;

  for (const message of normalizedMessages) {
    const nextLength =
      currentLength +
      (currentMessages.length > 0 ? 1 : 0) +
      message.rendered.length;
    if (currentMessages.length > 0 && nextLength > chunkSize) {
      chunks.push(renderConversationChunk(currentMessages));
      if (chunks.length > normalizedMessages.length) {
        throw new Error("conversation_chunking_did_not_converge");
      }
      const carried = carryOverConversationMessages(currentMessages, overlap);
      currentMessages = carried.messages;
      currentLength = carried.length;
    }
    currentMessages.push(message);
    currentLength =
      currentMessages.length === 1
        ? message.rendered.length
        : currentLength + 1 + message.rendered.length;
  }

  if (currentMessages.length > 0) {
    chunks.push(renderConversationChunk(currentMessages));
  }

  return chunks;
}

export function getGraphForTenant(env: Env, tenantId: string) {
  return env.MEMORY_GRAPHS.get(env.MEMORY_GRAPHS.idFromName(tenantId));
}

export function chunkSourceContent(
  content: string,
  options: { chunkSize: number; overlap: number },
) {
  const { chunkSize, overlap, minAdvance } = resolveChunkOptions(options);
  const normalized = content.replace(/\s+/g, " ").trim();
  if (normalized.length === 0) return [];
  if (normalized.length <= chunkSize) {
    return [
      {
        content: normalized,
        index: 0,
        start: 0,
        end: normalized.length,
      },
    ];
  }

  const chunks: Array<{
    content: string;
    index: number;
    start: number;
    end: number;
  }> = [];
  // Every full-window iteration advances by at least minAdvance characters,
  // which bounds the chunk count well below one chunk per character.
  const maxIterations = Math.ceil(normalized.length / minAdvance) + 1;
  let iterations = 0;
  let start = 0;

  while (start < normalized.length) {
    if (++iterations > maxIterations) {
      throw new Error("source_chunking_did_not_converge");
    }
    const hardEnd = Math.min(start + chunkSize, normalized.length);
    const end =
      hardEnd === normalized.length
        ? hardEnd
        : wholeCharacterEnd(
            normalized,
            start,
            findChunkBoundary(normalized, start, hardEnd),
          );
    chunks.push({
      content: normalized.slice(start, end).trim(),
      index: chunks.length,
      start,
      end,
    });

    if (end === normalized.length) {
      break;
    }

    // Continue from the real end. A boundary can fall short of `chunkSize`, and
    // a fixed step would skip the text in between. This always advances: chunks
    // are at least 65% of `chunkSize` and overlap is at most 50%, with an
    // explicit minimum advance as a final guard.
    start = wholeCharacterEnd(
      normalized,
      start,
      Math.max(end - overlap, start + minAdvance),
    );
  }

  return chunks.filter((chunk) => chunk.content.length > 0);
}

/**
 * Moves a cut off the middle of a surrogate pair, such as an emoji: back by one,
 * or forward when that would leave nothing after `start`.
 */
function wholeCharacterEnd(content: string, start: number, cut: number) {
  if (cut <= 0 || cut >= content.length) return cut;
  const low = content.charCodeAt(cut);
  const high = content.charCodeAt(cut - 1);
  const splitsPair =
    low >= 0xdc00 && low <= 0xdfff && high >= 0xd800 && high <= 0xdbff;
  if (!splitsPair) return cut;
  return cut - 1 > start ? cut - 1 : cut + 1;
}

function findChunkBoundary(content: string, start: number, hardEnd: number) {
  // Whitespace is already collapsed to single spaces. Search only the part of
  // the window that can hold a boundary, not back to the start of the document.
  const minEnd = start + Math.floor((hardEnd - start) * 0.65);
  if (hardEnd <= minEnd + 1) return hardEnd;
  const spacePos = content.lastIndexOf(" ", hardEnd - 1);
  return spacePos > minEnd ? spacePos + 1 : hardEnd;
}

function renderConversationChunk(messages: RenderedConversationMessage[]) {
  let startedAt: string | undefined;
  let endedAt: string | undefined;
  const roles = new Set<string>();
  const lines: string[] = [];
  for (const message of messages) {
    roles.add(message.role);
    lines.push(message.rendered);
    if (message.timestamp) {
      if (startedAt === undefined) startedAt = message.timestamp;
      endedAt = message.timestamp;
    }
  }
  return {
    content: lines.join("\n").trim(),
    messageStartIndex: messages[0]?.index ?? 0,
    messageEndIndex: messages.at(-1)?.index ?? 0,
    roles: [...roles],
    startedAt,
    endedAt,
  };
}

function renderConversationMessage(
  message: ConversationMessageInput & { index: number },
) {
  const speaker = message.name
    ? `${message.role} ${message.name}`
    : message.role;
  const timestamp = message.timestamp ? ` @ ${message.timestamp}` : "";
  return `${message.index + 1}. ${speaker}${timestamp}: ${message.content}`;
}

function carryOverConversationMessages(
  messages: RenderedConversationMessage[],
  overlap: number,
): { messages: RenderedConversationMessage[]; length: number } {
  if (overlap <= 0) {
    return { messages: [], length: 0 };
  }
  const carried: RenderedConversationMessage[] = [];
  let sumRendered = 0;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i]!;
    if (sumRendered + message.rendered.length > overlap) {
      break;
    }
    carried.push(message);
    sumRendered += message.rendered.length;
  }
  if (carried.length === 0) {
    return { messages: [], length: 0 };
  }
  carried.reverse();
  return {
    messages: carried,
    length: sumRendered + (carried.length - 1),
  };
}
