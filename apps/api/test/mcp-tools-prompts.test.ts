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

// The real SDK server and transport, so prompt schemas and errors are real too.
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
    prompts?: Array<{ name: string; description?: string }>;
    tools?: Array<{
      name: string;
      annotations?: Record<string, boolean>;
    }>;
    messages?: Array<{
      content?: { type: string; text?: string };
    }>;
  };
  error?: { code: number; message: string };
};

async function harness() {
  const { graph } = await createLocalMemoryGraph(MemoryGraph);
  const env = {
    MEMORY_GRAPHS: { idFromName: (name: string) => name, get: () => graph },
  } as unknown as Env;
  const post = (body: unknown, extra: Record<string, string> = {}) =>
    createOpenMemoryMcpHandler()(
      new Request("http://localhost:8787/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "x-openmemory-user-id": "user-a",
          ...extra,
        },
        body: JSON.stringify(body),
      }),
      env,
      {} as ExecutionContext,
    );
  const rpc = async (
    method: string,
    params: unknown = {},
    extra: Record<string, string> = {},
  ) =>
    (await (
      await post({ jsonrpc: "2.0", id: 1, method, params }, extra)
    ).json()) as RpcResponse | undefined;
  const prompt = async (
    name: string,
    args: unknown = {},
    extra: Record<string, string> = {},
  ) => {
    const response = await rpc("prompts/get", { name, arguments: args }, extra);
    return {
      error: response?.error,
      text: response?.result?.messages?.[0]?.content?.text ?? "",
    };
  };
  return { graph, rpc, prompt };
}

let errorSpy: { mockRestore(): void; mock: { calls: unknown[][] } };
beforeEach(() => {
  errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => errorSpy.mockRestore());

describe("MCP prompts over the real transport", () => {
  test("lists the context, lens-review and decision-summary prompts", async () => {
    const { rpc } = await harness();
    const prompts = (await rpc("prompts/list"))?.result?.prompts ?? [];
    expect(prompts.map((prompt) => prompt.name).sort()).toEqual([
      "context",
      "review_lens_memories",
      "summarize_recent_decisions",
    ]);
    for (const prompt of prompts) {
      expect(prompt.description, prompt.name).toBeTruthy();
    }
  });

  test("every tool declares all four annotation hints", async () => {
    const { rpc } = await harness();
    const tools = (await rpc("tools/list"))?.result?.tools ?? [];
    expect(tools.length).toBeGreaterThan(0);
    for (const tool of tools) {
      expect(tool.annotations, tool.name).toBeDefined();
      for (const hint of [
        "readOnlyHint",
        "destructiveHint",
        "idempotentHint",
        "openWorldHint",
      ]) {
        expect(typeof tool.annotations?.[hint], `${tool.name}.${hint}`).toBe(
          "boolean",
        );
      }
      expect(tool.annotations?.openWorldHint, tool.name).toBe(false);
    }
    const readOnly = tools
      .filter((tool) => tool.annotations?.readOnlyHint)
      .map((tool) => tool.name);
    expect(readOnly).toContain("recall");
    expect(readOnly).not.toContain("remember");
    expect(readOnly).not.toContain("forget");
  });

  test("review_lens_memories asks for a lens when none is configured", async () => {
    const { prompt } = await harness();
    const result = await prompt("review_lens_memories");
    expect(result.error).toBeUndefined();
    expect(result.text).toContain("No lenses are configured yet");
  });

  test("review_lens_memories lists configured lenses when no lens is given", async () => {
    const { graph, prompt } = await harness();
    await graph.saveLens("alpha", { includeTags: ["red"] });
    const result = await prompt("review_lens_memories");
    expect(result.error).toBeUndefined();
    expect(result.text).toContain("alpha");
    expect(result.text).toContain("Call this prompt again");
  });

  test("review_lens_memories returns only memories visible through the lens", async () => {
    const { graph, prompt } = await harness();
    await graph.saveLens("alpha", { includeTags: ["red"] });
    await graph.createMemory({
      content: "Kestrel plan in red",
      tags: ["red"],
    });
    await graph.createMemory({
      content: "Kestrel plan in blue",
      tags: ["blue"],
    });
    const result = await prompt("review_lens_memories", { lens: "alpha" });
    expect(result.error).toBeUndefined();
    expect(result.text).toContain("Review the memories");
    expect(result.text).toContain("Kestrel plan in red");
    expect(result.text).not.toContain("Kestrel plan in blue");
  });

  test("review_lens_memories rejects an unknown lens", async () => {
    const { prompt } = await harness();
    const result = await prompt("review_lens_memories", { lens: "nope" });
    expect(result.error).toBeDefined();
  });

  test("summarize_recent_decisions lists only decision memories", async () => {
    const { graph, prompt } = await harness();
    await graph.createMemory({
      content: "Use Durable Objects for session tokens",
      type: "decision",
    });
    await graph.createMemory({
      content: "Kestrel owns billing",
      type: "fact",
    });
    const result = await prompt("summarize_recent_decisions");
    expect(result.error).toBeUndefined();
    expect(result.text).toContain("Summarize");
    expect(result.text).toContain("Use Durable Objects for session tokens");
    expect(result.text).not.toContain("Kestrel owns billing");
  });

  test("review_lens_memories rejects a lens other than the pinned one", async () => {
    const { graph, prompt } = await harness();
    await graph.saveLens("alpha", { includeTags: ["red"] });
    await graph.saveLens("beta", { includeTags: ["blue"] });
    const result = await prompt(
      "review_lens_memories",
      { lens: "beta" },
      { "x-openmemory-lens": "alpha" },
    );
    expect(result.error).toBeDefined();
    expect(result.text).not.toContain("beta");
  });

  test("review_lens_memories uses the pinned lens when none is given", async () => {
    const { graph, prompt } = await harness();
    await graph.saveLens("alpha", { includeTags: ["red"] });
    await graph.createMemory({
      content: "Pinned red memory",
      tags: ["red"],
    });
    const result = await prompt(
      "review_lens_memories",
      {},
      {
        "x-openmemory-lens": "alpha",
      },
    );
    expect(result.error).toBeUndefined();
    expect(result.text).toContain("Pinned red memory");
  });

  test("summarize_recent_decisions finds decisions behind newer facts", async () => {
    const { graph, prompt } = await harness();
    await graph.createMemory({
      content: "Older decision behind facts",
      type: "decision",
    });
    for (let i = 0; i < 10; i++) {
      await graph.createMemory({ content: `Newer fact ${i}`, type: "fact" });
    }
    const result = await prompt("summarize_recent_decisions");
    expect(result.error).toBeUndefined();
    expect(result.text).toContain("Older decision behind facts");
    expect(result.text).not.toContain("Newer fact");
  });

  test("summarize_recent_decisions honours limit across pages", async () => {
    const { graph, prompt } = await harness();
    await graph.createMemory({ content: "Decision one", type: "decision" });
    await graph.createMemory({ content: "Decision two", type: "decision" });
    await graph.createMemory({ content: "Decision three", type: "decision" });
    for (let i = 0; i < 10; i++) {
      await graph.createMemory({ content: `Fact ${i}`, type: "fact" });
    }
    const result = await prompt("summarize_recent_decisions", { limit: "2" });
    expect(result.error).toBeUndefined();
    const decisions = ["Decision one", "Decision two", "Decision three"].filter(
      (content) => result.text.includes(content),
    );
    expect(decisions).toHaveLength(2);
  });

  test("summarize_recent_decisions reports when no decisions exist", async () => {
    const { prompt } = await harness();
    const result = await prompt("summarize_recent_decisions");
    expect(result.error).toBeUndefined();
    expect(result.text).toContain("No decision memories");
  });
});
