import { expect, test, vi } from "vitest";
import type { Env } from "../src/env";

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

// The MCP transport pulls in workerd-only modules; this test only exercises
// the worker fetch entrypoint.
vi.mock("agents/mcp", () => ({
  createMcpHandler: () => async () => new Response("unused"),
}));

// Dynamic paths keep Worker-only globals out of the Node test TypeScript project.
const workerModulePath = "../src/" + "index";
const { default: worker } = (await import(workerModulePath)) as {
  default: {
    fetch: (request: Request, env: Env, context: unknown) => Promise<Response>;
  };
};

const context = { waitUntil() {}, passThroughOnException() {} };

test("a long request path still gets its response under Analytics Engine limits", async () => {
  const datapoints: unknown[] = [];
  const env = {
    EMBEDDING_MODEL: "@cf/test/embedding",
    OPENMEMORY_ANALYTICS: {
      writeDataPoint(event: { indexes: string[] }) {
        // workerd rejects a point whose index is over 96 bytes.
        const oversized = event.indexes.some(
          (index) => new TextEncoder().encode(index).length > 96,
        );
        if (oversized) {
          throw new TypeError("Size of indexes[0] exceeds 96 bytes).");
        }
        datapoints.push(event);
      },
    },
  } as unknown as Env;
  const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});
  const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

  try {
    const response = await worker.fetch(
      new Request(`https://openmemory.test/v1/memories/${"a".repeat(300)}`, {
        headers: { "cf-connecting-ip": "203.0.113.210" },
      }),
      env,
      context,
    );

    // Unauthenticated, so the route guard answers; what matters is that the
    // finished response reaches the caller instead of being replaced by a
    // thrown Analytics Engine error.
    expect(response.status).toBe(401);
    expect(response.headers.get("x-openmemory-request-id")).toMatch(
      /^[\da-f-]{36}$/,
    );
    expect(datapoints).toHaveLength(1);
    expect(warnSpy).not.toHaveBeenCalled();
  } finally {
    infoSpy.mockRestore();
    warnSpy.mockRestore();
  }
});
