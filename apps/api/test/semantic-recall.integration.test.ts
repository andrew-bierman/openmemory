import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import {
  PROVIDER_ERROR_TEXT,
  type ProviderMode,
} from "./support/fake-semantic-providers";
import { type LocalWorker, startLocalWorker } from "./support/local-wrangler";

const CONTENT = "Espresso machine descaling happens every March.";
// Shares a concept with CONTENT in the fake embedding space, but no words.
const SEMANTIC_QUERY = "caffeine appliance upkeep";
// Same concept, never searched before the provider fails, so not cached.
const UNSEEN_SEMANTIC_QUERY = "caffeine gadget upkeep";
const KEYWORD_QUERY = "machine descaling";

type Repair = {
  errorSample: Array<{ vectorId: string; error: string }>;
};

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

beforeEach(async () => {
  await setProviders({ ai: "ok", vectorize: "ok" });
});

test("recalls a memory over HTTP that shares no words with the query", async () => {
  const tenant = `semantic-${crypto.randomUUID()}`;
  const memory = await remember(tenant, CONTENT);
  await remember(tenant, "The quarterly report is due on Friday.");

  for (const path of ["/v1/search", "/v1/recall"]) {
    const response = await post(tenant, path, { q: SEMANTIC_QUERY });
    expect(response.status, path).toBe(200);
    expect(await response.json(), path).toMatchObject([
      { id: memory.id, reason: "semantic" },
    ]);
  }
  const context = await post(tenant, "/v1/context", { q: SEMANTIC_QUERY });
  expect(context.status).toBe(200);
  expect(await context.json()).toMatchObject({
    memories: [{ id: memory.id, reason: "semantic" }],
  });
}, 60_000);

test.each(["ai", "vectorize"] as const)(
  "serves keyword recall without provider details when %s fails",
  async (provider) => {
    const tenant = `fallback-${crypto.randomUUID()}`;
    const memory = await remember(tenant, CONTENT);
    const healthy = await post(tenant, "/v1/search", { q: SEMANTIC_QUERY });
    expect(await healthy.json()).toHaveLength(1);

    await setProviders({ [provider]: "fail" });

    const semantic = await post(tenant, "/v1/search", {
      q: UNSEEN_SEMANTIC_QUERY,
    });
    expect(semantic.status).toBe(200);
    expect(await semantic.json()).toEqual([]);

    // A repeated query needs Vectorize but no new embedding.
    const repeated = await post(tenant, "/v1/search", { q: SEMANTIC_QUERY });
    expect(repeated.status).toBe(200);
    expect(await repeated.json()).toHaveLength(provider === "ai" ? 1 : 0);

    const keyword = await post(tenant, "/v1/search", { q: KEYWORD_QUERY });
    expect(keyword.status).toBe(200);
    const body = await keyword.text();
    expect(JSON.parse(body)).toMatchObject([
      { id: memory.id, reason: "keyword" },
    ]);
    expect(body).not.toContain(PROVIDER_ERROR_TEXT);
  },
  60_000,
);

test("index repair reports sanitised failures and recovers once Workers AI does", async () => {
  const tenant = `repair-${crypto.randomUUID()}`;
  await setProviders({ ai: "fail" });
  const total = 6;
  for (let index = 0; index < total; index += 1) {
    await remember(tenant, `${CONTENT} Reminder ${index}.`);
  }

  const failed = await post(tenant, "/v1/index/repair");
  expect(failed.status).toBe(202);
  const failedBody = await failed.text();
  expect(failedBody).not.toContain(PROVIDER_ERROR_TEXT);
  const failure = JSON.parse(failedBody) as Repair;
  expect(failure).toMatchObject({
    attempted: total,
    indexed: 0,
    failed: total,
    skipped: 0,
    semanticIndex: { status: "needs_repair", repairRecommended: true },
  });
  expect(failure.errorSample).toHaveLength(5);
  for (const sample of failure.errorSample) {
    expect(sample).toEqual({
      vectorId: expect.any(String),
      error: "semantic_index_failed",
    });
  }

  await setProviders({ ai: "ok" });

  const repaired = await post(tenant, "/v1/index/repair");
  expect(repaired.status).toBe(202);
  expect(await repaired.json()).toMatchObject({
    attempted: total,
    indexed: total,
    failed: 0,
    errorSample: [],
    semanticIndex: { status: "current", repairRecommended: false },
  });
  const readiness = await worker.fetch("/v1/readiness", {
    headers: { "x-openmemory-user-id": tenant },
  });
  expect(readiness.status).toBe(200);
  expect(await readiness.json()).toMatchObject({
    semanticIndex: { status: "current", expectedVectors: total },
  });
  const recalled = await post(tenant, "/v1/search", { q: SEMANTIC_QUERY });
  expect(await recalled.json()).toHaveLength(total);
}, 60_000);

async function setProviders(
  modes: Partial<Record<"ai" | "vectorize", ProviderMode>>,
) {
  const response = await worker.fetch("/api/__test/providers", {
    method: "POST",
    body: JSON.stringify(modes),
  });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject(modes);
}

async function remember(tenant: string, content: string) {
  const response = await post(tenant, "/v1/memories", { content });
  expect(response.status).toBe(201);
  return (await response.json()) as { id: string };
}

function post(tenant: string, path: string, body?: Record<string, unknown>) {
  return worker.fetch(path, {
    method: "POST",
    headers: {
      "x-openmemory-user-id": tenant,
      ...(body ? { "content-type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}
