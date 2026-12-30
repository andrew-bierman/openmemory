import { normalizeTenantId } from "@openmemory/core";
import { parseWorkGeneration } from "./background-work";
import type { Env } from "./env";
import { extractMemorySignals } from "./memory-signals";
import { isRecord } from "./utils";

export const MEMORY_EXTRACTION_QUEUE_NAME = "openmemory-memory-extraction";

export type MemoryExtractionMessage = {
  version: 1;
  generation?: number;
  memoryId: string;
  tenantId: string;
  requestedAt: string;
  reason: "create" | "update" | "source";
};

export async function enqueueMemoryExtraction(
  env: Env,
  message: Omit<MemoryExtractionMessage, "requestedAt" | "version">,
) {
  const payload: MemoryExtractionMessage = {
    ...message,
    version: 1,
    requestedAt: new Date().toISOString(),
  };
  if (!env.MEMORY_EXTRACTION_QUEUE) {
    await processMemoryExtractionMessage(env, payload);
    return { queued: false };
  }

  await env.MEMORY_EXTRACTION_QUEUE.send(payload, { contentType: "json" });
  return { queued: true };
}

/**
 * For a caller whose memory is already saved. An error would make the client
 * send it again and store it twice, so a failed enqueue is only logged.
 */
export async function enqueueSavedMemoryExtraction(
  env: Env,
  message: Parameters<typeof enqueueMemoryExtraction>[1],
) {
  try {
    await enqueueMemoryExtraction(env, message);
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
        memoryId: message.memoryId,
        message: error instanceof Error ? error.message : String(error),
      }),
    );
  }
}

function notFoundExtractionResult(memoryId: string) {
  return {
    applied: false,
    edgeCount: 0,
    memoryId,
    reason: "not_found" as const,
  };
}

export async function processMemoryExtractionMessage(
  env: Env,
  message: MemoryExtractionMessage,
) {
  const graph = env.MEMORY_GRAPHS.get(
    env.MEMORY_GRAPHS.idFromName(message.tenantId),
  );
  const generation = parseWorkGeneration(message.generation);
  // Enforce the purge barrier before reading any memory row so stale
  // pre-purge deliveries never inspect a restored same-ID memory.
  if ((await graph.getIngestionGeneration()) !== generation) {
    return notFoundExtractionResult(message.memoryId);
  }
  const memory = await graph.getMemory(message.memoryId);
  if (!memory) {
    return notFoundExtractionResult(message.memoryId);
  }

  const signals = extractMemorySignals(memory.content);
  let result: Awaited<ReturnType<typeof graph.applyExtractedSignals>>;
  try {
    result = await graph.applyExtractedSignals(
      message.memoryId,
      signals,
      generation,
    );
  } catch (error) {
    if ((await graph.getIngestionGeneration()) !== generation) {
      return notFoundExtractionResult(message.memoryId);
    }
    throw error;
  }
  return {
    applied: result.applied,
    edgeCount: result.edges.length,
    entityCount: signals.entityIds.length,
    memoryId: message.memoryId,
    relationshipCount: signals.relationships.length,
  };
}

export function parseMemoryExtractionMessage(
  value: unknown,
): MemoryExtractionMessage {
  if (!isRecord(value)) {
    throw new Error("Invalid memory extraction queue message.");
  }
  const memoryId =
    typeof value.memoryId === "string" ? value.memoryId.trim() : "";
  const tenantId =
    typeof value.tenantId === "string" ? value.tenantId.trim() : "";
  if (!memoryId || !tenantId || !normalizeTenantId(tenantId)) {
    throw new Error("Memory extraction identifiers are required.");
  }
  return {
    version: 1,
    generation: parseWorkGeneration(value.generation),
    memoryId,
    tenantId,
    requestedAt:
      typeof value.requestedAt === "string"
        ? value.requestedAt
        : new Date().toISOString(),
    reason: parseExtractionReason(value.reason),
  };
}

function parseExtractionReason(
  value: unknown,
): MemoryExtractionMessage["reason"] {
  if (value === "update" || value === "source") {
    return value;
  }
  return "create";
}
