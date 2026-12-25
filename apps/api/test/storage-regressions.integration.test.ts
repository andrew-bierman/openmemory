import { afterAll, beforeAll, expect, test } from "vitest";
import {
  getJson,
  startWorker,
  type WorkerProcess,
} from "./support/local-worker";
import type { LooseJson } from "./support/loose-json";

let worker: WorkerProcess;

beforeAll(async () => {
  worker = await startWorker({ OPENMEMORY_RATE_LIMIT_PER_MINUTE: "10000" });
}, 180_000);
afterAll(async () => {
  await worker?.stop();
}, 30_000);

type Row = Record<string, LooseJson>;
const at = (minute: number) =>
  new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString();

function client(tenant = `regress-storage-${crypto.randomUUID()}`) {
  const raw = (
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) =>
    worker.fetch(path, {
      method,
      headers: {
        "x-openmemory-user-id": tenant,
        accept: "application/json",
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(120_000),
    });
  const call = async (...args: Parameters<typeof raw>) =>
    getJson<Row>(await raw(...args));
  const importGraph = (
    memories: Row[],
    edges: Row[] = [],
    extra: Row = {},
    headers = {},
  ) =>
    call(
      "POST",
      "/v1/imports",
      {
        confirmTenantId: extra.tenant ?? tenant,
        mode: extra.mode ?? "merge",
        ...(extra.conflictPolicy
          ? { conflictPolicy: extra.conflictPolicy }
          : {}),
        export: { version: 1, exportedAt: at(0), memories, edges },
      },
      headers,
    );
  const list = async (headers = {}) => {
    const page = await call(
      "GET",
      "/v1/memories?format=page&limit=200&status=all",
      undefined,
      headers,
    );
    return page.items as Row[];
  };
  return { tenant, raw, call, importGraph, list };
}

const memory = (id: string, fields: Row = {}): Row => ({
  id,
  content: `content of ${id}`,
  source: "import",
  tags: [],
  metadata: {},
  type: "fact",
  status: "active",
  isLatest: true,
  confidence: 0.8,
  importance: 0.5,
  entityIds: [],
  createdAt: at(0),
  updatedAt: at(0),
  ...fields,
});

test("a promote right after an overwrite import can be undone without losing the import", async () => {
  const api = client();
  await api.importGraph([
    memory("newest", { updatedAt: at(50) }),
    memory("edited", { content: "before the import", updatedAt: at(1) }),
  ]);
  const sandbox = await api.call("POST", "/v1/sandboxes", { name: "s" });
  await api.call(
    "POST",
    "/v1/memories",
    { content: "sandbox idea" },
    { "x-openmemory-sandbox": sandbox.id },
  );
  const imported = await api.importGraph(
    [memory("edited", { content: "after the import", updatedAt: at(2) })],
    [],
    { conflictPolicy: "overwrite" },
  );
  expect(imported.memoriesOverwritten).toBe(1);
  const promoted = await api.call(
    "POST",
    `/v1/sandboxes/${sandbox.id}/promote`,
    {},
  );
  await api.call(
    "POST",
    `/v1/snapshots/${promoted.safetySnapshot.snapshotId}/restore`,
    { confirmTenantId: api.tenant },
  );
  const edited = await api.call("GET", "/v1/memories/edited");
  expect((edited.memory ?? edited).content).toBe("after the import");
}, 60_000);

test("undoing a second promote keeps what the first promote changed", async () => {
  const api = client();
  await api.importGraph([memory("a"), memory("b")]);
  const sandbox = await api.call("POST", "/v1/sandboxes", { name: "s" });
  const inSandbox = { "x-openmemory-sandbox": sandbox.id };
  await api.call("DELETE", "/v1/memories/a", {}, inSandbox);
  await api.call("POST", "/v1/memories", { content: "written on main" });
  const promote = () =>
    api.call("POST", `/v1/sandboxes/${sandbox.id}/promote`, {
      conflictPolicy: "overwrite",
    });
  expect((await promote()).memoriesOverwritten).toBe(1);
  await api.call("POST", "/v1/memories", { content: "new idea" }, inSandbox);
  const second = await promote();
  expect(second.memoriesImported).toBe(1);
  await api.call(
    "POST",
    `/v1/snapshots/${second.safetySnapshot.snapshotId}/restore`,
    { confirmTenantId: api.tenant },
  );
  const a = (await api.list()).find((m) => m.id === "a");
  expect(a?.status).toBe("forgotten");
}, 60_000);

test("changes imported into a sandbox are promoted", async () => {
  const api = client();
  await api.importGraph([memory("seed")]);
  const sandbox = await api.call("POST", "/v1/sandboxes", { name: "s" });
  const inSandbox = { "x-openmemory-sandbox": sandbox.id };
  const imported = await api.importGraph(
    [memory("seed", { content: "overwritten" }), memory("added")],
    [],
    { tenant: sandbox.tenantId, conflictPolicy: "overwrite" },
    inSandbox,
  );
  expect(imported).toMatchObject({
    memoriesImported: 1,
    memoriesOverwritten: 1,
  });
  await api.call("POST", `/v1/sandboxes/${sandbox.id}/promote`, {
    conflictPolicy: "overwrite",
  });
  const contents = (await api.list()).map((m) => m.content).sort();
  expect(contents).toEqual(["content of added", "overwritten"]);
}, 60_000);

test("a dream merge in a sandbox keeps the merged tags on promote", async () => {
  const api = client();
  const content =
    "The deploy runs every Friday at noon from the release branch";
  await api.importGraph([
    memory("keep", { content, tags: ["ops"], importance: 0.9 }),
    memory("dup", { content, tags: ["release-team"], createdAt: at(1) }),
  ]);
  const sandbox = await api.call("POST", "/v1/sandboxes", { name: "s" });
  const inSandbox = { "x-openmemory-sandbox": sandbox.id };
  const analyzed = await api.call("POST", "/v1/dream/analyze", {}, inSandbox);
  const run = analyzed.run ?? analyzed;
  await api.call("POST", `/v1/dream/runs/${run.id}/apply`, {}, inSandbox);
  const activeTags = (rows: Row[]) =>
    rows
      .filter((m) => m.status === "active")
      .flatMap((m) => m.tags)
      .sort();
  const sandboxTags = activeTags(await api.list(inSandbox));
  await api.call("POST", `/v1/sandboxes/${sandbox.id}/promote`, {
    conflictPolicy: "overwrite",
  });
  expect(sandboxTags).toContain("release-team");
  expect(activeTags(await api.list())).toEqual(sandboxTags);
}, 60_000);

test("a semantic merge does not expire a live memory", async () => {
  const api = client();
  const content = "Heron nesting survey lives in the marsh folder";
  await api.importGraph([memory("m", { content })]);
  await api.importGraph(
    [memory("m", { content, tags: ["x"], validUntil: at(5) })],
    [],
    { conflictPolicy: "semantic_merge" },
  );
  const found = (await api.call("POST", "/v1/search", {
    q: "heron nesting survey",
  })) as unknown as Row[];
  expect(found.map((m) => m.id)).toEqual(["m"]);
}, 60_000);

test("a graph too large to snapshot is not replaced", async () => {
  const api = client();
  const text = "lorem ipsum dolor sit amet ".repeat(8_000).slice(0, 195_000);
  // 180 memories of 195,000 characters: far below every documented limit.
  for (let batch = 0; batch < 4; batch += 1) {
    await api.importGraph(
      Array.from({ length: 45 }, (_, index) =>
        memory(`b${batch}-${index}`, { content: `${batch}-${index} ${text}` }),
      ),
    );
  }
  const refusals = [];
  for (const [path, body] of [
    ["/v1/exports", undefined],
    ["/v1/snapshots", {}],
    ["/v1/sandboxes", { name: "s" }],
    [
      "/v1/imports",
      {
        confirmTenantId: api.tenant,
        mode: "replace",
        export: {
          version: 1,
          exportedAt: at(0),
          memories: [memory("only")],
          edges: [],
        },
      },
    ],
  ] as const) {
    const response = await api.raw("POST", path, body);
    refusals.push([path, response.status, (await response.json()).error]);
  }
  expect(refusals).toEqual([
    ["/v1/exports", 409, "graph_too_large"],
    ["/v1/snapshots", 409, "snapshot_unrestorable"],
    ["/v1/sandboxes", 409, "graph_too_large"],
    ["/v1/imports", 409, "safety_snapshot_unrestorable"],
  ]);
  const stats = await api.call("GET", "/v1/graph/stats");
  expect(stats.activeMemories).toBe(180);
}, 120_000);
