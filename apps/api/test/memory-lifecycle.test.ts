import { describe, expect, test, vi } from "vitest";
import type { Env } from "../src/env";
import {
  forgetAndDeindexMemories,
  forgetAndDeindexMemory,
  syncDreamVectorChanges,
} from "../src/memory-lifecycle";
import { semanticVectorId } from "../src/semantic-index";

describe("memory-lifecycle helpers", () => {
  test("forgetAndDeindexMemory skips vector deletion when memory is missing and uses generation when found", async () => {
    const deleteByIds = vi.fn(async (ids: string[]) => ({ count: ids.length }));
    const env = {
      MEMORY_VECTORS: { deleteByIds },
    } as unknown as Env;

    const missing = await forgetAndDeindexMemory({
      env,
      tenantId: "tenant-a",
      graph: {
        getIngestionGeneration: async () => 2,
        forgetMemory: async () => undefined,
      },
      memoryId: "mem_missing",
      input: {},
    });
    expect(missing).toBeUndefined();
    expect(deleteByIds).not.toHaveBeenCalled();

    const found = await forgetAndDeindexMemory({
      env,
      tenantId: "tenant-a",
      graph: {
        getIngestionGeneration: async () => 2,
        forgetMemory: async (id) => ({
          id,
          content: "bye",
          source: "test",
          tags: [],
          metadata: {},
          type: "fact",
          status: "forgotten",
          isLatest: false,
          confidence: 0.8,
          importance: 0.5,
          entityIds: [],
          score: 0,
          reason: "keyword",
          createdAt: "2026-12-20T00:00:00.000Z",
          updatedAt: "2026-12-20T00:00:00.000Z",
        }),
      },
      memoryId: "mem_1",
      input: { reason: "obsolete" },
    });
    expect(found?.id).toBe("mem_1");
    expect(deleteByIds).toHaveBeenCalledWith([
      semanticVectorId("tenant-a", "mem_1", 2),
    ]);
  });

  test("forgetAndDeindexMemories deletes forgotten ids at the current generation", async () => {
    const deleteByIds = vi.fn(async (ids: string[]) => ({ count: ids.length }));
    const env = {
      MEMORY_VECTORS: { deleteByIds },
    } as unknown as Env;

    const res = await forgetAndDeindexMemories({
      env,
      tenantId: "tenant-a",
      graph: {
        getIngestionGeneration: async () => 3,
        forgetMemories: async () => ({
          forgotten: ["mem_1", "mem_2"],
          alreadyForgotten: [],
          notFound: ["mem_3"],
        }),
      },
      memoryIds: ["mem_1", "mem_2", "mem_3"],
      input: { reason: "cleanup" },
    });

    expect(res.forgotten).toEqual(["mem_1", "mem_2"]);
    expect(deleteByIds).toHaveBeenCalledWith([
      semanticVectorId("tenant-a", "mem_1", 3),
      semanticVectorId("tenant-a", "mem_2", 3),
    ]);
  });

  test("syncDreamVectorChanges deduplicates ids and skips missing memories", async () => {
    const deleteByIds = vi.fn(async (ids: string[]) => ({ count: ids.length }));
    const env = {
      MEMORY_VECTORS: { deleteByIds },
    } as unknown as Env;
    const getMemory = vi.fn(async () => undefined);

    const res = await syncDreamVectorChanges({
      env,
      tenantId: "tenant-a",
      graph: {
        getIngestionGeneration: async () => 1,
        getMemory,
      },
      deindexMemoryIds: ["mem_a", "", "mem_a"],
      indexMemoryIds: ["mem_b", "", "mem_b"],
    });

    expect(res).toEqual({ indexed: 0, deindexedAttempted: 1 });
    expect(deleteByIds).toHaveBeenCalledWith([
      semanticVectorId("tenant-a", "mem_a", 1),
    ]);
    expect(getMemory).toHaveBeenCalledTimes(1);
    expect(getMemory).toHaveBeenCalledWith("mem_b");
  });
});
