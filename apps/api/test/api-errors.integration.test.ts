import { afterAll, beforeAll, expect, test } from "vitest";
import { type LocalWorker, startLocalWorker } from "./support/local-wrangler";

const REQUEST_ID = /^[\da-f-]{36}$/;

let worker: LocalWorker;

beforeAll(async () => {
  worker = await startLocalWorker(["test/fixtures/session-worker.js"], {
    migrateAuthDb: true,
  });
}, 120_000);

afterAll(async () => {
  await worker?.stop();
}, 30_000);

test.each([
  ["/v1/search", 50],
  ["/v1/recall", 50],
  ["/v1/context", 30],
])(
  "%s enforces its query and limit boundaries",
  async (path, maxLimit) => {
    const tenant = `validation-${crypto.randomUUID()}`;
    const accepted = await send(tenant, "POST", path, {
      q: "x".repeat(4_000),
      limit: maxLimit,
    });
    expect(accepted.status).toBe(200);

    for (const [name, body] of [
      ["empty q", { q: "" }],
      ["missing q", {}],
      ["oversized q", { q: "x".repeat(4_001) }],
      ["zero limit", { q: "query", limit: 0 }],
      ["limit above max", { q: "query", limit: maxLimit + 1 }],
    ] as const) {
      const response = await send(tenant, "POST", path, body);
      expect(response.status, name).toBe(422);
      expect(await response.json(), name).toMatchObject({ type: "validation" });
    }

    const fractional = await send(tenant, "POST", path, {
      q: "query",
      limit: 1.5,
    });
    expect(fractional.status).toBe(400);
    expect(await fractional.json()).toMatchObject({
      error: "invalid_request",
      issues: [{ path: ["limit"] }],
    });
  },
  60_000,
);

test("malformed JSON is rejected without echoing or storing it", async () => {
  const tenant = `malformed-${crypto.randomUUID()}`;
  const marker = `private-${crypto.randomUUID()}`;
  for (const [path, field] of [
    ["/v1/memories", "content"],
    ["/v1/search", "q"],
  ] as const) {
    const response = await send(
      tenant,
      "POST",
      path,
      `{"${field}":"${marker}"`,
    );
    expect(response.status, path).toBe(400);
    expect(response.headers.get("x-openmemory-request-id"), path).toMatch(
      REQUEST_ID,
    );
    expect(await response.text(), path).not.toContain(marker);
  }

  const memories = await send(tenant, "GET", "/v1/memories");
  expect(memories.status).toBe(200);
  expect(await memories.json()).toEqual([]);
}, 60_000);

test("a text/plain search body is not accepted as JSON", async () => {
  const response = await worker.fetch("/v1/search", {
    method: "POST",
    headers: {
      "x-openmemory-user-id": `plain-${crypto.randomUUID()}`,
      "content-type": "text/plain",
    },
    body: JSON.stringify({ q: "query" }),
  });
  expect(response.status).toBe(422);
}, 60_000);

test("unknown and foreign ids are both reported as not found", async () => {
  const owner = `owner-${crypto.randomUUID()}`;
  const other = `other-${crypto.randomUUID()}`;
  const created = await send(owner, "POST", "/v1/memories", {
    content: "Owner memory stays private.",
  });
  expect(created.status).toBe(201);
  const memory = (await created.json()) as { id: string };
  const queued = await send(owner, "POST", "/v1/sources/async", {
    content: "Owner source stays private.",
  });
  expect(queued.status).toBe(202);
  const { sourceId } = (await queued.json()) as { sourceId: string };

  for (const [method, path, body] of [
    ["GET", "/v1/memories/mem_missing"],
    ["PATCH", "/v1/memories/mem_missing", { content: "Overwrite" }],
    ["DELETE", "/v1/memories/mem_missing"],
    ["GET", `/v1/memories/${memory.id}`],
    ["PATCH", `/v1/memories/${memory.id}`, { content: "Overwrite" }],
    ["DELETE", `/v1/memories/${memory.id}`],
    ["GET", "/v1/sources/src_missing"],
    ["GET", `/v1/sources/${sourceId}`],
  ] as const) {
    const response = await send(other, method, path, body);
    expect(response.status, `${method} ${path}`).toBe(404);
    expect(await response.json(), `${method} ${path}`).toEqual({
      error: "not_found",
    });
  }

  const intact = await send(owner, "GET", `/v1/memories/${memory.id}`);
  expect(await intact.json()).toMatchObject({
    content: "Owner memory stays private.",
    status: "active",
  });
  const source = await send(owner, "GET", `/v1/sources/${sourceId}`);
  expect(source.status).toBe(200);
  expect(await source.json()).toMatchObject({ sourceId });
}, 60_000);

/** String bodies are sent verbatim so tests can send malformed JSON. */
function send(
  tenant: string,
  method: string,
  path: string,
  body?: Record<string, unknown> | string,
) {
  return worker.fetch(path, {
    method,
    headers: {
      "x-openmemory-user-id": tenant,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined
      ? {}
      : { body: typeof body === "string" ? body : JSON.stringify(body) }),
  });
}
