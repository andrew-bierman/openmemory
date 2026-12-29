import { spawn } from "node:child_process";
import { once } from "node:events";
import { access, mkdtemp, rm } from "node:fs/promises";
import net from "node:net";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, test } from "vitest";

const root = resolve(import.meta.dirname, "../../..");

// Each HTML route must be server-rendered per request by the Worker (not a
// static SPA shell) with its route heading, and must never leak loopback URLs.
// Signed-out `/` renders the landing page; loopback dev hosts may render the
// local workspace instead, so either server-rendered page is accepted there.
const SSR_ROUTES: Array<{
  alternate?: RegExp;
  heading: string;
  path: string;
}> = [
  {
    path: "/",
    heading: "Memories",
    alternate: /data-testid="landing-page"/,
  },
  { path: "/brain", heading: "Brain" },
  { path: "/settings", heading: "Settings" },
  { path: "/connect", heading: "MCP Setup" },
  { path: "/connect/cursor", heading: "MCP Setup" },
  { path: "/lab/balanced", heading: "Memory Lab" },
  { path: "/operations", heading: "Operations" },
];

test("workerd server-renders web routes with security headers and no loopback leakage", async () => {
  await access(resolve(root, "apps/web/dist/server/server.js"));
  const worker = await start();
  try {
    for (const route of SSR_ROUTES) {
      const response = await worker.fetch(route.path, {
        headers: { accept: "text/html" },
      });
      expect(response.status, route.path).toBe(200);
      expect(response.headers.get("content-type"), route.path).toContain(
        "text/html",
      );
      const csp = response.headers.get("content-security-policy") ?? "";
      expect(csp, route.path).toContain("default-src 'self'");
      expect(csp, route.path).toContain("script-src 'self'");
      expect(csp, route.path).not.toMatch(/script-src[^;]*'unsafe-inline'/);
      expect(csp, route.path).not.toMatch(/script-src[^;]*'unsafe-eval'/);
      expect(csp, route.path).toContain("object-src 'none'");
      expect(csp, route.path).toContain("base-uri 'self'");
      expect(csp, route.path).toContain("form-action 'self'");
      expect(csp, route.path).toContain("frame-ancestors 'none'");
      expect(response.headers.get("x-frame-options")).toBe("DENY");
      const html = await response.text();
      const heading = new RegExp(
        `data-testid="active-view-title"[^>]*>${route.heading}<`,
      );
      const matched =
        heading.test(html) || (route.alternate?.test(html) ?? false);
      expect(matched, `${route.path}: ${html.slice(0, 400)}`).toBe(true);
      expect(html, route.path).toContain("/theme-init.js");
      expect(html, route.path).not.toContain("127.0.0.1");
      expect(html, route.path).not.toContain("localhost:");
    }

    const legacy = await worker.fetch("/?view=graph");
    expect([302, 307]).toContain(legacy.status);
    expect(legacy.headers.get("location")).toMatch(/\/brain$/);
    await legacy.arrayBuffer();

    const missing = await worker.fetch("/connect/not-a-client");
    expect(missing.status).toBe(404);
    expect(await missing.text()).toContain("Go to Memories");

    const asset = await worker.fetch("/theme-init.js");
    expect(asset.status).toBe(200);
    await asset.arrayBuffer();

    const health = await worker.fetch("/health");
    expect(health.status).toBe(200);
    expect(health.headers.get("content-type")).toContain("application/json");
    await health.arrayBuffer();
  } finally {
    await worker.stop();
  }
}, 90_000);

async function start() {
  const state = await mkdtemp(`${tmpdir()}/openmemory-web-ssr-`);
  const socket = net.createServer();
  socket.listen(0, "127.0.0.1");
  await once(socket, "listening");
  const port = (socket.address() as net.AddressInfo).port;
  await new Promise<void>((done) => socket.close(() => done()));
  const proc = spawn(
    resolve(root, "node_modules/.bin/wrangler"),
    [
      "dev",
      "--local",
      "--config",
      "wrangler.jsonc",
      "--ip",
      "127.0.0.1",
      "--port",
      String(port),
      "--inspector-port",
      "0",
      "--persist-to",
      state,
      "--show-interactive-dev-session=false",
    ],
    {
      cwd: root,
      env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let output = "";
  proc.stdout.on("data", (chunk) => {
    output += chunk;
  });
  proc.stderr.on("data", (chunk) => {
    output += chunk;
  });
  const exited = new Promise<void>((done) => proc.once("exit", () => done()));
  const stop = async () => {
    if (proc.exitCode === null && proc.signalCode === null) {
      proc.kill("SIGTERM");
      await Promise.race([exited, delay(3000)]);
      if (proc.exitCode === null && proc.signalCode === null)
        proc.kill("SIGKILL");
      await exited;
    }
    await rm(state, { recursive: true, force: true });
  };
  const request = (path: string, init?: RequestInit) =>
    fetch(`http://127.0.0.1:${port}${path}`, {
      ...init,
      signal: AbortSignal.timeout(10_000),
      redirect: "manual",
    });
  try {
    let ready = false;
    for (let attempt = 0; attempt < 120 && !ready; attempt++) {
      if (proc.exitCode !== null) throw new Error(output);
      try {
        const response = await request("/health");
        ready = response.status === 200;
        await response.arrayBuffer();
      } catch {
        /* Startup polling. */
      }
      if (!ready) await delay(250);
    }
    if (!ready) throw new Error(`Web SSR workerd startup failed: ${output}`);
  } catch (error) {
    await stop();
    throw error;
  }
  return { fetch: request, stop };
}
