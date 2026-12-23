import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  expectOk,
  getCookieHeader,
  getJson,
  getRedirectUrl,
  pkceChallenge,
  startWorker,
  type WorkerProcess,
} from "./support/local-worker";

// Each worker allows 10 sign-ins per 15 minutes, because the fixture pins one
// client IP. The HTTP worker below uses 9 of them and the HTTPS worker uses 8.
const authSecret = "test-secret-that-is-long-enough-for-better-auth";
const operatorSecret = "operator-secret-for-auth-boundary-tests";
const requestUrlOrigin = "http://openmemory.test";
const evilOrigin = "https://evil.example";

type RequestOptions = {
  method?: string;
  cookie?: string;
  body?: unknown;
  origin?: string;
  headers?: Record<string, string>;
};
type Account = {
  user: { id: string; email: string };
  workspace: { id: string; name: string; plan: string; tenantId: string };
};
type Member = { id: string; userId: string; role: string; status: string };
type Memory = { id: string; content: string };
type Invitation = { invitationId: string; token: string };

// Requests reach loopback but carry a deployed hostname, so the worker's
// localhost conveniences (header tenants, local origins) are switched off.
function deployedClient(worker: WorkerProcess, trustedOrigin: string) {
  const request = (path: string, options: RequestOptions = {}) =>
    worker.fetch(path, {
      method: options.method ?? "GET",
      headers: {
        host: "openmemory.test",
        "MF-Original-URL": `${requestUrlOrigin}${path}`,
        origin: options.origin ?? trustedOrigin,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...(options.cookie ? { cookie: options.cookie } : {}),
        ...options.headers,
      },
      ...(options.body === undefined
        ? {}
        : { body: JSON.stringify(options.body) }),
      redirect: "manual",
    });
  const signIn = async (email: string) => {
    const response = await request("/api/__test/session", {
      method: "POST",
      body: { name: "Boundary User", email },
    });
    await expectOk(response.clone());
    const { token } = (await response.json()) as { token: string };
    return {
      cookie: getCookieHeader(response),
      setCookies: response.headers.getSetCookie(),
      token,
    };
  };
  const account = async (cookie: string) =>
    getJson<Account>(await request("/v1/account", { cookie }));
  const signUp = async (name: string) => {
    const session = await signIn(uniqueEmail(name));
    return { ...session, account: await account(session.cookie) };
  };
  const remember = async (cookie: string, content: string) =>
    getJson<Memory>(
      await request("/v1/memories", {
        method: "POST",
        cookie,
        body: { content },
      }),
    );
  const memories = async (cookie: string) =>
    (await getJson<Memory[]>(await request("/v1/memories", { cookie }))).map(
      ({ id, content }) => ({ id, content }),
    );
  const expectSignedOut = async (cookie: string) => {
    await expectError(
      await request("/v1/account", { cookie }),
      401,
      "unauthorized",
    );
    const session = await request("/api/auth/get-session", { cookie });
    expect(session.status).toBe(200);
    expect(await session.json()).toBeNull();
    // With the session gone, nothing else in the request names a tenant.
    await expectError(
      await request("/v1/memories", {
        method: "POST",
        cookie,
        body: { content: "Written with a dead session" },
      }),
      401,
      "header_tenant_disabled",
    );
  };
  return {
    account,
    expectSignedOut,
    memories,
    remember,
    request,
    signIn,
    signUp,
  };
}
type Client = ReturnType<typeof deployedClient>;

function uniqueEmail(name: string) {
  return `${name}-${crypto.randomUUID()}@example.com`;
}

async function expectError(response: Response, status: number, error: string) {
  expect({ status: response.status, body: await response.json() }).toEqual({
    status,
    body: expect.objectContaining({ error }),
  });
}

function sessionCookieParts(setCookies: string[], name: string) {
  const cookie = setCookies.find((value) => value.startsWith(`${name}=`));
  expect(cookie, `Set-Cookie for ${name}`).toBeDefined();
  return (cookie ?? "").split(/;\s*/).slice(1);
}

describe("plain HTTP deployment", () => {
  let worker: WorkerProcess;
  let client: Client;

  beforeAll(async () => {
    worker = await startWorker({
      BETTER_AUTH_URL: requestUrlOrigin,
      BETTER_AUTH_SECRET: authSecret,
      OPENMEMORY_OPERATOR_SECRET: operatorSecret,
    });
    client = deployedClient(worker, requestUrlOrigin);
  }, 90_000);
  afterAll(async () => {
    await worker?.stop();
  }, 30_000);

  test("session cookie is HttpOnly and SameSite=Lax", async () => {
    const { setCookies } = await client.signIn(uniqueEmail("http-cookie"));
    const attributes = sessionCookieParts(
      setCookies,
      "better-auth.session_token",
    );
    expect(attributes).toEqual(
      expect.arrayContaining(["HttpOnly", "SameSite=Lax", "Path=/"]),
    );
    expect(attributes).not.toContain("Secure");
  }, 45_000);

  test("cookie-authenticated mutations reject foreign origins and change nothing", async () => {
    const { request, account, memories } = client;
    const user = await client.signUp("csrf");
    const { cookie } = user;
    const kept = await client.remember(cookie, "Kept across forged requests");
    const oauthClient = await getJson<{ clientId: string }>(
      await request("/v1/oauth/clients", {
        method: "POST",
        cookie,
        body: {
          name: "CSRF target",
          redirectUris: ["http://127.0.0.1/callback"],
          scopes: ["openid", "memory:read"],
        },
      }),
    );
    const createMemory = {
      path: "/v1/memories",
      method: "POST",
      body: { content: "Same-origin write" },
    };
    const renameWorkspace = {
      path: "/v1/account/workspace",
      method: "PATCH",
      body: { name: "Renamed workspace" },
    };
    const disableClient = {
      path: `/v1/oauth/clients/${oauthClient.clientId}`,
      method: "DELETE",
    };
    const deleteAccount = {
      path: "/v1/account",
      method: "DELETE",
      body: {
        confirmEmail: user.account.user.email,
        confirmTenantId: user.account.workspace.tenantId,
      },
    };

    for (const { path, ...options } of [
      createMemory,
      renameWorkspace,
      disableClient,
      deleteAccount,
    ]) {
      await expectError(
        await request(path, { ...options, cookie, origin: evilOrigin }),
        403,
        "invalid_origin",
      );
    }
    await expectError(
      await request(createMemory.path, {
        ...createMemory,
        cookie,
        headers: { "sec-fetch-site": "cross-site" },
      }),
      403,
      "invalid_origin",
    );
    const forgedSignOut = await request("/api/auth/sign-out", {
      method: "POST",
      cookie,
      origin: evilOrigin,
      body: {},
    });
    expect(forgedSignOut.status).toBe(403);
    expect(await forgedSignOut.json()).toMatchObject({
      code: "INVALID_ORIGIN",
    });

    // The session, account, workspace name, memories and client all survived.
    expect(await account(cookie)).toMatchObject({
      user: user.account.user,
      workspace: {
        id: user.account.workspace.id,
        name: user.account.workspace.name,
      },
    });
    expect(await memories(cookie)).toEqual([
      { id: kept.id, content: kept.content },
    ]);
    expect(
      await getJson<unknown[]>(await request("/v1/oauth/clients", { cookie })),
    ).toEqual([
      expect.objectContaining({
        clientId: oauthClient.clientId,
        disabled: false,
      }),
    ]);

    // The same requests succeed from the trusted origin.
    const created = await request(createMemory.path, {
      ...createMemory,
      cookie,
    });
    expect(created.status).toBe(201);
    const renamed = await request(renameWorkspace.path, {
      ...renameWorkspace,
      cookie,
    });
    expect(renamed.status).toBe(200);
    expect((await account(cookie)).workspace.name).toBe("Renamed workspace");
    expect(
      await getJson<unknown>(
        await request(disableClient.path, { ...disableClient, cookie }),
      ),
    ).toEqual({
      clientId: oauthClient.clientId,
      disabled: true,
      revoked: true,
    });
    const deleted = await request(deleteAccount.path, {
      ...deleteAccount,
      cookie,
    });
    expect(deleted.status).toBe(200);
    await client.expectSignedOut(cookie);
  }, 60_000);

  test("team roles are enforced on every member and invitation mutation", async () => {
    const { request } = client;
    const owner = await client.signUp("role-owner");
    const admin = await client.signUp("role-admin");
    const member = await client.signUp("role-member");
    const outsider = await client.signUp("role-outsider");
    const invitee = await client.signUp("role-invitee");
    type User = typeof owner;
    // The free plan's three seats would hide role failures behind quota errors.
    await expectOk(
      await request("/api/__test/pro-email", {
        method: "POST",
        body: { email: owner.account.user.email },
      }),
    );
    const team = `/v1/workspaces/${owner.account.workspace.id}`;
    const ownTeam = `/v1/workspaces/${outsider.account.workspace.id}`;
    const invite = (actor: User, email: string, role: string) =>
      request(`${team}/invitations`, {
        method: "POST",
        cookie: actor.cookie,
        body: { email, role },
      });
    const accept = (actor: User, invitation: Invitation) =>
      request(`/v1/workspace-invitations/${invitation.invitationId}/accept`, {
        method: "POST",
        cookie: actor.cookie,
        body: { token: invitation.token },
      });
    const setRole = (
      actor: User,
      memberId: string,
      role: string,
      path = team,
    ) =>
      request(`${path}/members/${memberId}`, {
        method: "PATCH",
        cookie: actor.cookie,
        body: { role },
      });
    const remove = (actor: User, memberId: string, path = team) =>
      request(`${path}/members/${memberId}`, {
        method: "DELETE",
        cookie: actor.cookie,
      });
    const roster = async () =>
      (
        await getJson<Member[]>(
          await request(`${team}/members`, { cookie: owner.cookie }),
        )
      ).map(({ id, userId, role, status }) => ({ id, userId, role, status }));
    const join = async (user: User, role: string) =>
      (
        await getJson<{ memberId: string }>(
          await accept(
            user,
            await getJson<Invitation>(
              await invite(owner, user.account.user.email, role),
            ),
          ),
        )
      ).memberId;

    const adminId = await join(admin, "admin");
    const memberId = await join(member, "member");
    const before = await roster();
    expect(before).toHaveLength(3);
    const ownerRow = before.find(({ role }) => role === "owner");
    expect(ownerRow?.userId).toBe(owner.account.user.id);
    const ownerId = ownerRow?.id ?? "";
    expect(before).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: adminId, role: "admin" }),
        expect.objectContaining({ id: memberId, role: "member" }),
      ]),
    );

    const newcomer = uniqueEmail("role-newcomer");
    const rejections: Array<{
      name: string;
      send: () => Promise<Response>;
      status: number;
      error: string;
    }> = [
      {
        name: "member promotes themselves",
        send: () => setRole(member, memberId, "admin"),
        status: 403,
        error: "forbidden",
      },
      {
        name: "admin promotes a member",
        send: () => setRole(admin, memberId, "admin"),
        status: 403,
        error: "forbidden",
      },
      {
        name: "admin demotes the owner",
        send: () => setRole(admin, ownerId, "member"),
        status: 403,
        error: "forbidden",
      },
      {
        name: "owner grants the owner role",
        send: () => setRole(owner, memberId, "owner"),
        status: 400,
        error: "invalid_request",
      },
      {
        name: "owner demotes themselves",
        send: () => setRole(owner, ownerId, "member"),
        status: 403,
        error: "owner_member_required",
      },
      {
        name: "owner removes themselves",
        send: () => remove(owner, ownerId),
        status: 403,
        error: "owner_member_required",
      },
      {
        name: "admin removes the owner",
        send: () => remove(admin, ownerId),
        status: 403,
        error: "owner_member_required",
      },
      {
        name: "member removes an admin",
        send: () => remove(member, adminId),
        status: 403,
        error: "owner_member_required",
      },
      {
        name: "admin invites an admin",
        send: () => invite(admin, newcomer, "admin"),
        status: 403,
        error: "forbidden",
      },
      {
        name: "member invites a member",
        send: () => invite(member, newcomer, "member"),
        status: 403,
        error: "forbidden",
      },
      {
        name: "outsider lists members",
        send: () => request(`${team}/members`, { cookie: outsider.cookie }),
        status: 404,
        error: "not_found",
      },
      {
        name: "outsider changes a role",
        send: () => setRole(outsider, memberId, "admin"),
        status: 404,
        error: "not_found",
      },
      {
        name: "outsider removes a member",
        send: () => remove(outsider, memberId),
        status: 404,
        error: "not_found",
      },
      {
        name: "outsider invites someone",
        send: () => invite(outsider, newcomer, "member"),
        status: 404,
        error: "not_found",
      },
      // An owner's authority over one workspace must not reach another's rows.
      {
        name: "outsider changes a foreign member through their own workspace",
        send: () => setRole(outsider, memberId, "admin", ownTeam),
        status: 403,
        error: "owner_member_required",
      },
      {
        name: "outsider removes a foreign member through their own workspace",
        send: () => remove(outsider, memberId, ownTeam),
        status: 403,
        error: "owner_member_required",
      },
    ];
    for (const { name, send, status, error } of rejections) {
      const response = await send();
      expect(
        { status: response.status, body: await response.json() },
        name,
      ).toEqual({ status, body: { error } });
      expect(await roster(), name).toEqual(before);
    }

    // Demotion takes effect on the admin's existing session, and withdraws the
    // authority behind invitations they already sent.
    const inviteeEmail = invitee.account.user.email;
    const adminInvite = await invite(admin, inviteeEmail, "member");
    expect(adminInvite.status).toBe(201);
    const invitation = (await adminInvite.json()) as Invitation;
    await expectOk(await setRole(owner, adminId, "member"));
    await expectError(
      await invite(admin, newcomer, "member"),
      403,
      "forbidden",
    );
    await expectError(await accept(invitee, invitation), 404, "not_found");
    await expectError(
      await request(`${team}/members`, { cookie: invitee.cookie }),
      404,
      "not_found",
    );
    // The refused invitation stays pending; it never became a membership.
    const afterDemotion = await roster();
    expect(afterDemotion).toHaveLength(before.length + 1);
    expect(afterDemotion).toEqual(
      expect.arrayContaining([
        ...before.map((row) =>
          row.id === adminId ? { ...row, role: "member" } : row,
        ),
        {
          id: invitation.invitationId,
          userId: invitee.account.user.id,
          role: "member",
          status: "invited",
        },
      ]),
    );

    // The same invitee can join once the owner sends the invitation.
    const inviteeId = await join(invitee, "member");
    expect(await roster()).toContainEqual({
      id: inviteeId,
      userId: invitee.account.user.id,
      role: "member",
      status: "active",
    });
  }, 90_000);

  test("operator routes ignore user sessions and require the operator secret", async () => {
    const { request, account } = client;
    const user = await client.signUp("operator");
    const workspaceId = user.account.workspace.id;
    const planPath = `/v1/operator/tenants/${workspaceId}/plan`;
    const routes = [
      { path: "/v1/operator/tenants" },
      { path: "/v1/operator/audit" },
      { path: planPath, method: "PATCH", body: { plan: "pro" } },
    ];
    const credentials: Array<Record<string, string>> = [
      {},
      { "x-openmemory-operator-email": user.account.user.email },
      { "x-openmemory-operator-secret": `${operatorSecret}-wrong` },
      { authorization: `Bearer ${operatorSecret}-wrong` },
    ];
    for (const headers of credentials) {
      for (const { path, ...options } of routes) {
        await expectError(
          await request(path, { ...options, cookie: user.cookie, headers }),
          401,
          "operator_unauthorized",
        );
      }
    }
    expect((await account(user.cookie)).workspace.plan).toBe("free");

    const headers = { "x-openmemory-operator-secret": operatorSecret };
    const tenants = await getJson<{ tenants: unknown[] }>(
      await request("/v1/operator/tenants", { headers }),
    );
    // No rejected attempt changed the plan, and none of them left a record.
    expect(tenants.tenants).toContainEqual(
      expect.objectContaining({ workspaceId, plan: "free" }),
    );
    expect(
      await getJson<unknown>(await request("/v1/operator/audit", { headers })),
    ).toMatchObject({ entries: [] });
    expect(
      await getJson<unknown>(
        await request(planPath, {
          method: "PATCH",
          headers,
          body: { plan: "pro" },
        }),
      ),
    ).toMatchObject({ workspaceId, previousPlan: "free", plan: "pro" });
    expect((await account(user.cookie)).workspace.plan).toBe("pro");
  }, 60_000);

  test("MCP rejects writes from a read token and any altered token", async () => {
    const { request, memories } = client;
    const { cookie } = await client.signUp("mcp");
    const kept = await client.remember(
      cookie,
      "Heliotrope lighthouse calibration notes",
    );
    const redirectUri = "http://127.0.0.1/callback";
    // Registered for writes too, so only the token's own scope can refuse them.
    const oauthClient = await getJson<{ clientId: string }>(
      await request("/v1/oauth/clients", {
        method: "POST",
        cookie,
        body: {
          name: "Scope boundary",
          redirectUris: [redirectUri],
          scopes: ["openid", "profile", "memory:read", "memory:write"],
        },
      }),
    );
    const issueToken = async (scope: string) => {
      const verifier = `openmemory-${crypto.randomUUID()}-${crypto.randomUUID()}`;
      const params = new URLSearchParams({
        response_type: "code",
        client_id: oauthClient.clientId,
        redirect_uri: redirectUri,
        scope,
        resource: `${requestUrlOrigin}/mcp`,
        prompt: "consent",
        state: "scope-boundary",
        code_challenge: await pkceChallenge(verifier),
        code_challenge_method: "S256",
      });
      const consent = await getRedirectUrl(
        await request(`/api/auth/oauth2/authorize?${params}`, { cookie }),
      );
      expect(consent.pathname).toBe("/consent");
      const callback = await getRedirectUrl(
        await request("/api/auth/oauth2/consent", {
          method: "POST",
          cookie,
          body: {
            accept: true,
            scope,
            oauth_query: consent.search.slice(1),
          },
        }),
      );
      const code = callback.searchParams.get("code");
      expect(code, callback.toString()).toBeTruthy();
      const tokenPath = "/api/auth/oauth2/token";
      const response = await worker.fetch(tokenPath, {
        method: "POST",
        headers: {
          host: "openmemory.test",
          "MF-Original-URL": `${requestUrlOrigin}${tokenPath}`,
          origin: requestUrlOrigin,
          "content-type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          client_id: oauthClient.clientId,
          code: code ?? "",
          redirect_uri: redirectUri,
          code_verifier: verifier,
          resource: `${requestUrlOrigin}/mcp`,
        }),
      });
      return (await getJson<{ access_token: string }>(response)).access_token;
    };
    const mcp = (bearer: string, body: unknown) =>
      request("/mcp", {
        method: "POST",
        headers: { authorization: `Bearer ${bearer}` },
        body,
      });
    const call = (id: number, name: string, args: Record<string, unknown>) => ({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: { name, arguments: args },
    });
    const recall = call(1, "recall", { query: "heliotrope lighthouse" });
    const remember = call(2, "remember", { content: "Written over MCP" });
    const forget = call(3, "forget", { id: kept.id });
    const unchanged = [{ id: kept.id, content: kept.content }];

    const readToken = await issueToken("openid profile memory:read");
    for (const payload of [remember, forget, [recall, remember]]) {
      const response = await mcp(readToken, payload);
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({
        error: "invalid_scope",
        required_scope: "memory:write",
      });
    }

    const [header, payload, signature = ""] = readToken.split(".");
    // The first signature character carries six real bits, so any swap counts.
    const swapped = signature.startsWith("A") ? "B" : "A";
    const altered = await mcp(
      `${header}.${payload}.${swapped}${signature.slice(1)}`,
      recall,
    );
    expect(altered.status).toBe(401);
    expect(altered.headers.get("www-authenticate")).toBe(
      `Bearer resource_metadata="${requestUrlOrigin}/.well-known/oauth-protected-resource/mcp"`,
    );
    expect(await memories(cookie)).toEqual(unchanged);

    const recalled = await getJson<{ result: unknown }>(
      await mcp(readToken, recall),
    );
    expect(JSON.stringify(recalled.result)).toContain(kept.content);

    // The refused call itself is valid: a write token completes it.
    const writeToken = await issueToken(
      "openid profile memory:read memory:write",
    );
    await expectOk(await mcp(writeToken, remember));
    expect((await memories(cookie)).map(({ content }) => content)).toContain(
      "Written over MCP",
    );
  }, 60_000);
});

describe("HTTPS deployment", () => {
  // Must differ from the request host: wrangler dev rewrites an Origin that
  // matches it to its own http origin, which is rightly untrusted here.
  const httpsOrigin = "https://app.example.test";
  let worker: WorkerProcess;
  let client: Client;

  beforeAll(async () => {
    worker = await startWorker({
      BETTER_AUTH_URL: httpsOrigin,
      BETTER_AUTH_SECRET: authSecret,
    });
    client = deployedClient(worker, httpsOrigin);
  }, 90_000);
  afterAll(async () => {
    await worker?.stop();
  }, 30_000);

  test("session cookie carries the __Secure- prefix and Secure", async () => {
    const { setCookies } = await client.signIn(uniqueEmail("https-cookie"));
    expect(
      sessionCookieParts(setCookies, "__Secure-better-auth.session_token"),
    ).toEqual(
      expect.arrayContaining(["HttpOnly", "SameSite=Lax", "Path=/", "Secure"]),
    );
  }, 45_000);

  test("the local operator email header is refused on a deployed host", async () => {
    // This worker has no operator secret, so only the hostname check stands
    // between the header and operator access.
    await expectError(
      await client.request("/v1/operator/tenants", {
        headers: { "x-openmemory-operator-email": "operator@example.com" },
      }),
      503,
      "operator_not_configured",
    );
  }, 45_000);

  test("signing out kills that session on the server and no other", async () => {
    const email = uniqueEmail("sign-out");
    const first = await client.signIn(email);
    const second = await client.signIn(email);
    await client.remember(first.cookie, "Written before sign-out");
    const before = await client.memories(second.cookie);
    expect(before).toHaveLength(1);

    const signOut = await client.request("/api/auth/sign-out", {
      method: "POST",
      cookie: first.cookie,
      body: {},
    });
    expect(signOut.status).toBe(200);

    await client.expectSignedOut(first.cookie);
    expect((await client.account(second.cookie)).user.email).toBe(email);
    expect(await client.memories(second.cookie)).toEqual(before);
  }, 45_000);

  test("an expired session is rejected everywhere", async () => {
    const email = uniqueEmail("expired");
    const session = await client.signIn(email);
    await client.remember(session.cookie, "Written before expiry");
    const before = await client.memories(session.cookie);
    expect(before).toHaveLength(1);

    await expectOk(
      await client.request("/api/__test/expire-session", {
        method: "POST",
        body: { token: session.token },
      }),
    );
    await client.expectSignedOut(session.cookie);

    const fresh = await client.signIn(email);
    expect(await client.memories(fresh.cookie)).toEqual(before);
  }, 45_000);

  test("revoking sessions only reaches the caller's own", async () => {
    const email = uniqueEmail("revoker");
    const current = await client.signIn(email);
    const other = await client.signIn(email);
    const victim = await client.signIn(uniqueEmail("revoke-victim"));
    const revoke = (path: string, body: unknown) =>
      client.request(`/api/auth/${path}`, {
        method: "POST",
        cookie: current.cookie,
        body,
      });

    // Better Auth answers a foreign token as if it had been revoked, so the
    // victim's session is what shows whether it was.
    await revoke("revoke-session", { token: victim.token });
    await client.account(victim.cookie);

    await expectOk(await revoke("revoke-other-sessions", {}));
    await client.expectSignedOut(other.cookie);
    await client.account(current.cookie);
    await client.account(victim.cookie);

    // The same endpoint does revoke a token the caller owns.
    await expectOk(await revoke("revoke-session", { token: current.token }));
    await client.expectSignedOut(current.cookie);
    await client.account(victim.cookie);
  }, 45_000);
});
