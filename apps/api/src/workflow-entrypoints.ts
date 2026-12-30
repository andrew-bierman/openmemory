import {
  WorkflowEntrypoint,
  type WorkflowEvent,
  type WorkflowStep,
} from "cloudflare:workers";
import type { Env } from "./env";
import {
  type MemoryExtractionMessage,
  processMemoryExtractionMessage,
} from "./extraction-worker";
import {
  type IngestionQueueMessage,
  processSourceIngestionMessage,
} from "./source-ingestion";

export class SourceIngestionWorkflow extends WorkflowEntrypoint<
  Env,
  IngestionQueueMessage
> {
  async run(
    event: Readonly<WorkflowEvent<IngestionQueueMessage>>,
    step: WorkflowStep,
  ) {
    return step.do(
      "ingest source document",
      { retries: { limit: 3, delay: "10 seconds", backoff: "exponential" } },
      async () => {
        const result = await processSourceIngestionMessage(
          this.env,
          event.payload,
        );
        return {
          sourceId: result.sourceId,
          chunkCount: result.chunkCount,
          memoryIds: result.memories.map((memory) => memory.id),
          edgeCount: result.edges.length,
        };
      },
    );
  }
}

export class MemoryExtractionWorkflow extends WorkflowEntrypoint<
  Env,
  MemoryExtractionMessage
> {
  async run(
    event: Readonly<WorkflowEvent<MemoryExtractionMessage>>,
    step: WorkflowStep,
  ) {
    return step.do(
      "extract memory entities and relationships",
      { retries: { limit: 3, delay: "10 seconds", backoff: "exponential" } },
      async () => processMemoryExtractionMessage(this.env, event.payload),
    );
  }
}
