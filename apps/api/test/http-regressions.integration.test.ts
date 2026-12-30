import { afterAll, beforeAll, expect, test } from "vitest";
import {
  expectOk,
  getCookieHeader,
  getJson,
  getRedirectUrl,
  pkceChallenge,
  startWorker,
  type WorkerProcess,
} from "./support/local-worker";

const origin = "http://openmemory.test";
const operatorSecret = "operator-secret-for-http-audit-tests";
type Account = {
  user: { id: string };
  plan: string;
  workspace: { id: string; name: string; plan: string; tenantId: string };
  usage: {
    dailyRecalls: number;
    dailyWrites: number;
    dailyExports: number;
    activeMemories: number;
  };
  members: Array<{ id: string; email: string; status: string }>;
};

let worker: WorkerProcess;
beforeAll(async () => {
  worker = await startWorker({
    BETTER_AUTH_URL: origin,
    BETTER_AUTH_SECRET: "test-secret-that-is-long-enough-for-better-auth",
    OPENMEMORY_OPERATOR_SECRET: operatorSecret,
  });
}, 90_000);
afterAll(async () => worker?.stop());

// Reaches loopback but carries a deployed hostname, so local bypasses are off.
function request(
  path: string,
  options: {
    method?: string;
    cookie?: string;
    body?: unknown;
    raw?: string | URLSearchParams;
    headers?: Record<string, string>;
  } = {},
) {
  return worker.fetch(path, {
    method: options.method ?? "GET",
    redirect: "manual",
    headers: {
      host: "openmemory.test",
      "MF-Original-URL": `${origin}${path}`,
      origin,
      "content-type": "application/json",
      ...(options.cookie ? { cookie: options.cookie } : {}),
      ...options.headers,
    },
    ...(options.raw !== undefined
      ? { body: options.raw }
      : options.body === undefined
        ? {}
        : { body: JSON.stringify(options.body) }),
  });
}

async function signUp(name: string) {
  const email = `${name}-${crypto.randomUUID()}@example.com`;
  const response = await request("/api/__test/session", {
    method: "POST",
    body: { name, email },
  });
  await expectOk(response.clone());
  const cookie = getCookieHeader(response);
  return { cookie, email, account: await account(cookie) };
}
const account = async (cookie: string) =>
  getJson<Account>(await request("/v1/account", { cookie }));
async function issueToken(cookie: string, scope: string) {
  const redirectUri = "http://127.0.0.1/callback";
  const { clientId } = await getJson<{ clientId: string }>(
    await request("/v1/oauth/clients", {
      method: "POST",
      cookie,
      body: {
        name: "HTTP audit",
        redirectUris: [redirectUri],
        scopes: ["openid", "memory:read", "memory:write"],
      },
    }),
  );
  const verifier = `openmemory-${crypto.randomUUID()}-${crypto.randomUUID()}`;
  const params = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    scope,
    resource: `${origin}/mcp`,
    prompt: "consent",
    state: "audit",
    code_challenge: await pkceChallenge(verifier),
    code_challenge_method: "S256",
  });
  const consent = await getRedirectUrl(
    await request(`/api/auth/oauth2/authorize?${params}`, {
      cookie,
      headers: { accept: "application/json" },
    }),
  );
  const callback = await getRedirectUrl(
    await request("/api/auth/oauth2/consent", {
      method: "POST",
      cookie,
      headers: { accept: "application/json" },
      body: { accept: true, scope, oauth_query: consent.search.slice(1) },
    }),
  );
  const token = await getJson<{ access_token: string }>(
    await request("/api/auth/oauth2/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      raw: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: clientId,
        code: callback.searchParams.get("code") ?? "",
        redirect_uri: redirectUri,
        code_verifier: verifier,
        resource: `${origin}/mcp`,
      }).toString(),
    }),
  );
  return token.access_token;
}

test("deleting a team keeps the owner's Pro plan", async () => {
  const owner = await signUp("pro-owner");
  await expectOk(
    await request(`/v1/operator/tenants/${owner.account.workspace.id}/plan`, {
      method: "PATCH",
      headers: { "x-openmemory-operator-secret": operatorSecret },
      body: { plan: "pro" },
    }),
  );
  expect((await account(owner.cookie)).plan).toBe("pro");
  await expectOk(
    await request(`/v1/workspaces/${owner.account.workspace.id}`, {
      method: "DELETE",
      cookie: owner.cookie,
      body: {
        confirmWorkspaceId: owner.account.workspace.id,
        confirmName: owner.account.workspace.name,
      },
    }),
  );
  expect((await account(owner.cookie)).plan).toBe("pro");
}, 30_000);

test("a blank workspace or display name is refused", async () => {
  const owner = await signUp("blank-name");
  const statuses = [];
  for (const path of ["/v1/account/workspace", "/v1/account/profile"])
    statuses.push(
      (
        await request(path, {
          method: "PATCH",
          cookie: owner.cookie,
          body: { name: "   " },
        })
      ).status,
    );
  const after = await account(owner.cookie);
  expect({ statuses, workspace: after.workspace.name }).toEqual({
    statuses: [422, 422],
    workspace: owner.account.workspace.name,
  });
}, 30_000);

test("a lens PUT that is not JSON is refused and keeps the saved rules", async () => {
  const owner = await signUp("lens-put");
  const put = (contentType: string) =>
    request("/v1/lenses/work", {
      method: "PUT",
      cookie: owner.cookie,
      raw: JSON.stringify({ includeTags: ["work"] }),
      headers: { "content-type": contentType },
    });
  await expectOk(await put("application/json"));
  // What `curl -X PUT -d '{...}'` sends without a content-type header.
  const status = (await put("application/x-www-form-urlencoded")).status;
  const { lenses } = await getJson<{
    lenses: Array<{ includeTags: string[] }>;
  }>(await request("/v1/lenses", { cookie: owner.cookie }));
  expect({
    refused: status >= 400 && status < 500,
    includeTags: lenses[0]?.includeTags,
  }).toEqual({ refused: true, includeTags: ["work"] });
}, 30_000);

test("a refused shared search costs no daily recall", async () => {
  const owner = await signUp("shared-search");
  const search = (workspaceId: string, body: unknown) =>
    request(`/v1/workspaces/${workspaceId}/search`, {
      method: "POST",
      cookie: owner.cookie,
      body,
    });
  expect((await search("not-mine", { q: "x" })).status).toBe(404);
  expect(
    (await search(owner.account.workspace.id, { q: "x", cursor: "bad" }))
      .status,
  ).toBe(400);
  expect((await account(owner.cookie)).usage.dailyRecalls).toBe(0);
}, 30_000);

test("the bearer scheme is matched without regard to case", async () => {
  const owner = await signUp("bearer-owner");
  const other = await signUp("bearer-other");
  const token = await issueToken(owner.cookie, "openid memory:read");
  const status = async (authorization: string, cookie?: string) =>
    (await request("/v1/memories", { cookie, headers: { authorization } }))
      .status;
  expect(await status(`Bearer ${token}`)).toBe(200);
  expect({
    valid: await status(`bearer ${token}`),
    // An unusable token must never be retried as the cookie's tenant.
    invalidWithCookie: await status("bearer aaa.bbb.ccc", other.cookie),
  }).toEqual({ valid: 200, invalidWithCookie: 401 });
}, 60_000);

test("POST /v1/memories returns the existing memory only with dedupe=true", async () => {
  const { cookie } = await signUp("dedupe");
  const store = async (path: string) => {
    const response = await request(path, {
      method: "POST",
      cookie,
      body: { content: "Kestrel owns billing" },
    });
    const { id } = (await response.json()) as { id: string };
    return { status: response.status, id };
  };
  const first = await store("/v1/memories");
  expect(first.status).toBe(201);
  expect(await store("/v1/memories?dedupe=true")).toEqual({
    status: 200,
    id: first.id,
  });
  const copy = await store("/v1/memories");
  expect(copy.status).toBe(201);
  expect(copy.id).not.toBe(first.id);
});
