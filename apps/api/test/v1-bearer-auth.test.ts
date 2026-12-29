import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { beforeAll, describe, expect, test, vi } from "vitest";
import type { Env } from "../src/env";
import { classifyV1BearerAccess } from "../src/v1-bearer-access";
import { createLocalMemoryGraph } from "./support/local-memory-graph";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class MockDurableObject {
    protected ctx: unknown;
    protected env: unknown;
    constructor(ctx: unknown, env: unknown) {
      this.ctx = ctx;
      this.env = env;
    }
  },
  WorkflowEntrypoint: class MockWorkflowEntrypoint {
    protected ctx: unknown;
    protected env: unknown;
    constructor(ctx: unknown, env: unknown) {
      this.ctx = ctx;
      this.env = env;
    }
  },
  env: {},
}));

// The MCP transport pulls in workerd-only modules; these tests only exercise
// the REST routes through the worker fetch entrypoint.
vi.mock("agents/mcp", () => ({
  createMcpHandler: () => async () => new Response("unused"),
}));

const { MemoryGraph } = await import("../src/memory-graph");

// Dynamic paths keep Worker-only globals out of the Node test TypeScript project.
const workerModulePath = "../src/" + "index";
const { default: worker, app } = (await import(workerModulePath)) as {
  default: {
    fetch: (request: Request, env: Env, context: unknown) => Promise<Response>;
  };
  app: { routes: Array<{ method: string; path: string }> };
};

const origin = "https://openmemory.test";
const subject = "user-A";
const clientId = "client-A";
const issuedAt = Math.floor(Date.now() / 1000) - 10;
let keys: Awaited<ReturnType<typeof generateKeyPair>>;
let publicKey: string;

beforeAll(async () => {
  keys = await generateKeyPair("EdDSA");
  publicKey = JSON.stringify(await exportJWK(keys.publicKey));
});

// Real signatures, as in mcp-revocation.test.ts; D1 is a local double.
async function token(
  overrides: Record<string, unknown> = {},
  options: {
    audience?: string;
    issuer?: string;
    subject?: string;
    key?: CryptoKey | Uint8Array;
    alg?: string;
  } = {},
) {
  return new SignJWT({
    tenantId: subject,
    grantId: "grant-A",
    grantVersion: "version-A",
    azp: clientId,
    scope: "memory:read",
    ...overrides,
  })
    .setProtectedHeader({ alg: options.alg ?? "EdDSA", kid: "test-key" })
    .setSubject(options.subject ?? subject)
    .setIssuer(options.issuer ?? `${origin}/api/auth`)
    .setAudience(options.audience ?? `${origin}/mcp`)
    .setIssuedAt(issuedAt)
    .setExpirationTime(issuedAt + 3600)
    .sign(options.key ?? keys.privateKey);
}

const sessionCookie = "better-auth.session_token=session-token-1.signature";

const writeToken = () => token({ scope: "memory:read memory:write" });

async function fixture(envOverrides: Partial<Env> = {}) {
  const local = await createLocalMemoryGraph(MemoryGraph);
  const state = { consentExists: true, failing: "" };
  const getGraph = vi.fn((_name: string) => local.graph);
  const env = {
    EMBEDDING_MODEL: "@cf/test/embedding",
    OPENMEMORY_RATE_LIMIT_ENABLED: "false",
    BETTER_AUTH_URL: origin,
    OPENMEMORY_AUTH_ALLOWED_EMAILS: "member@example.test",
    AUTH_DB: {
      prepare(sql: string) {
        if (state.failing && sql.includes(`from "${state.failing}"`)) {
          throw new Error("D1 is down");
        }
        if (sql.includes('from "session"')) {
          return {
            bind: (sessionToken: string) => ({
              // Session columns, then user columns, in schema order.
              raw: async () =>
                sessionToken === "session-token-1"
                  ? [
                      [
                        "session-1",
                        issuedAt + 3600,
                        sessionToken,
                        issuedAt,
                        issuedAt,
                        null,
                        null,
                        "session-user",
                        "session-user",
                        "Session User",
                        "member@example.test",
                        1,
                        null,
                        issuedAt,
                        issuedAt,
                      ],
                    ]
                  : [],
            }),
          };
        }
        if (sql.toLowerCase().includes("email_verified")) {
          return {
            bind: () => ({
              first: async () => ({
                email: "member@example.test",
                email_verified: 1,
              }),
              raw: async () => [["member@example.test", 1]],
            }),
          };
        }
        if (sql.includes('from "jwks"')) {
          return {
            bind() {
              return this;
            },
            raw: async () => [["test-key", publicKey]],
          };
        }
        if (sql.includes('from "oauth_consent"')) {
          return {
            bind: (userId: string, requestedClient: string) => ({
              // Drizzle reads selected fields through `.raw()`; column order is the select order.
              raw: async () =>
                state.consentExists &&
                userId === subject &&
                requestedClient === clientId
                  ? [
                      [
                        "grant-A",
                        "version-A",
                        0,
                        JSON.stringify(["memory:read", "memory:write"]),
                        issuedAt - 1,
                      ],
                    ]
                  : [],
            }),
          };
        }
        // Plan lookups: no pro email, no workspace.
        return { bind: () => ({ raw: async () => [] }) };
      },
    },
    MEMORY_GRAPHS: { idFromName: (name: string) => name, get: getGraph },
    AI: { run: async () => ({ data: [[0.1, 0.2, 0.3]] }) },
    MEMORY_VECTORS: {
      upsert: async () => {},
      query: async () => ({ matches: [] }),
      deleteByIds: async (ids: string[]) => ({ count: ids.length }),
    },
    ...envOverrides,
  } as unknown as Env;

  const send = (
    method: string,
    path: string,
    options: {
      bearer?: string;
      body?: unknown;
      headers?: Record<string, string>;
      base?: string;
    } = {},
  ) =>
    worker.fetch(
      new Request(`${options.base ?? origin}${path}`, {
        method,
        headers: {
          ...(options.bearer
            ? { authorization: `Bearer ${options.bearer}` }
            : {}),
          ...(options.body === undefined
            ? {}
            : { "content-type": "application/json" }),
          ...options.headers,
        },
        ...(options.body === undefined
          ? {}
          : { body: JSON.stringify(options.body) }),
      }),
      env,
      { waitUntil() {}, passThroughOnException() {} },
    );

  return { ...local, env, state, getGraph, send };
}

async function quietly<T>(run: () => Promise<T>) {
  const spies = (["error", "info", "warn"] as const).map((level) =>
    vi.spyOn(console, level).mockImplementation(() => {}),
  );
  try {
    return await run();
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
}

describe("OAuth bearer tokens on /v1 tenant routes", () => {
  test("a read-scoped token resolves its subject's tenant", async () => {
    const f = await fixture();
    const response = await quietly(async () =>
      f.send("GET", "/v1/memories", {
        bearer: await token(),
        // A header tenant never overrides the token, hosted or not.
        headers: { "x-openmemory-user-id": "victim" },
      }),
    );

    expect(response.status).toBe(200);
    expect(f.getGraph).toHaveBeenCalledWith("user-a");
    expect(f.getGraph).not.toHaveBeenCalledWith("victim");
  });

  test("a token issued for the REST resource is accepted too", async () => {
    const f = await fixture();
    const response = await quietly(async () =>
      f.send("GET", "/v1/profile", {
        bearer: await token({}, { audience: origin }),
      }),
    );
    expect(response.status).toBe(200);
  });

  test("readiness names the bearer identity, not a local header", async () => {
    const f = await fixture();
    const response = await quietly(async () =>
      f.send("GET", "/v1/readiness", { bearer: await token() }),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      tenant: {
        id: "user-a",
        source: "oauth-bearer",
        localDevelopment: false,
      },
      auth: { mode: "oauth-bearer" },
      plan: "free",
    });
  });

  test("a token for another audience is refused with a challenge", async () => {
    const f = await fixture();
    const response = await quietly(async () =>
      f.send("GET", "/v1/memories", {
        bearer: await token({}, { audience: "https://elsewhere.test/mcp" }),
      }),
    );

    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain(
      'Bearer error="invalid_token"',
    );
    expect(response.headers.get("x-openmemory-request-id")).toBeTruthy();
    expect(await response.json()).toMatchObject({ error: "unauthorized" });
    expect(f.getGraph).not.toHaveBeenCalled();
  });

  test("a revoked grant is refused, and the cookie or header is not tried instead", async () => {
    const f = await fixture();
    f.state.consentExists = false;
    const bearer = await token();
    for (const base of [origin, "http://localhost:8787"]) {
      const response = await quietly(() =>
        f.send("GET", "/v1/memories", {
          bearer,
          base,
          headers: { "x-openmemory-user-id": "tenant-a" },
        }),
      );
      expect(response.status, base).toBe(401);
      expect(await response.json()).toMatchObject({ error: "unauthorized" });
    }
    expect(f.getGraph).not.toHaveBeenCalled();
  });

  test("an expired token is refused", async () => {
    const f = await fixture();
    const expired = await new SignJWT({
      tenantId: subject,
      grantId: "grant-A",
      grantVersion: "version-A",
      azp: clientId,
      scope: "memory:read",
    })
      .setProtectedHeader({ alg: "EdDSA", kid: "test-key" })
      .setSubject(subject)
      .setIssuer(`${origin}/api/auth`)
      .setAudience(`${origin}/mcp`)
      .setIssuedAt(issuedAt - 7200)
      .setExpirationTime(issuedAt - 3600)
      .sign(keys.privateKey);
    const response = await quietly(() =>
      f.send("GET", "/v1/memories", { bearer: expired }),
    );
    expect(response.status).toBe(401);
  });

  test("a write needs memory:write", async () => {
    const f = await fixture();
    const denied = await quietly(async () =>
      f.send("POST", "/v1/memories", {
        bearer: await token(),
        body: { content: "Bearer write without the scope" },
      }),
    );
    expect(denied.status).toBe(403);
    expect(await denied.json()).toEqual({
      error: "invalid_scope",
      required_scope: "memory:write",
    });
    expect(await f.graph.listMemories()).toEqual([]);

    // No Origin header and no cookie: the session CSRF checks do not apply.
    const allowed = await quietly(async () =>
      f.send("POST", "/v1/memories", {
        bearer: await writeToken(),
        body: { content: "Bearer write with the scope" },
      }),
    );
    expect(allowed.status).toBe(201);
    expect(await f.graph.listMemories()).toHaveLength(1);
  });

  test("a read needs memory:read, even with memory:write", async () => {
    const f = await fixture();
    const response = await quietly(async () =>
      f.send("POST", "/v1/search", {
        bearer: await token({ scope: "memory:write" }),
        body: { q: "anything" },
      }),
    );
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      error: "invalid_scope",
      required_scope: "memory:read",
    });
  });

  test.each([
    ["DELETE", "/v1/tenant", { confirmTenantId: "user-a" }],
    [
      "POST",
      "/v1/imports",
      { confirmTenantId: "user-a", mode: "replace", export: {} },
    ],
    ["POST", "/v1/snapshots/snap_1/restore", { confirmTenantId: "user-a" }],
    ["POST", "/v1/sandboxes", { name: "scratch" }],
    ["GET", "/v1/sandboxes", undefined],
    ["POST", "/v1/plugins", {}],
    ["GET", "/v1/plugins", undefined],
    ["POST", "/v1/lenses/preview", {}],
  ])("%s %s is refused for any token", async (method, path, body) => {
    const f = await fixture();
    await f.graph.createMemory({ content: "Must survive a bearer call" });
    const response = await quietly(async () =>
      f.send(method, path, { bearer: await writeToken(), body }),
    );

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: "session_required" });
    expect(await f.graph.listMemories()).toHaveLength(1);
  });

  test("a token cannot name a sandbox, and is checked before the sandbox is looked up", async () => {
    const f = await fixture();
    const sandbox = { "x-openmemory-sandbox": "sbx-000000000000" };
    const read = await quietly(async () =>
      f.send("GET", "/v1/memories", {
        bearer: await token(),
        headers: sandbox,
      }),
    );
    // Not the 404 an unknown sandbox would get from the registry.
    expect(read.status).toBe(403);
    expect(await read.json()).toMatchObject({ error: "session_required" });

    const underScoped = await quietly(async () =>
      f.send("POST", "/v1/memories", {
        bearer: await token(),
        body: { content: "Into a sandbox" },
        headers: sandbox,
      }),
    );
    expect(underScoped.status).toBe(403);

    const write = await quietly(async () =>
      f.send("POST", "/v1/memories", {
        bearer: await writeToken(),
        body: { content: "Into a sandbox" },
        headers: sandbox,
      }),
    );
    expect(write.status).toBe(403);
    expect(await write.json()).toMatchObject({ error: "session_required" });
    expect(await f.graph.listMemories()).toEqual([]);
  });

  test("a bearer token outranks a session cookie on the same request", async () => {
    const f = await fixture();
    // The cookie alone is a working session for another account.
    const cookieOnly = await quietly(() =>
      f.send("GET", "/v1/memories", { headers: { cookie: sessionCookie } }),
    );
    expect(cookieOnly.status).toBe(200);
    expect(f.getGraph).toHaveBeenCalledWith("session-user");
    f.getGraph.mockClear();

    const both = await quietly(async () =>
      f.send("GET", "/v1/memories", {
        bearer: await token(),
        headers: { cookie: sessionCookie },
      }),
    );
    expect(both.status).toBe(200);
    expect(f.getGraph).toHaveBeenCalledWith("user-a");
    expect(f.getGraph).not.toHaveBeenCalledWith("session-user");
    f.getGraph.mockClear();

    // A refused token is not rescued by the cookie beside it.
    f.state.consentExists = false;
    const refused = await quietly(async () =>
      f.send("GET", "/v1/memories", {
        bearer: await token(),
        headers: { cookie: sessionCookie },
      }),
    );
    expect(refused.status).toBe(401);
    expect(await refused.json()).toMatchObject({ error: "unauthorized" });
    expect(f.getGraph).not.toHaveBeenCalled();
  });

  test.each<[string, () => Promise<string>]>([
    [
      "signed by another key",
      async () =>
        token({}, { key: (await generateKeyPair("EdDSA")).privateKey }),
    ],
    [
      "from another issuer",
      () => token({}, { issuer: "https://elsewhere.test/api/auth" }),
    ],
    [
      "unsigned (alg none)",
      async () => {
        const [, payload] = (await token()).split(".");
        const header = btoa(JSON.stringify({ alg: "none", kid: "test-key" }))
          .replace(/=+$/, "")
          .replace(/\+/g, "-")
          .replace(/\//g, "_");
        return `${header}.${payload}.AA`;
      },
    ],
    [
      "signed with HS256 using the public key as the secret",
      () =>
        token({}, { alg: "HS256", key: new TextEncoder().encode(publicKey) }),
    ],
    ["without azp", () => token({ azp: undefined })],
    ["without grantId", () => token({ grantId: undefined })],
    ["without grantVersion", () => token({ grantVersion: undefined })],
    [
      "with a tenantId that is not its subject",
      () => token({ tenantId: "victim" }),
    ],
    [
      "for a subject with no consent row",
      () => token({ tenantId: "user-B" }, { subject: "user-B" }),
    ],
  ])("a token %s is refused", async (_name, mint) => {
    const f = await fixture();
    const response = await quietly(async () =>
      f.send("GET", "/v1/memories", {
        bearer: await mint(),
        // Would authenticate if the token were ignored.
        headers: { cookie: sessionCookie },
      }),
    );
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ error: "unauthorized" });
    expect(f.getGraph).not.toHaveBeenCalled();
  });

  test.each(["oauth_consent", "jwks"])(
    "answers 503, not 401, when the %s lookup fails",
    async (table) => {
      const f = await fixture();
      f.state.failing = table;
      const response = await quietly(async () =>
        f.send("GET", "/v1/memories", { bearer: await token() }),
      );

      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({
        error: "auth_unavailable",
      });
      expect(f.getGraph).not.toHaveBeenCalled();
    },
  );

  test("a non-JWT bearer on localhost still falls through to the header tenant", async () => {
    const f = await fixture();
    const response = await quietly(() =>
      f.send("GET", "/v1/memories", {
        bearer: "rate-limit-token-1",
        base: "http://localhost:8787",
        headers: { "x-openmemory-user-id": "tenant-a" },
      }),
    );
    expect(response.status).toBe(200);
    expect(f.getGraph).toHaveBeenCalledWith("tenant-a");
  });

  test("a non-JWT bearer outside localhost is still refused as before", async () => {
    const f = await fixture();
    const response = await quietly(() =>
      f.send("POST", "/v1/memories", {
        bearer: "invalid",
        body: { content: "No identity" },
        headers: { "x-openmemory-user-id": "tenant-a" },
      }),
    );
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({
      error: "header_tenant_disabled",
    });
  });

  test("a verified token passes the OPENMEMORY_API_TOKEN gate; other bearers do not", async () => {
    const f = await fixture({ OPENMEMORY_API_TOKEN: "deployment-gate" });
    const withJwt = await quietly(async () =>
      f.send("GET", "/v1/memories", { bearer: await token() }),
    );
    expect(withJwt.status).toBe(200);
    expect(f.getGraph).toHaveBeenCalledWith("user-a");

    const wrong = await quietly(() =>
      f.send("GET", "/v1/memories", {
        bearer: "not-the-gate",
        base: "http://localhost:8787",
        headers: { "x-openmemory-user-id": "tenant-a" },
      }),
    );
    expect(wrong.status).toBe(401);

    const gate = await quietly(() =>
      f.send("GET", "/v1/memories", {
        bearer: "deployment-gate",
        base: "http://localhost:8787",
        headers: { "x-openmemory-user-id": "tenant-a" },
      }),
    );
    expect(gate.status).toBe(200);
  });

  test("a JWT-shaped OPENMEMORY_API_TOKEN keeps working as the gate", async () => {
    const f = await fixture({ OPENMEMORY_API_TOKEN: "aaa.bbb.ccc" });
    const response = await quietly(() =>
      f.send("GET", "/v1/memories", {
        bearer: "aaa.bbb.ccc",
        base: "http://localhost:8787",
        headers: { "x-openmemory-user-id": "tenant-a" },
      }),
    );
    expect(response.status).toBe(200);
    expect(f.getGraph).toHaveBeenCalledWith("tenant-a");
  });

  test.each([
    ["GET", "/v1/account"],
    ["GET", "/v1/oauth/clients"],
    ["GET", "/v1/oauth/connections"],
    ["GET", "/v1/workspaces"],
    ["GET", "/v1/operator/tenants"],
  ])("%s %s does not honour an OAuth token", async (method, path) => {
    const f = await fixture();
    const response = await quietly(async () =>
      f.send(method, path, { bearer: await writeToken() }),
    );
    // 401 without a session; the operator routes answer 503 when unconfigured.
    expect([401, 403, 503]).toContain(response.status);
    expect(f.getGraph).not.toHaveBeenCalled();
  });
});

test("a read token sees what a lens hides", async () => {
  const f = await fixture();
  await f.graph.saveLens("lean", { consolidated: true });
  const response = await quietly(async () =>
    f.send("GET", "/v1/lenses/lean/hidden", { bearer: await token() }),
  );
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ items: [], truncated: false });
});

describe("dreaming with an OAuth token", () => {
  async function dreamFixture() {
    const f = await fixture();
    await f.graph.saveLens("work", { includeTags: ["work"] });
    for (const suffix of ["", " heron"]) {
      await f.graph.createMemory({
        content: `Release checklist runs verify and wrangler tests before deploy${suffix}`,
        tags: ["work"],
      });
    }
    const send = async (
      method: string,
      path: string,
      body?: unknown,
      scope = "memory:read memory:write",
    ) => {
      const response = await f.send(method, path, {
        bearer: await token({ scope }),
        body,
      });
      return { status: response.status, data: await response.json() };
    };
    return { ...f, send };
  }
  type Run = { id: string; lens?: string; nonDestructive: boolean };

  test("a write token applies and reverts a run inside a lens", async () => {
    const { graph, send } = await dreamFixture();
    const before = await graph.listMemories();
    const analyzed = await send("POST", "/v1/dream/analyze", { lens: "work" });
    expect(analyzed).toMatchObject({
      status: 201,
      data: { lens: "work", nonDestructive: true },
    });
    const { id } = analyzed.data as Run;
    expect(await send("GET", `/v1/dream/runs/${id}`)).toMatchObject({
      status: 200,
      data: { id },
    });
    expect(await send("GET", "/v1/dream/runs?lens=work")).toMatchObject({
      status: 200,
      data: [{ id }],
    });
    const applied = await send("POST", `/v1/dream/runs/${id}/apply`, {});
    expect(applied).toMatchObject({
      status: 200,
      data: { run: { status: "applied" }, supersededMemoryIds: [] },
    });
    expect(await graph.listMemories()).toEqual(before);
    expect((await send("POST", `/v1/dream/runs/${id}/revert`, {})).status).toBe(
      200,
    );
  });

  test("a run that rewrites memories still needs the dashboard", async () => {
    const { graph, send } = await dreamFixture();
    const { data } = await send("POST", "/v1/dream/analyze", {});
    const run = data as Run;
    expect(run.nonDestructive).toBe(false);
    for (const action of ["apply", "revert"]) {
      expect(
        await send("POST", `/v1/dream/runs/${run.id}/${action}`, {}),
      ).toMatchObject({ status: 403, data: { error: "session_required" } });
    }
    expect((await graph.getDreamRun(run.id))?.status).toBe("pending");
  });

  test("a read token cannot write, and an unknown lens is refused", async () => {
    const { graph, send } = await dreamFixture();
    for (const path of ["analyze", "runs/x/apply", "runs/x/revert"]) {
      expect(
        await send("POST", `/v1/dream/${path}`, {}, "memory:read"),
      ).toMatchObject({ status: 403, data: { error: "invalid_scope" } });
    }
    const unknown = { status: 404, data: { error: "lens_not_found" } };
    expect(
      await send("POST", "/v1/dream/analyze", { lens: "nope" }),
    ).toMatchObject(unknown);
    expect(await send("GET", "/v1/dream/runs?lens=nope")).toMatchObject(
      unknown,
    );
    const contradictory = { lens: "work", nonDestructive: false };
    expect(
      (await send("POST", "/v1/dream/analyze", contradictory)).status,
    ).toBe(400);
    expect(await graph.listDreamRuns()).toEqual([]);
    expect((await send("GET", "/v1/dream/runs/nope")).status).toBe(404);
  });
});

describe("the route table", () => {
  // Every tenant route that is not a GET, with what a bearer token may do.
  // A new route fails this test until someone decides, on purpose.
  const expected: Record<string, "read" | "write" | "session_only"> = {
    "DELETE /v1/tenant": "session_only",
    "POST /v1/memories": "write",
    "POST /v1/ingest": "write",
    "POST /v1/sources": "write",
    "POST /v1/sources/async": "write",
    "POST /v1/conversations": "write",
    "POST /v1/conversations/async": "write",
    "PATCH /v1/memories/:id": "write",
    "DELETE /v1/memories/:id": "write",
    "POST /v1/memories/:id/feedback": "write",
    "POST /v1/memories/forget": "session_only",
    "POST /v1/search": "read",
    "POST /v1/recall": "read",
    "POST /v1/context": "read",
    "POST /v1/exports": "write",
    "POST /v1/imports/preview": "read",
    "POST /v1/imports": "session_only",
    "POST /v1/snapshots": "write",
    "POST /v1/snapshots/:snapshotId/restore": "session_only",
    "DELETE /v1/snapshots/:snapshotId": "session_only",
    "POST /v1/sandboxes": "session_only",
    "DELETE /v1/sandboxes/:sandboxId": "session_only",
    "POST /v1/sandboxes/:sandboxId/promote": "session_only",
    "POST /v1/index/repair": "session_only",
    "POST /v1/graph/edges": "write",
    "POST /v1/graph/edges/bulk": "write",
    "POST /v1/dream/analyze": "write",
    "POST /v1/dream/runs/:runId/apply": "write",
    "POST /v1/dream/runs/:runId/revert": "write",
    "PUT /v1/lenses/:lensId": "session_only",
    "DELETE /v1/lenses/:lensId": "session_only",
    "POST /v1/lenses/:lensId/memories": "session_only",
    "POST /v1/lenses/preview": "session_only",
    "POST /v1/plugins": "session_only",
    "PATCH /v1/plugins/:pluginId": "session_only",
    "DELETE /v1/plugins/:pluginId": "session_only",
    "POST /v1/plugins/:pluginId/test": "session_only",
  };

  const tenantRoutes = app.routes.filter(
    ({ path }) =>
      path.startsWith("/v1/") &&
      path !== "/v1/account" &&
      !path.startsWith("/v1/account/") &&
      !path.startsWith("/v1/oauth/"),
  );

  const classified = (routes: typeof tenantRoutes) =>
    Object.fromEntries(
      routes.map(({ method, path }) => [
        `${method} ${path}`,
        classifyV1BearerAccess(method, path.replace(/:[A-Za-z]+/g, "x1")),
      ]),
    );

  test("classifies every registered non-GET tenant route on purpose", () => {
    expect(
      classified(tenantRoutes.filter(({ method }) => method !== "GET")),
    ).toEqual(expected);
  });

  test("classifies every registered GET tenant route on purpose", () => {
    expect(
      classified(tenantRoutes.filter(({ method }) => method === "GET")),
    ).toEqual({
      "GET /v1/sources/:sourceId": "read",
      "GET /v1/memories": "read",
      "GET /v1/memories/:id": "read",
      "GET /v1/memories/:id/history": "read",
      "GET /v1/lenses": "read",
      "GET /v1/lenses/:lensId/graph": "read",
      "GET /v1/lenses/:lensId/hidden": "read",
      "GET /v1/profile": "read",
      "GET /v1/readiness": "read",
      "GET /v1/snapshots": "read",
      "GET /v1/sandboxes": "session_only",
      "GET /v1/graph/edges": "read",
      "GET /v1/graph/stats": "read",
      "GET /v1/graph/relationships": "read",
      "GET /v1/graph/:id/neighbors": "read",
      "GET /v1/dream/runs": "read",
      "GET /v1/dream/runs/:runId": "read",
      "GET /v1/plugins": "session_only",
    });
  });
});
