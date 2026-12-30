import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { ExecutionContext } from "@cloudflare/workers-types";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { beforeAll, describe, expect, test, vi } from "vitest";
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

type Tool = {
  name: string;
  description?: string;
  inputSchema: {
    properties?: Record<string, { description?: string; enum?: string[] }>;
  };
};

const SKILL_NAME = "openmemory";
const skill = readFileSync(
  resolve(import.meta.dirname, `../../../skills/${SKILL_NAME}/SKILL.md`),
  "utf8",
);

async function rpc(
  method: string,
  params: unknown,
  sharedGraph?: InstanceType<typeof MemoryGraph>,
) {
  const graph =
    sharedGraph ?? (await createLocalMemoryGraph(MemoryGraph)).graph;
  const env = {
    MEMORY_GRAPHS: { idFromName: (name: string) => name, get: () => graph },
  } as unknown as Env;
  const response = await createOpenMemoryMcpHandler()(
    new Request("http://localhost:8787/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "x-openmemory-user-id": "user-a",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }),
    env,
    {} as ExecutionContext,
  );
  const body = (await response.json()) as {
    result: { instructions?: string; tools?: Tool[] };
  };
  return body.result;
}

let instructions = "";
let tools: Tool[] = [];
beforeAll(async () => {
  const initialized = await rpc("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "test", version: "0.0.0" },
  });
  instructions = initialized.instructions ?? "";
  tools = (await rpc("tools/list", {})).tools ?? [];
});

const paramsOf = (tool: Tool) => Object.keys(tool.inputSchema.properties ?? {});

describe("guidance sent to MCP clients", () => {
  test("initialize returns short instructions covering the core tools only", () => {
    const named = tools
      .map((tool) => tool.name)
      .filter((name) => new RegExp(`\\b${name}\\b`).test(instructions));
    expect(named.sort()).toEqual(["forget", "recall", "remember"]);
    // Every session pays for this text.
    expect(instructions.length).toBeLessThan(1_500);
  });

  test("recall and remember say when to call them", () => {
    for (const name of ["recall", "remember"]) {
      const tool = tools.find((candidate) => candidate.name === name);
      expect(tool?.description, name).toMatch(/\bUse (when|at|before)\b/);
    }
  });

  test("every parameter is described, and every memory type is explained", () => {
    const undescribed = tools.flatMap((tool) =>
      Object.entries(tool.inputSchema.properties ?? {})
        .filter(([, schema]) => !schema.description)
        .map(([param]) => `${tool.name}.${param}`),
    );
    expect(undescribed).toEqual([]);

    const type = tools.find((tool) => tool.name === "remember")?.inputSchema
      .properties?.type;
    expect(type?.enum?.length).toBeGreaterThan(0);
    for (const value of type?.enum ?? []) {
      expect(type?.description).toMatch(new RegExp(`\\b${value}\\b[^.]*:`));
    }
  });
});

describe("skills/openmemory", () => {
  test("frontmatter is valid", () => {
    const block = /^---\n([\s\S]+?)\n---\n/.exec(skill)?.[1] ?? "";
    const fields = Object.fromEntries(
      block.split("\n").map((line) => {
        const [, key, value] = /^([a-z-]+): (\S.*)$/.exec(line) ?? [];
        // An unquoted YAML value may not contain ": " or " #".
        expect(value, line).not.toMatch(/: | #|^["'[{>|*&!%@`]/);
        return [key, value];
      }),
    );
    expect(Object.keys(fields)).toEqual(["name", "description"]);
    expect(fields.name).toBe(SKILL_NAME);
    expect(fields.description.length).toBeLessThanOrEqual(1_024);
  });

  test("names only tools, parameters and types the server has", () => {
    const byName = new Map(tools.map((tool) => [tool.name, tool]));
    const known = new Set(
      tools.flatMap((tool) => [
        tool.name,
        ...paramsOf(tool),
        ...Object.values(tool.inputSchema.properties ?? {}).flatMap(
          (schema) => schema.enum ?? [],
        ),
      ]),
    );
    known.add("invalid_scope"); // the 403 error code, not a tool

    const prose = skill.replace(/^```[\s\S]*?^```/gm, "");
    const spans = [...prose.matchAll(/`([^`\n]+)`/g)].map(([, span]) => span);
    const called = new Set<string>();
    const unknown: string[] = [];
    for (const span of spans) {
      const call = /^(\w+)\(([^)]*)\)$/.exec(span);
      if (call) {
        const tool = byName.get(call[1]);
        const params = call[2].split(",").map((param) => param.trim());
        const valid = tool ? paramsOf(tool) : [];
        if (!tool || params.some((param) => param && !valid.includes(param))) {
          unknown.push(span);
        }
        called.add(call[1]);
        continue;
      }
      // `name` or `name: value`
      const identifier = /^(\w+)(: .*)?$/.exec(span)?.[1];
      if (identifier && !known.has(identifier)) unknown.push(span);
    }
    expect(unknown).toEqual([]);
    // Each tool is shown with its parameters, so a new tool needs a mention.
    expect([...called].sort()).toEqual([...byName.keys()].sort());

    const types = byName.get("remember")?.inputSchema.properties?.type.enum;
    const table = [...skill.matchAll(/^\| `(\w+)` \|/gm)].map(([, t]) => t);
    expect(table).toEqual(types);
  });
});

describe("MCP reinforce and recall tuning", () => {
  test("remember, recall with explain/tuning, and reinforce work end-to-end", async () => {
    const { graph } = await createLocalMemoryGraph(MemoryGraph);
    const remembered = (await rpc(
      "tools/call",
      {
        name: "remember",
        arguments: {
          content: "MCP reinforce integration test memory about bun test",
          type: "fact",
        },
      },
      graph,
    )) as { content: Array<{ text: string }>; isError?: boolean };
    expect(remembered.isError).toBeUndefined();
    const idMatch = /^Stored ([^:]+):/.exec(remembered.content[0]?.text ?? "");
    const memoryId = idMatch?.[1];
    expect(memoryId).toBeTruthy();

    const recalled = (await rpc(
      "tools/call",
      {
        name: "recall",
        arguments: {
          query: "bun test",
          hopDepth: 1,
          decayModel: "act_r",
          explain: true,
        },
      },
      graph,
    )) as { content: Array<{ text: string }>; isError?: boolean };
    expect(recalled.isError).toBeUndefined();
    expect(recalled.content[0]?.text).toContain("[vec=");
    expect(recalled.content[0]?.text).toContain("bm25=");

    const reinforced = (await rpc(
      "tools/call",
      {
        name: "reinforce",
        arguments: {
          id: memoryId,
          helpful: true,
          weight: 0.4,
        },
      },
      graph,
    )) as { content: Array<{ text: string }>; isError?: boolean };
    expect(reinforced.isError).toBeUndefined();
    expect(reinforced.content[0]?.text).toContain(`Reinforced ${memoryId}`);
    expect(reinforced.content[0]?.text).toContain("helpful=true");

    const missing = (await rpc(
      "tools/call",
      {
        name: "reinforce",
        arguments: {
          id: "mem_nonexistent_id",
          helpful: false,
        },
      },
      graph,
    )) as { content: Array<{ text: string }>; isError?: boolean };
    expect(missing.isError).toBe(true);
    expect(missing.content[0]?.text).toBe("Memory not found.");
  });
});

describe("MCP remember", () => {
  test("a repeated statement reports the stored memory and adds nothing", async () => {
    const { graph } = await createLocalMemoryGraph(MemoryGraph);
    const remember = async (content: string) => {
      const result = (await rpc(
        "tools/call",
        { name: "remember", arguments: { content } },
        graph,
      )) as { content: Array<{ text: string }>; isError?: boolean };
      expect(result.isError).toBeUndefined();
      return result.content[0]?.text ?? "";
    };
    const first = await remember("Kestrel owns billing");
    const id = /^Stored (mem_[\w-]+):/.exec(first)?.[1];
    expect(id).toBeDefined();
    expect(await remember("Kestrel owns billing.")).toContain(
      `Already stored as ${id}: Kestrel owns billing`,
    );
    expect(await graph.countMemories(false)).toBe(1);
  });
});
