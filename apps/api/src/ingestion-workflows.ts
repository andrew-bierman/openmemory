import {
  IngestConversationSchema,
  IngestSourceSchema,
  normalizeTenantId,
} from "@openmemory/core";
import { parseWorkGeneration, workflowInstanceId } from "./background-work";
import type { Env } from "./env";
import {
  type MemoryExtractionMessage,
  parseMemoryExtractionMessage,
  processMemoryExtractionMessage,
} from "./extraction-worker";
import { writeErrorAnalytics } from "./observability";
import {
  getGraphForTenant,
  type IngestionQueueMessage,
  processSourceIngestionMessage,
} from "./source-ingestion";
import { isRecord, mapBoundedConcurrency } from "./utils";

const WORKFLOW_RETENTION = {
  successRetention: "7 days",
  errorRetention: "14 days",
} as const;

function isAlreadyExistsError(error: unknown): boolean {
  const text = error instanceof Error ? error.message : String(error);
  return text.toLowerCase().includes("already");
}

export async function handleMemoryExtractionQueue(
  batch: MessageBatch<unknown>,
  requestEnv: Env,
) {
  await mapBoundedConcurrency(batch.messages, 4, async (message) => {
    try {
      const body = parseMemoryExtractionMessage(message.body);
      if (requestEnv.MEMORY_EXTRACTION_WORKFLOW) {
        await startMemoryExtractionWorkflow(requestEnv, body);
      } else {
        await processMemoryExtractionMessage(requestEnv, body);
      }
      message.ack();
    } catch (error) {
      console.error(
        JSON.stringify({
          event: "openmemory.memory_extraction_error",
          memoryId: isRecord(message.body) ? message.body.memoryId : undefined,
          message: error instanceof Error ? error.message : "unknown error",
        }),
      );
      writeErrorAnalytics(requestEnv, {
        event: "openmemory.memory_extraction_error",
        message: error instanceof Error ? error.message : "unknown error",
      });
      message.retry({ delaySeconds: Math.min(300, 10 * message.attempts) });
    }
  });
}

export async function handleSourceIngestionQueue(
  batch: MessageBatch<unknown>,
  requestEnv: Env,
) {
  await mapBoundedConcurrency(batch.messages, 4, async (message) => {
    try {
      const body = parseSourceIngestionMessage(message.body);
      if (requestEnv.SOURCE_INGESTION_WORKFLOW) {
        await startSourceIngestionWorkflow(requestEnv, body);
      } else {
        await processSourceIngestionMessage(requestEnv, body);
      }
      message.ack();
    } catch (error) {
      console.error(
        JSON.stringify({
          event: "openmemory.source_ingestion_error",
          sourceId: isRecord(message.body) ? message.body.sourceId : undefined,
          message: error instanceof Error ? error.message : "unknown error",
        }),
      );
      writeErrorAnalytics(requestEnv, {
        event: "openmemory.source_ingestion_error",
        message: error instanceof Error ? error.message : "unknown error",
      });
      message.retry({ delaySeconds: Math.min(300, 10 * message.attempts) });
    }
  });
}

export async function startMemoryExtractionWorkflow(
  requestEnv: Env,
  message: MemoryExtractionMessage,
) {
  const workflow = requestEnv.MEMORY_EXTRACTION_WORKFLOW;
  if (!workflow) return;
  try {
    await workflow.create({
      id: await workflowInstanceId(
        "extract",
        message.tenantId,
        message.memoryId,
        message.generation ?? 0,
      ),
      params: message,
      retention: WORKFLOW_RETENTION,
    });
  } catch (error) {
    if (!isAlreadyExistsError(error)) {
      throw error;
    }
  }
}

export function parseSourceIngestionMessage(
  value: unknown,
): IngestionQueueMessage {
  if (!isRecord(value)) {
    throw new Error("Invalid source ingestion queue message.");
  }
  if (
    typeof value.sourceId !== "string" ||
    !value.sourceId ||
    typeof value.tenantId !== "string" ||
    !normalizeTenantId(value.tenantId)
  ) {
    throw new Error("Source ingestion identifiers are required.");
  }
  const generation = parseWorkGeneration(value.generation);
  if (value.kind === "conversation") {
    return {
      kind: "conversation",
      version: 1,
      sourceId: value.sourceId,
      tenantId: value.tenantId,
      generation,
      input:
        value.input === undefined
          ? undefined
          : IngestConversationSchema.parse(value.input),
      requestedAt:
        typeof value.requestedAt === "string"
          ? value.requestedAt
          : new Date().toISOString(),
    };
  }
  return {
    kind: "source",
    version: 1,
    sourceId: value.sourceId,
    tenantId: value.tenantId,
    generation,
    input:
      value.input === undefined
        ? undefined
        : IngestSourceSchema.parse(value.input),
    requestedAt:
      typeof value.requestedAt === "string"
        ? value.requestedAt
        : new Date().toISOString(),
  };
}

export async function startSourceIngestionWorkflow(
  requestEnv: Env,
  message: IngestionQueueMessage,
) {
  const workflow = requestEnv.SOURCE_INGESTION_WORKFLOW;
  if (!workflow) return;
  const graph = getGraphForTenant(requestEnv, message.tenantId);
  const generation = message.generation ?? 0;
  if ((await graph.getIngestionGeneration()) !== generation) return;
  const [job, id] = await Promise.all([
    graph.getIngestionJob(message.sourceId),
    workflowInstanceId("ingest", message.tenantId, message.sourceId, generation),
  ]);
  if (!job || job.status === "completed") return;
  // The workflow marks the job as processing itself. Doing it here would leave
  // it so for good when no workflow starts, or when one has already failed.
  try {
    await workflow.create({
      id,
      params: message,
      retention: WORKFLOW_RETENTION,
    });
  } catch (error) {
    if (!isAlreadyExistsError(error)) {
      // A later delivery that does start the workflow restarts the job.
      await graph.failIngestionJob(
        message.sourceId,
        { message: "source_ingestion_workflow_unavailable" },
        generation,
      );
      throw error;
    }
  }
}
