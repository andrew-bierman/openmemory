import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Script } from "node:vm";
import { describe, expect, test, vi } from "vitest";
import type { Env } from "../src/env";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class MockDurableObject {},
  WorkflowEntrypoint: class MockWorkflowEntrypoint {},
  env: {},
}));
vi.mock("agents/mcp", () => ({
  createMcpHandler: () => async () => new Response("unused"),
}));

type Worker = {
  fetch: (request: Request, env: Env, context: unknown) => Promise<Response>;
};
// Dynamic paths keep Worker-only globals out of the Node test TypeScript project.
const { default: worker } = (await import("../src/" + "index")) as {
  default: Worker;
};
const { default: maintenance } = (await import("../src/" + "maintenance")) as {
  default: Worker;
};
const { isWebPageRequest } = (await import("../src/" + "web-ssr")) as {
  isWebPageRequest: (request: Request, pathname: string) => boolean;
};

const context = { waitUntil() {}, passThroughOnException() {} };
const pageTitle = "<title>OpenMemory Device Sign-in</title>";

function testEnv(mode?: string) {
  return {
    ASSETS: { fetch: async () => new Response("asset") },
    MEMORY_GRAPHS: {
      idFromName: (name: string) => name,
      get: () => {
        throw new Error("no Durable Object in this test");
      },
    },
    OPENMEMORY_TRAFFIC_MODE: mode,
  } as unknown as Env;
}

const request = (path: string, method = "GET") =>
  new Request(`https://openmemory.test${path}`, { method });

describe("device approval page", () => {
  test("is served with the HTML security headers", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "info").mockImplementation(() => {});
    const response = await worker.fetch(request("/device"), testEnv(), context);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe(
      "text/html; charset=utf-8",
    );
    expect(response.headers.get("content-security-policy")).toContain(
      "frame-ancestors 'none'",
    );
    expect(response.headers.get("x-frame-options")).toBe("DENY");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.text()).toContain(pageTitle);
  });

  test("never writes the query into the document or markup from script", async () => {
    const response = await worker.fetch(
      request("/device?user_code=%3Cb%20id%3Dinjected%3E"),
      testEnv(),
      context,
    );
    const html = await response.text();
    expect(html).toContain(pageTitle);
    expect(html).not.toContain("injected");
    expect(html).not.toMatch(
      /innerHTML|outerHTML|insertAdjacentHTML|document\.write/,
    );
    const script = html.match(/<script>([\s\S]*?)<\/script>/)?.[1] ?? "";
    expect(script).not.toBe("");
    // Compiles, so no escape was lost in the surrounding template literal.
    expect(() => new Script(script)).not.toThrow();
  });

  test("claims /device without capturing /devices", async () => {
    for (const path of ["/device", "/device/", "/device/nested"])
      expect(isWebPageRequest(request(path), path), path).toBe(false);
    for (const path of ["/devices", "/device-list", "/settings/device"])
      expect(isWebPageRequest(request(path), path), path).toBe(true);

    const response = await worker.fetch(
      request("/devices"),
      testEnv(),
      context,
    );
    expect(await response.text()).not.toContain(pageTitle);
  });

  test("is closed during maintenance and routed to the application when open", async () => {
    const closed = await maintenance.fetch(
      request("/device"),
      testEnv("closed"),
      context,
    );
    expect(closed.status).toBe(503);
    expect(await closed.json()).toEqual({ error: "maintenance" });

    const open = await maintenance.fetch(
      request("/device"),
      testEnv("open"),
      context,
    );
    expect(open.status).toBe(200);
    expect(await open.text()).toContain(pageTitle);

    // Non-page methods separate the two paths: only application paths leave
    // the assets binding.
    const text = async (path: string) =>
      (
        await maintenance.fetch(request(path, "POST"), testEnv("open"), context)
      ).text();
    expect(await text("/device")).not.toBe("asset");
    expect(await text("/devices")).toBe("asset");
  });

  test.each([
    "wrangler.jsonc",
    "wrangler.selfhost.jsonc",
    "apps/api/wrangler.jsonc",
  ])("%s runs the worker first for /device", (file) => {
    const source = readFileSync(
      resolve(import.meta.dirname, "../../..", file),
      "utf8",
    );
    const list = source.match(/"run_worker_first": \[([^\]]*)\]/)?.[1] ?? "";
    const patterns = [...list.matchAll(/"([^"]+)"/g)].map((match) => match[1]);
    expect(patterns).toContain("/device");
    expect(patterns).toContain("/device/*");
    expect(patterns).not.toContain("/device*");
  });
});
