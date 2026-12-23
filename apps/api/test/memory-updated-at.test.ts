import {
  createDreamProposalId,
  createDreamRunId,
  DreamRunSchema,
} from "@openmemory/core";
import { describe, expect, test, vi } from "vitest";
import { summarizeDreamProposals } from "../src/dreaming";
import { parseMemoryPageQuery } from "../src/memory-pagination";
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

  test("updated-sort paging returns every seeded memory once while extraction enriches rows between pages", async () => {
    const { graph, sql } = await createLocalMemoryGraph(MemoryGraph);
    const scope = "tenant-a";
    const seededIds: string[] = [];
    for (let index = 0; index < 7; index += 1) {
      const memory = await graph.createMemory({
        content: `Paged memory ${index}`,
        tags: ["seed"],
      });
      const updatedAt = new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString();
      sql.exec(
        `update memories set updated_at = ? where id = ?`,
        updatedAt,
        memory.id,
      );
      seededIds.push(memory.id);
    }

    const expectedOrder = [...seededIds].reverse();
    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    let bumpedSeenId: string | undefined;

    for (let guard = 0; guard < 100; guard += 1) {
      const parsed = parseMemoryPageQuery(
        { limit: "2", ...(cursor ? { cursor } : {}) },
        scope,
      );
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) return;

      const page = await graph.listMemoriesPage(parsed.value);
      pages += 1;
      seen.push(...page.items.map((memory) => memory.id));
      if (!page.nextCursor) break;
      cursor = page.nextCursor;

      // Enrich a memory that has not been returned yet. Background extraction
      // must keep its updated_at stable or updated-sort paging skips it.
      const unvisitedId = seededIds.find((id) => !seen.includes(id));
      expect(unvisitedId).toBeDefined();
      if (unvisitedId) {
        const before = await graph.getMemory(unvisitedId);
        const tag = `enriched-${unvisitedId}`;
        const entity = `entity-${unvisitedId}`;
        const applied = await graph.applyExtractedSignals(unvisitedId, {
          entityIds: [entity],
          relationships: [],
          tags: [tag],
        });
        expect(applied.applied).toBe(true);
        const after = await graph.getMemory(unvisitedId);
        expect(after?.updatedAt).toBe(before?.updatedAt);
        expect(after?.tags).toContain(tag);
        expect(after?.entityIds).toContain(entity);
      }

      // Bump updated_at on an already-returned row to prove a concurrent
      // update does not make it reappear on a later page.
      if (!bumpedSeenId) {
        bumpedSeenId = page.items[0]?.id;
        expect(bumpedSeenId).toBeDefined();
        if (bumpedSeenId) {
          const applied = await graph.applyExtractedSignals(bumpedSeenId, {
            entityIds: ["entity-bumped"],
            relationships: [],
            tags: ["bumped-row"],
          });
          expect(applied.applied).toBe(true);
          const bumpedAt = "2026-01-02T00:00:00.000Z";
          sql.exec(
            `update memories set updated_at = ? where id = ?`,
            bumpedAt,
            bumpedSeenId,
          );
          const after = await graph.getMemory(bumpedSeenId);
          expect(after?.updatedAt).toBe(bumpedAt);
          expect(after?.tags).toContain("bumped-row");
        }
      }
    }

    expect(pages).toBeGreaterThan(1);
    expect(seen).toHaveLength(seededIds.length);
    expect(new Set(seen).size).toBe(seededIds.length);
    expect(seen).toEqual(expectedOrder);
    for (const id of seededIds) {
      expect(seen.filter((seenId) => seenId === id)).toHaveLength(1);
    }
  });
});
