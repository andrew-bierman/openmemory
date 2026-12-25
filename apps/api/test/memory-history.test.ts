import {
  createDreamProposalId,
  createDreamRunId,
  DreamRunSchema,
  type GraphExportPayload,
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
type Graph = InstanceType<typeof MemoryGraph>;
type Memory = GraphExportPayload["memories"][number];

const AT = "2026-01-01T00:00:00.000Z";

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
    createdAt: AT,
    updatedAt: AT,
    ...overrides,
  };
}

function payload(
  memories: Memory[],
  edges: GraphExportPayload["edges"] = [],
): GraphExportPayload {
  return { version: 1, exportedAt: AT, memories, edges };
}

async function setup() {
  return createLocalMemoryGraph(MemoryGraph);
}

async function historyOf(graph: Graph, id: string, limit?: number) {
  const history = await graph.getMemoryHistory(id, limit);
  if (!history) throw new Error(`no history for ${id}`);
  return history;
}

async function applyMerge(graph: Graph, keepId: string, duplicateId: string) {
  const runId = createDreamRunId();
  const proposal = {
    id: createDreamProposalId(),
    runId,
    kind: "merge_duplicate" as const,
    status: "pending" as const,
    origin: "deterministic" as const,
    confidence: 0.95,
    summary: "Merge duplicate.",
    payload: {
      keepId,
      duplicateId,
      mergedTags: [],
      mergedEntityIds: [],
      rationale: "Duplicate.",
    },
    createdAt: AT,
  };
  await graph.saveDreamRun(
    DreamRunSchema.parse({
      id: runId,
      status: "pending",
      useAi: false,
      aiUsed: false,
      analyzedMemoryCount: 2,
      proposals: [proposal],
      summary: summarizeDreamProposals([proposal]),
      createdAt: AT,
    }),
  );
  const applied = await graph.applyDreamRun(runId);
  expect(applied?.appliedProposalIds).toEqual([proposal.id]);
  return { runId, proposalId: proposal.id };
}

describe("raw memory history", () => {
  test("an untouched memory is its own raw record", async () => {
    const { graph } = await setup();
    const created = await graph.createMemory({ content: "Plain", tags: ["a"] });
    const history = await historyOf(graph, created.id);
    expect(history.raw).toEqual(history.current);
    expect(history).toMatchObject({ revisions: [], truncated: false });
    expect(await graph.getMemoryHistory("missing")).toBeUndefined();
  });

  test.each(["overwrite", "semantic_merge"] as const)(
    "a %s import keeps the record it rewrote",
    async (policy) => {
      const { graph } = await setup();
      const original = memory("a", {
        source: "cli",
        tags: ["first"],
        metadata: { ticket: 1 },
        confidence: 0.4,
      });
      await graph.restoreGraph(payload([original]));
      await graph.mergeGraph(
        payload([
          memory("a", {
            content: "Second",
            source: "other",
            metadata: { ticket: 2 },
          }),
        ]),
        policy,
      );
      await graph.mergeGraph(
        payload([memory("a", { content: "Third" })]),
        policy,
      );

      const history = await historyOf(graph, "a");
      expect(history.current.content).toContain("Third");
      expect(history.raw).toMatchObject(original);
      expect(history.revisions.map((revision) => revision.cause)).toEqual([
        `import_${policy}`,
        `import_${policy}`,
      ]);
      expect(history.revisions[1]?.record).toMatchObject({
        metadata: { ticket: 2 },
      });
    },
  );

  test("an import that changes nothing archives nothing", async () => {
    const { graph } = await setup();
    const edge = {
      sourceId: "a",
      targetId: "b",
      relationship: "supports" as const,
      weight: 0.5,
      metadata: {},
      createdAt: AT,
      updatedAt: AT,
    };
    const data = payload([memory("a"), memory("b")], [edge]);
    await graph.restoreGraph(data);
    await graph.mergeGraph(data, "overwrite");
    expect((await historyOf(graph, "a")).revisions).toEqual([]);
  });

  test("a failed merge import leaves no revisions behind", async () => {
    const { graph } = await setup();
    await graph.restoreGraph(payload([memory("a")]));
    const spy = vi
      .spyOn(graph as unknown as { insertMemory(): void }, "insertMemory")
      .mockImplementation(() => {
        throw new Error("disk full");
      });
    await expect(
      graph.mergeGraph(
        payload([memory("a", { content: "New" }), memory("b")]),
        "overwrite",
      ),
    ).rejects.toThrow("disk full");
    spy.mockRestore();
    const history = await historyOf(graph, "a");
    expect(history.current.content).toBe("Content of a");
    expect(history.revisions).toEqual([]);
  });

  test("replaced edges are archived and visible from both ends", async () => {
    const { graph } = await setup();
    await graph.restoreGraph(payload([memory("a"), memory("b")]));
    const key = {
      sourceId: "a",
      targetId: "b",
      relationship: "supports" as const,
    };
    await graph.addEdge({ ...key, weight: 0.3, metadata: { note: "mine" } });
    await graph.addEdge({ ...key, weight: 0.3, metadata: { note: "mine" } });
    await graph.addEdge({ ...key, weight: 0.9, metadata: { note: "newer" } });
    // The default policy skips memories but still takes the imported edges.
    await graph.mergeGraph(
      payload(
        [memory("a"), memory("b")],
        [{ ...key, weight: 0.1, metadata: {}, createdAt: AT, updatedAt: AT }],
      ),
      "skip",
    );

    for (const id of ["a", "b"]) {
      expect((await historyOf(graph, id)).revisions).toMatchObject([
        {
          kind: "edge",
          cause: "edge_update",
          record: { ...key, weight: 0.3, metadata: { note: "mine" } },
        },
        {
          kind: "edge",
          cause: "import_edge",
          record: { ...key, weight: 0.9, metadata: { note: "newer" } },
        },
      ]);
    }
    expect(await graph.getNeighbors("a")).toMatchObject([{ weight: 0.1 }]);
  });

  test("a dream merge and its undo both keep the kept memory's record", async () => {
    const { graph } = await setup();
    const keep = await graph.createMemory({
      content: "Run verify before deploys.",
      tags: ["deploy"],
      metadata: { from: "user" },
    });
    const duplicate = await graph.createMemory({
      content: "Run verify before deploys!",
      tags: ["ci"],
    });
    const { runId, proposalId } = await applyMerge(
      graph,
      keep.id,
      duplicate.id,
    );

    const merged = await historyOf(graph, keep.id);
    expect(merged.current.tags).toEqual(["deploy", "ci"]);
    expect(merged.raw).toMatchObject({
      content: keep.content,
      tags: ["deploy"],
      metadata: { from: "user" },
    });
    expect(merged.revisions).toMatchObject([
      { kind: "memory", cause: "dream_apply", refId: proposalId },
    ]);
    expect((await historyOf(graph, duplicate.id)).raw).toMatchObject({
      content: duplicate.content,
      tags: ["ci"],
    });

    await graph.revertDreamRun(runId);
    const undone = await historyOf(graph, keep.id);
    expect(undone.current.tags).toEqual(["deploy"]);
    // The unlinked `replaces` edge is in the log as well.
    expect(undone.revisions.map(({ kind, cause }) => [kind, cause])).toEqual([
      ["memory", "dream_apply"],
      ["edge", "dream_revert"],
      ["memory", "dream_revert"],
    ]);
  });

  test("raw leaves out what background extraction added, across runs", async () => {
    const { graph } = await setup();
    const created = await graph.createMemory({
      content: "Uses Vectorize.",
      tags: ["mine"],
      entityIds: ["own"],
    });
    const signals = { relationships: [] };
    await graph.applyExtractedSignals(created.id, {
      ...signals,
      tags: ["mine", "derived"],
      entityIds: ["vectorize"],
    });
    await graph.applyExtractedSignals(created.id, {
      ...signals,
      tags: ["derived", "later"],
      entityIds: ["vectorize"],
    });
    const history = await historyOf(graph, created.id);
    expect(history.current.tags).toEqual(["mine", "derived", "later"]);
    expect(history.raw.tags).toEqual(["mine"]);
    expect(history.raw.entityIds).toEqual(["own"]);
    expect(history.revisions).toEqual([]);
  });

  test("superseding keeps the old text, and archives an expiry it replaces", async () => {
    const { graph } = await setup();
    const validUntil = "2999-01-01T00:00:00.000Z";
    const plain = await graph.createMemory({ content: "Plain v1" });
    const expiring = await graph.createMemory({
      content: "Expiring v1",
      validUntil,
    });
    for (const old of [plain, expiring]) {
      await graph.updateMemory(old.id, {
        content: "v2",
        relationship: "updates",
      });
    }
    expect(await historyOf(graph, plain.id)).toMatchObject({
      current: { content: "Plain v1", status: "superseded" },
      revisions: [],
    });
    const history = await historyOf(graph, expiring.id);
    expect(history.current.validUntil).not.toBe(validUntil);
    expect(history.raw).toMatchObject({ content: "Expiring v1", validUntil });
  });

  test("a long history keeps the newest revisions and the raw record", async () => {
    const { graph } = await setup();
    await graph.restoreGraph(payload([memory("a", { content: "v0" })]));
    for (const content of ["v1", "v2", "v3"]) {
      await graph.mergeGraph(payload([memory("a", { content })]), "overwrite");
    }
    const history = await historyOf(graph, "a", 2);
    expect(history.truncated).toBe(true);
    expect(history.raw.content).toBe("v0");
    expect(history.revisions).toMatchObject([
      { record: { content: "v1" } },
      { record: { content: "v2" } },
    ]);
  });

  test("a restore keeps the revision log and a tenant purge erases it", async () => {
    const { graph, sql } = await setup();
    const count = () =>
      sql
        .exec<{ n: number }>("select count(*) as n from graph_revisions")
        .toArray()[0]?.n;
    await graph.restoreGraph(payload([memory("a")]));
    await graph.mergeGraph(
      payload([memory("a", { content: "New" })]),
      "overwrite",
    );
    await graph.restoreGraph(payload([memory("a", { content: "New" })]));
    expect((await historyOf(graph, "a")).raw.content).toBe("Content of a");
    await graph.purgeTenantData();
    expect(count()).toBe(0);
  });
});
