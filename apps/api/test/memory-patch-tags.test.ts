import { describe, expect, test, vi } from "vitest";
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
  WorkflowEntrypoint: class MockWorkflowEntrypoint {
    protected ctx: unknown;
    protected env: unknown;
    constructor(ctx: unknown, env: unknown) {
      this.ctx = ctx;
      this.env = env;
    }
  },
  env: {},
}));

// The MCP transport pulls in workerd-only modules; these tests only exercise
// the REST routes through the worker fetch entrypoint.
vi.mock("agents/mcp", () => ({
  createMcpHandler: () => async () => new Response("unused"),
}));

const { MemoryGraph } = await import("../src/memory-graph");

// Dynamic paths keep Worker-only globals out of the Node test TypeScript project.
const workerModulePath = "../src/" + "index";
const { default: worker } = (await import(workerModulePath)) as {
  default: {
    fetch: (request: Request, env: Env, context: unknown) => Promise<Response>;
  };
};

type JsonRecord = Record<string, unknown>;

async function createHarness() {
  const local = await createLocalMemoryGraph(MemoryGraph);
  const env = {
    EMBEDDING_MODEL: "@cf/test/embedding",
    OPENMEMORY_RATE_LIMIT_ENABLED: "false",
    MEMORY_GRAPHS: {
      idFromName: (name: string) => name,
      get: (name: string) => {
        if (name !== "tenant-a") {
          throw new Error(`unexpected graph lookup: ${name}`);
        }
        return local.graph;
      },
    },
  } as unknown as Env;
  const ctx = {
    waitUntil() {},
    passThroughOnException() {},
  };

  const send = async (
    method: string,
    path: string,
    body?: JsonRecord,
  ): Promise<Response> => {
    const request = new Request(`http://localhost${path}`, {
      method,
      headers: {
        "x-openmemory-user-id": "tenant-a",
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return worker.fetch(request, env, ctx);
  };

  return { send, local };
}

function tagsFrom(body: JsonRecord): string[] {
  expect(Array.isArray(body.tags)).toBe(true);
  return body.tags as string[];
}

function expectUniqueTags(tags: string[]) {
  expect(new Set(tags).size).toBe(tags.length);
}

describe("PATCH /v1/memories/:id tag handling", () => {
  test("omitting tags preserves existing tags and merges auto-extracted tags without duplicates", async () => {
    const { send } = await createHarness();

    const created = await send("POST", "/v1/memories", {
      content: "Original neutral note.",
      tags: ["existing-tag", "cloudflare"],
    });
    expect(created.status).toBe(201);
    const memory = (await created.json()) as JsonRecord;
    expect(typeof memory.id).toBe("string");

    const patched = await send("PATCH", `/v1/memories/${memory.id}`, {
      content: "Updated Cloudflare graph memory #fresh-tag.",
    });
    expect(patched.status).toBe(200);
    const patchedBody = (await patched.json()) as JsonRecord;
    expect(typeof patchedBody.id).toBe("string");
    const patchedTags = tagsFrom(patchedBody);

    // Existing tags survive and auto-extracted content tags are added.
    const expectedTags = [
      "existing-tag",
      "cloudflare",
      "graph",
      "memory",
      "fresh-tag",
    ];
    expect(patchedTags).toEqual(expect.arrayContaining(expectedTags));
    // The tag that was both pre-existing and auto-extracted appears once.
    expectUniqueTags(patchedTags);
    expect(patchedTags.filter((tag) => tag === "cloudflare")).toHaveLength(1);

    const fetched = await send("GET", `/v1/memories/${patchedBody.id}`);
    expect(fetched.status).toBe(200);
    const fetchedBody = (await fetched.json()) as JsonRecord;
    const fetchedTags = tagsFrom(fetchedBody);

    expect(fetchedBody.content).toBe(
      "Updated Cloudflare graph memory #fresh-tag.",
    );
    expect(fetchedTags).toEqual(expect.arrayContaining(expectedTags));
    expectUniqueTags(fetchedTags);
    expect(fetchedTags.filter((tag) => tag === "cloudflare")).toHaveLength(1);
  });

  test("explicitly supplying tags replaces the existing tags", async () => {
    const { send } = await createHarness();

    const created = await send("POST", "/v1/memories", {
      content: "Original neutral note.",
      tags: ["existing-tag"],
    });
    expect(created.status).toBe(201);
    const memory = (await created.json()) as JsonRecord;

    const patched = await send("PATCH", `/v1/memories/${memory.id}`, {
      content: "Replacement neutral note.",
      tags: ["replacement-tag"],
    });
    expect(patched.status).toBe(200);
    const patchedBody = (await patched.json()) as JsonRecord;
    expect(typeof patchedBody.id).toBe("string");
    expect(tagsFrom(patchedBody)).toEqual(["replacement-tag"]);

    const fetched = await send("GET", `/v1/memories/${patchedBody.id}`);
    expect(fetched.status).toBe(200);
    const fetchedBody = (await fetched.json()) as JsonRecord;
    expect(tagsFrom(fetchedBody)).toEqual(["replacement-tag"]);
  });

  test("explicitly supplying an empty tags array still clears existing tags", async () => {
    const { send } = await createHarness();

    const created = await send("POST", "/v1/memories", {
      content: "Original neutral note.",
      tags: ["existing-tag"],
    });
    expect(created.status).toBe(201);
    const memory = (await created.json()) as JsonRecord;

    const patched = await send("PATCH", `/v1/memories/${memory.id}`, {
      content: "Cleared neutral note.",
      tags: [],
    });
    expect(patched.status).toBe(200);
    const patchedBody = (await patched.json()) as JsonRecord;
    expect(typeof patchedBody.id).toBe("string");
    expect(tagsFrom(patchedBody)).toEqual([]);

    const fetched = await send("GET", `/v1/memories/${patchedBody.id}`);
    expect(fetched.status).toBe(200);
    const fetchedBody = (await fetched.json()) as JsonRecord;
    expect(tagsFrom(fetchedBody)).toEqual([]);
  });
});
