import { describe, expect, test, vi } from "vitest";
import type { Env } from "../src/env";
import {
  type IngestionQueueMessage,
  processSourceIngestionMessage,
} from "../src/source-ingestion";
import { createLocalMemoryGraph } from "./support/local-memory-graph";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class MockDurableObject {
    protected ctx: unknown;
    protected env: unknown;
    constructor(ctx: unknown, env: unknown) {
      this.ctx = ctx;
      this.env = env;
    }
  },
}));

const { MemoryGraph } = await import("../src/memory-graph");

async function harness() {
  const graph = (await createLocalMemoryGraph(MemoryGraph)).graph;
  const otherGraph = (await createLocalMemoryGraph(MemoryGraph)).graph;
  for (const target of [graph, otherGraph])
    await target.createIngestionJob({ sourceId: "source-shared", input: {} });
  const aiRun = vi.fn(async () => ({ data: [[0.1, 0.2]] }));
  const upsert = vi.fn(async () => {});
  const send = vi.fn(async () => {});
  const env = {
    MEMORY_GRAPHS: {
      idFromName: (id: string) => id,
      get: (id: string) => (id === "tenant-a" ? graph : otherGraph),
    },
    AI: { run: aiRun },
    MEMORY_VECTORS: { upsert },
    MEMORY_EXTRACTION_QUEUE: { send },
    EMBEDDING_MODEL: "@cf/test",
  } as unknown as Env;
  return { graph, otherGraph, env, providers: [aiRun, upsert, send] };
}

function message(
  kind: "source" | "conversation",
  generation?: number,
): IngestionQueueMessage {
  const common = {
    version: 1 as const,
    ...(generation === undefined ? {} : { generation }),
    sourceId: "source-shared",
    tenantId: "tenant-a",
    requestedAt: "2026-10-17T00:00:00Z",
  };
  const input = {
    source: "test",
    tags: [],
    metadata: {},
    chunkSize: 1000,
    overlap: 0,
  };
  return kind === "source"
    ? { ...common, kind, input: { ...input, content: "Private content" } }
    : {
        ...common,
        kind,
        input: {
          ...input,
          conversationId: "conversation-a",
          messages: [{ role: "user", content: "Private conversation" }],
        },
      };
}

describe("source ingestion lifecycle", () => {
  test.each(["source", "conversation"] as const)(
    "does not recreate data from delayed %s delivery after its job was purged",
    async (kind) => {
      // Control: with the job still present, delivery writes to tenant-a only.
      const live = await harness();
      await expect(
        processSourceIngestionMessage(live.env, message(kind)),
      ).resolves.toMatchObject({ chunkCount: 1 });
      expect(await live.graph.listMemories(10, true)).toHaveLength(1);
      expect(await live.otherGraph.listMemories(10, true)).toEqual([]);
      for (const provider of live.providers) expect(provider).toHaveBeenCalled();

      const h = await harness();
      // The canonical purge removes ingestion_jobs as well as memories.
      await h.graph.purgeTenantData();
      // Both a legacy delivery and one carrying the current generation.
      for (const generation of [undefined, 1]) {
        await expect(
          processSourceIngestionMessage(h.env, message(kind, generation)),
        ).resolves.toEqual({
          sourceId: "source-shared",
          chunkCount: 0,
          memories: [],
          edges: [],
        });
      }
      expect(await h.graph.listMemories(10, true)).toEqual([]);
      expect(await h.graph.getIngestionJob("source-shared")).toBeUndefined();
      expect(
        (await h.otherGraph.getIngestionJob("source-shared"))?.status,
      ).toBe("queued");
      for (const provider of h.providers)
        expect(provider).not.toHaveBeenCalled();
    },
  );
});
