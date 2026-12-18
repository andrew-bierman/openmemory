import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import net from "node:net";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, test } from "vitest";
import { runUnauthenticatedContract } from "./live-contract";

const root = resolve(import.meta.dirname, "../../..");

test("local workerd enforces O1-O7 contract, CORS allowlist, security headers, and 401 before validation", async () => {
  const server = await startLocalFixtureWorker();
  try {
    await runUnauthenticatedContract(server.baseUrl, { isLocal: true });

    // Regression (#109): authenticated POST /v1/memories with {} still returns 422.
    const email = `contract-${crypto.randomUUID()}@example.test`;
    const sessionRes = await fetch(`${server.baseUrl}/api/__test/session`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: server.baseUrl,
      },
      body: JSON.stringify({ name: "Contract Tester", email }),
    });
    expect(sessionRes.status).toBe(200);
    const cookie = sessionRes.headers.get("set-cookie")?.split(";")[0] ?? "";
    expect(cookie).toBeTruthy();

    const invalidBody = await fetch(`${server.baseUrl}/v1/memories`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie,
        origin: server.baseUrl,
      },
      body: "{}",
    });
    expect(invalidBody.status).toBe(422);
  } finally {
    await server.stop();
  }
}, 120_000);

async function startLocalFixtureWorker() {
  const state = await mkdtemp(`${tmpdir()}/openmemory-contract-`);
  const apiDir = resolve(root, "apps/api");
  const wranglerBin = resolve(root, "node_modules/.bin/wrangler");

  await new Promise<void>((resolveMigrate, rejectMigrate) => {
    const migrate = spawn(
      wranglerBin,
      [
        "d1",
        "migrations",
        "apply",
        "openmemory-auth",
        "--local",
        "--persist-to",
        state,
        "--config",
        "wrangler.jsonc",
      ],
      {
        cwd: apiDir,
        env: {
          ...process.env,
          CI: "1",
          NO_COLOR: "1",
          WRANGLER_SEND_METRICS: "false",
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let out = "";
    migrate.stdout.on("data", (c) => (out += c));
    migrate.stderr.on("data", (c) => (out += c));
    migrate.once("exit", (code) =>
      code === 0 ? resolveMigrate() : rejectMigrate(new Error(out)),
    );
  });

  const socket = net.createServer();
  socket.listen(0, "127.0.0.1");
  await once(socket, "listening");
  const port = (socket.address() as net.AddressInfo).port;
  await new Promise<void>((done) => socket.close(() => done()));

  const proc = spawn(
    wranglerBin,
    [
      "dev",
      "test/fixtures/session-worker.js",
      "--local",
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
      cwd: apiDir,
      env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let output = "";
  proc.stdout.on("data", (chunk) => (output += chunk));
  proc.stderr.on("data", (chunk) => (output += chunk));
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
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    let ready = false;
    for (let attempt = 0; attempt < 120; attempt++) {
      if (proc.exitCode !== null) throw new Error(output);
      try {
        const response = await fetch(`${baseUrl}/health`, {
          signal: AbortSignal.timeout(5000),
        });
        ready = response.status === 200;
        await response.arrayBuffer();
      } catch {
        /* Startup polling. */
      }
      if (ready) break;
      await delay(250);
    }
    if (!ready) throw new Error(`Contract workerd startup failed: ${output}`);
  } catch (error) {
    await stop();
    throw error;
  }
  return { baseUrl, stop };
}
