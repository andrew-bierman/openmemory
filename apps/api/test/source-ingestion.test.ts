import { describe, expect, test, vi } from "vitest";
import type { Env } from "../src/env";
import {
  chunkConversationMessages,
  chunkSourceContent,
  enqueueSourceIngestion,
  ingestConversationTranscript,
  type IngestionQueueMessage,
  processSourceIngestionMessage,
} from "../src/source-ingestion";

describe("source ingestion lifecycle", () => {
  test.each(["source", "conversation"] as const)(
    "does not recreate data from delayed %s delivery after its job was purged",
    async (kind) => {
      const jobs = new Set(["source-shared"]);
      const startIngestionJob = vi.fn(async (id: string) =>
        jobs.has(id) ? { sourceId: id, status: "processing" } : undefined,
      );
      const createMemory = vi.fn();
      const completeIngestionJob = vi.fn();
      const failIngestionJob = vi.fn();
      const graph = {
        startIngestionJob,
        createMemory,
        completeIngestionJob,
        failIngestionJob,
      };
      const otherGraph = { startIngestionJob: vi.fn() };
      const aiRun = vi.fn();
      const upsert = vi.fn();
      const send = vi.fn();
      const get = vi.fn((id: string) =>
        id === "tenant-a" ? graph : otherGraph,
      );
      const env = {
        MEMORY_GRAPHS: { idFromName: (id: string) => id, get },
        AI: { run: aiRun },
        MEMORY_VECTORS: { upsert },
        MEMORY_EXTRACTION_QUEUE: { send },
      } as unknown as Env;
      const common = {
        version: 1 as const,
        sourceId: "source-shared",
        tenantId: "tenant-a",
        requestedAt: new Date().toISOString(),
      };
      const message: IngestionQueueMessage =
        kind === "source"
          ? {
              ...common,
              kind,
              input: {
                content: "Private source content",
                source: "test",
                tags: [],
                metadata: {},
                chunkSize: 1000,
                overlap: 0,
              },
            }
          : {
              ...common,
              kind,
              input: {
                conversationId: "conversation-a",
                messages: [
                  { role: "user", content: "Private conversation content" },
                ],
                source: "test",
                tags: [],
                metadata: {},
                chunkSize: 1000,
                overlap: 0,
              },
            };

      // The canonical purge removes ingestion_jobs as well as memories.
      jobs.clear();
      await expect(
        processSourceIngestionMessage(env, message),
      ).resolves.toEqual({
        sourceId: "source-shared",
        chunkCount: 0,
        memories: [],
        edges: [],
      });
      expect(get).toHaveBeenCalledWith("tenant-a");
      expect(startIngestionJob).toHaveBeenCalledWith(
        "source-shared",
        undefined,
      );
      expect(otherGraph.startIngestionJob).not.toHaveBeenCalled();
      for (const mutation of [
        createMemory,
        completeIngestionJob,
        failIngestionJob,
        aiRun,
        upsert,
        send,
      ]) {
        expect(mutation).not.toHaveBeenCalled();
      }
    },
  );
});

describe("source chunking", () => {
  const words = Array.from({ length: 2_000 }, (_, index) => `word${index}`);

  test.each([
    { chunkSize: 400, overlap: 0 },
    { chunkSize: 400, overlap: 800 },
    { chunkSize: 1_600, overlap: 180 },
  ])(
    "covers the whole document at $chunkSize/$overlap",
    ({ chunkSize, overlap }) => {
      const content = words.join(" ");
      const chunks = chunkSourceContent(content, { chunkSize, overlap });
      expect(chunks[0]?.start).toBe(0);
      expect(chunks.at(-1)?.end).toBe(content.length);
      for (const [index, chunk] of chunks.entries()) {
        const next = chunks[index + 1];
        if (!next) break;
        expect(next.start).toBeLessThanOrEqual(chunk.end);
        expect(next.start).toBeGreaterThan(chunk.start);
      }
      // Without overlap every word lands whole in exactly one chunk.
      if (overlap === 0) {
        expect(chunks.flatMap((chunk) => chunk.content.split(" "))).toEqual(
          words,
        );
      }
    },
  );

  test("a boundary pulled back further than overlap leaves no gap", () => {
    // The last space before the 1600 limit is at 1299, 300 characters back.
    const prose = "aaaaaaaaa ".repeat(130).slice(0, 1_299);
    const content = `${prose} ${"u".repeat(300)} ${"bbbbbbbbb ".repeat(200)}`;
    const normalized = content.trim();
    const chunks = chunkSourceContent(content, {
      chunkSize: 1_600,
      overlap: 180,
    });
    expect(chunks[0]?.end).toBe(1_300);
    let covered = 0;
    let uncovered = "";
    for (const chunk of chunks) {
      uncovered += normalized.slice(covered, chunk.start);
      expect(chunk.content).toBe(
        normalized.slice(chunk.start, chunk.end).trim(),
      );
      covered = Math.max(covered, chunk.end);
    }
    uncovered += normalized.slice(covered);
    expect(uncovered.trim()).toBe("");
  });

  test("an overlap larger than the chunk size cannot explode the chunk count", () => {
    const chunks = chunkSourceContent("x".repeat(32_000), {
      chunkSize: 400,
      overlap: 800,
    });
    expect(chunks.length).toBeLessThan(200);
  });

  test.each([400, 800, 10_000])(
    "caps overlap %i to half of chunkSize with safe steps and bounded chunks",
    (overlap) => {
      const chunkSize = 400;
      const content = Array.from({ length: 800 }, () => "x".repeat(60)).join(
        " ",
      );
      const chunks = chunkSourceContent(content, { chunkSize, overlap });
      // Boundary fallback can shorten a window to 65% of chunkSize, and overlap
      // is capped at 50%, so every window must still advance by >= 15%.
      const minAdvance = Math.max(1, Math.floor(chunkSize * 0.15));
      expect(chunks[0]?.start).toBe(0);
      expect(chunks.at(-1)?.end).toBe(content.length);
      for (const [index, chunk] of chunks.entries()) {
        const next = chunks[index + 1];
        if (!next) continue;
        expect(next.start).toBeLessThanOrEqual(chunk.end);
        expect(next.start - chunk.start).toBeGreaterThanOrEqual(minAdvance);
        // Never a 1-char step, even when overlap >= chunkSize was requested.
        expect(next.start - chunk.start).toBeGreaterThan(1);
      }
      expect(chunks.length).toBeLessThanOrEqual(
        Math.ceil(content.length / minAdvance) + 1,
      );
    },
  );

  test("conversation chunking caps overlap and keeps chunks bounded", () => {
    const chunkSize = 400;
    const messages = Array.from({ length: 40 }, (_, index) => ({
      role: "user" as const,
      content: `message-${index} ${"y".repeat(120)}`,
    }));
    const chunks = chunkConversationMessages(messages, {
      chunkSize,
      overlap: chunkSize,
    });
    expect(chunks.length).toBeLessThanOrEqual(messages.length);
    expect(chunks[0]?.messageStartIndex).toBe(0);
    expect(chunks.at(-1)?.messageEndIndex).toBe(messages.length - 1);
    for (const [index, chunk] of chunks.entries()) {
      // With overlap clamped to 200, a chunk holds at most a couple of ~139-char
      // messages instead of duplicating the whole transcript.
      expect(chunk.content.length).toBeLessThanOrEqual(chunkSize * 2);
      const next = chunks[index + 1];
      if (!next) continue;
      expect(next.messageStartIndex).toBeGreaterThan(chunk.messageStartIndex);
    }
  });
});

describe("conversation tags", () => {
  const ingest = async (tags: string[]) => {
    const createMemory = vi.fn(async (input: { tags: string[] }) => ({
      ...input,
      id: "memory-1",
    }));
    const graph = {
      createMemory,
      getIngestionGeneration: async () => 1,
      isGenerationCurrent: async () => true,
      linkRelatedMemories: async () => [],
    };
    await ingestConversationTranscript({
      env: {} as Env,
      graph: graph as never,
      input: {
        conversationId: "conversation-a",
        messages: [{ role: "user", content: "Rotate the keys on Friday." }],
        source: "test",
        tags,
        metadata: {},
        chunkSize: 1_000,
        overlap: 0,
      },
      sourceId: "source-tags",
      tenantId: "tenant-a",
    });
    return createMemory.mock.calls[0]?.[0].tags;
  };

  test("a transcript with as many tags as allowed is stored with those tags", async () => {
    const tags = Array.from({ length: 50 }, (_, index) => `tag-${index}`);
    expect(await ingest(tags)).toEqual(tags);
  });

  test("a transcript with room left is tagged as a conversation", async () => {
    expect(await ingest(["team"])).toEqual(
      expect.arrayContaining(["team", "conversation"]),
    );
  });
});

describe("queueing a source job", () => {
  const message: IngestionQueueMessage = {
    version: 1,
    sourceId: "source-1",
    tenantId: "tenant-a",
    generation: 3,
    requestedAt: "2026-10-17T00:00:00Z",
  };

  test("a rejected send fails the job instead of leaving it queued", async () => {
    const failIngestionJob = vi.fn(async () => undefined);
    const queue = {
      send: vi.fn(async () => {
        throw new Error("queue unavailable");
      }),
    } as unknown as NonNullable<Env["SOURCE_INGESTION_QUEUE"]>;
    await expect(
      enqueueSourceIngestion(queue, { failIngestionJob }, message),
    ).rejects.toMatchObject({
      status: 503,
      code: "source_ingestion_queue_unavailable",
    });
    expect(failIngestionJob).toHaveBeenCalledWith(
      "source-1",
      { message: "source_ingestion_queue_unavailable" },
      3,
    );
  });
});

describe("chunking edge cases", () => {
  test("rejects non-positive or NaN chunkSize", () => {
    expect(() =>
      chunkSourceContent("hello world", { chunkSize: 0, overlap: 0 }),
    ).toThrow("invalid_chunk_size");
    expect(() =>
      chunkSourceContent("hello world", { chunkSize: Number.NaN, overlap: 0 }),
    ).toThrow("invalid_chunk_size");
  });

  test("never splits UTF-16 surrogate pairs at chunk boundaries", () => {
    const emojis = "😀".repeat(20);
    const chunks = chunkSourceContent(emojis, { chunkSize: 15, overlap: 4 });
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.content.length % 2).toBe(0);
      expect(chunk.content).toMatch(/^(?:😀)+$/u);
    }
  });

  test("chunkConversationMessages drops whitespace-only turns and carries overlap", () => {
    const chunks = chunkConversationMessages(
      [
        { role: "user", content: "   " },
        { role: "user", content: "First message here" },
        { role: "assistant", content: "Second message here" },
        { role: "user", content: "Third message here" },
      ],
      { chunkSize: 55, overlap: 30 },
    );
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks[0]?.content).not.toContain("1. user:");
    expect(chunks.at(-1)?.content).toContain("4. user: Third message here");
  });

  test("chunkConversationMessages preserves startedAt, endedAt, roles, and exact boundaries on large transcripts", () => {
    const messages = Array.from({ length: 300 }, (_, i) => ({
      role: (i % 2 === 0 ? "user" : "assistant") as "user" | "assistant",
      content: `Turn ${i} details for timeline audit`,
      ...(i % 3 === 0
        ? { timestamp: `2026-06-01T00:${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}Z` }
        : {}),
    }));
    const chunks = chunkConversationMessages(messages, {
      chunkSize: 500,
      overlap: 120,
    });
    expect(chunks.length).toBeGreaterThan(10);
    expect(chunks[0]?.startedAt).toBe("2026-06-01T00:00:00Z");
    expect(chunks[0]?.roles).toEqual(["user", "assistant"]);
    expect(chunks.at(-1)?.endedAt).toBe("2026-06-01T00:04:57Z");
    expect(chunks.at(-1)?.messageEndIndex).toBe(299);
  });
});
