import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import net from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const repoRoot = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../../..",
);
const apiRoot = join(repoRoot, "apps/api");
const wranglerBin = join(
  repoRoot,
  "node_modules",
  ".bin",
  process.platform === "win32" ? "wrangler.cmd" : "wrangler",
);
const externalTmpRoot = "/Volumes/CrucialX10/tmp/openmemory-tests";
const testTmpRoot = existsSync("/Volumes/CrucialX10")
  ? externalTmpRoot
  : tmpdir();

type WorkerOptions = {
  /** Runs this Wrangler through bunx instead of the version apps/api pins. */
  wranglerVersion?: string;
};

export async function startWorker(
  env: Record<string, string> = {},
  options: WorkerOptions = {},
) {
  let lastError: unknown;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      return await startWorkerOnce(env, options);
    } catch (error) {
      lastError = error;
      if (!isWranglerAddressInUse(error) || attempt === 3) {
        throw error;
      }
    }
  }

  throw lastError;
}

async function startWorkerOnce(
  env: Record<string, string>,
  { wranglerVersion }: WorkerOptions,
) {
  const [command, ...prefix] = wranglerVersion
    ? ["bunx", `wrangler@${wranglerVersion}`]
    : [wranglerBin];
  const port = await getAvailablePort();
  const inspectorPort = await getAvailablePort();
  await mkdir(testTmpRoot, { recursive: true });
  const persistTo = await mkdtemp(join(testTmpRoot, "wrangler-state-"));
  const output: string[] = [];
  await applyLocalMigrations(persistTo, command, prefix);

  const proc = spawn(
    command,
    [
      ...prefix,
      "dev",
      "test/fixtures/session-worker.js",
      "--local",
      "--ip",
      "127.0.0.1",
      "--port",
      String(port),
      "--inspector-port",
      String(inspectorPort),
      "--persist-to",
      persistTo,
      ...Object.entries(env).flatMap(([key, value]) => [
        "--var",
        `${key}:${value}`,
      ]),
      "--log-level",
      "info",
      "--show-interactive-dev-session=false",
    ],
    {
      cwd: apiRoot,
      // bunx does not pass signals on, so stop its whole process group.
      detached: Boolean(wranglerVersion),
      env: {
        ...process.env,
        NO_COLOR: "1",
        TMPDIR:
          process.env.TMPDIR ??
          (existsSync("/Volumes/CrucialX10")
            ? "/Volumes/CrucialX10/tmp/openmemory-bun-tmp"
            : tmpdir()),
        WRANGLER_SEND_METRICS: "false",
        XDG_CONFIG_HOME:
          process.env.XDG_CONFIG_HOME ??
          (existsSync("/Volumes/CrucialX10")
            ? "/Volumes/CrucialX10/tmp/openmemory-xdg"
            : join(tmpdir(), "openmemory-xdg")),
      },
    },
  );

  collectOutput(proc.stdout, output);
  collectOutput(proc.stderr, output);
  const kill = (signal: NodeJS.Signals) => {
    if (!wranglerVersion || proc.pid === undefined) {
      proc.kill(signal);
      return;
    }
    try {
      process.kill(-proc.pid, signal);
    } catch {
      // The group has already exited.
    }
  };

  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await waitForHealth(baseUrl, proc, output);
  } catch (error) {
    kill("SIGTERM");
    await Promise.race([waitForExit(proc), sleep(3_000)]);
    if (proc.exitCode === null) {
      kill("SIGKILL");
      await waitForExit(proc);
    }
    await rm(persistTo, { force: true, recursive: true });
    throw error;
  }

  return {
    baseUrl,
    fetch: async (path: string, init?: RequestInit) => {
      const response = await fetch(
        `${baseUrl}${path}`,
        withTimeout(init, 10_000),
      );
      if (response.status >= 500) {
        console.error(
          `Worker returned ${response.status} for ${path}:\n${output.join("")}`,
        );
      }
      return response;
    },
    stop: async () => {
      kill("SIGTERM");
      await Promise.race([waitForExit(proc), sleep(3_000)]);
      if (proc.exitCode === null) {
        kill("SIGKILL");
        await waitForExit(proc);
      }
      await rm(persistTo, { force: true, recursive: true });
    },
  };
}

function isWranglerAddressInUse(error: unknown) {
  return (
    error instanceof Error && error.message.includes("Address already in use")
  );
}

export type WorkerProcess = Awaited<ReturnType<typeof startWorker>>;

async function waitForHealth(
  baseUrl: string,
  proc: ChildProcessWithoutNullStreams,
  output: string[],
) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < 30_000) {
    if (proc.exitCode !== null) {
      throw new Error(`Wrangler exited early:\n${output.join("")}`);
    }

    try {
      const response = await fetch(`${baseUrl}/health`, withTimeout({}, 5_000));
      if (
        response.ok ||
        (response.status === 429 &&
          response.headers.has("x-openmemory-request-id"))
      ) {
        return;
      }
    } catch {
      // Keep polling until Wrangler binds the randomized port.
    }

    await sleep(250);
  }

  throw new Error(`Timed out waiting for Wrangler:\n${output.join("")}`);
}

async function getAvailablePort() {
  return new Promise<number>((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close(() => reject(new Error("Could not allocate local port")));
        return;
      }

      const port = address.port;
      server.close(() => resolve(port));
    });
  });
}

async function collectOutput(
  stream: NodeJS.ReadableStream | null,
  output: string[],
) {
  if (!stream) {
    return;
  }

  stream.on("data", (chunk) => output.push(String(chunk)));
}

async function applyLocalMigrations(
  persistTo: string,
  command: string,
  prefix: string[],
) {
  const output: string[] = [];
  const proc = spawn(
    command,
    [
      ...prefix,
      "d1",
      "migrations",
      "apply",
      "openmemory-auth",
      "--local",
      "--persist-to",
      persistTo,
      "--config",
      "wrangler.jsonc",
    ],
    {
      cwd: apiRoot,
      env: {
        ...process.env,
        NO_COLOR: "1",
        WRANGLER_SEND_METRICS: "false",
      },
    },
  );
  collectOutput(proc.stdout, output);
  collectOutput(proc.stderr, output);
  await waitForExit(proc);

  if (proc.exitCode !== 0) {
    throw new Error(`Could not apply local D1 migrations:\n${output.join("")}`);
  }
}

function waitForExit(proc: ChildProcessWithoutNullStreams) {
  if (proc.exitCode !== null) {
    return Promise.resolve();
  }

  return new Promise<void>((resolve) => {
    proc.once("exit", () => resolve());
  });
}

function withTimeout(init: RequestInit = {}, timeoutMs: number): RequestInit {
  if (init.signal) {
    return init;
  }

  return {
    ...init,
    signal: AbortSignal.timeout(timeoutMs),
  };
}

export function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function expectOk(response: Response) {
  if (response.status < 200 || response.status >= 300) {
    throw new Error(
      `Expected 2xx response, got ${response.status}:\n${await response.text()}`,
    );
  }
}

export async function getJson<T>(response: Response) {
  await expectOk(response.clone());
  return (await response.json()) as T;
}

export async function getRedirectUrl(response: Response) {
  const location = response.headers.get("location");
  if (location) {
    return new URL(location, "http://127.0.0.1");
  }

  const body = await getJson<{ url: string }>(response);
  return new URL(body.url, "http://127.0.0.1");
}

export function getCookieHeader(response: Response) {
  const headers = response.headers as Headers & {
    getSetCookie?: () => string[];
  };
  const setCookie = headers.getSetCookie?.() ?? [];
  const cookieParts = (
    setCookie.length > 0
      ? setCookie
      : splitSetCookieHeader(response.headers.get("set-cookie") ?? "")
  )
    .map((cookie) => cookie.split(";")[0])
    .filter(Boolean);

  return cookieParts.join("; ");
}

function splitSetCookieHeader(value: string) {
  if (!value) {
    return [];
  }

  return value.split(/,(?=\s*[^;,]+=)/);
}

export async function pkceChallenge(verifier: string) {
  const hash = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(verifier),
  );
  return base64Url(hash);
}

function base64Url(buffer: ArrayBuffer) {
  return Buffer.from(buffer)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}
