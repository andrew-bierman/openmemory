import {
  createDreamProposalId,
  createDreamRunId,
  DreamRunSchema,
} from "@openmemory/core";
import { describe, expect, test, vi } from "vitest";
import { summarizeDreamProposals } from "../src/dreaming";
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

const ORIGINAL_UPDATED_AT = "2026-01-01T00:00:00.000Z";

describe("background writers preserve memory updatedAt", () => {
  test("applyExtractedSignals enriches tags, entities, and metadata without bumping updatedAt", async () => {
    const { graph, sql } = await createLocalMemoryGraph(MemoryGraph);
    const memory = await graph.createMemory({
      content: "Graph Indexing supports RAG recall.",
      tags: ["manual"],
      metadata: { origin: "user" },
    });
    sql.exec(
      `update memories set updated_at = ? where id = ?`,
      ORIGINAL_UPDATED_AT,
      memory.id,
    );

    const applied = await graph.applyExtractedSignals(memory.id, {
      entityIds: ["graph-indexing", "rag"],
      relationships: [],
      tags: ["worker-tag"],
    });
    expect(applied.applied).toBe(true);

    const after = await graph.getMemory(memory.id);
    expect(after?.updatedAt).toBe(ORIGINAL_UPDATED_AT);
    expect(after?.tags).toEqual(
      expect.arrayContaining(["manual", "worker-tag"]),
    );
    expect(after?.entityIds).toEqual(
      expect.arrayContaining(["graph-indexing", "rag"]),
    );
    expect(after?.metadata).toMatchObject({
      origin: "user",
      extraction: {
        strategy: "deterministic-worker-v1",
        entityIds: ["graph-indexing", "rag"],
        tags: ["worker-tag"],
      },
    });
    expect(
      (await graph.search({ q: "worker-tag", limit: 5 })).some(
        (item) => item.id === memory.id,
      ),
    ).toBe(true);
  });

  test("dream merge enriches the kept memory without bumping updatedAt and rollback still restores it", async () => {
    const { graph, sql } = await createLocalMemoryGraph(MemoryGraph);
    const keep = await graph.createMemory({
      content: "Primary deployment checklist.",
      tags: ["keep-tag"],
      entityIds: ["keep-entity"],
      metadata: { origin: "keep" },
    });
    const duplicate = await graph.createMemory({
      content: "Duplicate deployment checklist.",
      tags: ["dup-tag"],
      entityIds: ["dup-entity"],
    });
    sql.exec(
      `update memories set updated_at = ? where id in (?, ?)`,
      ORIGINAL_UPDATED_AT,
      keep.id,
      duplicate.id,
    );

    const runId = createDreamRunId();
    const now = new Date().toISOString();
    const proposals = [
      {
        id: createDreamProposalId(),
        runId,
        kind: "merge_duplicate" as const,
        status: "pending" as const,
        origin: "deterministic" as const,
        confidence: 0.95,
        summary: "Merge duplicate deployment checklist.",
        payload: {
          keepId: keep.id,
          duplicateId: duplicate.id,
          mergedTags: ["merged-tag"],
          mergedEntityIds: ["merged-entity"],
          rationale: "Near-identical wording.",
        },
        createdAt: now,
      },
    ];
    await graph.saveDreamRun(
      DreamRunSchema.parse({
        id: runId,
        status: "pending",
        useAi: false,
        aiUsed: false,
        analyzedMemoryCount: 2,
        proposals,
        summary: summarizeDreamProposals(proposals),
        createdAt: now,
      }),
    );

    const applied = await graph.applyDreamRun(runId);
    expect(applied?.run.status).toBe("applied");

    const keepAfterApply = await graph.getMemory(keep.id);
    expect(keepAfterApply?.updatedAt).toBe(ORIGINAL_UPDATED_AT);
    expect(keepAfterApply?.tags).toEqual(
      expect.arrayContaining(["keep-tag", "dup-tag", "merged-tag"]),
    );
    expect(keepAfterApply?.entityIds).toEqual(
      expect.arrayContaining(["keep-entity", "dup-entity", "merged-entity"]),
    );
    expect(keepAfterApply?.metadata).toMatchObject({
      origin: "keep",
      dreamMerge: {
        mergedFromId: duplicate.id,
        rationale: "Near-identical wording.",
      },
    });

    const duplicateAfterApply = await graph.getMemory(duplicate.id);
    expect(duplicateAfterApply?.status).toBe("superseded");

    const reverted = await graph.revertDreamRun(runId);
    expect(reverted?.run.status).toBe("reverted");

    const keepAfterRevert = await graph.getMemory(keep.id);
    expect(keepAfterRevert?.updatedAt).toBe(ORIGINAL_UPDATED_AT);
    expect(keepAfterRevert?.tags).toEqual(["keep-tag"]);
    expect(keepAfterRevert?.entityIds).toEqual(["keep-entity"]);
    expect(keepAfterRevert?.metadata).toEqual({ origin: "keep" });
  });
});
