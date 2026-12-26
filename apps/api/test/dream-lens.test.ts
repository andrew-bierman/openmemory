import type { ExecutionContext } from "@cloudflare/workers-types";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import type { DreamRun } from "@openmemory/core";
import { describe, expect, test, vi } from "vitest";
import { analyzeDreamGraph } from "../src/dreaming";
import type { Env } from "../src/env";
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

vi.mock("agents/mcp", () => ({
  createMcpHandler: (server: McpServer) => async (request: Request) => {
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    await server.connect(transport);
    return transport.handleRequest(request);
  },
}));

const { MemoryGraph } = await import("../src/memory-graph");
const { createOpenMemoryMcpHandler } = await import("../src/mcp");
type Graph = InstanceType<typeof MemoryGraph>;

const DUPLICATE =
  "Release checklist runs verify and wrangler tests before every deploy";

/**
 * `work` and `personal` hold the same kinds of memory in nearly the same words,
 * so a run that looked past its lens would pair them up.
 */
async function setup(consolidated = false) {
  const { graph } = await createLocalMemoryGraph(MemoryGraph);
  await graph.saveLens("work", { includeTags: ["work"], consolidated });
  await graph.saveLens("personal", { includeTags: ["personal"], consolidated });
  const seed = async (tags: string[], word: string) => {
    const create = (content: string, type = "fact") =>
      graph.createMemory({ content, tags, type });
    return {
      duplicate: await create(DUPLICATE),
      kept: await create(`${DUPLICATE} ${word} repository`),
      episodes: [
        await create(`Database drill ${word}: snapshot bookmarks`, "episode"),
        await create(`Database drill ${word}: verify checksums`, "episode"),
        await create(`Database drill ${word}: watch health page`, "episode"),
      ],
    };
  };
  const work = await seed(["work"], "heron");
  const personal = await seed(["personal"], "osprey");
  return { graph, work, personal };
}

const analyze = (graph: Graph, request: Record<string, unknown> = {}) =>
  analyzeDreamGraph({ env: {} as Env, graph, plan: "free", request });

const idsIn = async (graph: Graph, lens?: string) =>
  (await graph.listMemories(100, false, 0, lens)).map(({ id }) => id).sort();

const kinds = (run: DreamRun) =>
  [...new Set(run.proposals.map(({ kind }) => kind))].sort();

describe("dreaming inside a lens", () => {
  test("reads, links and distills only the memories of that lens", async () => {
    const { graph, personal } = await setup();
    const personalIds = await idsIn(graph, "personal");
    const personalGraph = await graph.getLensGraph("personal");

    const run = await analyze(graph, { lens: "work" });
    expect(run).toMatchObject({
      lens: "work",
      nonDestructive: true,
      analyzedMemoryCount: 5,
    });
    expect(kinds(run)).toEqual([
      "distill_procedure",
      "link_memories",
      "merge_duplicate",
    ]);
    const shown = JSON.stringify(run);
    expect(shown).not.toContain("osprey");
    for (const id of personalIds) expect(shown).not.toContain(id);

    const applied = await graph.applyDreamRun(run.id);
    expect(applied?.appliedProposalIds).toHaveLength(run.proposals.length);
    const [procedureId = ""] = applied?.createdMemoryIds ?? [];
    expect(await idsIn(graph, "work")).toContain(procedureId);
    // The other lens reads exactly what it read before.
    expect(await idsIn(graph, "personal")).toEqual(personalIds);
    expect(await graph.getLensGraph("personal")).toEqual(personalGraph);
    const touched = (await graph.listEdges(1_000)).flatMap((edge) => [
      edge.sourceId,
      edge.targetId,
    ]);
    expect(touched).not.toContain(personal.kept.id);
    for (const id of personalIds) expect(touched).not.toContain(id);
  });

  test("results stay in the lens even when another one shows every source", async () => {
    const { graph } = await createLocalMemoryGraph(MemoryGraph);
    await graph.saveLens("work", { includeTags: ["work"] });
    await graph.saveLens("personal", { includeTags: ["personal"] });
    for (const step of ["snapshot bookmarks", "verify sums", "watch health"]) {
      await graph.createMemory({
        content: `Database drill heron: ${step}`,
        type: "episode",
        tags: ["work", "personal"],
      });
    }
    const run = await analyze(graph, { lens: "work" });
    const applied = await graph.applyDreamRun(run.id);
    const [procedureId = ""] = applied?.createdMemoryIds ?? [];
    expect(procedureId).toMatch(/^mem_/);

    const work = await graph.getLensGraph("work");
    expect(work?.memories.map(({ id }) => id)).toContain(procedureId);
    const derived = work?.edges.filter((edge) => {
      const metadata: Record<string, unknown> = edge.metadata;
      return metadata.dreamRunId === run.id && metadata.dreamLens === "work";
    });
    expect(new Set(derived?.map(({ relationship }) => relationship))).toEqual(
      new Set(["derived_from", "relates_to"]),
    );
    expect(derived).toHaveLength(work?.edges.length ?? 0);

    // Also after the other lens is saved again, and for one made later.
    await graph.saveLens("personal", { includeTags: ["personal"] });
    await graph.saveLens("later", {});
    for (const lens of ["personal", "later"]) {
      const view = await graph.getLensGraph(lens);
      expect(view?.memories).toHaveLength(3);
      expect(view?.edges).toEqual([]);
      const found = await graph.search({ q: "Database drill heron", lens });
      expect(found.map(({ id }) => id)).not.toContain(procedureId);
    }
  });

  test("an unknown lens is refused and saves nothing", async () => {
    const { graph } = await setup();
    await expect(analyze(graph, { lens: "gamma" })).rejects.toThrow(
      "lens_not_found",
    );
    await expect(
      analyze(graph, { lens: "work", nonDestructive: false }),
    ).rejects.toThrow("non-destructive");
    expect(await graph.listDreamRuns()).toEqual([]);

    const run = await analyze(graph, { lens: "work" });
    await graph.deleteLens("work");
    await expect(graph.applyDreamRun(run.id)).rejects.toThrow("lens_not_found");
  });

  test("a memory that left the lens after the analysis is not touched", async () => {
    const { graph, work } = await setup();
    const run = await analyze(graph, { lens: "work" });
    await graph.assignLens("work", { exclude: [work.kept.id] });
    const applied = await graph.applyDreamRun(run.id);
    const rejected = applied?.run.proposals.filter(
      ({ status }) => status === "rejected",
    );
    expect(rejected?.length).toBeGreaterThan(0);
    expect(JSON.stringify(await graph.listEdges(1_000))).not.toContain(
      work.kept.id,
    );
  });

  test("a run whose every proposal is rejected does not stay open", async () => {
    const { graph } = await setup();
    const run = await analyze(graph, { lens: "work" });
    await graph.assignLens("work", { exclude: await idsIn(graph, "work") });

    // Rejecting only some of them leaves the rest to decide.
    const [first] = run.proposals;
    const some = await graph.applyDreamRun(run.id, [first?.id ?? ""]);
    expect(some?.run.status).toBe("pending");

    const all = await graph.applyDreamRun(run.id);
    expect(all?.appliedProposalIds).toEqual([]);
    expect(all?.run).toMatchObject({
      status: "rejected",
      summary: { pending: 0, applied: 0, rejected: run.proposals.length },
    });
    expect(all?.run.appliedAt).toBeUndefined();
    expect((await graph.getDreamRun(run.id))?.status).toBe("rejected");
    expect((await graph.applyDreamRun(run.id))?.run.status).toBe("rejected");
  });

  test("a rejected run holds nothing to undo, so retention drops it", async () => {
    const { graph } = await setup();
    const run = await analyze(graph, { lens: "work" });
    await graph.assignLens("work", { exclude: await idsIn(graph, "work") });
    await graph.applyDreamRun(run.id);
    for (let i = 1; i <= 25; i += 1) {
      await graph.saveDreamRun({
        ...run,
        id: `dream_later_${i}`,
        proposals: [],
        createdAt: new Date(Date.parse(run.createdAt) + i).toISOString(),
      });
    }
    expect(await graph.getDreamRun(run.id)).toBeUndefined();
  });

  test("runs are listed by lens", async () => {
    const { graph } = await setup();
    const work = await analyze(graph, { lens: "work" });
    const personal = await analyze(graph, { lens: "personal" });
    const list = async (lens?: string) =>
      (await graph.listDreamRuns(10, lens)).map(({ id }) => id).sort();
    expect(await list("work")).toEqual([work.id]);
    expect(await list("personal")).toEqual([personal.id]);
    expect(await list()).toEqual([work.id, personal.id].sort());
  });
});

describe("non-destructive consolidation", () => {
  test.each([{ lens: "work" }, { nonDestructive: true }])(
    "%j leaves every stored memory exactly as it was, and can be undone",
    async (request) => {
      const { graph, work } = await setup();
      const before = await graph.exportGraph();
      const run = await analyze(graph, request);
      expect(kinds(run)).toContain("merge_duplicate");
      const applied = await graph.applyDreamRun(run.id);
      expect(applied?.supersededMemoryIds).toEqual([]);
      expect(applied?.updatedMemoryIds).toEqual([]);

      const after = await graph.exportGraph();
      for (const memory of before.memories) {
        expect(after.memories).toContainEqual(memory);
      }
      expect(after.memories.length - before.memories.length).toBe(
        applied?.createdMemoryIds.length,
      );
      if ("lens" in request) {
        expect(after.edges).toContainEqual(
          expect.objectContaining({
            sourceId: work.kept.id,
            targetId: work.duplicate.id,
            relationship: "relates_to",
            metadata: expect.objectContaining({ origin: "dream_duplicate" }),
          }),
        );
      }

      await graph.revertDreamRun(run.id);
      const undone = await graph.exportGraph();
      for (const memory of before.memories) {
        expect(undone.memories).toContainEqual(memory);
      }
      expect(await graph.listEdges(1_000)).toEqual(before.edges);
    },
  );

  test("a consolidated lens hides what its own runs marked, until undone", async () => {
    const { graph, work, personal } = await setup(true);
    const run = await analyze(graph, { lens: "work" });
    const applied = await graph.applyDreamRun(run.id);
    const hidden = [work.duplicate, ...work.episodes].map(({ id }) => id);
    const personalIds = [
      personal.duplicate,
      personal.kept,
      ...personal.episodes,
    ].map(({ id }) => id);

    const shown = await idsIn(graph, "work");
    expect(shown).toEqual(
      [work.kept.id, ...(applied?.createdMemoryIds ?? [])].sort(),
    );
    expect(await idsIn(graph, "personal")).toEqual(personalIds.sort());
    // Everything is still there without the lens.
    expect(await idsIn(graph)).toEqual(expect.arrayContaining(hidden));

    // A newer run does not bring the duplicate back or propose it again.
    const next = await analyze(graph, { lens: "work" });
    expect(kinds(next)).not.toContain("merge_duplicate");
    expect(kinds(next)).not.toContain("distill_procedure");
    expect(await idsIn(graph, "work")).toEqual(shown);

    await graph.revertDreamRun(run.id);
    expect(await idsIn(graph, "work")).toEqual(
      [work.kept.id, ...hidden].sort(),
    );
  });

  test("open proposals of one lens hide nothing in another", async () => {
    const { graph } = await createLocalMemoryGraph(MemoryGraph);
    for (const id of ["work", "personal"]) {
      await graph.saveLens(id, { includeTags: [id], consolidated: true });
    }
    const tags = ["work", "personal"];
    await graph.createMemory({ content: DUPLICATE, tags });
    await graph.createMemory({ content: `${DUPLICATE} heron`, tags });
    await analyze(graph, { lens: "work" });
    expect(await idsIn(graph, "work")).toHaveLength(1);
    expect(await idsIn(graph, "personal")).toHaveLength(2);
  });

  test("an outdated fact is marked, not superseded", async () => {
    const { graph } = await setup();
    const outdated = await graph.createMemory({
      content: "Billing exports use the legacy Heron queue",
      tags: ["work"],
      entityIds: ["billing"],
    });
    await new Promise((resolve) => setTimeout(resolve, 5));
    const newer = await graph.createMemory({
      content: "Billing exports migrated to the Osprey queue",
      tags: ["work"],
      entityIds: ["billing"],
    });
    const run = await analyze(graph, { lens: "work" });
    const proposal = run.proposals.find(
      ({ kind }) => kind === "supersede_outdated",
    );
    expect(proposal?.summary).toContain("both stay stored");
    await graph.applyDreamRun(run.id, [proposal?.id ?? ""]);
    expect(await graph.getMemory(outdated.id)).toMatchObject({
      status: "active",
      isLatest: true,
    });
    expect(await graph.listEdges(1_000)).toContainEqual(
      expect.objectContaining({
        sourceId: newer.id,
        targetId: outdated.id,
        relationship: "relates_to",
        metadata: expect.objectContaining({ origin: "dream_outdated" }),
      }),
    );
  });

  test("an edge saved since the analysis is neither replaced nor undone", async () => {
    const { graph, work } = await setup();
    const run = await analyze(graph, { lens: "work" });
    await graph.addEdge({
      sourceId: work.kept.id,
      targetId: work.duplicate.id,
      relationship: "relates_to",
      weight: 0.3,
      metadata: { note: "mine" },
    });
    const mine = expect.objectContaining({
      weight: 0.3,
      metadata: expect.objectContaining({ note: "mine" }),
    });
    await graph.applyDreamRun(run.id);
    expect(await graph.listEdges(1_000)).toContainEqual(mine);
    await graph.revertDreamRun(run.id);
    expect(await graph.listEdges(1_000)).toContainEqual(mine);
  });

  test("a run over everything merges as before unless told otherwise", async () => {
    const { graph } = await createLocalMemoryGraph(MemoryGraph);
    await graph.createMemory({ content: DUPLICATE });
    await graph.createMemory({ content: `${DUPLICATE} heron` });
    const run = await analyze(graph);
    expect(run.lens).toBeUndefined();
    expect(run.nonDestructive).toBe(false);
    const applied = await graph.applyDreamRun(run.id);
    expect(applied?.supersededMemoryIds).toHaveLength(1);
  });
});

describe("the MCP dream tools", () => {
  function connect(graph: Graph, query = "") {
    const env = {
      MEMORY_GRAPHS: { idFromName: (name: string) => name, get: () => graph },
    } as unknown as Env;
    return async (name: string, args: unknown = {}) => {
      const response = await createOpenMemoryMcpHandler()(
        new Request(`http://localhost:8787/mcp${query}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            "x-openmemory-user-id": "user-a",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name, arguments: args },
          }),
        }),
        env,
        {} as ExecutionContext,
      );
      const { result } = (await response.json()) as {
        result: { isError?: boolean; content: { text: string }[] };
      };
      const text = result.content[0]?.text ?? "";
      return {
        text,
        isError: Boolean(result.isError),
        json: () => JSON.parse(text),
      };
    };
  }

  test("a pinned connection analyzes, applies and reverts inside its lens", async () => {
    const { graph } = await setup();
    const before = await graph.exportGraph();
    const personalIds = await idsIn(graph, "personal");
    const call = connect(graph, "?lens=work");

    const analyzed = await call("dream", { action: "analyze" });
    expect(analyzed.text).not.toContain("osprey");
    const { runId, lens, nonDestructive, proposals } = analyzed.json();
    expect({ lens, nonDestructive }).toEqual({
      lens: "work",
      nonDestructive: true,
    });
    expect(proposals.length).toBeGreaterThan(0);

    const applied = await call("dream", { action: "apply", runId });
    expect(applied.json()).toMatchObject({ status: "applied" });
    expect(applied.json().createdMemoryIds).toHaveLength(1);
    const after = await graph.exportGraph();
    for (const memory of before.memories) {
      expect(after.memories).toContainEqual(memory);
    }
    expect(await idsIn(graph, "personal")).toEqual(personalIds);

    const [listed] = (await call("dream_list")).json();
    expect(listed).toMatchObject({ runId, status: "applied" });
    expect(listed.proposals).toBeUndefined();
    const reverted = await call("dream", { action: "revert", runId });
    expect(reverted.json()).toMatchObject({ status: "reverted" });
  });

  test("a pinned connection cannot see or use the runs of another scope", async () => {
    const { graph } = await setup();
    const personal = await analyze(graph, { lens: "personal" });
    const everything = await analyze(graph, { nonDestructive: true });
    const call = connect(graph, "?lens=work");
    expect((await call("dream_list")).json()).toEqual([]);
    for (const { id: runId } of [personal, everything]) {
      for (const [name, args] of [
        ["dream_list", { runId }],
        ["dream", { action: "apply", runId }],
        ["dream", { action: "revert", runId }],
      ] as const) {
        const result = await call(name, args);
        expect(result).toMatchObject({
          isError: true,
          text: "Dream run not found.",
        });
      }
    }
    for (const name of ["dream", "dream_list"]) {
      const result = await call(name, { action: "analyze", lens: "personal" });
      expect(result.isError).toBe(true);
      expect(result.text).toContain("only uses the lens");
    }
    expect((await graph.getDreamRun(personal.id))?.status).toBe("pending");
  });

  test("an unpinned call can name a lens; an unknown one is refused", async () => {
    const { graph } = await setup();
    const call = connect(graph);
    const run = await call("dream", { action: "analyze", lens: "personal" });
    expect(run.json().lens).toBe("personal");
    expect(run.text).not.toContain("heron");
    for (const name of ["dream", "dream_list"]) {
      const result = await call(name, { action: "analyze", lens: "gamma" });
      expect(result).toMatchObject({
        isError: true,
        text: 'No lens "gamma".',
      });
    }
    expect(await graph.listDreamRuns()).toHaveLength(1);
  });

  test("it never runs a rewrite, and apply needs a run", async () => {
    const { graph } = await setup();
    const { id: runId } = await analyze(graph);
    const call = connect(graph);
    for (const action of ["apply", "revert"]) {
      const refused = await call("dream", { action, runId });
      expect(refused.isError).toBe(true);
      expect(refused.text).toContain("rewrite memories");
      expect((await call("dream", { action })).text).toContain("runId");
    }
    expect((await graph.getDreamRun(runId))?.status).toBe("pending");
  });
});
