import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, beforeEach, expect, test } from "vitest";

// Runs the real Worker, Durable Object, Queues and Workflows in workerd. The
// wrapper only adds faults at the Queue and Workflow bindings (requested per
// call), a way to seed a graph, and a way to deliver a queue message again.
const root = resolve(import.meta.dirname, "../../..");
let base = "";
let state = "";
let proc: ChildProcess;
let output = "";

type Memory = {
  id: string;
  content: string;
  status: string;
  isLatest: boolean;
  metadata: Record<string, unknown>;
};
type Job = {
  sourceId: string;
  status: string;
  error?: unknown;
  result?: { chunkCount: number; memoryIds: string[] };
};

beforeEach(async () => {
  // One Worker per test: on a loaded machine Wrangler's dev proxy can exit with
  // "Network connection lost", which would fail every later test.
  output = "";
  state = await mkdtemp(join(tmpdir(), "regress-ingest-"));
  const main = join(state, "worker.ts");
  await writeFile(
    main,
    `
    import app from ${JSON.stringify(join(root, "apps/api/src/index.ts"))};
    export { MemoryGraph, MemoryExtractionWorkflow, SourceIngestionWorkflow }
      from ${JSON.stringify(join(root, "apps/api/src/index.ts"))};
    const down = async () => { throw new Error("injected outage"); };
    export default {
      ...app,
      async fetch(request, env, ctx) {
        const { pathname } = new URL(request.url);
        if (pathname === "/probe/workflow-outage") {
          const { body, duplicate } = await request.json();
          const create = duplicate
            ? async () => { throw new Error("instance already exists"); }
            : down;
          let retried = 0, acked = 0;
          for (let attempts = 1; attempts <= (duplicate ? 1 : 6); attempts++) {
            await app.queue({ queue: "openmemory-source-ingestion", messages: [
              { body, attempts, ack: () => acked++, retry: () => retried++ },
            ] }, { ...env, SOURCE_INGESTION_WORKFLOW: { create } });
          }
          return Response.json({ retried, acked });
        }
        const fail = request.headers.get("x-probe-fail");
        const plan = request.headers.get("x-probe-plan");
        return app.fetch(request, {
          ...env,
          ...(plan ? { OPENMEMORY_LOCAL_PLAN: plan } : {}),
          ...(fail === "extraction" ? { MEMORY_EXTRACTION_QUEUE: { send: down } } : {}),
          ...(fail === "drop-source" ? { SOURCE_INGESTION_QUEUE: { send: async () => {} } } : {}),
        }, ctx);
      },
    };`,
  );
  const config = join(state, "wrangler.json");
  await writeFile(
    config,
    JSON.stringify({
      name: "regress-ingest",
      main,
      compatibility_date: "2026-06-01",
      compatibility_flags: ["nodejs_compat"],
      durable_objects: {
        bindings: [{ name: "MEMORY_GRAPHS", class_name: "MemoryGraph" }],
      },
      migrations: [{ tag: "v1", new_sqlite_classes: ["MemoryGraph"] }],
      queues: {
        producers: [
          {
            binding: "MEMORY_EXTRACTION_QUEUE",
            queue: "openmemory-memory-extraction",
          },
          {
            binding: "SOURCE_INGESTION_QUEUE",
            queue: "openmemory-source-ingestion",
          },
        ],
        consumers: [
          { queue: "openmemory-memory-extraction", max_batch_timeout: 1 },
          { queue: "openmemory-source-ingestion", max_batch_timeout: 1 },
        ],
      },
      workflows: [
        {
          binding: "MEMORY_EXTRACTION_WORKFLOW",
          name: "extract",
          class_name: "MemoryExtractionWorkflow",
        },
        {
          binding: "SOURCE_INGESTION_WORKFLOW",
          name: "ingest",
          class_name: "SourceIngestionWorkflow",
        },
      ],
      vars: { OPENMEMORY_RATE_LIMIT_ENABLED: "false" },
    }),
  );
  const socket = net.createServer();
  socket.listen(0, "127.0.0.1");
  await once(socket, "listening");
  const port = (socket.address() as net.AddressInfo).port;
  await new Promise<void>((done) => socket.close(() => done()));
  proc = spawn(
    join(root, "node_modules/.bin/wrangler"),
    [
      "dev",
      "--local",
      "--config",
      config,
      "--ip",
      "127.0.0.1",
      "--port",
      String(port),
      "--inspector-port",
      "0",
      "--persist-to",
      join(state, "state"),
      "--show-interactive-dev-session=false",
    ],
    {
      cwd: root,
      env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  proc.stdout?.on("data", (chunk) => (output += chunk));
  proc.stderr?.on("data", (chunk) => (output += chunk));
  base = `http://127.0.0.1:${port}`;
  for (let attempt = 0; attempt < 240; attempt++) {
    if (proc.exitCode !== null) throw new Error(output);
    const ok = await fetch(`${base}/health`, {
      signal: AbortSignal.timeout(1_000),
    }).then(
      (response) => response.ok,
      () => false,
    );
    if (ok) return;
    await delay(250);
  }
  throw new Error(output);
}, 90_000);

afterEach(async () => {
  if (proc.exitCode === null) {
    const exited = once(proc, "exit");
    proc.kill("SIGTERM");
    await Promise.race([exited, delay(5_000)]);
    if (proc.exitCode === null && proc.signalCode === null) {
      proc.kill("SIGKILL");
      await exited;
    }
  }
  await rm(state, { recursive: true, force: true });
}, 20_000);

const newTenant = () => `regress-${crypto.randomUUID()}`;

async function call<T>(
  tenant: string,
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      "x-openmemory-user-id": tenant,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as T };
}

const list = async (tenant: string) =>
  (await call<Memory[]>(tenant, "GET", "/v1/memories?limit=1000")).body;

async function writesUsed(tenant: string) {
  const { body } = await call<{ usage: { dailyWrites: number } }>(
    tenant,
    "GET",
    "/v1/readiness",
  );
  return body.usage.dailyWrites;
}

test("whitespace-only source is refused as empty and costs nothing", async () => {
  const tenant = newTenant();
  const sync = await call(tenant, "POST", "/v1/sources", { content: " \n\t " });
  const queued = await call(tenant, "POST", "/v1/sources/async", {
    content: " \n\t ",
  });
  expect({ sync, queued, writes: await writesUsed(tenant) }).toMatchObject({
    sync: { status: 400, body: { error: "empty_source" } },
    queued: { status: 400, body: { error: "empty_source" } },
    writes: 0,
  });
});

test("whitespace-only conversation is refused as empty", async () => {
  const tenant = newTenant();
  const { status, body } = await call(tenant, "POST", "/v1/conversations", {
    conversationId: "blank",
    messages: [{ role: "user", content: " \n " }],
  });
  expect({
    status,
    body,
    stored: (await list(tenant)).map((memory) => memory.content),
  }).toMatchObject({
    status: 400,
    body: { error: "empty_conversation" },
    stored: [],
  });
});

test("chunk boundaries never split a surrogate pair", async () => {
  const tenant = newTenant();
  const content = `a${"😀".repeat(1_000)}`;
  const { status } = await call(tenant, "POST", "/v1/sources", {
    content,
    chunkSize: 400,
    overlap: 0,
  });
  expect(status).toBe(201);
  const stored = (await list(tenant)).sort(
    (a, b) => Number(a.metadata.chunkIndex) - Number(b.metadata.chunkIndex),
  );
  const text = stored.map((memory) => memory.content).join("");
  expect({
    replacementCharacters: text.match(/\uFFFD/g)?.length ?? 0,
    emoji: text.match(/😀/gu)?.length,
  }).toEqual({ replacementCharacters: 0, emoji: 1_000 });
}, 60_000);

test("conversation overlap does not repeat whole messages longer than overlap", async () => {
  const tenant = newTenant();
  const messages = Array.from({ length: 4 }, (_, index) => ({
    role: "user",
    content: `turn${index} ${"word ".repeat(1_000)}`.trim(),
  }));
  const result = await call<{ error?: string; memories?: Memory[] }>(
    tenant,
    "POST",
    "/v1/conversations",
    { conversationId: "long-turns", messages },
    { "x-probe-plan": "free" },
  );
  const pro = await call<{ memories: Memory[] }>(
    newTenant(),
    "POST",
    "/v1/conversations",
    { conversationId: "long-turns", messages },
  );
  expect({
    sentCharacters: messages.reduce((sum, m) => sum + m.content.length, 0),
    freeStatus: result.status,
    freeError: result.body.error,
    turnsPerChunk: pro.body.memories.map((memory) =>
      memory.content.match(/turn\d/g)?.join(","),
    ),
  }).toEqual({
    sentCharacters: 20_020,
    freeStatus: 201,
    freeError: undefined,
    turnsPerChunk: ["turn0", "turn1", "turn2", "turn3"],
  });
});

test("PATCH that committed does not answer 500 when the extraction queue is down", async () => {
  const tenant = newTenant();
  const { body: memory } = await call<Memory>(tenant, "POST", "/v1/memories", {
    content: "Launch is on Monday.",
  });
  const patch = (headers?: Record<string, string>) =>
    call<Memory>(
      tenant,
      "PATCH",
      `/v1/memories/${memory.id}`,
      { content: "Launch is on Tuesday." },
      headers,
    );
  const control = await call(
    tenant,
    "POST",
    "/v1/memories",
    { content: "Remember during the outage." },
    { "x-probe-fail": "extraction" },
  );
  const first = await patch({ "x-probe-fail": "extraction" });
  // What a client does with a 500.
  if (first.status >= 500) await patch();
  expect({
    remember: control.status,
    patch: first.status,
    tuesday: (await list(tenant)).filter((m) => m.content.includes("Tuesday"))
      .length,
  }).toEqual({ remember: 201, patch: 200, tuesday: 1 });
});

test.each(["sources", "conversations"])(
  "sync %s ingestion does not leave partial copies when the extraction queue is down",
  async (kind) => {
    const tenant = newTenant();
    const text = "word ".repeat(200).trim();
    const body =
      kind === "sources"
        ? { content: text, chunkSize: 400, overlap: 0 }
        : {
            conversationId: "c",
            chunkSize: 400,
            overlap: 0,
            messages: [0, 1, 2].map((n) => ({
              role: "user",
              content: `${n} ${"word ".repeat(70)}`,
            })),
          };
    const first = await call(tenant, "POST", `/v1/${kind}`, body, {
      "x-probe-fail": "extraction",
    });
    const afterFailure = (await list(tenant)).length;
    if (first.status >= 500) await call(tenant, "POST", `/v1/${kind}`, body);
    expect({
      status: first.status,
      afterFailure,
      afterRetry: (await list(tenant)).length,
    }).toEqual({ status: 201, afterFailure: 3, afterRetry: 3 });
  },
);

test("a job whose workflow cannot start ends as failed, also after a redelivery", async () => {
  const tenant = newTenant();
  const { body: job } = await call<Job & { generation: number }>(
    tenant,
    "POST",
    "/v1/sources/async",
    { content: "Never delivered." },
    { "x-probe-fail": "drop-source" },
  );
  const deliver = (duplicate: boolean) =>
    call(tenant, "POST", "/probe/workflow-outage", {
      duplicate,
      body: {
        version: 1,
        sourceId: job.sourceId,
        tenantId: tenant,
        generation: job.generation,
      },
    });
  const status = async () =>
    (await call<Job>(tenant, "GET", `/v1/sources/${job.sourceId}`)).body.status;
  expect((await deliver(false)).body).toEqual({ retried: 6, acked: 0 });
  expect(await status()).toBe("failed");
  // The queue delivers again although the workflow already ran and failed.
  expect((await deliver(true)).body).toEqual({ retried: 0, acked: 1 });
  expect(await status()).toBe("failed");
});
