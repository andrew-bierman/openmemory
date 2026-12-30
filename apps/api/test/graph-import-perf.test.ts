import {
  type GraphExportPayload,
  PLAN_LIMITS,
  type PlanLimits,
} from "@openmemory/core";
import { describe, expect, test, vi } from "vitest";
import type { Env } from "../src/env";
import { executeGraphImport, prepareGraphImport } from "../src/graph-import";
import { semanticVectorId } from "../src/semantic-index";

type Memory = GraphExportPayload["memories"][number];

const LIMITS = {
  ...PLAN_LIMITS.pro,
  maxMemories: 100,
  dailyWrites: 500,
} as unknown as PlanLimits;

function makeMemory(id: string, overrides: Partial<Memory> = {}): Memory {
  return {
    id,
    content: `Memory content ${id}`,
    source: "test",
    tags: [],
    metadata: {},
    type: "fact",
    status: "active",
    isLatest: true,
    confidence: 0.8,
    importance: 0.5,
    entityIds: [],
    createdAt: "2026-06-01T00:00:00.000Z",
    updatedAt: "2026-06-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("graph-import RPC batching and overlap", () => {
  test("prepareGraphImport overlaps previewGraphImport and getIndexInventory in merge mode", async () => {
    const started: string[] = [];
    let releasePreview: (() => void) | undefined;
    let releaseInventory: (() => void) | undefined;
    const previewGate = new Promise<void>((resolve) => {
      releasePreview = resolve;
    });
    const inventoryGate = new Promise<void>((resolve) => {
      releaseInventory = resolve;
    });

    const graph = {
      previewGraphImport: vi.fn(async () => {
        started.push("preview");
        releaseInventory?.();
        await previewGate;
        return {
          mode: "merge",
          conflictPolicy: "semantic_merge",
          version: 1,
          previewedAt: "2026-06-01T00:00:00.000Z",
          incoming: { memories: 1, edges: 0 },
          existing: {
            memories: 0,
            edges: 0,
            tags: 0,
            entities: 0,
            ingestionJobs: 0,
          },
          impact: {
            memoriesImported: 1,
            memoriesSkipped: 0,
            memoriesOverwritten: 0,
            memoriesMerged: 0,
            edgesImported: 0,
            wouldDelete: {
              memories: 0,
              edges: 0,
              tags: 0,
              entities: 0,
              ingestionJobs: 0,
            },
            wouldReplace: false,
          },
          conflicts: {
            duplicateMemoryIds: [],
            duplicateMemoryIdsTruncated: false,
            changedMemoryIds: [],
            changedMemoryIdsTruncated: false,
            unchangedMemoryIds: [],
            unchangedMemoryIdsTruncated: false,
            fieldConflicts: [],
            fieldConflictsTruncated: false,
          },
          candidates: { newMemoryIds: ["m1"], newMemoryIdsTruncated: false },
        };
      }),
      getIndexInventory: vi.fn(async () => {
        started.push("inventory");
        await inventoryGate;
        expect(started).toContain("preview");
        expect(started).toContain("inventory");
        releasePreview?.();
        return {
          totalMemories: 0,
          indexableMemories: 0,
          purgeableMemories: 0,
          indexableMemoryIds: [],
          purgeableMemoryIds: [],
        };
      }),
      consumeWriteQuota: vi.fn(async () => ({
        allowed: true,
        activeMemories: 0,
        dailyWrites: 1,
      })),
      getIngestionGeneration: vi.fn(async () => 0),
      getMemory: vi.fn(async () => undefined),
      mergeGraph: vi.fn(),
      restoreGraph: vi.fn(),
    };

    await prepareGraphImport({
      env: {} as Env,
      tenantId: "t1",
      graph: graph as unknown as Parameters<
        typeof prepareGraphImport
      >[0]["graph"],
      plan: "pro",
      limits: LIMITS,
      graphExport: {
        version: 1,
        exportedAt: "2026-06-01T00:00:00.000Z",
        memories: [makeMemory("m1")],
        edges: [],
      },
      mode: "merge",
      conflictPolicy: "semantic_merge",
    });

    expect(graph.previewGraphImport).toHaveBeenCalledTimes(1);
    expect(graph.getIndexInventory).toHaveBeenCalledTimes(1);
  });

  test("executeGraphImport batches merged memory status lookups via getIndexSnapshot instead of N getMemory RPCs", async () => {
    const getMemory = vi.fn(async () => undefined);
    const getIndexSnapshot = vi.fn(async (ids: string[]) => ({
      generation: 2,
      memories: ids.map((id) => ({
        id,
        content: `Merged ${id}`,
        source: "test",
        status: (id === "m_merged_active" ? "active" : "superseded") as
          | "active"
          | "superseded",
        isLatest: id === "m_merged_active",
      })),
    }));
    const deleteByIds = vi.fn(async (ids: string[]) => ({ count: ids.length }));
    const upsert = vi.fn(async () => {});
    const aiRun = vi.fn(async ({ text }: { text: string | string[] }) => {
      const count = Array.isArray(text) ? text.length : 1;
      return { data: Array.from({ length: count }, () => [0.1, 0.2, 0.3]) };
    });

    const graph = {
      getIngestionGeneration: vi.fn(async () => 2),
      mergeGraph: vi.fn(async () => ({
        version: 1,
        importedAt: "2026-06-01T00:00:00.000Z",
        memoriesImported: 1,
        memoriesSkipped: 0,
        memoriesOverwritten: 1,
        memoriesMerged: 2,
        edgesImported: 0,
        importedMemoryIds: ["m_new"],
        overwrittenMemoryIds: ["m_retired"],
        mergedMemoryIds: ["m_merged_active", "m_merged_old"],
      })),
      getIndexSnapshot,
      getMemory,
      consumeWriteQuota: vi.fn(),
      getIndexInventory: vi.fn(),
      previewGraphImport: vi.fn(),
      restoreGraph: vi.fn(),
    };

    const env = {
      EMBEDDING_MODEL: "@cf/test/embed",
      AI: { run: aiRun },
      MEMORY_VECTORS: { deleteByIds, upsert },
      MEMORY_GRAPHS: {
        idFromName: () => "t1",
        get: () => graph,
      },
    } as unknown as Env;

    const result = await executeGraphImport({
      env,
      tenantId: "t1",
      graph: graph as unknown as Parameters<
        typeof executeGraphImport
      >[0]["graph"],
      plan: "pro",
      limits: LIMITS,
      graphExport: {
        version: 1,
        exportedAt: "2026-06-01T00:00:00.000Z",
        memories: [
          makeMemory("m_new"),
          makeMemory("m_retired", { status: "forgotten", isLatest: false }),
          makeMemory("m_merged_active"),
          makeMemory("m_merged_old"),
        ],
        edges: [],
      },
      mode: "merge",
      conflictPolicy: "semantic_merge",
    });

    expect(result.activeMemoriesIndexed).toBe(2);
    expect(getMemory).not.toHaveBeenCalled();
    expect(getIndexSnapshot).toHaveBeenCalledWith([
      "m_merged_active",
      "m_merged_old",
    ]);
    expect(deleteByIds).toHaveBeenCalledWith([
      semanticVectorId("t1", "m_retired", 2),
    ]);
  });
});
