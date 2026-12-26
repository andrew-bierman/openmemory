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

  test("every tool declares what it does to the memory graph", async () => {
    const { rpc } = await harness();
    const tools = (await rpc("tools/list")).result?.tools ?? [];
    const readOnly = tools
      .filter((tool) => tool.annotations?.readOnlyHint)
      .map((tool) => tool.name);
    expect(readOnly.sort()).toEqual([
      "dream_list",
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
    expect(tools).toHaveLength(12);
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
});
