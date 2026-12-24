import {
  type GraphExportPayload,
  GraphExportPayloadSchema,
} from "@openmemory/core";
import { describe, expect, test, vi } from "vitest";
import type { Env } from "../src/env";
import { parseMemoryPageQuery } from "../src/memory-pagination";
import { loadSnapshotExport } from "../src/snapshots";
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
type Memory = GraphExportPayload["memories"][number];

function memory(id: string, overrides: Partial<Memory> = {}): Memory {
  return {
    id,
    content: `Content of ${id}`,
    source: "test",
    tags: [],
    metadata: {},
    type: "fact",
    status: "active",
    isLatest: true,
    confidence: 0.8,
    importance: 0.5,
    entityIds: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function graphExport(
  memories: Memory[],
  edges: GraphExportPayload["edges"] = [],
): GraphExportPayload {
  return {
    version: 1,
    exportedAt: "2026-01-01T00:00:00.000Z",
    memories,
    edges,
  };
}

async function seededGraph(memories: Memory[]) {
  const local = await createLocalMemoryGraph(MemoryGraph);
  await local.graph.restoreGraph(graphExport(memories));
  return local;
}

const numbered = (count: number, make: (index: number) => Memory) =>
  Array.from({ length: count }, (_, index) => make(index));

describe("replace restore atomicity", () => {
  test("a payload with duplicate ids is rejected before anything is deleted", async () => {
    const { graph } = await seededGraph([memory("mem_original")]);
    const generation = await graph.getIngestionGeneration();
    const payload = graphExport([memory("mem_new"), memory("mem_new")]);

    await expect(graph.previewGraphImport(payload, "replace")).rejects.toThrow(
      "graph_export_contains_duplicate_memory_ids",
    );
    await expect(graph.restoreGraph(payload)).rejects.toThrow(
      "graph_export_contains_duplicate_memory_ids",
    );
    expect((await graph.getMemory("mem_original"))?.status).toBe("active");
    expect(await graph.getIngestionGeneration()).toBe(generation);
  });

  test.each(["replace", "merge"] as const)(
    "a write that fails midway through a %s leaves the old graph searchable",
    async (mode) => {
      const { graph, sql } = await seededGraph([
        memory("mem_original", { content: "Original zebra note" }),
      ]);
      sql.exec(`
        create trigger fail_import_edge before insert on edges
        begin select raise(abort, 'forced_edge_failure'); end;
      `);
      const payload = graphExport(
        [memory("mem_a"), memory("mem_b")],
        [
          {
            sourceId: "mem_a",
            targetId: "mem_b",
            relationship: "relates_to",
            weight: 0.5,
            metadata: {},
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
          },
        ],
      );
      await expect(
        mode === "replace"
          ? graph.restoreGraph(payload)
          : graph.mergeGraph(payload),
      ).rejects.toThrow("forced_edge_failure");

      const ids = (await graph.listMemories(10)).map((item) => item.id);
      expect(ids).toEqual(["mem_original"]);
      const page = parseMemoryPageQuery({ q: "zebra" }, "tenant-a");
      if (!page.ok) throw new Error("unexpected parse error");
      expect((await graph.listMemoriesPage(page.value)).items).toHaveLength(1);
      expect((await graph.search({ q: "zebra" }))[0]?.id).toBe("mem_original");
    },
  );
});

describe("tag and entity caps", () => {
  test("extraction never grows a memory past what an export may contain", async () => {
    const { graph } = await createLocalMemoryGraph(MemoryGraph);
    const tags = Array.from({ length: 50 }, (_, index) => `tag-${index}`);
    const entityIds = Array.from({ length: 49 }, (_, index) => `ent-${index}`);
    const created = await graph.createMemory({
      content: "Heavily tagged",
      tags,
      entityIds,
    });
    await graph.applyExtractedSignals(created.id, {
      entityIds: ["derived-a", "derived-b"],
      relationships: [],
      tags: ["derived"],
    });

    const after = await graph.getMemory(created.id);
    expect(after?.tags).toEqual(tags);
    expect(after?.entityIds).toEqual([...entityIds, "derived-a"]);
    expect(
      GraphExportPayloadSchema.safeParse(await graph.exportGraph()).success,
    ).toBe(true);
  });

  test("rows that already exceed the cap can be linked, exported and restored", async () => {
    const { graph, sql } = await seededGraph([memory("mem_big")]);
    const oversized = Array.from({ length: 120 }, (_, index) => `ent-${index}`);
    sql.exec(
      `update memories set entity_ids_json = ?, tags_json = ? where id = ?`,
      JSON.stringify(oversized),
      JSON.stringify(oversized),
      "mem_big",
    );

    const exec = vi.spyOn(sql, "exec");
    await graph.linkRelatedMemories("mem_big");
    // Durable Object SQLite allows 100 bound parameters per statement.
    for (const [, ...bindings] of exec.mock.calls) {
      expect(bindings.length).toBeLessThanOrEqual(100);
    }
    exec.mockRestore();

    expect(
      GraphExportPayloadSchema.safeParse(await graph.exportGraph()).success,
    ).toBe(true);

    // A snapshot stored before the cap existed.
    const stored = graphExport([
      memory("mem_big", { tags: oversized, entityIds: oversized }),
    ]);
    const env = {
      MEMORY_EXPORTS: {
        get: async () => ({ text: async () => JSON.stringify(stored) }),
      },
    } as unknown as Env;
    const loaded = await loadSnapshotExport(env, {
      r2Key: "snapshot",
    } as Parameters<typeof loadSnapshotExport>[1]);
    expect(loaded.graphExport.memories[0]?.tags).toHaveLength(50);
    expect(loaded.graphExport.memories[0]?.entityIds).toHaveLength(50);
  });
});

describe("recall candidate cutoff", () => {
  const wordy =
    "The deploy window is described here with many additional unrelated words";

  test("superseded versions cannot crowd out the live memory", async () => {
    const { graph } = await seededGraph([
      ...numbered(130, (index) =>
        memory(`mem_old_${index}`, {
          content: "deploy deploy deploy",
          status: "superseded",
          isLatest: false,
        }),
      ),
      memory("mem_live", { content: wordy }),
    ]);
    const results = await graph.search({ q: "deploy" });
    expect(results.map((item) => item.id)).toEqual(["mem_live"]);
  });

  test("untagged matches cannot crowd out tagged ones", async () => {
    const { graph } = await seededGraph([
      ...numbered(130, (index) =>
        memory(`mem_other_${index}`, { content: "deploy deploy deploy" }),
      ),
      memory("mem_tagged", { content: wordy, tags: ["billing"] }),
    ]);
    const results = await graph.search({ q: "deploy", tags: ["billing"] });
    expect(results.map((item) => item.id)).toEqual(["mem_tagged"]);
  });
});

test("important facts do not push episodes out of the profile", async () => {
  const { graph } = await seededGraph([
    ...numbered(220, (index) => memory(`mem_${index}`, { importance: 0.9 })),
    memory("mem_episode", { type: "episode", importance: 0.4 }),
  ]);
  const profile = await graph.getProfile();
  expect(profile.stable).toHaveLength(12);
  expect(profile.current.map((item) => item.id)).toEqual(["mem_episode"]);
});

test("a failed search backfill does not reschedule itself forever", async () => {
  const { graph, sql } = await seededGraph([memory("mem_1")]);
  const setAlarm = vi.fn();
  const internals = graph as unknown as {
    ctx: { storage: { setAlarm?: () => void } };
    searchIndexReady: boolean;
  };
  internals.ctx.storage.setAlarm = setAlarm;
  internals.searchIndexReady = false;
  sql.exec(`update memory_search_index_state set last_rowid = 0`);
  const realExec = sql.exec;
  sql.exec = ((query: string, ...bindings: unknown[]) => {
    if (query.includes("insert into memories_search")) {
      throw new Error("index write failed");
    }
    return realExec(query, ...bindings);
  }) as typeof sql.exec;
  const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    await graph.alarm();
    expect(setAlarm).not.toHaveBeenCalled();
    expect(errorSpy.mock.calls.flat().join(" ")).toContain(
      "openmemory.search_backfill_error",
    );
  } finally {
    errorSpy.mockRestore();
  }
});

describe("ingestion retries", () => {
  test.each(["source", "conversation"] as const)(
    "a retried %s job reuses the chunks its failed attempt wrote",
    async (kind) => {
      const { graph } = await createLocalMemoryGraph(MemoryGraph);
      const sentence = "Synthetic ingestion sentence with several words. ";
      const shared = { source: "test", chunkSize: 400, overlap: 0 };
      const job = await graph.createIngestionJob({
        sourceId: "source-1",
        input:
          kind === "source"
            ? { ...shared, content: sentence.repeat(40) }
            : {
                ...shared,
                conversationId: "conversation-1",
                messages: Array.from({ length: 6 }, () => ({
                  role: "user",
                  content: sentence.repeat(6),
                })),
              },
        metadata: {},
      });
      const send = vi
        .fn(async () => {})
        .mockImplementationOnce(async () => {})
        .mockImplementationOnce(async () => {
          throw new Error("queue unavailable");
        });
      const env = {
        EMBEDDING_MODEL: "@cf/test",
        MEMORY_GRAPHS: { idFromName: (id: string) => id, get: () => graph },
        MEMORY_EXTRACTION_QUEUE: { send },
      } as unknown as Env;
      // No `input`: the worker reads it from the stored job.
      const message = {
        kind,
        version: 1 as const,
        sourceId: "source-1",
        tenantId: "tenant-a",
        generation: job.generation,
        requestedAt: job.createdAt,
      };

      await expect(processSourceIngestionMessage(env, message)).rejects.toThrow(
        "queue unavailable",
      );
      expect(await graph.countMemories(false)).toBe(2);
      const result = await processSourceIngestionMessage(env, message);
      expect(result.chunkCount).toBeGreaterThan(2);
      expect(await graph.countMemories(false)).toBe(result.chunkCount);
      expect((await graph.getIngestionJob("source-1"))?.status).toBe(
        "completed",
      );
    },
  );

  const content = Array.from({ length: 300 }, (_, i) => `word${i}`).join(" ");

  async function queuedSource() {
    const { graph } = await createLocalMemoryGraph(MemoryGraph);
    const vectors = new Set<string>();
    const env = {
      EMBEDDING_MODEL: "@cf/test",
      MEMORY_GRAPHS: { idFromName: (id: string) => id, get: () => graph },
      MEMORY_EXTRACTION_QUEUE: { send: async () => {} },
      AI: { run: async () => ({ data: [[0.1, 0.2]] }) },
      MEMORY_VECTORS: {
        upsert: async (rows: Array<{ id: string }>) => {
          for (const row of rows) vectors.add(row.id);
        },
      },
    } as unknown as Env;
    const queue = async (sourceId: string) => {
      const job = await graph.createIngestionJob({
        sourceId,
        input: { content, source: "test", chunkSize: 400, overlap: 0 },
        metadata: {},
      });
      const message = {
        kind: "source" as const,
        version: 1 as const,
        sourceId,
        tenantId: "tenant-a",
        generation: job.generation,
        requestedAt: job.createdAt,
      };
      return () => processSourceIngestionMessage(env, message);
    };
    // The write of chunk `count` commits, but its response never arrives.
    const loseResponseAfter = (count: number) => {
      const createMemory = graph.createMemory.bind(graph);
      const written: string[] = [];
      vi.spyOn(graph, "createMemory").mockImplementation(async (...args) => {
        const created = await createMemory(...args);
        written.push(created.id);
        if (written.length === count) throw new Error("response lost");
        return created;
      });
      return written;
    };
    return { graph, vectors, queue, loseResponseAfter };
  }

  test("a retry after a lost write response completes the job exactly once", async () => {
    const { graph, vectors, queue, loseResponseAfter } = await queuedSource();
    // The request handler charges the whole job once, before queueing it.
    await graph.consumeWriteQuota({
      maxMemories: 100,
      dailyWrites: 100,
      memoryDelta: 6,
      writeCost: 6,
    });
    const deliver = await queue("source-1");
    loseResponseAfter(3);
    await expect(deliver()).rejects.toThrow("response lost");
    expect(await graph.countMemories(false)).toBe(3);
    // The third chunk is stored but was never indexed.
    expect(vectors.size).toBe(2);

    const { chunkCount } = await deliver();
    expect(chunkCount).toBe(6);
    // A redelivery of the completed job is a no-op.
    expect((await deliver()).chunkCount).toBe(0);

    expect(await graph.countMemories(true)).toBe(chunkCount);
    expect(vectors.size).toBe(chunkCount);
    expect((await graph.exportGraph()).edges).toHaveLength(
      2 * (chunkCount - 1),
    );
    expect((await graph.getUsageSnapshot()).dailyWrites).toBe(6);
  });

  test("concurrent deliveries of one job write each chunk once", async () => {
    const { graph, vectors, queue } = await queuedSource();
    const deliver = await queue("source-1");
    const results = await Promise.all([deliver(), deliver()]);
    // Both ran the whole job; neither was skipped as already completed.
    expect(results.map((result) => result.chunkCount)).toEqual([6, 6]);
    expect(await graph.countMemories(true)).toBe(6);
    expect(vectors.size).toBe(6);
    expect((await graph.exportGraph()).edges).toHaveLength(10);
  });

  test("a retry does not restore a chunk forgotten between attempts", async () => {
    const { graph, queue, loseResponseAfter } = await queuedSource();
    const deliver = await queue("source-1");
    const written = loseResponseAfter(3);
    await expect(deliver()).rejects.toThrow("response lost");
    const [forgottenId = ""] = written;
    await graph.forgetMemory(forgottenId, {});
    await deliver();
    expect((await graph.getMemory(forgottenId))?.status).toBe("forgotten");
    expect((await graph.getUsageSnapshot()).activeMemories).toBe(5);
    expect((await graph.exportGraph()).memories).toHaveLength(6);
  });

  test("separate ingests of the same document stay independent", async () => {
    const { graph, vectors, queue } = await queuedSource();
    const first = await (await queue("source-1"))();
    const second = await (await queue("source-2"))();
    const ids = [...first.memories, ...second.memories].map(({ id }) => id);
    expect(new Set(ids).size).toBe(12);
    expect(await graph.countMemories(true)).toBe(12);
    expect(vectors.size).toBe(12);
  });
});
