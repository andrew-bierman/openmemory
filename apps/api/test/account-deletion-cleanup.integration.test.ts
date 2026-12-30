import { afterAll, beforeAll, expect, test } from "vitest";
import {
  expectOk,
  getCookieHeader,
  getJson,
  startWorker,
  type WorkerProcess,
} from "./support/local-worker";

let worker: WorkerProcess;

beforeAll(async () => {
  worker = await startWorker({
    BETTER_AUTH_SECRET: "test-secret-that-is-long-enough-for-better-auth",
    OPENMEMORY_RATE_LIMIT_PER_MINUTE: "10000",
  });
}, 180_000);

afterAll(async () => {
  await worker?.stop();
}, 30_000);

type Cleanup = {
  prefix: string;
  attempted: number;
  deleted: number;
  failed: number;
  error?: string;
};

type Account = {
  user: { id: string; email: string };
  workspace: { tenantId: string };
};

type DeletionFailure = {
  error: string;
  message: string;
  exports: Cleanup;
  snapshots: Cleanup;
  sandboxesDeleted: number;
};

async function signUp(name: string) {
  const email = `${name}-${crypto.randomUUID()}@example.com`;
  const response = await worker.fetch("/api/__test/session", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name, email }),
  });
  await expectOk(response);
  const cookie = getCookieHeader(response);
  const request = (
    path: string,
    method = "GET",
    body?: unknown,
    extraHeaders: Record<string, string> = {},
  ) =>
    worker.fetch(path, {
      method,
      headers: {
        cookie,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...extraHeaders,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const account = await getJson<Account>(await request("/v1/account"));
  return { email, cookie, request, account };
}

async function failR2Delete(prefix: string, failures = 1) {
  await expectOk(
    await worker.fetch("/api/__test/r2-delete-failure", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prefix, failures }),
    }),
  );
}

async function r2Keys(prefix: string) {
  return (
    await getJson<{ keys: string[] }>(
      await worker.fetch(
        `/api/__test/r2-list?prefix=${encodeURIComponent(prefix)}`,
      ),
    )
  ).keys;
}

async function expectAccountAndMemorySurvive(
  user: Awaited<ReturnType<typeof signUp>>,
  memoryId: string,
) {
  expect((await user.request("/v1/account")).status).toBe(200);
  const memories = await getJson<Array<{ id: string; status: string }>>(
    await user.request("/v1/memories"),
  );
  expect(memories).toContainEqual(
    expect.objectContaining({ id: memoryId, status: "active" }),
  );
}

test("account deletion stops on a failed R2 export delete and succeeds on retry", async () => {
  const user = await signUp("ExportCleanup");
  const { email, account } = user;
  const tenantId = account.workspace.tenantId;
  const memory = await getJson<{ id: string }>(
    await user.request("/v1/memories", "POST", {
      content: "Keep this memory until export cleanup succeeds",
    }),
  );
  const exported = await getJson<{ key: string }>(
    await user.request("/v1/exports", "POST"),
  );
  const prefix = `${tenantId}/exports/`;
  expect(exported.key.startsWith(prefix)).toBe(true);
  expect(await r2Keys(prefix)).toEqual([exported.key]);

  await failR2Delete(prefix);
  const first = await user.request("/v1/account", "DELETE", {
    confirmEmail: email,
    confirmTenantId: tenantId,
  });
  expect(first.status).toBe(500);
  const failed = (await first.json()) as DeletionFailure;
  expect(failed).toMatchObject({
    error: "export_cleanup_failed",
    exports: { prefix, attempted: 1, deleted: 0, failed: 1 },
    snapshots: { failed: 0 },
    sandboxesDeleted: 0,
  });
  expect(failed.exports.failed).toBeGreaterThan(0);
  expect(failed.message).toContain("retry account deletion");
  expect(await r2Keys(prefix)).toEqual([exported.key]);
  await expectAccountAndMemorySurvive(user, memory.id);

  const retried = await user.request("/v1/account", "DELETE", {
    confirmEmail: email,
    confirmTenantId: tenantId,
  });
  expect(retried.status).toBe(200);
  const deleted = (await retried.json()) as {
    graph: { memoriesDeleted: number; exports: Cleanup };
  };
  expect(deleted.graph.memoriesDeleted).toBeGreaterThanOrEqual(1);
  expect(deleted.graph.exports).toMatchObject({
    attempted: 1,
    deleted: 1,
    failed: 0,
  });
  expect(await r2Keys(prefix)).toEqual([]);
  expect((await user.request("/v1/account")).status).toBe(401);
}, 60_000);

test("account deletion stops on a failed R2 snapshot delete and succeeds on retry", async () => {
  const user = await signUp("SnapshotCleanup");
  const { email, account } = user;
  const tenantId = account.workspace.tenantId;
  const memory = await getJson<{ id: string }>(
    await user.request("/v1/memories", "POST", {
      content: "Keep this memory until snapshot cleanup succeeds",
    }),
  );
  await getJson<{ id: string }>(
    await user.request("/v1/snapshots", "POST", { label: "retry snapshot" }),
  );
  const prefix = `${tenantId}/snapshots/`;
  const keys = await r2Keys(prefix);
  expect(keys).toHaveLength(1);

  await failR2Delete(prefix);
  const first = await user.request("/v1/account", "DELETE", {
    confirmEmail: email,
    confirmTenantId: tenantId,
  });
  expect(first.status).toBe(500);
  const failed = (await first.json()) as DeletionFailure;
  expect(failed).toMatchObject({
    error: "export_cleanup_failed",
    snapshots: { prefix, attempted: 1, deleted: 0, failed: 1 },
    exports: { failed: 0 },
    sandboxesDeleted: 0,
  });
  expect(failed.snapshots.failed).toBeGreaterThan(0);
  expect(failed.message).toContain("retry account deletion");
  expect(await r2Keys(prefix)).toEqual(keys);
  await expectAccountAndMemorySurvive(user, memory.id);

  const retried = await user.request("/v1/account", "DELETE", {
    confirmEmail: email,
    confirmTenantId: tenantId,
  });
  expect(retried.status).toBe(200);
  const deleted = (await retried.json()) as {
    graph: { memoriesDeleted: number; snapshots: Cleanup };
  };
  expect(deleted.graph.memoriesDeleted).toBeGreaterThanOrEqual(1);
  expect(deleted.graph.snapshots).toMatchObject({
    attempted: 1,
    deleted: 1,
    failed: 0,
  });
  expect(await r2Keys(prefix)).toEqual([]);
  expect((await user.request("/v1/account")).status).toBe(401);
}, 60_000);
