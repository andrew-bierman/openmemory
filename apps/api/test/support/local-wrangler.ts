import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import net from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const root = resolve(import.meta.dirname, "../../../..");
const apiRoot = join(root, "apps/api");
const wranglerBin = join(root, "node_modules/.bin/wrangler");
// Both stay under the callers' hook timeouts, so a hang still reports output
// and stops the process instead of leaking it.
const MIGRATION_TIMEOUT_MS = 60_000;
const STARTUP_TIMEOUT_MS = 30_000;

export type LocalWorker = Awaited<ReturnType<typeof startLocalWorker>>;

/**
 * Runs one `wrangler dev --local` process from `apps/api` with isolated state.
 * `args` selects the entrypoint or `--config`; the caller must `stop()` it.
 */
export async function startLocalWorker(
  args: string[],
  options: { migrateAuthDb?: boolean } = {},
) {
  const state = await mkdtemp(join(tmpdir(), "openmemory-local-worker-"));
  try {
    if (options.migrateAuthDb) await applyAuthMigrations(state);
    // Another suite can take a free port before Wrangler binds it.
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await startOnce(args, state);
      } catch (error) {
        if (attempt === 3 || !/address already in use/i.test(String(error))) {
          throw error;
        }
      }
    }
  } catch (error) {
    await rm(state, { force: true, recursive: true });
    throw error;
  }
}

async function startOnce(args: string[], state: string) {
  const port = await getAvailablePort();
  const wrangler = spawnWrangler([
    "dev",
    ...args,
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
  ]);
  const request = (path: string, init?: RequestInit, timeoutMs = 10_000) =>
    fetch(`http://127.0.0.1:${port}${path}`, {
      ...init,
      signal: AbortSignal.timeout(timeoutMs),
    });

  try {
    const deadline = Date.now() + STARTUP_TIMEOUT_MS;
    for (;;) {
      if (wrangler.hasExited() || Date.now() > deadline) {
        throw new Error(`Local worker did not start:\n${wrangler.output()}`);
      }
      // Another suite's worker could answer on a contested port, so wait for
      // this process to report that it is the one listening.
      if (wrangler.output().includes("Ready on")) {
        try {
          const response = await request("/health", undefined, 5_000);
          await response.arrayBuffer();
          if (response.ok) break;
        } catch {
          /* Startup polling. */
        }
      }
      await delay(250);
    }
  } catch (error) {
    await wrangler.kill();
    throw error;
  }

  return {
    fetch: request,
    stop: async () => {
      await wrangler.kill();
      await rm(state, { force: true, recursive: true });
    },
  };
}

async function applyAuthMigrations(state: string) {
  const wrangler = spawnWrangler(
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
    MIGRATION_TIMEOUT_MS,
  );
  const code = await wrangler.exited;
  if (code !== 0) {
    throw new Error(`Local D1 migrations failed:\n${wrangler.output()}`);
  }
}

function spawnWrangler(args: string[], timeout?: number) {
  const proc = spawn(wranglerBin, args, {
    cwd: apiRoot,
    env: {
      ...process.env,
      CI: "1",
      NO_COLOR: "1",
      WRANGLER_SEND_METRICS: "false",
    },
    stdio: ["ignore", "pipe", "pipe"],
    timeout,
  });
  const chunks: string[] = [];
  proc.stdout.on("data", (chunk) => chunks.push(String(chunk)));
  proc.stderr.on("data", (chunk) => chunks.push(String(chunk)));
  const exited = new Promise<number | null>((done, fail) => {
    proc.once("exit", (code) => done(code));
    proc.once("error", fail);
  });
  const hasExited = () => proc.exitCode !== null || proc.signalCode !== null;
  return {
    exited,
    hasExited,
    output: () => chunks.join(""),
    kill: async () => {
      if (hasExited()) return;
      proc.kill("SIGTERM");
      await Promise.race([exited, delay(3_000)]);
      if (!hasExited()) proc.kill("SIGKILL");
      await exited;
    },
  };
}

async function getAvailablePort() {
  const socket = net.createServer();
  socket.listen(0, "127.0.0.1");
  await once(socket, "listening");
  const { port } = socket.address() as net.AddressInfo;
  await new Promise<void>((done) => socket.close(() => done()));
  return port;
}
