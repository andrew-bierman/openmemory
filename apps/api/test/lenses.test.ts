import type { ExecutionContext } from "@cloudflare/workers-types";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import {
  createDreamProposalId,
  createDreamRunId,
  type DreamProposal,
  DreamRunSchema,
  MAX_LENSES,
} from "@openmemory/core";
import { describe, expect, test, vi } from "vitest";
import { summarizeDreamProposals } from "../src/dreaming";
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
const { buildRecallContext, searchMemories } = await import("../src/recall");
type Graph = InstanceType<typeof MemoryGraph>;

/** Two user-defined lenses, `alpha` and `beta`, and one memory for each. */
async function setup() {
  const { graph } = await createLocalMemoryGraph(MemoryGraph);
  await graph.saveLens("alpha", {
    includeTags: ["Red"],
    excludeTags: ["blue"],
  });
  await graph.saveLens("beta", { includeTags: ["blue"] });
  const red = await graph.createMemory({
    content: "Kestrel plan in red",
    tags: ["red"],
    entityIds: ["kestrel"],
  });
  const blue = await graph.createMemory({
    content: "Kestrel plan in blue",
    tags: ["blue"],
    entityIds: ["kestrel"],
  });
  const plain = await graph.createMemory({
    content: "Kestrel plan untagged",
    entityIds: ["kestrel"],
  });
  return { graph, red, blue, plain };
}

const ids = (items: { id: string }[]) => items.map((item) => item.id).sort();

async function find(graph: Graph, lens?: string, extra = {}) {
  return ids(await graph.search({ q: "Kestrel plan", lens, ...extra }));
}

async function openRun(
  graph: Graph,
  payloads: Pick<DreamProposal, "kind" | "payload">[],
) {
  const runId = createDreamRunId();
  const createdAt = new Date().toISOString();
  const proposals = payloads.map((item) => ({
    ...item,
    id: createDreamProposalId(),
    runId,
    status: "pending" as const,
    origin: "deterministic" as const,
    confidence: 0.9,
    summary: "Proposal.",
    createdAt,
  })) as DreamProposal[];
  await graph.saveDreamRun(
    DreamRunSchema.parse({
      id: runId,
      status: "pending",
      useAi: false,
      aiUsed: false,
      analyzedMemoryCount: 2,
      proposals,
      summary: summarizeDreamProposals(proposals),
      createdAt,
    }),
  );
  return runId;
}

const merge = (keepId: string, duplicateId: string) =>
  ({
    kind: "merge_duplicate",
    payload: {
      keepId,
      duplicateId,
      mergedTags: [],
      mergedEntityIds: [],
      rationale: "Same.",
    },
  }) as Pick<DreamProposal, "kind" | "payload">;

describe("lenses", () => {
  test("none exist until the user makes one", async () => {
    const { graph } = await createLocalMemoryGraph(MemoryGraph);
    expect(await graph.listLenses()).toEqual([]);
  });

  test("scope every read, and no lens still reads everything", async () => {
    const { graph, red, blue, plain } = await setup();
    // An edge must not carry one lens into the other through graph recall.
    await graph.addEdge({
      sourceId: red.id,
      targetId: blue.id,
      relationship: "supports",
      weight: 1,
      metadata: {},
    });

    expect(await find(graph)).toEqual(ids([red, blue, plain]));
    for (const [lens, own] of [
      ["alpha", red],
      ["beta", blue],
    ] as const) {
      expect(await find(graph, lens)).toEqual([own.id]);
      expect(await find(graph, lens, { includeHistorical: true })).toEqual([
        own.id,
      ]);
      expect(
        await find(graph, lens, { asOf: "2999-01-01T00:00:00.000Z" }),
      ).toEqual([own.id]);
      // Vector matches come from outside the graph and are filtered as well.
      expect(
        await find(graph, lens, { semanticIds: [red.id, blue.id, plain.id] }),
      ).toEqual([own.id]);
      const profile = await graph.getProfile(undefined, lens);
      expect(ids(profile.stable)).toEqual([own.id]);
      const context = await buildRecallContext({} as Env, "tenant", graph, {
        q: "Kestrel plan",
        limit: 8,
        includeProfile: true,
        lens,
      } as never);
      const other = own === red ? blue : red;
      expect(context.context).toContain(own.content);
      expect(context.context).not.toContain(other.content);
      expect(ids(await graph.listMemories(10, false, 0, lens))).toEqual([
        own.id,
      ]);
      expect(await graph.getLensGraph(lens)).toMatchObject({
        memories: [{ id: own.id }],
        edges: [],
        truncated: false,
      });
    }
  });

  test("an unknown lens fails instead of reading everything", async () => {
    const { graph } = await setup();
    await expect(find(graph, "gamma")).rejects.toThrow("lens_not_found");
    await expect(
      searchMemories({} as Env, "tenant", graph, { q: "x", lens: "gamma" }),
    ).rejects.toThrow("lens_not_found");
    await expect(graph.getProfile(undefined, "gamma")).rejects.toThrow();
    expect(await graph.getLensGraph("gamma")).toBeUndefined();
  });

  test("assignments override the rules and never change the memory", async () => {
    const { graph, red, plain } = await setup();
    const before = await graph.exportGraph();
    expect(
      await graph.assignLens("alpha", {
        include: [plain.id, "missing"],
        exclude: [red.id],
      }),
    ).toEqual({ lensId: "alpha", notFound: ["missing"] });
    expect(await find(graph, "alpha")).toEqual([plain.id]);
    await graph.assignLens("alpha", { clear: [plain.id, red.id] });
    expect(await find(graph, "alpha")).toEqual([red.id]);
    await graph.deleteLens("alpha");
    const after = await graph.exportGraph();
    expect(after.memories).toEqual(before.memories);
    expect(after.edges).toEqual(before.edges);
  });

  test("assigning many memories uses a constant number of statements", async () => {
    const local = await createLocalMemoryGraph(MemoryGraph);
    const { graph } = local;
    await graph.saveLens("batch", { match: "assigned" });
    const memories = [];
    for (let index = 0; index < 40; index += 1) {
      memories.push(
        await graph.createMemory({ content: `Batch lens memory ${index}` }),
      );
    }
    const include = [
      ...memories.map((memory) => memory.id),
      memories[2]!.id,
    ];
    const exclude = [memories[0]!.id, "missing", "missing"];
    const clear = [memories[1]!.id, "never-assigned", memories[1]!.id];
    const exec = vi.spyOn(local.sql, "exec");
    const result = await graph.assignLens("batch", {
      include,
      exclude,
      clear,
    });
    const calls = exec.mock.calls.map(([query, ...bindings]) => ({
      query: String(query),
      bindings,
    }));
    exec.mockRestore();

    expect(result).toEqual({
      lensId: "batch",
      notFound: ["missing", "missing"],
    });
    expect(calls.length).toBeLessThanOrEqual(10);
    expect(
      calls.filter(({ query }) =>
        query.includes("select id from memories"),
      ),
    ).toHaveLength(1);
    expect(
      calls.filter(({ query }) =>
        query.includes("select ?, value, ?, 0, ? from json_each(?)"),
      ),
    ).toHaveLength(2);
    expect(
      calls.filter(({ query }) =>
        query.includes("delete from lens_assignments"),
      ),
    ).toHaveLength(1);
    for (const { bindings } of calls) {
      expect(bindings.length).toBeLessThanOrEqual(6);
    }

    const rows = (await graph.exportLenses()).assignments;
    const included = rows
      .filter((row) => row.lens_id === "batch" && row.included === 1)
      .map((row) => row.memory_id)
      .sort();
    const excluded = rows
      .filter((row) => row.lens_id === "batch" && row.included === 0)
      .map((row) => row.memory_id);
    expect(included).toEqual(
      memories.slice(2).map((memory) => memory.id).sort(),
    );
    expect(excluded).toEqual([memories[0]!.id]);
    expect(await graph.isMemoryInLens(memories[0]!.id, "batch")).toBe(false);
    expect(await graph.isMemoryInLens(memories[1]!.id, "batch")).toBe(false);
    expect(await graph.isMemoryInLens(memories[2]!.id, "batch")).toBe(true);
  });

  test("an assigned-only lens and a type rule", async () => {
    const { graph, red } = await setup();
    await graph.saveLens("picked", { match: "assigned" });
    expect(await find(graph, "picked")).toEqual([]);
    await graph.assignLens("picked", { include: [red.id] });
    expect(await find(graph, "picked")).toEqual([red.id]);
    await graph.saveLens("choices", { types: ["decision"] });
    expect(await find(graph, "choices")).toEqual([]);
  });

  test("a new version stays in the lens the old one was put in", async () => {
    const { graph, red, plain } = await setup();
    await graph.assignLens("alpha", { include: [plain.id], exclude: [red.id] });
    const next = await graph.updateMemory(plain.id, {
      content: "Kestrel plan untagged v2",
    });
    await graph.updateMemory(red.id, { content: "Kestrel plan in red v2" });
    expect(await find(graph, "alpha")).toEqual([next?.id ?? ""]);
  });

  test("the number of lenses is limited, but saved ones can change", async () => {
    const { graph } = await createLocalMemoryGraph(MemoryGraph);
    for (let index = 0; index < MAX_LENSES; index += 1) {
      expect(await graph.saveLens(`lens-${index}`, {})).toBeDefined();
    }
    expect(await graph.saveLens("extra", {})).toBeUndefined();
    expect(await graph.saveLens("lens-0", { name: "New" })).toMatchObject({
      name: "New",
    });
    await expect(graph.saveLens("Not valid", {})).rejects.toThrow();
  });

  test("a fork gets lenses with their assignments; a purge erases them", async () => {
    const { graph, red, plain } = await setup();
    await graph.assignLens("alpha", { include: [plain.id], exclude: [red.id] });
    const { graph: fork } = await createLocalMemoryGraph(MemoryGraph);
    await fork.restoreGraph(await graph.exportGraph());
    await fork.importLenses(await graph.exportLenses());
    expect(await find(fork, "alpha")).toEqual([plain.id]);
    await graph.purgeTenantData();
    expect(await graph.exportLenses()).toEqual({ lenses: [], assignments: [] });
  });
});

describe("trying a lens before saving it", () => {
  test("counts what the list shows once the same rules are saved", async () => {
    const { graph, plain } = await setup();
    await graph.createMemory({
      content: "Kestrel choice",
      tags: ["RED"],
      type: "decision",
    });
    for (const [index, rules] of [
      {},
      { includeTags: ["red"] },
      { excludeTags: ["Red"] },
      { types: ["decision"] },
      { includeTags: ["red", "blue"], excludeTags: ["blue"], types: ["fact"] },
      { match: "assigned" },
      { includeTags: ["nothing"] },
    ].entries()) {
      const id = `try-${index}`;
      const before = [await graph.exportLenses(), await graph.exportGraph()];
      const fresh = await graph.previewLens(rules);
      const [lenses, exported] = before;
      expect(await graph.exportLenses()).toEqual(lenses);
      expect((await graph.exportGraph()).memories).toEqual(
        (exported as { memories: unknown[] }).memories,
      );
      await graph.saveLens(id, rules);
      const listed = await graph.listMemories(50, false, 0, id);
      expect(fresh.total, JSON.stringify(rules)).toBe(listed.length);
      expect(ids(fresh.sample)).toEqual(ids(listed));

      // Hand-picked memories count for the saved lens only.
      await graph.assignLens(id, { include: [plain.id] });
      const picked = await graph.listMemories(50, false, 0, id);
      expect((await graph.previewLens({ ...rules, id })).total).toBe(
        picked.length,
      );
      expect((await graph.previewLens(rules)).total).toBe(fresh.total);
    }
  });

  test("shows at most ten, last updated first", async () => {
    const { graph } = await createLocalMemoryGraph(MemoryGraph);
    for (let index = 0; index < 12; index += 1) {
      await graph.createMemory({ content: `Kestrel ${index}` });
    }
    const { total, sample } = await graph.previewLens({});
    expect(total).toBe(12);
    expect(sample).toHaveLength(10);
    const times = sample.map((memory) => memory.updatedAt);
    expect(times).toEqual([...times].sort().reverse());
  });
});

describe("what a consolidated lens hides", () => {
  test("names the reason and the stand-in until the run is undone", async () => {
    const { graph } = await createLocalMemoryGraph(MemoryGraph);
    const add = (content: string, type: "fact" | "episode" = "fact") =>
      graph.createMemory({ content: `Kestrel ${content}`, type });
    const [keep, copy, newer, older, first, second] = [
      await add("plan"),
      await add("plan again"),
      await add("office is in Oslo"),
      await add("office is in Bergen"),
      await add("run one", "episode"),
      await add("run two", "episode"),
    ];
    await graph.saveLens("lean", { consolidated: true });
    await graph.saveLens("full", {});
    const runId = createDreamRunId();
    const payloads = [
      merge(keep.id, copy.id),
      {
        kind: "supersede_outdated",
        payload: {
          newerId: newer.id,
          outdatedId: older.id,
          rationale: "Newer.",
        },
      },
      {
        kind: "distill_procedure",
        payload: {
          sourceIds: [first.id, second.id],
          content: "Kestrel procedure",
          tags: [],
          importance: 0.8,
          confidence: 0.8,
          rationale: "Repeated.",
        },
      },
    ];
    const createdAt = new Date().toISOString();
    const proposals = payloads.map((item) => ({
      ...item,
      id: createDreamProposalId(),
      runId,
      status: "pending" as const,
      origin: "deterministic" as const,
      confidence: 0.9,
      summary: "Proposal.",
      createdAt,
    })) as DreamProposal[];
    await graph.saveDreamRun(
      DreamRunSchema.parse({
        id: runId,
        lens: "lean",
        nonDestructive: true,
        analyzedMemoryCount: 6,
        proposals,
        summary: summarizeDreamProposals(proposals),
        createdAt,
      }),
    );
    const applied = await graph.applyDreamRun(runId);
    const procedureId = applied?.createdMemoryIds[0];
    const hidden = await graph.getLensHidden("lean");
    expect(hidden?.truncated).toBe(false);
    expect(
      Object.fromEntries(
        (hidden?.items ?? []).map(({ memory, standIn, reason }) => [
          memory.id,
          [standIn.id, reason],
        ]),
      ),
    ).toEqual({
      [copy.id]: [keep.id, "duplicate"],
      [older.id]: [newer.id, "outdated"],
      [first.id]: [procedureId, "distilled"],
      [second.id]: [procedureId, "distilled"],
    });
    // The same memories, exactly, are missing from the list.
    expect(ids(await graph.listMemories(50, false, 0, "lean"))).toEqual(
      [keep.id, newer.id, procedureId].sort(),
    );
    expect(await graph.getLensHidden("full")).toEqual({
      items: [],
      truncated: false,
    });
    expect(await graph.getLensHidden("gone")).toBeUndefined();

    await graph.revertDreamRun(runId);
    expect((await graph.getLensHidden("lean"))?.items).toEqual([]);
  });
});

describe("consolidated lenses", () => {
  test("hide what an open dream run found redundant, without writing", async () => {
    const { graph, red, plain } = await setup();
    await graph.saveLens("lean", { consolidated: true });
    await openRun(graph, [merge(red.id, plain.id), merge(plain.id, red.id)]);
    const before = await graph.exportGraph();
    // The second proposal would leave neither of the two.
    expect(await find(graph, "lean")).not.toContain(plain.id);
    expect(await find(graph, "lean")).toContain(red.id);
    expect(await find(graph, "lean", { includeHistorical: true })).toContain(
      plain.id,
    );
    expect(await find(graph)).toContain(plain.id);
    expect((await graph.exportGraph()).memories).toEqual(before.memories);

    // Forgetting the stand-in brings the other one back.
    await graph.forgetMemory(red.id, {});
    expect(await find(graph, "lean")).toContain(plain.id);
  });

  test("a stand-in outside the lens hides nothing in it", async () => {
    const { graph, red, blue } = await setup();
    await graph.saveLens("beta", { includeTags: ["blue"], consolidated: true });
    await openRun(graph, [merge(red.id, blue.id)]);
    expect(await find(graph, "beta")).toEqual([blue.id]);
  });

  test("episodes give way to their procedure until it is undone", async () => {
    const { graph } = await createLocalMemoryGraph(MemoryGraph);
    await graph.saveLens("lean", { consolidated: true });
    await graph.saveLens("red", { includeTags: ["red"] });
    const episode = (tag: string) =>
      graph.createMemory({
        content: `Kestrel plan episode ${tag}`,
        type: "episode",
        tags: [tag],
      });
    const episodes = [await episode("red"), await episode("blue")];
    const runId = await openRun(graph, [
      {
        kind: "distill_procedure",
        payload: {
          sourceIds: episodes.map((item) => item.id),
          content: "Kestrel plan procedure",
          tags: ["red"],
          importance: 0.8,
          confidence: 0.8,
          rationale: "Repeated.",
        },
      } as Pick<DreamProposal, "kind" | "payload">,
    ]);
    const applied = await graph.applyDreamRun(runId);
    const procedureId = applied?.createdMemoryIds[0] ?? "";
    expect(await find(graph, "lean")).toEqual([procedureId]);
    // One source is outside `red`, so its text must not get in by its tag.
    expect(await find(graph, "red")).toEqual([episodes[0]?.id ?? ""]);
    await graph.revertDreamRun(runId);
    expect(await find(graph, "lean")).toEqual(ids(episodes));
  });

  test("a merge across a lens boundary is refused", async () => {
    const { graph, red, blue } = await setup();
    const runId = await openRun(graph, [merge(red.id, blue.id)]);
    expect((await graph.applyDreamRun(runId))?.appliedProposalIds).toEqual([]);
    expect(await find(graph, "beta")).toEqual([blue.id]);
    expect((await graph.getMemory(red.id))?.tags).toEqual(["red"]);
  });
});

describe("MCP connections pinned to a lens", () => {
  async function connect(graph: Graph, query = "", header?: string) {
    const env = {
      MEMORY_GRAPHS: { idFromName: (name: string) => name, get: () => graph },
    } as unknown as Env;
    const send = (method: string, params: unknown) =>
      createOpenMemoryMcpHandler()(
        new Request(`http://localhost:8787/mcp${query}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            "x-openmemory-user-id": "user-a",
            ...(header ? { "x-openmemory-lens": header } : {}),
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        }),
        env,
        {} as ExecutionContext,
      );
    const read = async (method: string, params: unknown) =>
      JSON.stringify(await (await send(method, params)).json());
    return {
      send,
      read,
      call: (name: string, args: unknown = {}) =>
        read("tools/call", { name, arguments: args }),
    };
  }

  test("no tool, resource or prompt returns a memory outside it", async () => {
    const { graph, red, blue } = await setup();
    await graph.createMemory({
      content: "Kestrel steps in blue",
      type: "procedure",
      tags: ["blue"],
    });
    for (const mcp of [
      await connect(graph, "?lens=alpha"),
      await connect(graph, "", "alpha"),
    ]) {
      const outputs = [
        await mcp.call("recall", { query: "Kestrel", includeHistorical: true }),
        await mcp.call("recall", { query: "Kestrel", lens: "" }),
        await mcp.call("profile"),
        await mcp.read("resources/read", { uri: "openmemory://profile" }),
        await mcp.read("resources/read", { uri: "openmemory://recent" }),
        await mcp.read("prompts/get", {
          name: "context",
          arguments: { query: "Kestrel" },
        }),
      ];
      for (const output of outputs) {
        expect(output).toContain(red.content);
        expect(output).not.toContain("in blue");
      }
      expect(
        await mcp.read("resources/read", { uri: "openmemory://procedures" }),
      ).not.toContain("in blue");
      expect(
        await mcp.call("recall", { query: "Kestrel", lens: "beta" }),
      ).toContain("only uses the lens");
      expect(await mcp.call("forget", { id: blue.id })).toContain("not found");
    }
    expect((await graph.getMemory(blue.id))?.status).toBe("active");
  });

  test("what it remembers is in the lens without touching the tags", async () => {
    const { graph } = await setup();
    const mcp = await connect(graph, "?lens=alpha");
    await mcp.call("remember", { content: "Osprey budget approved" });
    expect(await mcp.call("recall", { query: "Osprey" })).toContain("Osprey");
    const [stored] = await graph.search({ q: "Osprey", lens: "alpha" });
    expect(stored?.tags).toEqual([]);
    expect(await graph.search({ q: "Osprey", lens: "beta" })).toEqual([]);
  });

  test.each(["deleted", "unavailable"])(
    "a memory saved while its lens is %s is reported as stored",
    async (mode) => {
      const { graph } = await setup();
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      const assignLens = graph.assignLens.bind(graph);
      vi.spyOn(graph, "assignLens").mockImplementation(async (id, input) => {
        if (mode === "unavailable") throw new Error("private storage detail");
        await graph.deleteLens(id);
        return assignLens(id, input);
      });
      const mcp = await connect(graph);
      const response = await mcp.send("tools/call", {
        name: "remember",
        arguments: { content: "Osprey budget approved", lens: "alpha" },
      });
      const { result } = (await response.json()) as {
        result: { isError?: boolean; content: { text: string }[] };
      };
      const stored = await graph.search({ q: "Osprey" });
      expect(stored).toHaveLength(1);
      expect(result.isError).toBeFalsy();
      const text = result.content[0]?.text;
      expect(text).toContain(`Stored ${stored[0]?.id}`);
      expect(text).toContain('not added to the lens "alpha"');
      expect(text).not.toContain("private");
      expect(errorSpy).toHaveBeenCalledTimes(mode === "unavailable" ? 1 : 0);
      errorSpy.mockRestore();
    },
  );

  test("an unpinned call can name a lens; an unknown one is refused", async () => {
    const { graph, red, blue } = await setup();
    const mcp = await connect(graph);
    const scoped = await mcp.call("recall", { query: "Kestrel", lens: "beta" });
    expect(scoped).toContain(blue.content);
    expect(scoped).not.toContain(red.content);
    expect(
      await mcp.call("recall", { query: "Kestrel", lens: "gamma" }),
    ).toContain("No lens");
    const pinned = await connect(graph, "?lens=gamma");
    expect((await pinned.send("tools/list", {})).status).toBe(404);
    const empty = await connect(graph, "?lens=");
    expect((await empty.send("tools/list", {})).status).toBe(404);
  });
});
