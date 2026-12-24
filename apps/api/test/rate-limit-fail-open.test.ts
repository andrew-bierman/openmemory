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

// The MCP transport pulls in workerd-only modules; these tests only exercise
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

function brokenLimiterEnv() {
  const limiterCalls = vi.fn();
  const env = {
    EMBEDDING_MODEL: "@cf/test/embedding",
    OPENMEMORY_RATE_LIMIT_PER_MINUTE: "2",
    MEMORY_GRAPHS: {
      idFromName: (name: string) => name,
      get: (name: string) => {
        limiterCalls(name);
        throw new Error("Durable Object is overloaded");
      },
    },
  } as unknown as Env;
  return { env, limiterCalls };
}

function logged(spy: { mock: { calls: unknown[][] } }, event: string) {
  return spy.mock.calls
    .map(([line]) => {
      try {
        return JSON.parse(String(line)) as Record<string, unknown>;
      } catch {
        return {};
      }
    })
    .filter((entry) => entry.event === event);
}

test("liveness answers without touching the limiter Durable Object", async () => {
  const { env, limiterCalls } = brokenLimiterEnv();
  const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});

  try {
    const response = await worker.fetch(
      new Request("https://openmemory.test/health", {
        headers: { "cf-connecting-ip": "203.0.113.201" },
      }),
      env,
      context,
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true });
    expect(response.headers.get("x-openmemory-request-id")).toMatch(
      /^[\da-f-]{36}$/,
    );
    expect(response.headers.get("x-ratelimit-scope")).toBe("isolate");
    expect(limiterCalls).not.toHaveBeenCalled();
    expect(errorSpy).not.toHaveBeenCalled();
  } finally {
    errorSpy.mockRestore();
    infoSpy.mockRestore();
  }
});

test("a throwing limiter degrades other routes instead of failing them", async () => {
  const { env, limiterCalls } = brokenLimiterEnv();
  const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});
  const ready = () =>
    worker.fetch(
      new Request("https://openmemory.test/login", {
        headers: { "cf-connecting-ip": "203.0.113.202" },
      }),
      env,
      context,
    );

  try {
    const response = await ready();
    expect(response.status).toBe(200);
    const requestId = response.headers.get("x-openmemory-request-id");
    expect(requestId).toMatch(/^[\da-f-]{36}$/);
    expect(response.headers.get("x-ratelimit-scope")).toBe("isolate");
    expect(limiterCalls).toHaveBeenCalledTimes(1);
    expect(logged(errorSpy, "openmemory.rate_limit_failed_open")).toEqual([
      {
        event: "openmemory.rate_limit_failed_open",
        limiter: "global",
        requestId,
        message: "Durable Object is overloaded",
      },
    ]);
    // The paging event stays quiet.
    expect(logged(errorSpy, "openmemory.request_error")).toEqual([]);

    expect((await ready()).status).toBe(200);
    const limited = await ready();
    expect(limited.status).toBe(429);
    expect(limited.headers.get("x-openmemory-request-id")).toBeTruthy();
  } finally {
    errorSpy.mockRestore();
    infoSpy.mockRestore();
  }
});

test("a throwing limiter refuses client registration with a 429", async () => {
  const { env } = brokenLimiterEnv();
  const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});

  try {
    const response = await worker.fetch(
      new Request("https://openmemory.test/api/auth/oauth2/register", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "cf-connecting-ip": "203.0.113.203",
        },
        body: JSON.stringify({ client_name: "MCP client" }),
      }),
      env,
      context,
    );

    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("5");
    const requestId = response.headers.get("x-openmemory-request-id");
    expect(requestId).toMatch(/^[\da-f-]{36}$/);
    expect(await response.json()).toMatchObject({ error: "rate_limited" });
    expect(logged(errorSpy, "openmemory.rate_limit_failed_closed")).toEqual([
      {
        event: "openmemory.rate_limit_failed_closed",
        limiter: "oauth_registration",
        requestId,
        message: "Durable Object is overloaded",
      },
    ]);
    expect(logged(errorSpy, "openmemory.request_error")).toEqual([]);
  } finally {
    errorSpy.mockRestore();
    infoSpy.mockRestore();
  }
});
