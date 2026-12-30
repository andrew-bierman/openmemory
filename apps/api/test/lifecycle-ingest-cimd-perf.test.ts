import { describe, expect, test, vi } from "vitest";
import { createWorkersCimdFetch, refuseCimdTarget } from "../src/cimd";
import type { Env } from "../src/env";
import { processMemoryExtractionMessage } from "../src/extraction-worker";
import {
  startMemoryExtractionWorkflow,
  startSourceIngestionWorkflow,
} from "../src/ingestion-workflows";
import {
  forgetAndDeindexMemories,
  forgetAndDeindexMemory,
  syncDreamVectorChanges,
} from "../src/memory-lifecycle";

describe("memory-lifecycle, ingestion-workflows, extraction-worker, and cimd hot-path checks", () => {
  test("forgetAndDeindexMemory fails fast on invalid input with zero DO RPCs and overlaps generation + forget", async () => {
    const getIngestionGeneration = vi.fn(async () => 4);
    const forgetMemory = vi.fn(async () => undefined);

    await expect(
      forgetAndDeindexMemory({
        env: {} as Env,
        tenantId: "tenant-a",
        graph: { getIngestionGeneration, forgetMemory },
        memoryId: "mem_1",
        input: { reason: 12345 },
      }),
    ).rejects.toThrow();
    expect(getIngestionGeneration).not.toHaveBeenCalled();
    expect(forgetMemory).not.toHaveBeenCalled();

    let genStarted = false;
    let forgetSawConcurrentGen = false;
    await forgetAndDeindexMemory({
      env: {} as Env,
      tenantId: "tenant-a",
      graph: {
        getIngestionGeneration: async () => {
          genStarted = true;
          await Promise.resolve();
          return 4;
        },
        forgetMemory: async () => {
          forgetSawConcurrentGen = genStarted;
          return undefined;
        },
      },
      memoryId: "mem_1",
      input: { reason: "cleanup" },
    });
    expect(forgetSawConcurrentGen).toBe(true);
  });

  test("forgetAndDeindexMemories fails fast on invalid input with zero DO RPCs", async () => {
    const getIngestionGeneration = vi.fn(async () => 2);
    const forgetMemories = vi.fn(async () => ({
      forgotten: [],
      alreadyForgotten: [],
      notFound: [],
    }));
    await expect(
      forgetAndDeindexMemories({
        env: {} as Env,
        tenantId: "tenant-a",
        graph: { getIngestionGeneration, forgetMemories },
        memoryIds: ["mem_1"],
        input: { reason: 999 },
      }),
    ).rejects.toThrow();
    expect(getIngestionGeneration).not.toHaveBeenCalled();
    expect(forgetMemories).not.toHaveBeenCalled();
  });

  test("syncDreamVectorChanges skips DO RPCs on empty changes and overlaps generation + getMemory when indexing only", async () => {
    const getIngestionGeneration = vi.fn(async () => 1);
    const getMemory = vi.fn(async () => undefined);
    const empty = await syncDreamVectorChanges({
      env: {} as Env,
      tenantId: "tenant-a",
      graph: { getIngestionGeneration, getMemory },
      deindexMemoryIds: ["", ""],
      indexMemoryIds: [""],
    });
    expect(empty).toEqual({ indexed: 0, deindexedAttempted: 0 });
    expect(getIngestionGeneration).not.toHaveBeenCalled();
    expect(getMemory).not.toHaveBeenCalled();

    let genStarted = false;
    let getMemorySawConcurrentGen = false;
    const res = await syncDreamVectorChanges({
      env: {} as Env,
      tenantId: "tenant-a",
      graph: {
        getIngestionGeneration: async () => {
          genStarted = true;
          await Promise.resolve();
          return 1;
        },
        getMemory: async () => {
          getMemorySawConcurrentGen = genStarted;
          return undefined;
        },
      },
      deindexMemoryIds: [],
      indexMemoryIds: ["mem_1", "", "mem_2", "mem_1"],
    });
    expect(getMemorySawConcurrentGen).toBe(true);
    expect(res).toEqual({ indexed: 0, deindexedAttempted: 0 });
  });

  test("workflow starters short-circuit when workflow bindings are absent and overlap DO reads", async () => {
    await startMemoryExtractionWorkflow({} as Env, {
      version: 1,
      memoryId: "mem_1",
      tenantId: "tenant-a",
      requestedAt: "2026-06-30T00:00:00.000Z",
      reason: "create",
    });

    const getIngestionGeneration = vi.fn(async () => 1);
    const getIngestionJob = vi.fn(async () => ({ status: "queued" }));
    await startSourceIngestionWorkflow(
      {
        MEMORY_GRAPHS: {
          idFromName: (id: string) => id,
          get: () => ({ getIngestionGeneration, getIngestionJob }),
        },
      } as unknown as Env,
      {
        kind: "source",
        version: 1,
        sourceId: "src_1",
        tenantId: "tenant-a",
        generation: 1,
        input: undefined,
        requestedAt: "2026-06-30T00:00:00.000Z",
      },
    );
    expect(getIngestionGeneration).not.toHaveBeenCalled();
    expect(getIngestionJob).not.toHaveBeenCalled();

    const staleGetJob = vi.fn(async () => ({ status: "queued" }));
    const create = vi.fn(async () => ({ id: "wf_1" }));
    await startSourceIngestionWorkflow(
      {
        SOURCE_INGESTION_WORKFLOW: { create },
        MEMORY_GRAPHS: {
          idFromName: (id: string) => id,
          get: () => ({
            getIngestionGeneration: async () => 3,
            getIngestionJob: staleGetJob,
          }),
        },
      } as unknown as Env,
      {
        kind: "source",
        version: 1,
        sourceId: "src_1",
        tenantId: "tenant-a",
        generation: 2,
        input: undefined,
        requestedAt: "2026-06-30T00:00:00.000Z",
      },
    );
    expect(staleGetJob).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();

    await startSourceIngestionWorkflow(
      {
        SOURCE_INGESTION_WORKFLOW: { create },
        MEMORY_GRAPHS: {
          idFromName: (id: string) => id,
          get: () => ({
            getIngestionGeneration: async () => 2,
            getIngestionJob: async () => ({ status: "queued" }),
          }),
        },
      } as unknown as Env,
      {
        kind: "source",
        version: 1,
        sourceId: "src_1",
        tenantId: "tenant-a",
        generation: 2,
        input: undefined,
        requestedAt: "2026-06-30T00:00:00.000Z",
      },
    );
    expect(create).toHaveBeenCalledTimes(1);
  });

  test("processMemoryExtractionMessage enforces generation purge barrier before reading memory", async () => {
    const getMemory = vi.fn(async () => undefined);
    const result = await processMemoryExtractionMessage(
      {
        MEMORY_GRAPHS: {
          idFromName: (id: string) => id,
          get: () => ({
            getIngestionGeneration: async () => 9,
            getMemory,
          }),
        },
      } as unknown as Env,
      {
        version: 1,
        generation: 1,
        memoryId: "mem_1",
        tenantId: "tenant-a",
        requestedAt: "2026-06-30T00:00:00.000Z",
        reason: "create",
      },
    );
    expect(getMemory).not.toHaveBeenCalled();
    expect(result).toEqual({
      applied: false,
      edgeCount: 0,
      memoryId: "mem_1",
      reason: "not_found",
    });
  });

  test("refuseCimdTarget accepts URL instances and createWorkersCimdFetch handles HEAD fast path", async () => {
    expect(
      refuseCimdTarget(new URL("https://client.example.com/oauth.json")),
    ).toBeUndefined();
    expect(
      refuseCimdTarget(new URL("https://127.0.0.1/oauth.json")),
    ).toBeTypeOf("string");

    const calls: string[] = [];
    const transport = createWorkersCimdFetch((async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ) => {
      calls.push(`${init?.method}:${String(input)}`);
      return new Response(null, { status: 200 });
    }) as typeof fetch);

    const res = await transport(new URL("https://client.example.com/m.json"), {
      method: "HEAD",
    });
    expect(res.status).toBe(200);
    expect(calls).toEqual(["HEAD:https://client.example.com/m.json"]);
  });
});
