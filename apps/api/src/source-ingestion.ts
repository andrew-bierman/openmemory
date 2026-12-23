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
  type MemoryExtractionMessage,
} from "./extraction-worker";
import type { MemoryGraph } from "./memory-graph";
import { enrichMemoryInput } from "./memory-signals";
import { stripPluginEnrichment } from "./plugins";
import { deleteTenantVectors, indexMemory } from "./semantic-index";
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
  edges: Awaited<ReturnType<MemoryGraph["addEdge"]>>[];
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
    new TextEncoder().encode(
      JSON.stringify([sourceId, generation, chunkIndex]),
    ),
  );
  const hex = Array.from(new Uint8Array(digest).slice(0, 16), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  return `mem_${hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5")}`;
}

export async function ingestSourceDocument(options: {
  env: Env;
  graph: MemoryGraph;
  input: IngestSourceInput;
  extractionReason?: MemoryExtractionMessage["reason"];
  generation?: number;
  sourceId: string;
  tenantId: string;
}): Promise<SourceIngestionResult> {
  const generation =
    options.generation ?? (await options.graph.getIngestionGeneration());
  const input = IngestSourceSchema.parse(options.input);
  const chunks = chunkSourceContent(input.content, {
    chunkSize: input.chunkSize,
    overlap: input.overlap,
  });
  const memories: SourceIngestionResult["memories"] = [];
  const edges: SourceIngestionResult["edges"] = [];

  for (const chunk of chunks) {
    const memory = await options.graph.createMemory(
      CreateMemorySchema.parse(
        enrichMemoryInput({
          content: chunk.content,
          source: input.source,
          conversationId: input.conversationId,
          tags: input.tags,
          metadata: {
            ...stripPluginEnrichment({ metadata: input.metadata }).metadata,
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
    await indexMemoryWithGeneration(
      options.env,
      options.tenantId,
      options.graph,
      memory,
      generation,
    );
    await enqueueMemoryExtraction(options.env, {
      generation,
      memoryId: memory.id,
      reason: options.extractionReason ?? "source",
      tenantId: options.tenantId,
    });
    memories.push(memory);
    edges.push(
      ...(await options.graph.linkRelatedMemories(memory.id, generation)),
    );

    const previous = memories.at(-2);
    if (previous) {
      edges.push(
        await options.graph.addEdge(
          {
            sourceId: previous.id,
            targetId: memory.id,
            relationship: "next_chunk",
            weight: 0.9,
            metadata: {
              sourceId: options.sourceId,
              createdBy: "ingestSource",
            },
          },
          generation,
        ),
      );
      edges.push(
        await options.graph.addEdge(
          {
            sourceId: memory.id,
            targetId: previous.id,
            relationship: "previous_chunk",
            weight: 0.9,
            metadata: {
              sourceId: options.sourceId,
              createdBy: "ingestSource",
            },
          },
          generation,
        ),
      );
    }
  }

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
}): Promise<SourceIngestionResult> {
  const generation =
    options.generation ?? (await options.graph.getIngestionGeneration());
  const input = IngestConversationSchema.parse(options.input);
  const chunks = chunkConversationMessages(input.messages, {
    chunkSize: input.chunkSize,
    overlap: input.overlap,
  });
  const memories: SourceIngestionResult["memories"] = [];
  const edges: SourceIngestionResult["edges"] = [];

  for (const [chunkIndex, chunk] of chunks.entries()) {
    const memory = await options.graph.createMemory(
      CreateMemorySchema.parse(
        enrichMemoryInput({
          content: chunk.content,
          source: input.source,
          conversationId: input.conversationId,
          tags: [...new Set([...input.tags, "conversation"])],
          metadata: {
            ...stripPluginEnrichment({ metadata: input.metadata }).metadata,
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
    await indexMemoryWithGeneration(
      options.env,
      options.tenantId,
      options.graph,
      memory,
      generation,
    );
    await enqueueMemoryExtraction(options.env, {
      generation,
      memoryId: memory.id,
      reason: options.extractionReason ?? "source",
      tenantId: options.tenantId,
    });
    memories.push(memory);
    edges.push(
      ...(await options.graph.linkRelatedMemories(memory.id, generation)),
    );

    const previous = memories.at(-2);
    if (previous) {
      edges.push(
        await options.graph.addEdge(
          {
            sourceId: previous.id,
            targetId: memory.id,
            relationship: "next_chunk",
            weight: 0.92,
            metadata: {
              sourceId: options.sourceId,
              conversationId: input.conversationId,
              createdBy: "ingestConversation",
            },
          },
          generation,
        ),
      );
      edges.push(
        await options.graph.addEdge(
          {
            sourceId: memory.id,
            targetId: previous.id,
            relationship: "previous_chunk",
            weight: 0.92,
            metadata: {
              sourceId: options.sourceId,
              conversationId: input.conversationId,
              createdBy: "ingestConversation",
            },
          },
          generation,
        ),
      );
    }
  }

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
  if ((await graph.getIngestionGeneration()) !== generation) {
    throw new Error("ingestion_cancelled_by_purge");
  }
  const result = await indexMemory(env, tenantId, memory, generation);
  if ((await graph.getIngestionGeneration()) !== generation) {
    if (result.error !== "stale_memory_generation")
      await deleteTenantVectors(env, tenantId, [memory.id], generation);
    throw new Error("ingestion_cancelled_by_purge");
  }
  return result;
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
          })
        : await ingestSourceDocument({
            env,
            graph,
            input: IngestSourceSchema.parse(message.input ?? job.input),
            sourceId: message.sourceId,
            tenantId: message.tenantId,
            generation: job.generation,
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

export function chunkConversationMessages(
  messages: ConversationMessageInput[],
  options: { chunkSize: number; overlap: number },
) {
  const normalizedMessages = messages.map((message, index) => ({
    ...message,
    content: message.content.replace(/\s+/g, " ").trim(),
    index,
  }));
  const chunks: Array<{
    content: string;
    messageStartIndex: number;
    messageEndIndex: number;
    roles: string[];
    startedAt?: string;
    endedAt?: string;
  }> = [];
  let currentMessages: typeof normalizedMessages = [];
  let currentLength = 0;

  for (const message of normalizedMessages) {
    const rendered = renderConversationMessage(message);
    const nextLength =
      currentLength + (currentMessages.length > 0 ? 1 : 0) + rendered.length;
    if (currentMessages.length > 0 && nextLength > options.chunkSize) {
      chunks.push(renderConversationChunk(currentMessages));
      currentMessages = carryOverConversationMessages(
        currentMessages,
        options.overlap,
      );
      currentLength = renderConversationMessages(currentMessages).length;
    }
    currentMessages.push(message);
    currentLength = renderConversationMessages(currentMessages).length;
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
  const normalized = content.replace(/\s+/g, " ").trim();
  if (normalized.length <= options.chunkSize) {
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
  // An overlap near or above the chunk size would advance the window by only a
  // character or so and turn one document into tens of thousands of chunks.
  const overlap = Math.min(options.overlap, Math.floor(options.chunkSize / 2));
  let start = 0;

  while (start < normalized.length) {
    const hardEnd = Math.min(start + options.chunkSize, normalized.length);
    const end =
      hardEnd === normalized.length
        ? hardEnd
        : findChunkBoundary(normalized, start, hardEnd);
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
    // are at least 65% of `chunkSize` and overlap is at most 50%.
    start = end - overlap;
  }

  return chunks.filter((chunk) => chunk.content.length > 0);
}

function findChunkBoundary(content: string, start: number, hardEnd: number) {
  // Whitespace is already collapsed to single spaces. Search only the part of
  // the window that can hold a boundary, not back to the start of the document.
  const minEnd = start + Math.floor((hardEnd - start) * 0.65);
  const offset = content.slice(minEnd + 1, hardEnd + 1).lastIndexOf(" ");
  return offset >= 0 ? minEnd + offset + 2 : hardEnd;
}

function renderConversationChunk(
  messages: Array<ConversationMessageInput & { index: number }>,
) {
  return {
    content: renderConversationMessages(messages),
    messageStartIndex: messages[0]?.index ?? 0,
    messageEndIndex: messages.at(-1)?.index ?? 0,
    roles: [...new Set(messages.map((message) => message.role))],
    startedAt: messages.find((message) => message.timestamp)?.timestamp,
    endedAt: messages
      .slice()
      .reverse()
      .find((message) => message.timestamp)?.timestamp,
  };
}

function renderConversationMessages(
  messages: Array<ConversationMessageInput & { index: number }>,
) {
  return messages.map(renderConversationMessage).join("\n").trim();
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
  messages: Array<ConversationMessageInput & { index: number }>,
  overlap: number,
) {
  if (overlap <= 0) {
    return [];
  }
  const carried: Array<ConversationMessageInput & { index: number }> = [];
  let length = 0;
  for (const message of messages.slice().reverse()) {
    const rendered = renderConversationMessage(message);
    if (carried.length > 0 && length + rendered.length > overlap) {
      break;
    }
    carried.unshift(message);
    length += rendered.length;
  }
  return carried;
}
