import type { ExecutionContext } from "@cloudflare/workers-types";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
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

// The real SDK server and transport, so input schemas and errors are real too.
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

type RpcResponse = {
  result?: {
    content?: Array<{ text: string }>;
    isError?: boolean;
    tools?: Array<{ name: string; annotations?: Record<string, boolean> }>;
  };
  error?: { code: number; message: string };
};

async function harness() {
  const { graph } = await createLocalMemoryGraph(MemoryGraph);
  const env = {
    MEMORY_GRAPHS: { idFromName: (name: string) => name, get: () => graph },
  } as unknown as Env;
  const post = (body: unknown) =>
    createOpenMemoryMcpHandler()(
      new Request("http://localhost:8787/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "x-openmemory-user-id": "user-a",
        },
        body: JSON.stringify(body),
      }),
      env,
      {} as ExecutionContext,
    );
  const rpc = async (method: string, params: unknown = {}) =>
    (await (
      await post({ jsonrpc: "2.0", id: 1, method, params })
    ).json()) as RpcResponse;
  const call = async (name: string, args: unknown = {}) => {
    const { result } = await rpc("tools/call", { name, arguments: args });
    return { isError: result?.isError, text: result?.content?.[0]?.text ?? "" };
  };
  const recalls = async () => (await graph.getUsageSnapshot()).dailyRecalls;
  return { graph, post, rpc, call, recalls };
}

let errorSpy: { mockRestore(): void; mock: { calls: unknown[][] } };
beforeEach(() => {
  errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => errorSpy.mockRestore());

describe("MCP tools over the real transport", () => {
  test("remember, recall and forget round-trip", async () => {
    const h = await harness();
    const stored = await h.call("remember", {
      content: "Kestrel owns billing",
    });
    const id = /mem_[\w-]+/.exec(stored.text)?.[0];
    expect((await h.call("recall", { query: "Kestrel" })).text).toContain(id);
    expect(await h.recalls()).toBe(1);
    // An empty reason means none.
    expect(await h.call("forget", { id, reason: "" })).toMatchObject({
      text: `Forgot ${id}`,
    });
    expect((await h.call("recall", { query: "Kestrel" })).text).not.toContain(
      id,
    );
  });

  test("remember passes confidence, importance, validity and conversationId through", async () => {
    const h = await harness();
    const stored = await h.call("remember", {
      content: "Kestrel owns billing",
      confidence: 0.3,
      importance: 0.9,
      validFrom: "2026-01-01T00:00:00Z",
      validUntil: "2099-01-01T00:00:00Z",
      conversationId: "conv-1",
    });
    expect(stored.isError).toBeFalsy();
    const [memory] = (await h.graph.listMemories()) as Array<
      Record<string, unknown>
    >;
    expect(memory).toMatchObject({
      confidence: 0.3,
      importance: 0.9,
      validFrom: "2026-01-01T00:00:00.000Z",
      validUntil: "2099-01-01T00:00:00.000Z",
      conversationId: "conv-1",
    });
  });

  test("remember keeps the API defaults when the new fields are omitted", async () => {
    const h = await harness();
    await h.call("remember", { content: "Kestrel owns billing" });
    const [memory] = (await h.graph.listMemories()) as Array<
      Record<string, unknown>
    >;
    expect(memory).toMatchObject({ confidence: 0.8, importance: 0.5 });
  });

  test("remember refuses out-of-range or malformed new fields and writes nothing", async () => {
    const h = await harness();
    const bad = [
      { confidence: 1.1 },
      { confidence: -0.1 },
      { importance: 2 },
      { importance: -1 },
      { validFrom: "yesterday" },
      { validUntil: "2026-13-45" },
      { conversationId: "" },
      { conversationId: "c".repeat(201) },
    ];
    for (const extra of bad) {
      const result = await h.call("remember", { content: "c", ...extra });
      expect(result.isError, JSON.stringify(extra)).toBe(true);
    }
    expect(await h.graph.listMemories()).toEqual([]);
  });

  test("remember advertises the new fields with the REST bounds", async () => {
    const { rpc } = await harness();
    const tools = (await rpc("tools/list")).result?.tools ?? [];
    const remember = tools.find((tool) => tool.name === "remember") as
      | { inputSchema: { properties: Record<string, Record<string, unknown>> } }
      | undefined;
    const props = remember?.inputSchema.properties ?? {};
    expect(props.confidence).toMatchObject({ minimum: 0, maximum: 1 });
    expect(props.importance).toMatchObject({ minimum: 0, maximum: 1 });
    expect(props.validFrom).toMatchObject({ format: "date-time" });
    expect(props.validUntil).toMatchObject({ format: "date-time" });
    expect(props.conversationId).toMatchObject({
      minLength: 1,
      maxLength: 200,
    });
  });

  test("every tool declares what it does to the memory graph", async () => {
    const { rpc } = await harness();
    const tools = (await rpc("tools/list")).result?.tools ?? [];
    const readOnly = tools
      .filter((tool) => tool.annotations?.readOnlyHint)
      .map((tool) => tool.name);
    expect(readOnly.sort()).toEqual([
      "dream_list",
      "get_memory",
      "lenses",
      "memory_history",
      "neighbors",
      "profile",
      "recall",
      "shared_list",
      "shared_read",
      "shared_search",
      "shared_workspaces",
      "snapshot_list",
    ]);
    const destructive = tools
      .filter((tool) => tool.annotations?.destructiveHint)
      .map((tool) => tool.name);
    expect(destructive).toEqual(["forget"]);
    expect(tools).toHaveLength(18);
  });

  test("input over the limits is refused before anything is charged or written", async () => {
    const h = await harness();
    const long = "x".repeat(4_001);
    expect((await h.call("recall", { query: long })).isError).toBe(true);
    const prompt = await h.rpc("prompts/get", {
      name: "context",
      arguments: { query: long },
    });
    expect(prompt.error).toBeDefined();
    expect(await h.recalls()).toBe(0);
    const tagged = { content: "c", tags: ["t".repeat(81)] };
    expect((await h.call("remember", tagged)).isError).toBe(true);
    expect(await h.graph.listMemories()).toEqual([]);
  });

  test("unexpected failures are logged, not shown", async () => {
    const h = await harness();
    const secret = "D1_ERROR: select secret_col";
    vi.spyOn(h.graph, "getProfile").mockRejectedValue(new Error(secret));
    vi.spyOn(h.graph, "listMemories").mockRejectedValue(new Error(secret));
    vi.spyOn(h.graph, "forgetMemory").mockRejectedValue(new Error(secret));
    const shown = JSON.stringify([
      await h.call("profile"),
      await h.call("forget", { id: "mem_1" }),
      await h.call("recall", { query: "Kestrel" }),
      await h.rpc("resources/read", { uri: "openmemory://recent" }),
      await h.rpc("prompts/get", { name: "context", arguments: {} }),
    ]);
    expect(shown).not.toContain("secret_col");
    expect(shown.match(/could not complete this request/g)).toHaveLength(5);
    expect(errorSpy.mock.calls.flat().join(" ")).toContain("secret_col");
  });

  test("a batch over the cap is refused before any call runs", async () => {
    const h = await harness();
    const forget = vi.spyOn(h.graph, "forgetMemory");
    const batch = (size: number) =>
      Array.from({ length: size }, (_, id) => ({
        jsonrpc: "2.0",
        id,
        method: "tools/call",
        params: { name: "forget", arguments: { id: "mem_missing" } },
      }));
    const refused = await h.post(batch(21));
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ error: { code: -32600 } });
    expect(forget).not.toHaveBeenCalled();
    expect((await h.post(batch(20))).status).toBe(200);
    expect(forget).toHaveBeenCalledTimes(20);
  });

  test("reinforce, forget, and dream validate blank ids and missing runId", async () => {
    const h = await harness();
    expect((await h.call("forget", { id: "   " })).isError).toBe(true);
    expect(
      (await h.call("reinforce", { id: "   ", helpful: true })).isError,
    ).toBe(true);

    const missing = await h.call("reinforce", {
      id: "mem_missing",
      helpful: true,
    });
    expect(missing.isError).toBe(true);
    expect(missing.text).toContain("Memory not found.");

    const applyNoRun = await h.call("dream", { action: "apply" });
    expect(applyNoRun.isError).toBe(true);
    expect(applyNoRun.text).toContain(
      "runId is required to apply a run.",
    );

    const revertNoRun = await h.call("dream", { action: "revert" });
    expect(revertNoRun.isError).toBe(true);
    expect(revertNoRun.text).toContain(
      "runId is required to revert a run.",
    );
  });

  test("get_memory, memory_history, link_memories, neighbors, lenses, and resources work end-to-end", async () => {
    const h = await harness();
    await h.graph.saveLens("work", {
      name: "Work",
      includeTags: ["work"],
      excludeTags: [],
      types: [],
    });

    const first = await h.call("remember", {
      content: "Kestrel API runs on Cloudflare Workers.",
      tags: ["work"],
      type: "fact",
      validFrom: "2026-01-01T00:00:00Z",
    });
    const second = await h.call("remember", {
      content: "Kestrel API deploys with Wrangler.",
      tags: ["work"],
      type: "procedure",
    });
    const firstId = /mem_[\w-]+/.exec(first.text)?.[0];
    const secondId = /mem_[\w-]+/.exec(second.text)?.[0];
    if (!firstId || !secondId) {
      throw new Error("Expected memory ids from remember");
    }

    const detail = await h.call("get_memory", { id: firstId });
    expect(detail.isError).toBeFalsy();
    expect(JSON.parse(detail.text)).toMatchObject({
      id: firstId,
      content: "Kestrel API runs on Cloudflare Workers.",
      tags: expect.arrayContaining(["work"]),
    });

    const linked = await h.call("link_memories", {
      sourceId: firstId,
      targetId: secondId,
      relationship: "depends_on",
      weight: 0.9,
      validFrom: "2026-01-01T00:00:00Z",
      validUntil: "2099-01-01T00:00:00Z",
    });
    expect(linked.isError).toBeFalsy();
    expect(linked.text).toContain(
      `Linked ${firstId} --[depends_on w=0.90]--> ${secondId}`,
    );

    const selfLoop = await h.call("link_memories", {
      sourceId: firstId,
      targetId: firstId,
      relationship: "relates_to",
    });
    expect(selfLoop.isError).toBe(true);

    const filteredNeighbors = await h.call("neighbors", {
      id: firstId,
      relationship: "depends_on",
    });
    expect(filteredNeighbors.isError).toBeFalsy();
    const neighborPayload = JSON.parse(filteredNeighbors.text) as {
      id: string;
      items: Array<{ targetId: string; relationship: string }>;
    };
    expect(neighborPayload.id).toBe(firstId);
    expect(neighborPayload.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          targetId: secondId,
          relationship: "depends_on",
        }),
      ]),
    );

    const history = await h.call("memory_history", { id: firstId, limit: 10 });
    expect(history.isError).toBeFalsy();
    expect(JSON.parse(history.text)).toMatchObject({
      current: { id: firstId },
    });

    const lensesRes = await h.call("lenses", {});
    expect(lensesRes.isError).toBeFalsy();
    expect(JSON.parse(lensesRes.text)).toMatchObject({
      lenses: [expect.objectContaining({ id: "work", name: "Work" })],
    });

    // recall with includeProfile: false omits Profile section while forwarding full tuning.
    const recalled = await h.call("recall", {
      query: "Kestrel API Wrangler",
      includeProfile: false,
      hopDepth: 3,
      decayModel: "act_r",
      decayHalfLifeDays: 60,
      semanticWeight: 0.5,
      keywordWeight: 0.4,
      graphWeight: 0.3,
      explain: true,
    });
    expect(recalled.isError).toBeFalsy();
    expect(recalled.text).not.toContain("Profile\n");
    expect(recalled.text).toContain(firstId);

    // profile supports asOf historical timestamp reconstruction.
    const historicalProfile = await h.call("profile", {
      asOf: "2020-01-01T00:00:00Z",
    });
    expect(historicalProfile.isError).toBeFalsy();

    // openmemory://lenses and openmemory://stats resources return structured JSON.
    const lensesResource = (await h.rpc("resources/read", {
      uri: "openmemory://lenses",
    })) as { result?: { contents?: Array<{ text: string }> } };
    expect(
      JSON.parse(lensesResource.result?.contents?.[0]?.text ?? "{}"),
    ).toMatchObject({
      lenses: [expect.objectContaining({ id: "work" })],
    });

    const statsResource = (await h.rpc("resources/read", {
      uri: "openmemory://stats",
    })) as { result?: { contents?: Array<{ text: string }> } };
    expect(
      JSON.parse(statsResource.result?.contents?.[0]?.text ?? "{}"),
    ).toMatchObject({
      activeMemories: 2,
    });

    // Forgotten memory is hidden from get_memory, memory_history, and neighbors.
    await h.call("forget", { id: firstId });
    expect((await h.call("get_memory", { id: firstId })).isError).toBe(true);
    expect((await h.call("memory_history", { id: firstId })).isError).toBe(
      true,
    );
    expect((await h.call("neighbors", { id: firstId })).isError).toBe(true);
  });
});
