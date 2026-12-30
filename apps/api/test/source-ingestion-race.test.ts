import { describe, expect, test, vi } from "vitest";
import type { Env } from "../src/env";
import { processMemoryExtractionMessage } from "../src/extraction-worker";
import type { IngestionQueueMessage } from "../src/source-ingestion";
import { processSourceIngestionMessage } from "../src/source-ingestion";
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

function barrier() {
  let arrive!: () => void;
  let resume!: () => void;
  const reached = new Promise<void>((resolve) => {
    arrive = resolve;
  });
  const released = new Promise<void>((resolve) => {
    resume = resolve;
  });
  return {
    reached,
    resume,
    async pause() {
      arrive();
      await released;
    },
  };
}

function message(
  kind: "source" | "conversation",
  generation = 0,
): IngestionQueueMessage {
  const common = {
    version: 1 as const,
    sourceId: "same-source",
    tenantId: "tenant-a",
    generation,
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
    ? {
        ...common,
        kind,
        input: { ...input, content: "Private content for ingestion." },
      }
    : {
        ...common,
        kind,
        input: {
          ...input,
          conversationId: "conversation",
          messages: [
            { role: "user", content: "Private content for ingestion." },
          ],
        },
      };
}

// The fencing under test lives in MemoryGraph, so the real class runs on SQLite;
// only the providers (AI, Vectorize, queue) are faked. Barriers wrap real methods.
async function realGraph() {
  return (await createLocalMemoryGraph(MemoryGraph)).graph;
}

async function harness(stage: "create" | "embedding" | "upsert" | "complete") {
  const gate = barrier();
  let paused = false;
  const vectors = new Set<string>();
  const pause = async (point: typeof stage) => {
    if (point === stage && !paused) {
      paused = true;
      await gate.pause();
    }
  };
  const graph = await realGraph();
  const otherTenant = await realGraph();
  const other = await otherTenant.createMemory({ content: "unaffected" });
  const createMemory = graph.createMemory.bind(graph);
  const completeIngestionJob = graph.completeIngestionJob.bind(graph);
  const createSpy = vi
    .spyOn(graph, "createMemory")
    .mockImplementation(async (input, generation) => {
      await pause("create");
      return createMemory(input, generation);
    });
  vi.spyOn(graph, "completeIngestionJob").mockImplementation(
    async (sourceId, result, generation) => {
      await pause("complete");
      return completeIngestionJob(sourceId, result, generation);
    },
  );
  const failSpy = vi.spyOn(graph, "failIngestionJob");
  const createJob = () =>
    graph.createIngestionJob({ sourceId: "same-source", input: {} });
  await createJob();
  const send = vi.fn(async () => {});
  const deleteByIds = vi.fn(async (ids: string[]) => {
    for (const id of ids) vectors.delete(id);
  });
  const env = {
    MEMORY_GRAPHS: {
      idFromName: (id: string) => id,
      get: (id: string) => {
        if (id !== "tenant-a") throw new Error("wrong tenant");
        return graph;
      },
    },
    AI: {
      run: async () => {
        await pause("embedding");
        return { data: [[0.1, 0.2]] };
      },
    },
    MEMORY_VECTORS: {
      upsert: async (rows: Array<{ id: string }>) => {
        await pause("upsert");
        for (const row of rows) vectors.add(row.id);
      },
      deleteByIds,
    },
    MEMORY_EXTRACTION_QUEUE: { send },
    EMBEDDING_MODEL: "@cf/test",
  } as unknown as Env;
  return {
    gate,
    env,
    graph,
    vectors,
    deleteByIds,
    createSpy,
    failSpy,
    memories: () => graph.listMemories(100, true),
    status: async () => (await graph.getIngestionJob("same-source"))?.status,
    async expectOtherTenantUntouched() {
      expect(await otherTenant.listMemories(100, true)).toEqual([other]);
    },
    async purge() {
      await graph.purgeTenantData();
      vectors.clear();
    },
    recreateJob: createJob,
  };
}

describe("ingestion purge barriers", () => {
  for (const kind of ["source", "conversation"] as const) {
    test.each(["create", "embedding", "upsert", "complete"] as const)(
      `${kind}: purge during %s fences stale work and permits fresh ingestion`,
      async (stage) => {
        const h = await harness(stage);
        const pending = processSourceIngestionMessage(h.env, message(kind));
        await h.gate.reached;
        await h.purge();
        // A new job with the same identifier must not be completed by old work.
        await h.recreateJob();
        h.gate.resume();
        await expect(pending).resolves.toMatchObject({
          chunkCount: 0,
          memories: [],
          edges: [],
        });
        expect(await h.memories()).toEqual([]);
        expect(h.vectors.size).toBe(0);
        expect(await h.status()).toBe("queued");
        expect(h.failSpy).not.toHaveBeenCalled();
        await h.expectOtherTenantUntouched();
        if (stage === "embedding" || stage === "upsert")
          expect(h.deleteByIds).toHaveBeenCalledTimes(1);
        await expect(
          processSourceIngestionMessage(h.env, message(kind)),
        ).resolves.toMatchObject({ chunkCount: 0 });
        await expect(
          processSourceIngestionMessage(h.env, message(kind, 1)),
        ).resolves.toMatchObject({ chunkCount: 1 });
        expect(await h.memories()).toHaveLength(1);
        expect(h.vectors.size).toBe(1);
        expect(await h.status()).toBe("completed");
        await expect(
          processSourceIngestionMessage(h.env, message(kind, 1)),
        ).resolves.toMatchObject({ chunkCount: 0 });
        expect(await h.memories()).toHaveLength(1);
      },
    );
  }

  test("a pre-write transient failure is retryable within the same generation", async () => {
    const h = await harness("complete");
    h.gate.resume();
    h.createSpy.mockRejectedValueOnce(new Error("temporary storage failure"));
    await expect(
      processSourceIngestionMessage(h.env, message("source")),
    ).rejects.toThrow("temporary storage failure");
    expect(await h.status()).toBe("failed");
    expect(await h.memories()).toEqual([]);
    expect(h.vectors.size).toBe(0);
    await expect(
      processSourceIngestionMessage(h.env, message("source")),
    ).resolves.toMatchObject({ chunkCount: 1 });
    expect(await h.status()).toBe("completed");
    expect(await h.memories()).toHaveLength(1);
  });

  test("provider cleanup failure cannot restore canonical data or complete a new job", async () => {
    const h = await harness("upsert");
    h.deleteByIds.mockRejectedValueOnce(new Error("provider unavailable"));
    const pending = processSourceIngestionMessage(h.env, message("source"));
    await h.gate.reached;
    await h.purge();
    await h.recreateJob();
    h.gate.resume();
    await expect(pending).resolves.toMatchObject({
      chunkCount: 0,
      memories: [],
    });
    expect(await h.memories()).toEqual([]);
    expect(await h.status()).toBe("queued");
    // Physical index cleanup is not atomic with graph purge; do not hide this limit.
    expect(h.vectors.size).toBe(1);
    await h.expectOtherTenantUntouched();
  });

  // A memory restored under its old ID must stay out of reach of work that was
  // queued before the purge.
  async function restoredGraph() {
    const graph = await realGraph();
    const memory = await graph.createMemory({
      content: "Graph Indexing supports RAG recall.",
    });
    const snapshot = await graph.exportGraph();
    const env = {
      MEMORY_GRAPHS: { idFromName: (id: string) => id, get: () => graph },
    } as unknown as Env;
    const purgeAndRestore = async () => {
      await graph.purgeTenantData();
      await graph.restoreGraph(snapshot);
      return graph.getMemory(memory.id);
    };
    const extraction = (generation?: number) => ({
      version: 1 as const,
      ...(generation === undefined ? {} : { generation }),
      memoryId: memory.id,
      tenantId: "tenant-a",
      reason: "create" as const,
      requestedAt: "2026-10-17T00:00:00Z",
    });
    return { graph, env, id: memory.id, purgeAndRestore, extraction };
  }

  test("legacy extraction is rejected after purge before reading a restored same-ID memory", async () => {
    const h = await restoredGraph();
    const restored = await h.purgeAndRestore();
    expect(restored).toBeDefined();
    const read = vi.spyOn(h.graph, "getMemory");
    await expect(
      processMemoryExtractionMessage(h.env, h.extraction()),
    ).resolves.toMatchObject({ applied: false });
    expect(read).not.toHaveBeenCalled();
    expect(await h.graph.getMemory(h.id)).toEqual(restored);
    // Control: current-generation work does enrich the same memory.
    await expect(
      processMemoryExtractionMessage(
        h.env,
        h.extraction(await h.graph.getIngestionGeneration()),
      ),
    ).resolves.toMatchObject({ applied: true });
  });

  test("extraction read before purge cannot apply to a restored same-ID memory", async () => {
    const h = await restoredGraph();
    const gate = barrier();
    const apply = h.graph.applyExtractedSignals.bind(h.graph);
    const applySpy = vi
      .spyOn(h.graph, "applyExtractedSignals")
      .mockImplementation(async (id, signals, generation) => {
        await gate.pause();
        return apply(id, signals, generation);
      });
    const pending = processMemoryExtractionMessage(h.env, h.extraction(0));
    await gate.reached;
    const restored = await h.purgeAndRestore();
    gate.resume();
    await expect(pending).resolves.toMatchObject({ applied: false });
    expect(applySpy).toHaveBeenCalledTimes(1);
    expect(await h.graph.getMemory(h.id)).toEqual(restored);
  });
});
