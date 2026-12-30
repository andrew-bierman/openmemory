import type { ExecutionContext } from "@cloudflare/workers-types";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { describe, expect, test, vi } from "vitest";
import type { Env } from "../src/env";
import { getRequiredMcpScopesForPayload } from "../src/mcp-scopes";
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

async function callMcp(
  graph: InstanceType<typeof MemoryGraph>,
  name: string,
  args: Record<string, unknown>,
  query = "",
) {
  const env = {
    MEMORY_GRAPHS: { idFromName: (id: string) => id, get: () => graph },
  } as unknown as Env;
  const response = await createOpenMemoryMcpHandler()(
    new Request(`http://localhost:8787/mcp${query}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "x-openmemory-user-id": "user-perf",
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
  return (await response.json()) as {
    result?: { content?: Array<{ text: string }>; isError?: boolean };
  };
}

describe("MCP request & lens hot-path optimizations", () => {
  test("pinned lenses tool reuses validated pinned lens record without duplicate getLens RPC", async () => {
    const { graph } = await createLocalMemoryGraph(MemoryGraph);
    await graph.saveLens("work", {
      name: "Work",
      includeTags: ["work"],
    });
    const getLensSpy = vi.spyOn(graph, "getLens");

    const res = await callMcp(graph, "lenses", {}, "?lens=work");
    expect(res.result?.isError).not.toBe(true);
    const payload = JSON.parse(res.result?.content?.[0]?.text ?? "{}");
    expect(payload.lenses).toHaveLength(1);
    expect(payload.lenses[0]?.id).toBe("work");
    expect(getLensSpy).toHaveBeenCalledTimes(1);
  });

  test("neighbors deduplicates pinned-lens neighbor checks and hides out-of-lens endpoints", async () => {
    const { graph } = await createLocalMemoryGraph(MemoryGraph);
    await graph.saveLens("work", {
      name: "Work",
      includeTags: ["work"],
    });
    const anchor = await graph.createMemory({
      content: "Anchor work memory",
      tags: ["work"],
    });
    const inside = await graph.createMemory({
      content: "Visible work neighbor",
      tags: ["work"],
    });
    const outside = await graph.createMemory({
      content: "Private secret neighbor",
      tags: ["personal"],
    });
    await graph.addEdge({
      sourceId: anchor.id,
      targetId: inside.id,
      relationship: "supports",
      weight: 0.9,
    });
    await graph.addEdge({
      sourceId: anchor.id,
      targetId: inside.id,
      relationship: "depends_on",
      weight: 0.8,
    });
    await graph.addEdge({
      sourceId: anchor.id,
      targetId: outside.id,
      relationship: "relates_to",
      weight: 0.7,
    });

    const inLensSpy = vi.spyOn(graph, "isMemoryInLens");
    const res = await callMcp(
      graph,
      "neighbors",
      { id: anchor.id },
      "?lens=work",
    );
    expect(res.result?.isError).not.toBe(true);
    const payload = JSON.parse(res.result?.content?.[0]?.text ?? "{}");
    expect(payload.items).toHaveLength(2);
    expect(
      payload.items.every(
        (edge: { targetId: string }) => edge.targetId === inside.id,
      ),
    ).toBe(true);
    // Checked anchor once, inside once (deduped across 2 edges), outside once = 3 total.
    expect(inLensSpy).toHaveBeenCalledTimes(3);
  });

  test("getRequiredMcpScopesForPayload handles single and batched payloads without wrappers", () => {
    expect([
      ...getRequiredMcpScopesForPayload({
        jsonrpc: "2.0",
        method: "tools/call",
        params: { name: "remember" },
      }),
    ]).toEqual(["memory:read", "memory:write"]);
    expect([
      ...getRequiredMcpScopesForPayload([
        { method: "tools/call", params: { name: "shared_list" } },
        { method: "tools/call", params: { name: "forget" } },
      ]),
    ]).toEqual(["memory:read", "memory:shared:read", "memory:write"]);
  });
});
