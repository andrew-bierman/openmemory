import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { startWorker, type WorkerProcess } from "./support/local-worker";
import { type LocalWorker, startLocalWorker } from "./support/local-wrangler";
import type { LooseJson } from "./support/loose-json";

const DAY = 86_400_000;
const PAST = "2026-01-01T00:00:00.000Z";
const FUTURE = "2099-01-01T00:00:00.000Z";

type Fetcher = Pick<WorkerProcess, "fetch">;
type Memory = Record<string, LooseJson> & { id: string; content: string };

describe("default Worker", () => {
  let worker: WorkerProcess;
  beforeAll(async () => {
    worker = await startWorker({ OPENMEMORY_RATE_LIMIT_PER_MINUTE: "10000" });
  }, 180_000);
  afterAll(async () => {
    await worker?.stop();
  }, 30_000);
  const newClient = () => client(worker);

  test("profile keeps valid memories when many expired ones rank above them", async () => {
    const api = newClient();
    await api.import([
      ...Array.from({ length: 200 }, (_, i) =>
        record(`expired-${i}`, {
          type: "episode",
          importance: 0.9,
          validUntil: "2026-02-01T00:00:00.000Z",
        }),
      ),
      record("live", { type: "episode", content: "Lena is on call today." }),
    ]);
    const profile = await api.get("/v1/profile");
    expect(profile.current.map((m: Memory) => m.id)).toEqual(["live"]);
  }, 60_000);

  test("asOf profile keeps old memories when many newer ones exist", async () => {
    const api = newClient();
    await api.import([
      record("then", { content: "Lena lives in Oslo." }),
      ...Array.from({ length: 500 }, (_, i) =>
        record(`later-${i}`, {
          createdAt: "2026-06-01T00:00:00.000Z",
          updatedAt: "2026-06-01T00:00:00.000Z",
        }),
      ),
    ]);
    const context = await api.post("/v1/context", {
      q: "where does Lena live",
      asOf: "2026-03-01T00:00:00.000Z",
    });
    expect(context.memories.map((m: Memory) => m.id)).toEqual(["then"]);
    expect(context.profile.stable.map((m: Memory) => m.id)).toEqual(["then"]);
  }, 60_000);

  test("procedures resource keeps current procedures when scheduled ones rank above them", async () => {
    const api = newClient();
    await api.import([
      ...Array.from({ length: 100 }, (_, i) =>
        record(`scheduled-${i}`, {
          type: "procedure",
          importance: 0.9,
          validFrom: FUTURE,
        }),
      ),
      record("proc-live", {
        type: "procedure",
        content: "Run the smoke test.",
      }),
    ]);
    const res = await api.post("/mcp", {
      jsonrpc: "2.0",
      id: 1,
      method: "resources/read",
      params: { uri: "openmemory://procedures" },
    });
    expect(JSON.stringify(res)).toContain("proc-live");
  }, 60_000);

  test("a fact stays recallable until its scheduled replacement starts", async () => {
    const api = newClient();
    const old = await api.remember({
      content: "Office wifi password holder is Lena.",
    });
    await api.patch(`/v1/memories/${old.id}`, {
      content: "Office wifi password holder is Marco.",
      validFrom: FUTURE,
    });
    const asOfNow = await api.search({
      q: "wifi password holder",
      asOf: new Date().toISOString(),
    });
    expect(asOfNow.map((m) => m.id)).toEqual([old.id]);
    const live = await api.search({ q: "wifi password holder" });
    expect(live.map((m) => m.id)).toEqual([old.id]);
  }, 60_000);

  test("an earlier replacement takes over from a scheduled one", async () => {
    const api = newClient();
    const old = await api.remember({ content: "Garage code holder is Lena." });
    const scheduled = await api.patch(`/v1/memories/${old.id}`, {
      content: "Garage code holder is Marco.",
      validFrom: FUTURE,
    });
    const now = await api.patch(`/v1/memories/${scheduled.id}`, {
      content: "Garage code holder is Priya.",
    });
    const live = await api.search({ q: "garage code holder" });
    expect(live.map((m) => m.id)).toEqual([now.id]);
  }, 60_000);

  test("undoing a dream does not bring back a memory the user has since replaced", async () => {
    const api = newClient();
    const first = await api.remember({
      content: "Marta drives the blue delivery van on Mondays.",
    });
    const second = await api.remember({
      content: "Marta drives the blue delivery van on Mondays!",
    });
    const run = await api.dream();
    const merge = run.proposals.find(
      (p: LooseJson) => p.kind === "merge_duplicate",
    );
    expect(merge).toBeDefined();
    const duplicateId = merge.payload.duplicateId;
    expect([first.id, second.id]).toContain(duplicateId);
    await api.post(`/v1/dream/runs/${run.id}/apply`, {
      proposalIds: [merge.id],
    });
    const replacement = await api.patch(`/v1/memories/${duplicateId}`, {
      content: "Marta drives the red truck on Tuesdays.",
    });
    expect(replacement.supersedesId).toBe(duplicateId);
    await api.post(`/v1/dream/runs/${run.id}/revert`, {});
    const row = await api.get(`/v1/memories/${duplicateId}`);
    expect(row).toMatchObject({ status: "superseded", isLatest: false });
  }, 60_000);

  test("applying a dream does not retire a live fact in favour of an expired copy", async () => {
    const api = newClient();
    const live = await api.remember({
      content: "Badge desk opens at seven every weekday morning.",
    });
    await api.remember({
      content: "Badge desk opens at seven every weekday morning.",
      validUntil: PAST,
    });
    const query = { q: "badge desk opens" };
    expect((await api.search(query)).map((m) => m.id)).toEqual([live.id]);
    const run = await api.dream();
    await api.post(`/v1/dream/runs/${run.id}/apply`, {});
    expect(await api.search(query)).toHaveLength(1);
  }, 60_000);

  test("applying a dream does not retire a live fact in favour of a scheduled one", async () => {
    const api = newClient();
    const live = await api.remember({
      content: "Payroll exports run through Workday every Friday.",
      tags: ["payroll"],
    });
    await api.remember({
      content: "Payroll exports switched to Gusto every Friday.",
      tags: ["payroll"],
      validFrom: FUTURE,
    });
    const run = await api.dream();
    await api.post(`/v1/dream/runs/${run.id}/apply`, {});
    expect(
      (await api.search({ q: "payroll exports" })).map((m) => m.id),
    ).toContain(live.id);
  }, 60_000);

  test("applying a dream does not bring back the text of a forgotten source", async () => {
    const api = newClient();
    const secret = await api.remember({
      content: "Rollback drill: vault code is zebra4417.",
      type: "episode",
      tags: ["rollback"],
    });
    for (const n of ["north", "south", "west"]) {
      await api.remember({
        content: `Rollback drill: checked the ${n} region replicas.`,
        type: "episode",
        tags: ["rollback"],
      });
    }
    const run = await api.dream();
    const distill = run.proposals.find(
      (p: LooseJson) => p.kind === "distill_procedure",
    );
    expect(distill?.payload.sourceIds).toContain(secret.id);
    await api.del(`/v1/memories/${secret.id}`);
    expect(await api.search({ q: "zebra4417" })).toEqual([]);
    await api.post(`/v1/dream/runs/${run.id}/apply`, {
      proposalIds: [distill.id],
    });
    expect(
      (await api.search({ q: "zebra4417" })).map((m) => m.content),
    ).toEqual([]);
  }, 60_000);

  test("asOf graph hop survives many newer edges on the same memory", async () => {
    const api = newClient();
    const early = (s: string, t: string, extra = {}) => ({
      sourceId: s,
      targetId: t,
      relationship: "supports",
      weight: 0.7,
      metadata: {},
      createdAt: PAST,
      updatedAt: PAST,
      ...extra,
    });
    await api.import(
      [
        record("hub", { content: "Kestrel launch overview." }),
        record("old-neighbour", { content: "Fuel lines were inspected." }),
        ...Array.from({ length: 40 }, (_, i) =>
          record(`new-${i}`, {
            content: `Unrelated ${i}`,
            createdAt: "2026-06-01T00:00:00.000Z",
            updatedAt: "2026-06-01T00:00:00.000Z",
          }),
        ),
      ],
      [
        early("hub", "old-neighbour"),
        ...Array.from({ length: 40 }, (_, i) =>
          early("hub", `new-${i}`, {
            weight: 0.9,
            createdAt: "2026-06-01T00:00:00.000Z",
            updatedAt: "2026-06-01T00:00:00.000Z",
          }),
        ),
      ],
    );
    const hits = await api.search({
      q: "kestrel launch",
      asOf: "2026-03-01T00:00:00.000Z",
    });
    expect(hits.map((m) => m.id).sort()).toEqual(["hub", "old-neighbour"]);
  }, 60_000);

  test("live graph hop survives many expired neighbours", async () => {
    const api = newClient();
    const e = (t: string, weight: number) => ({
      sourceId: "hub",
      targetId: t,
      relationship: "supports",
      weight,
      metadata: {},
      createdAt: PAST,
      updatedAt: PAST,
    });
    await api.import(
      [
        record("hub", { content: "Kestrel launch overview." }),
        record("valid-neighbour", { content: "Fuel lines were inspected." }),
        ...Array.from({ length: 40 }, (_, i) =>
          record(`gone-${i}`, {
            content: `Unrelated ${i}`,
            validUntil: "2026-02-01T00:00:00.000Z",
          }),
        ),
      ],
      [
        e("valid-neighbour", 0.7),
        ...Array.from({ length: 40 }, (_, i) => e(`gone-${i}`, 0.9)),
      ],
    );
    const hits = await api.search({ q: "kestrel launch" });
    expect(hits.map((m) => m.id).sort()).toEqual(["hub", "valid-neighbour"]);
  }, 60_000);

  test("an ended edge is not followed by a live search", async () => {
    const api = newClient();
    const a = await api.remember({ content: "Kestrel launch overview." });
    const b = await api.remember({ content: "Fuel lines were inspected." });
    await api.post("/v1/graph/edges", {
      sourceId: a.id,
      targetId: b.id,
      relationship: "supports",
      validFrom: PAST,
      validUntil: "2026-02-01T00:00:00.000Z",
    });
    const asOf = await api.search({
      q: "kestrel launch",
      asOf: new Date().toISOString(),
    });
    expect(asOf.map((m) => m.id)).toEqual([a.id]);
    const live = await api.search({ q: "kestrel launch" });
    expect(live.map((m) => m.id)).toEqual([a.id]);
  }, 60_000);
});

describe("Worker with fake semantic providers", () => {
  let worker: LocalWorker;
  beforeAll(async () => {
    worker = await startLocalWorker([
      "--config",
      "test/fixtures/wrangler.semantic.jsonc",
    ]);
  }, 90_000);
  afterAll(async () => {
    await worker?.stop();
  }, 30_000);

  test("expired memories do not use up the vector matches", async () => {
    const api = client(worker as unknown as Fetcher);
    for (let i = 0; i < 6; i += 1) {
      await api.remember({
        content: `Espresso note ${i}`,
        validUntil: new Date(Date.now() - DAY).toISOString(),
      });
    }
    const live = await api.remember({
      content: "Espresso machine descaling happens every March.",
    });
    const wide = await api.search({
      q: "caffeine appliance upkeep",
      limit: 10,
    });
    expect(wide.map((m) => m.id)).toEqual([live.id]);
    const narrow = await api.search({
      q: "caffeine appliance upkeep",
      limit: 1,
    });
    expect(narrow.map((m) => m.id)).toEqual([live.id]);
  }, 60_000);
});

function client(worker: Fetcher) {
  const tenant = `regress-retrieval-${crypto.randomUUID()}`;
  const call = async (
    method: string,
    path: string,
    body?: unknown,
  ): Promise<LooseJson> => {
    const response = await worker.fetch(path, {
      method,
      headers: {
        "x-openmemory-user-id": tenant,
        accept: "application/json, text/event-stream",
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(60_000),
    });
    const text = await response.text();
    if (!response.ok)
      throw new Error(`${method} ${path} ${response.status} ${text}`);
    return JSON.parse(text);
  };
  return {
    get: (path: string) => call("GET", path),
    post: (path: string, body: unknown) => call("POST", path, body),
    patch: (path: string, body: unknown) => call("PATCH", path, body),
    put: (path: string, body: unknown) => call("PUT", path, body),
    del: (path: string) => call("DELETE", path),
    remember: async (body: unknown): Promise<Memory> => {
      const created = await call("POST", "/v1/memories", body);
      return created.memory ?? created;
    },
    search: (body: unknown): Promise<Memory[]> =>
      call("POST", "/v1/search", body),
    dream: () => call("POST", "/v1/dream/analyze", { useAi: false }),
    import: (memories: unknown[], edges: unknown[] = []) =>
      call("POST", "/v1/imports", {
        confirmTenantId: tenant,
        mode: "merge",
        conflictPolicy: "skip",
        export: {
          version: 1,
          exportedAt: new Date().toISOString(),
          memories,
          edges,
        },
      }),
  };
}

function record(id: string, fields: Record<string, unknown> = {}) {
  return {
    id,
    content: id,
    source: "import",
    tags: [],
    metadata: {},
    type: "fact",
    status: "active",
    isLatest: true,
    confidence: 0.8,
    importance: 0.5,
    entityIds: [],
    createdAt: PAST,
    updatedAt: PAST,
    ...fields,
  };
}
