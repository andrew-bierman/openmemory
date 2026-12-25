import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { deleteAccountControlPlane } from "../src/account";
import { handleOpenMemoryAuthRequest } from "../src/better-auth";
import { authUser, deviceCode, oauthConsent } from "../src/db/schema";
import type { Env } from "../src/env";
import { verifyOAuthAccessToken } from "../src/oauth-access-token";
import { revokeOAuthConnection } from "../src/oauth-connections";

// Better Auth skips its cross-site request check when it sees a test runner.
// Hide it, so these run with the checks a deployed Worker has.
vi.hoisted(() => {
  process.env.NODE_ENV = "";
  process.env.TEST = "";
});

// The device authorization grant (RFC 8628) against real Better Auth on local
// D1, as the CLI drives it: form-encoded, public client, no redirect_uris.
const origin = "https://device.openmemory.test";
const GRANT = "urn:ietf:params:oauth:grant-type:device_code";
const SCOPE = "openid offline_access memory:read";
let mf: {
  getD1Database(name: string): Promise<unknown>;
  dispose(): Promise<void>;
};
let env: Env;
let orm: ReturnType<typeof drizzle>;
let alice = "";
let bob = "";
let clientId = "";
let otp = "";

type Body = Record<string, unknown>;
type Reply = { status: number; body: Body; headers: Headers };

async function send(path: string, init: RequestInit = {}): Promise<Reply> {
  const response = await handleOpenMemoryAuthRequest(
    env,
    new Request(`${origin}${path}`, init),
  );
  const text = await response.text();
  let body: Body = {};
  try {
    body = JSON.parse(text) as Body;
  } catch {
    // A plain-text 404 has no body to check.
  }
  return { status: response.status, body, headers: response.headers };
}
const form = (path: string, fields: Record<string, string> | string) =>
  send(`/api/auth${path}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields).toString(),
  });
const post = (path: string, body: unknown, cookie = "") =>
  send(`/api/auth${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin,
      ...(cookie ? { cookie } : {}),
    },
    body: JSON.stringify(body),
  });
const lookUp = (userCode: string, cookie = "") =>
  send(`/api/auth/device?user_code=${userCode}`, {
    headers: cookie ? { cookie } : {},
  });

async function signIn(email: string) {
  await post("/email-otp/send-verification-otp", { email, type: "sign-in" });
  const reply = await post("/sign-in/email-otp", { email, otp });
  expect(reply.status).toBe(200);
  return (reply.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
}
async function register() {
  const reply = await post("/oauth2/register", {
    client_name: "OpenMemory CLI",
    grant_types: [GRANT, "refresh_token"],
    response_types: [],
    token_endpoint_auth_method: "none",
    scope: SCOPE,
  });
  expect(reply.status, JSON.stringify(reply.body)).toBe(201);
  return String(reply.body.client_id);
}
async function start(client = clientId, scope = SCOPE) {
  const reply = await form("/device/code", {
    client_id: client,
    scope,
    resource: `${origin}/mcp`,
  });
  expect(reply.status, JSON.stringify(reply.body)).toBe(200);
  return {
    device: String(reply.body.device_code),
    user: String(reply.body.user_code),
    body: reply.body,
  };
}
const redeem = (device: string, client = clientId) =>
  form("/oauth2/token", {
    grant_type: GRANT,
    device_code: device,
    client_id: client,
    resource: `${origin}/mcp`,
  });
const refresh = (token: unknown, client = clientId) =>
  form("/oauth2/token", {
    grant_type: "refresh_token",
    refresh_token: String(token),
    client_id: client,
    resource: `${origin}/mcp`,
  });
/** Moves the clock back on a code instead of waiting for it. */
const age = (device: string, set: Partial<typeof deviceCode.$inferInsert>) =>
  orm.update(deviceCode).set(set).where(eq(deviceCode.deviceCode, device));
const notPolled = (device: string) => age(device, { lastPolledAt: null });
const row = async (device: string) =>
  (
    await orm.select().from(deviceCode).where(eq(deviceCode.deviceCode, device))
  )[0];
const consentsOf = (client: string) =>
  orm.select().from(oauthConsent).where(eq(oauthConsent.clientId, client));
async function approve(userCode: string, cookie = alice) {
  expect((await lookUp(userCode, cookie)).status).toBe(200);
  return post("/device/approve", { userCode }, cookie);
}
const verify = (token: unknown) =>
  verifyOAuthAccessToken(env, String(token), {
    issuer: `${origin}/api/auth`,
    audience: `${origin}/mcp`,
  });
const disconnect = (client: string, cookie = alice) =>
  revokeOAuthConnection(
    env,
    new Request(`${origin}/v1/oauth/connections/${client}`, {
      method: "DELETE",
      headers: { cookie },
    }),
    client,
  );

beforeAll(async () => {
  const moduleName = "miniflare";
  const { Miniflare } = await import(moduleName);
  mf = new Miniflare({
    modules: true,
    script: "export default { fetch(){return new Response('local fixture')} }",
    d1Databases: ["AUTH_DB"],
  });
  const db = (await mf.getD1Database("AUTH_DB")) as unknown as NonNullable<
    Env["AUTH_DB"]
  >;
  const directory = resolve(import.meta.dirname, "../drizzle");
  for (const name of (await readdir(directory))
    .filter((name) => name.endsWith(".sql"))
    .sort()) {
    const sql = await readFile(resolve(directory, name), "utf8");
    await db.exec(sql.replace(/--[^\n]*/g, "").replace(/\n/g, " "));
  }
  orm = drizzle(db);
  env = {
    AUTH_DB: db,
    BETTER_AUTH_URL: origin,
    BETTER_AUTH_SECRET: "local-test-device-secret-with-sufficient-entropy",
    EMAIL_FROM: "login@biermancollective.com",
    EMAIL_MODE: "production",
    EMAIL: {
      send: async (message: { text: string }) => {
        otp = message.text.match(/\b\d{6}\b/)?.[0] ?? "";
        return { messageId: "<msg-1@biermancollective.com>" };
      },
    },
  } as unknown as Env;
  alice = await signIn("alice@example.test");
  bob = await signIn("bob@example.test");
  clientId = await register();
}, 120_000);
afterAll(async () => {
  await mf?.dispose();
});

describe("device sign-in", () => {
  test("discovery advertises the endpoint and the grant", async () => {
    const { body } = await send(
      "/.well-known/oauth-authorization-server/api/auth",
    );
    expect(body.device_authorization_endpoint).toBe(
      `${origin}/api/auth/device/code`,
    );
    expect(body.grant_types_supported).toContain(GRANT);
    expect(body.grant_types_supported).toContain("authorization_code");
  });

  test("goes from code to a working token that refreshes", async () => {
    const client = await register();
    const code = await start(client);
    expect(code.body).toMatchObject({
      verification_uri: `${origin}/device`,
      verification_uri_complete: `${origin}/device?user_code=${code.user}`,
      expires_in: 600,
      interval: 5,
    });
    expect(await redeem(code.device, client)).toMatchObject({
      status: 400,
      body: { error: "authorization_pending" },
    });
    const review = await lookUp(code.user, alice);
    expect(review.body).toMatchObject({
      status: "pending",
      client_id: client,
      scope: SCOPE,
      resource: `${origin}/mcp`,
    });
    // The page shows the code in groups; either form is accepted.
    const typed =
      `${code.user.slice(0, 4)}-${code.user.slice(4)}`.toLowerCase();
    expect(
      await post("/device/approve", { userCode: typed }, alice),
    ).toMatchObject({ status: 200, body: { success: true } });

    await notPolled(code.device);
    const issued = await redeem(code.device, client);
    expect(issued.status, JSON.stringify(issued.body)).toBe(200);
    expect(issued.body).toMatchObject({ token_type: "Bearer", scope: SCOPE });
    const verified = await verify(issued.body.access_token);
    expect(verified).toMatchObject({ ok: true });
    if (verified.ok) {
      const [consent] = await consentsOf(client);
      expect(verified.payload).toMatchObject({
        azp: client,
        tenantId: consent?.userId,
        grantId: consent?.id,
        grantVersion: consent?.grantVersion,
      });
    }

    const rotated = await refresh(issued.body.refresh_token, client);
    expect(rotated.status, JSON.stringify(rotated.body)).toBe(200);
    expect(rotated.body.refresh_token).toBeTruthy();
    expect(rotated.body.refresh_token).not.toBe(issued.body.refresh_token);
    expect(await verify(rotated.body.access_token)).toMatchObject({ ok: true });

    // Single use.
    expect(await redeem(code.device, client)).toMatchObject({
      status: 400,
      body: { error: "invalid_grant" },
    });
  });

  test("redeems once when two polls race", async () => {
    const code = await start();
    expect((await approve(code.user)).status).toBe(200);
    const replies = await Promise.all([
      redeem(code.device),
      redeem(code.device),
    ]);
    expect(replies.filter((reply) => reply.status === 200)).toHaveLength(1);
  });

  test("asks a client that polls too fast to slow down", async () => {
    const code = await start();
    await redeem(code.device);
    expect(await redeem(code.device)).toMatchObject({
      status: 400,
      body: { error: "slow_down" },
    });
  });

  test("reports a denial", async () => {
    const client = await register();
    const code = await start(client);
    await lookUp(code.user, alice);
    expect(
      (await post("/device/deny", { userCode: code.user }, alice)).status,
    ).toBe(200);
    expect(await consentsOf(client)).toEqual([]);
    expect(await redeem(code.device, client)).toMatchObject({
      status: 400,
      body: { error: "access_denied" },
    });
  });

  test("an expired code can be neither approved nor redeemed", async () => {
    const client = await register();
    const code = await start(client);
    await lookUp(code.user, alice);
    await age(code.device, { expiresAt: new Date(Date.now() - 5_000) });
    expect(
      await post("/device/approve", { userCode: code.user }, alice),
    ).toMatchObject({ status: 400, body: { error: "expired_token" } });
    expect(await consentsOf(client)).toEqual([]);
    // Another request must not turn this answer into invalid_grant.
    await start();
    expect(await redeem(code.device, client)).toMatchObject({
      status: 400,
      body: { error: "expired_token" },
    });
  });

  test("a new request clears out long-expired codes", async () => {
    const old = await start();
    await age(old.device, { expiresAt: new Date(Date.now() - 11 * 60_000) });
    await start();
    expect(await row(old.device)).toBeUndefined();
  });

  test("another client cannot redeem the code", async () => {
    const other = await register();
    const code = await start();
    await approve(code.user);
    expect(await redeem(code.device, other)).toMatchObject({
      status: 400,
      body: { error: "invalid_grant" },
    });
    expect((await redeem(code.device)).status).toBe(200);
  });
});

describe("who may approve", () => {
  test("not a signed-out caller", async () => {
    const client = await register();
    const code = await start(client);
    const seen = await lookUp(code.user);
    expect(seen.body).toEqual({ user_code: code.user, status: "pending" });
    expect(
      await post("/device/approve", { userCode: code.user }),
    ).toMatchObject({ status: 401, body: { error: "unauthorized" } });
    expect(await consentsOf(client)).toEqual([]);
  });

  test("not a user other than the one who opened it", async () => {
    const client = await register();
    const code = await start(client);
    await lookUp(code.user, alice);
    expect((await lookUp(code.user, bob)).body).toEqual({
      user_code: code.user,
      status: "pending",
    });
    expect(
      await post("/device/approve", { userCode: code.user }, bob),
    ).toMatchObject({ status: 403, body: { error: "access_denied" } });
    expect(await consentsOf(client)).toEqual([]);
    expect((await row(code.device))?.status).toBe("pending");
  });

  test("not before the code was looked up", async () => {
    const client = await register();
    const code = await start(client);
    expect(
      await post("/device/approve", { userCode: code.user }, alice),
    ).toMatchObject({ status: 400, body: { error: "invalid_request" } });
    expect(await consentsOf(client)).toEqual([]);
  });

  test("not twice", async () => {
    const code = await start();
    await approve(code.user);
    expect(
      await post("/device/approve", { userCode: code.user }, alice),
    ).toMatchObject({ status: 400, body: { error: "invalid_request" } });
  });

  test("a page on another site cannot approve with the user's cookie", async () => {
    const code = await start();
    await lookUp(code.user, alice);
    const reply = await send("/api/auth/device/approve", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://attacker.example",
        cookie: alice,
      },
      body: JSON.stringify({ userCode: code.user }),
    });
    expect(reply.status).toBe(403);
    expect((await row(code.device))?.status).toBe("pending");
  });
});

describe("the grant behind an approval", () => {
  test("is widened when needed and otherwise left alone", async () => {
    const client = await register();
    await approve((await start(client, "openid memory:read")).user);
    const [first] = await consentsOf(client);
    expect(JSON.parse(first?.scopes ?? "")).toEqual(["openid", "memory:read"]);

    await approve((await start(client, "memory:read")).user);
    expect(await consentsOf(client)).toEqual([first]);

    const wider = await start(client, "memory:read memory:write");
    await approve(wider.user);
    const [second, ...rest] = await consentsOf(client);
    expect(rest).toEqual([]);
    expect(second?.id).toBe(first?.id);
    expect(second?.grantVersion).not.toBe(first?.grantVersion);
    expect(JSON.parse(second?.scopes ?? "")).toEqual([
      "openid",
      "memory:read",
      "memory:write",
    ]);
    const issued = await redeem(wider.device, client);
    expect(issued.body.scope).toBe("memory:read memory:write");
    expect(await verify(issued.body.access_token)).toMatchObject({ ok: true });
  });

  test("is one row when two codes are approved at once", async () => {
    const client = await register();
    const codes = [await start(client), await start(client)];
    for (const code of codes) await lookUp(code.user, alice);
    const replies = await Promise.all(
      codes.map((code) =>
        post("/device/approve", { userCode: code.user }, alice),
      ),
    );
    expect(replies.map((reply) => reply.status)).toEqual([200, 200]);
    expect(await consentsOf(client)).toHaveLength(1);
    for (const code of codes)
      expect((await redeem(code.device, client)).status).toBe(200);
  });

  test("disconnecting before redemption stops the code", async () => {
    const client = await register();
    const code = await start(client);
    await approve(code.user);
    expect(await disconnect(client)).toMatchObject({ status: 200 });
    expect(await row(code.device)).toBeUndefined();
    expect(await redeem(code.device, client)).toMatchObject({
      status: 400,
      body: { error: "invalid_grant" },
    });
  });

  test.each([
    [
      "the consent is gone",
      (client: string) =>
        orm.delete(oauthConsent).where(eq(oauthConsent.clientId, client)),
    ],
    [
      "the consent was replaced",
      async (client: string) => {
        const [old] = await consentsOf(client);
        if (!old) throw new Error("no consent");
        await orm.delete(oauthConsent).where(eq(oauthConsent.id, old.id));
        await orm.insert(oauthConsent).values({ ...old, id: "replacement" });
      },
    ],
    [
      "its scopes changed",
      (client: string) =>
        orm
          .update(oauthConsent)
          .set({ scopes: '["openid"]' })
          .where(eq(oauthConsent.clientId, client)),
    ],
    [
      "the code was never bound",
      (client: string) =>
        orm
          .update(deviceCode)
          .set({ grantId: null, grantVersion: null })
          .where(eq(deviceCode.oauthClientId, client)),
    ],
  ])("refuses the code when %s", async (_name, change) => {
    const client = await register();
    const code = await start(client);
    await approve(code.user);
    await change(client);
    const reply = await redeem(code.device, client);
    expect(reply).toMatchObject({
      status: 400,
      body: { error: "invalid_grant" },
    });
    expect(reply.body.access_token).toBeUndefined();
  });

  test("disconnecting after redemption ends the tokens", async () => {
    const client = await register();
    const code = await start(client);
    await approve(code.user);
    const issued = await redeem(code.device, client);
    expect(await verify(issued.body.access_token)).toMatchObject({ ok: true });
    await disconnect(client);
    expect(await verify(issued.body.access_token)).toEqual({
      ok: false,
      reason: "inactive_grant",
    });
    expect(await refresh(issued.body.refresh_token, client)).toMatchObject({
      status: 400,
      body: { error: "invalid_grant" },
    });
  });

  test("disconnecting leaves another user's code alone", async () => {
    const client = await register();
    const mine = await start(client);
    const theirs = await start(client);
    await approve(mine.user);
    await approve(theirs.user, bob);
    await disconnect(client);
    expect((await redeem(theirs.device, client)).status).toBe(200);
    const left = await orm
      .select()
      .from(deviceCode)
      .where(
        and(
          eq(deviceCode.oauthClientId, client),
          eq(deviceCode.deviceCode, mine.device),
        ),
      );
    expect(left).toEqual([]);
  });
});

describe("codes held by an account", () => {
  const holdCode = async (email: string, emailVerified: boolean) => {
    const id = crypto.randomUUID();
    const now = new Date();
    await orm.insert(authUser).values({
      id,
      name: email,
      email,
      emailVerified,
      createdAt: now,
      updatedAt: now,
    });
    const code = await start();
    await age(code.device, { userId: id });
    return code;
  };

  test("go when the owner of the address claims an unverified account", async () => {
    const code = await holdCode("claimed@example.test", false);
    await signIn("claimed@example.test");
    expect(await row(code.device)).toBeUndefined();
  });

  test("go when the account is deleted", async () => {
    const code = await holdCode("leaving@example.test", true);
    const cookie = await signIn("leaving@example.test");
    const userId = (await row(code.device))?.userId ?? "";
    const result = await deleteAccountControlPlane(
      env,
      new Request(`${origin}/v1/account`, {
        method: "DELETE",
        headers: { cookie },
      }),
      {
        confirmEmail: "leaving@example.test",
        confirmTenantId: userId,
        tenantId: userId,
      },
    );
    expect(result.status).toBe(200);
    expect(await row(code.device)).toBeUndefined();
  });
});

describe("requests that are refused", () => {
  test.each([
    ["form", "a value", { user_id: "victim" }],
    ["form", "an empty value", { user_id: "" }],
    ["json", "a value", { user_id: "victim" }],
  ])("user_id in %s with %s", async (kind, _value, extra) => {
    const fields = { client_id: clientId, scope: SCOPE, ...extra };
    const reply = await (kind === "form"
      ? form("/device/code", fields)
      : post("/device/code", fields));
    expect(reply).toMatchObject({
      status: 400,
      body: { error: "invalid_request" },
    });
  });

  test("a repeated user_id", async () => {
    expect(
      await form(
        "/device/code",
        `client_id=${clientId}&scope=openid&user_id=victim&user_id=`,
      ),
    ).toMatchObject({ status: 400, body: { error: "invalid_request" } });
  });

  test.each([
    ["missing", {}],
    ["blank", { scope: "  " }],
    ["not offered", { scope: "memory:read admin" }],
  ])("a scope that is %s", async (_name, extra) => {
    expect(
      await form("/device/code", { client_id: clientId, ...extra }),
    ).toMatchObject({ status: 400, body: { error: "invalid_scope" } });
  });

  test("an unknown client, and one without the device grant", async () => {
    expect(
      await form("/device/code", { client_id: "nobody", scope: SCOPE }),
    ).toMatchObject({ status: 400, body: { error: "invalid_client" } });
    const web = await post("/oauth2/register", {
      client_name: "Browser client",
      redirect_uris: ["http://127.0.0.1:3000/callback"],
      token_endpoint_auth_method: "none",
    });
    expect(web.status).toBe(201);
    expect(
      await form("/device/code", {
        client_id: String(web.body.client_id),
        scope: SCOPE,
      }),
    ).toMatchObject({ status: 400, body: { error: "unauthorized_client" } });
  });

  test("a resource this server does not have", async () => {
    expect(
      await form("/device/code", {
        client_id: clientId,
        scope: SCOPE,
        resource: "https://elsewhere.example/mcp",
      }),
    ).toMatchObject({ status: 400, body: { error: "invalid_target" } });
  });

  test("POST /device/token, which would mint a session", async () => {
    const code = await start();
    await approve(code.user);
    const reply = await post("/device/token", {
      grant_type: GRANT,
      device_code: code.device,
      client_id: clientId,
    });
    expect(reply.status).toBe(404);
    expect((await redeem(code.device)).status).toBe(200);
  });

  // The rate limit matches exact paths, so no other spelling may reach them.
  test.each(["/device/code/", "//device/code", "/device%2Fcode"])(
    "POST %s",
    async (path) => {
      expect(
        (await form(path, { client_id: clientId, scope: SCOPE })).status,
      ).toBe(404);
    },
  );
});
