import { spawn } from "node:child_process";
import { readdirSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, expect, test } from "vitest";
import {
  repoRoot,
  startWorker,
  type WorkerProcess,
} from "./support/local-worker";

// Loaded by a computed path: a static import would bring Bun's global types into
// this Node test project.
type Sdk = {
  getMemory(id: string): Promise<unknown>;
  getMemoryHistory(id: string): Promise<unknown>;
  forgetMemory(id: string): Promise<unknown>;
  listMemories(): Promise<unknown>;
  iterateMemories(options: { limit: number }): AsyncIterable<unknown>;
  getAccount(): Promise<{ workspace: { tenantId: string } }>;
  importGraph(input: unknown): Promise<unknown>;
  listOAuthConnections(): Promise<Array<{ clientId: string }>>;
  revokeOAuthConnection(clientId: string): Promise<unknown>;
};
const clientModule = join(repoRoot, "packages/client/src/index.ts");
const { createOpenMemoryClient } = (await import(clientModule)) as {
  createOpenMemoryClient(
    baseUrl: string,
    options: { fetch?: typeof fetch },
  ): Sdk;
};

const cli = join(repoRoot, "packages/cli/src/main.ts");
const CODE = /\b([A-Z2-9]{4})-([A-Z2-9]{4})\b/;
const email = `regress-cli-${Date.now()}@example.test`;
let worker: WorkerProcess;
let directory = "";
let configDir = "";
let cookie = "";
/** Stands in for the internet, so no command can reach a hosted server. */
let sink: net.Server;
let sinkUrl = "";
const sinkSeen: string[] = [];

function run(
  args: string[],
  options: {
    url?: boolean;
    input?: string;
    path?: string;
    env?: Record<string, string>;
  } = {},
) {
  const child = spawn(
    "bun",
    [cli, ...args, ...(options.url === false ? [] : ["--url", worker.baseUrl])],
    {
      cwd: directory,
      env: {
        PATH: options.path ?? process.env.PATH,
        HOME: directory,
        OPENMEMORY_CONFIG_DIR: configDir,
        HTTPS_PROXY: sinkUrl,
        https_proxy: sinkUrl,
        ...options.env,
      },
    },
  );
  let stdout = "";
  let stderr = "";
  child.stdin.end(options.input ?? "");
  child.stdout.on("data", (c) => {
    stdout += String(c);
  });
  child.stderr.on("data", (c) => {
    stderr += String(c);
  });
  const done = new Promise<{
    code: number | null;
    stdout: string;
    stderr: string;
  }>((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
  return {
    done,
    stderr: () => stderr,
    kill: (s?: NodeJS.Signals) => child.kill(s),
  };
}

const request = (path: string, init: RequestInit = {}) =>
  worker.fetch(path, { ...init, signal: AbortSignal.timeout(45_000) });
const browser = (path: string, body?: unknown, method?: string) =>
  request(path, {
    method: method ?? (body ? "POST" : "GET"),
    headers: {
      cookie,
      origin: worker.baseUrl,
      "content-type": "application/json",
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
const sdk = () =>
  createOpenMemoryClient(worker.baseUrl, {
    fetch: ((input: string | URL, init: RequestInit = {}) => {
      const headers = new Headers(init.headers);
      headers.set("cookie", cookie);
      headers.set("origin", worker.baseUrl);
      return fetch(input, { ...init, headers });
    }) as typeof fetch,
  });

async function signIn() {
  const login = run(["login", "--json"]);
  await expect.poll(login.stderr, { timeout: 20_000 }).toMatch(CODE);
  const [, a, b] = login.stderr().match(CODE) ?? [];
  await browser(`/api/auth/device?user_code=${a}${b}`);
  const ok = await browser("/api/auth/device/approve", {
    userCode: `${a}${b}`,
  });
  expect(ok.status).toBe(200);
  const result = await login.done;
  expect(result.code, result.stderr).toBe(0);
}
type M = {
  id: string;
  content: string;
  metadata: Record<string, unknown>;
  tags: string[];
};
const memories = async () => {
  const all: M[] = [];
  for await (const m of sdk().iterateMemories({ limit: 200 }))
    all.push(m as unknown as M);
  return all;
};

function withAuthDb<T>(use: (db: DatabaseSync) => T): T {
  for (const name of readdirSync(tmpdir())) {
    if (!name.startsWith("wrangler-state-")) continue;
    const root = join(tmpdir(), name);
    for (const file of readdirSync(root, { recursive: true }) as string[]) {
      if (!/d1.*\.sqlite$/i.test(file)) continue;
      const db = new DatabaseSync(join(root, file));
      try {
        const found = (() => {
          try {
            return db.prepare("select id from user where email=?").get(email);
          } catch {
            return undefined;
          }
        })();
        if (found) return use(db);
      } finally {
        db.close();
      }
    }
  }
  throw new Error("auth database not found");
}

beforeAll(async () => {
  sink = net.createServer((socket) => {
    socket.on("error", () => {});
    socket.once("data", (chunk) => {
      sinkSeen.push(String(chunk).split("\r\n")[0] ?? "");
      socket.end("HTTP/1.1 502 Bad Gateway\r\ncontent-length: 0\r\n\r\n");
    });
  });
  await new Promise<void>((resolve) => sink.listen(0, "127.0.0.1", resolve));
  sinkUrl = `http://127.0.0.1:${(sink.address() as net.AddressInfo).port}`;
  worker = await startWorker({}, { wranglerVersion: "4.151.2" });
  directory = await mkdtemp(join(tmpdir(), "openmemory-cli-regress-"));
  configDir = join(directory, "config");
  await request("/api/__test/pro-email", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email }),
  });
  const session = await request("/api/__test/session", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, name: "Audit" }),
  });
  cookie = (session.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  expect(cookie).toContain("session_token");
}, 180_000);

test("setup: signs in by device code", signIn, 60_000);

afterAll(async () => {
  await worker?.stop();
  sink?.close();
  if (directory) await rm(directory, { recursive: true, force: true });
});

test("one ingest command uploads a file once, however often it is named", async () => {
  const notes = join(directory, "notes");
  await mkdir(notes);
  await writeFile(join(notes, "a.md"), "Alpha runbook");
  const result = await run(["ingest", notes, join(notes, "a.md"), "--json"])
    .done;
  expect(result.code, result.stderr).toBe(0);
  const stored = (await memories()).filter((m) =>
    m.content.includes("Alpha runbook"),
  );
  expect(stored).toHaveLength(1);
}, 60_000);

test("the SDK names the error code when the API sends no message", async () => {
  const failure = await sdk()
    .getMemory("mem_missing")
    .then(
      () => undefined,
      (error) => error,
    );
  expect([failure?.status, failure?.code, failure?.message]).toEqual([
    404,
    "not_found",
    "not_found",
  ]);
}, 30_000);

test("a memory whose imported id has a slash can be read and forgotten", async () => {
  const api = sdk();
  const account = await api.getAccount();
  const [sample] = await memories();
  const id = "notes/2026/alpha";
  await api.importGraph({
    confirmTenantId: account.workspace.tenantId,
    mode: "merge",
    export: {
      version: 1,
      tenantId: account.workspace.tenantId,
      exportedAt: new Date().toISOString(),
      memories: [{ ...sample, id, content: "Imported with a path id" }],
      edges: [],
    },
  });
  expect((await memories()).map((m) => m.id)).toContain(id);
  const outcome = async (work: Promise<unknown>) =>
    work.then(
      () => "ok",
      (error) => `${error.status} ${error.message}`,
    );
  expect({
    get: await outcome(api.getMemory(id)),
    history: await outcome(api.getMemoryHistory(id)),
    forget: await outcome(api.forgetMemory(id)),
  }).toEqual({ get: "ok", history: "ok", forget: "ok" });
}, 60_000);

/** Gives the signed-in CLI's grant the URL client id that a CIMD client has. */
async function connectionWithUrlClientId() {
  const [connection] = await sdk().listOAuthConnections();
  const url = "https://client.example.com/oauth/metadata.json";
  if (connection && connection.clientId !== url)
    withAuthDb((db) => {
      db.exec("pragma foreign_keys=off; pragma busy_timeout=5000");
      for (const table of [
        "oauth_client",
        "oauth_consent",
        "oauth_refresh_token",
        "oauth_access_token",
      ])
        db.prepare(`update "${table}" set client_id=? where client_id=?`).run(
          url,
          connection.clientId,
        );
    });
  expect((await sdk().listOAuthConnections()).map((c) => c.clientId)).toEqual([
    url,
  ]);
  return url;
}

test("the SDK revokes a connection whose client id is a URL", async () => {
  const id = await connectionWithUrlClientId();
  const paths: string[] = [];
  const api = createOpenMemoryClient(worker.baseUrl, {
    fetch: ((input: string | URL, init: RequestInit = {}) => {
      paths.push(new URL(input).pathname);
      const headers = new Headers(init.headers);
      headers.set("cookie", cookie);
      headers.set("origin", worker.baseUrl);
      return fetch(input, { ...init, headers });
    }) as typeof fetch,
  });
  const outcome = await api.revokeOAuthConnection(id).then(
    () => "revoked",
    (e) => `${e.status} ${e.message}`,
  );
  expect({ outcome, path: paths[0] }).toEqual({
    outcome: "revoked",
    path: `/v1/oauth/connections/${encodeURIComponent(id)}`,
  });
  const left = await browser("/v1/oauth/connections", undefined, "GET");
  expect(await left.json()).toEqual([]);
}, 60_000);

test("the SDK reports a gateway's text error readably, and never returns it as data", async () => {
  let status = 502;
  const gateway = createServer((_request, response) => {
    response.writeHead(status, { "content-type": "text/html" });
    response.write("<h1>Bad gateway</h1>");
    response.end();
  });
  await new Promise<void>((resolve) => gateway.listen(0, "127.0.0.1", resolve));
  try {
    const api = createOpenMemoryClient(
      `http://127.0.0.1:${(gateway.address() as net.AddressInfo).port}`,
      {},
    );
    const failure = await api.listMemories().then(
      () => "no error",
      (e) => String(e.message),
    );
    status = 200;
    const success = await api.listMemories().then(
      (v) => `returned ${Object.prototype.toString.call(v)}`,
      () => "error",
    );
    expect({ failure, success }).toEqual({
      failure: expect.not.stringContaining("[object"),
      success: "error",
    });
  } finally {
    gateway.close();
  }
}, 30_000);

test("the advice for a dead sign-in leads back to the same server", async () => {
  const path = join(configDir, "credentials.json");
  const saved = JSON.parse(await readFile(path, "utf8"));
  await writeFile(
    path,
    JSON.stringify({ ...saved, refreshToken: "dead", expiresAt: 0 }),
  );
  const status = await run(["status"], { url: false }).done;
  expect(status.code).toBe(1);
  const advice =
    status.stderr.match(/openmemory (login.*?)\.?\s*$/)?.[1]?.split(" ") ?? [];
  expect(advice[0]).toBe("login");
  sinkSeen.length = 0;
  const login = run(advice, { url: false });
  await Promise.race([
    login.done,
    expect
      .poll(login.stderr, { timeout: 20_000 })
      .toMatch(CODE)
      .catch(() => {}),
  ]);
  login.kill();
  expect({ advice, contacted: [...new Set(sinkSeen)] }).toEqual({
    advice,
    contacted: [],
  });
}, 60_000);

test("logout removes a damaged credentials file", async () => {
  const path = join(configDir, "credentials.json");
  await writeFile(path, '{"accessToken":"secret-tail');
  const result = await run(["logout", "--json"], { url: false }).done;
  const left = await readFile(path, "utf8").catch(() => undefined);
  expect({ code: result.code, stderr: result.stderr, left }).toMatchObject({
    code: 0,
    left: undefined,
  });
}, 30_000);

test("the import script accepts every memory type the API does", async () => {
  const file = join(directory, "procedure.jsonl");
  await writeFile(
    file,
    JSON.stringify({ content: "Restart heron", type: "procedure" }),
  );
  const child = spawn(
    "bun",
    [join(repoRoot, "scripts/memory-import.ts"), "import", file, "--dry-run"],
    {
      env: {
        PATH: process.env.PATH,
        HOME: directory,
        OPENMEMORY_CONFIG_DIR: configDir,
        OPENMEMORY_URL: worker.baseUrl,
      },
    },
  );
  let stderr = "";
  child.stderr.on("data", (c) => {
    stderr += String(c);
  });
  const code = await new Promise((resolve) => child.on("close", resolve));
  expect(code, stderr).toBe(0);
}, 30_000);
