import { existsSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, test } from "vitest";
import { corsHeaders } from "../src/cors";
import type { Env } from "../src/env";
import {
  authenticateOperatorRequest,
  clearOperatorJwksCache,
  handleOperatorRequest,
  isOperatorRoute,
  type getOperatorTenantUsage,
  type listOperatorAudit,
  type listOperatorTenants,
  normalizeCloudflareAccessTeamDomain,
  parseOperatorAuditAction,
} from "../src/operator-admin";
import { semanticVectorId } from "../src/semantic-index";

type TenantList = Awaited<ReturnType<typeof listOperatorTenants>>;
type TenantUsage = Awaited<ReturnType<typeof getOperatorTenantUsage>>;
type AuditList = Awaited<ReturnType<typeof listOperatorAudit>>;
type JsonBody = Record<string, unknown>;

const TEAM = "biermancollective";
const ISSUER = `https://${TEAM}.cloudflareaccess.com`;
const AUD = "operator-app-audience-tag";
const OPERATOR = "andrew@example.com";
const SECRET = "s3cr3t-operator-value-with-entropy-0123456789";
const NOW = Date.UTC(2026, 11, 20, 12, 0, 0);
const NOW_S = Math.floor(NOW / 1000);
const PROD = "https://openmemory.example.com";

type KeyPair = { kid: string; pair: CryptoKeyPair; jwk: JsonWebKey };

async function makeKey(kid: string): Promise<KeyPair> {
  const pair = (await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const jwk = (await crypto.subtle.exportKey(
    "jwk",
    pair.publicKey,
  )) as JsonWebKey;
  return {
    kid,
    pair,
    jwk: { ...jwk, kid, alg: "RS256", use: "sig" } as JsonWebKey,
  };
}

const b64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
const encodeJson = (value: unknown) =>
  b64url(new TextEncoder().encode(JSON.stringify(value)));

async function signJwt(
  key: KeyPair,
  claims: Record<string, unknown>,
  header: Record<string, unknown> = {},
) {
  const head = encodeJson({
    alg: "RS256",
    typ: "JWT",
    kid: key.kid,
    ...header,
  });
  const body = encodeJson({
    iss: ISSUER,
    aud: [AUD],
    email: OPERATOR,
    iat: NOW_S - 10,
    nbf: NOW_S - 10,
    exp: NOW_S + 600,
    ...claims,
  });
  const signature = new Uint8Array(
    await crypto.subtle.sign(
      "RSASSA-PKCS1-v1_5",
      key.pair.privateKey,
      new TextEncoder().encode(`${head}.${body}`),
    ),
  );
  return `${head}.${body}.${b64url(signature)}`;
}

function jwksFetch(getKeys: () => KeyPair[]) {
  const calls: string[] = [];
  const fetchFn = (async (input: RequestInfo | URL) => {
    calls.push(String(input));
    return new Response(
      JSON.stringify({ keys: getKeys().map((key) => key.jwk) }),
      { headers: { "content-type": "application/json" } },
    );
  }) as unknown as typeof fetch;
  return { fetchFn, calls };
}

function database() {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys=ON");
  for (const name of [
    "0000_overconfident_sue_storm",
    "0001_oauth_provider_columns",
    "0002_jwks",
    "0003_workspaces",
    "0004_oauth_consent_lookup",
    "0005_oauth_grant_version",
    "0006_team_accounts",
    "0009_workspace_plan",
  ]) {
    const file = new URL(`../drizzle/${name}.sql`, import.meta.url);
    if (existsSync(file)) db.exec(readFileSync(file, "utf8"));
  }
  const users = [
    ["alice", "Alice", "alice@example.com"],
    ["bob", "Bob", "bob@example.com"],
    ["carol", "Carol", "carol@example.com"],
    ["dave", "Dave", "dave@example.com"],
  ];
  for (const [id, name, email] of users)
    db.prepare(
      "INSERT INTO user(id,name,email,email_verified,created_at,updated_at) VALUES(?,?,?,0,1,1)",
    ).run(id, name, email);
  const workspaces = [
    ["ws-alice", "alice", "Alice Lab", "free", 100],
    ["ws-bob", "bob", "Bob Builders", "pro", 200],
    ["ws-carol", "carol", "Carol Co", "free", 300],
  ] as const;
  for (const [id, owner, name, plan, created] of workspaces)
    db.prepare(
      "INSERT INTO workspace(id,owner_user_id,name,plan,created_at,updated_at) VALUES(?,?,?,?,?,?)",
    ).run(id, owner, name, plan, created, created);
  const members = [
    ["m1", "ws-alice", "alice", "alice@example.com", "owner"],
    ["m2", "ws-alice", "dave", "dave@example.com", "member"],
    ["m3", "ws-bob", "bob", "bob@example.com", "owner"],
  ];
  for (const [id, ws, user, email, role] of members)
    db.prepare(
      "INSERT INTO workspace_member(id,workspace_id,user_id,email,role,status,accepted_at,created_at,updated_at) VALUES(?,?,?,?,?,'active',1,1,1)",
    ).run(id, ws, user, email, role === "owner" ? "admin" : role);
  return db;
}

function d1(sqlite: DatabaseSync) {
  function prepare(sql: string) {
    let args: (string | number | null)[] = [];
    const statement = {
      bind(...values: (string | number | null)[]) {
        args = values;
        return statement;
      },
      async first() {
        return sqlite.prepare(sql).get(...args) ?? null;
      },
      async raw() {
        // Array mode keeps duplicate column names (e.g. joined `name`s)
        // distinct, matching D1's raw() contract.
        const prepared = sqlite.prepare(sql) as ReturnType<
          DatabaseSync["prepare"]
        > & { setReturnArrays(enabled: boolean): void };
        prepared.setReturnArrays(true);
        return prepared.all(...args) as unknown as unknown[][];
      },
      async all() {
        return { results: sqlite.prepare(sql).all(...args) };
      },
      async run() {
        const result = sqlite.prepare(sql).run(...args);
        return { meta: { changes: Number(result.changes) }, results: [] };
      },
      sql,
      values: () => args,
    };
    return statement;
  }
  return {
    prepare,
    async batch(statements: ReturnType<typeof prepare>[]) {
      sqlite.exec("BEGIN");
      try {
        const results = statements.map((s) => {
          sqlite.prepare(s.sql).run(...s.values());
          return { results: [], meta: { changes: 1 } };
        });
        sqlite.exec("COMMIT");
        return results;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
  };
}

function makeEnv(overrides: Partial<Env> = {}, sqlite = database()) {
  return {
    sqlite,
    env: { AUTH_DB: d1(sqlite), ...overrides } as unknown as Env,
  };
}

const accessEnv = (overrides: Partial<Env> = {}) => ({
  CF_ACCESS_TEAM_DOMAIN: TEAM,
  CF_ACCESS_AUD: AUD,
  OPENMEMORY_OPERATOR_EMAILS: `Other@example.com, ${OPERATOR.toUpperCase()}`,
  ...overrides,
});

function req(path: string, init: RequestInit = {}, origin = PROD) {
  return new Request(`${origin}${path}`, init);
}

const secretHeaders = { "x-openmemory-operator-secret": SECRET };

beforeEach(() => clearOperatorJwksCache());

describe("Cloudflare Access team domain normalization", () => {
  test("accepts team names and full Access hostnames", () => {
    expect(normalizeCloudflareAccessTeamDomain("BiermanCollective")).toBe(
      "biermancollective.cloudflareaccess.com",
    );
    expect(
      normalizeCloudflareAccessTeamDomain(
        " biermancollective.cloudflareaccess.com ",
      ),
    ).toBe("biermancollective.cloudflareaccess.com");
  });

  test.each([
    "evil.com",
    "evil.com/x",
    "team.cloudflareaccess.com.evil.com",
    "team@evil.com",
    "https://team.cloudflareaccess.com",
    "169.254.169.254",
    "team:8080",
    "-team",
    "team.evil.cloudflareaccess.com",
    "",
  ])("rejects SSRF-prone domain %j", (value) => {
    expect(normalizeCloudflareAccessTeamDomain(value)).toBeUndefined();
  });

  test("never fetches JWKS for an invalid team domain", async () => {
    const key = await makeKey("k1");
    const { fetchFn, calls } = jwksFetch(() => [key]);
    const { env } = makeEnv(
      accessEnv({ CF_ACCESS_TEAM_DOMAIN: "attacker.example.com" }),
    );
    const result = await authenticateOperatorRequest(
      req("/v1/operator/me", {
        headers: { "cf-access-jwt-assertion": await signJwt(key, {}) },
      }),
      env,
      { fetchFn, now: NOW },
    );
    expect(result).toMatchObject({
      ok: false,
      status: 503,
      error: "operator_not_configured",
    });
    expect(calls).toHaveLength(0);
  });
});

describe("Cloudflare Access JWT verification", () => {
  test("accepts a valid RS256 assertion from the header", async () => {
    const key = await makeKey("k1");
    const { fetchFn, calls } = jwksFetch(() => [key]);
    const { env } = makeEnv(accessEnv());
    const result = await authenticateOperatorRequest(
      req("/v1/operator/me", {
        headers: { "cf-access-jwt-assertion": await signJwt(key, {}) },
      }),
      env,
      { fetchFn, now: NOW },
    );
    expect(result).toEqual({
      ok: true,
      actorEmail: OPERATOR,
      authMethod: "cloudflare_access",
    });
    expect(calls).toEqual([`${ISSUER}/cdn-cgi/access/certs`]);
  });

  test("caches JWKS between requests", async () => {
    const key = await makeKey("k1");
    const { fetchFn, calls } = jwksFetch(() => [key]);
    const { env } = makeEnv(accessEnv());
    const token = await signJwt(key, {});
    for (let i = 0; i < 3; i++)
      expect(
        (
          await authenticateOperatorRequest(
            req("/v1/operator/me", {
              headers: { "cf-access-jwt-assertion": token },
            }),
            env,
            { fetchFn, now: NOW + i * 1000 },
          )
        ).ok,
      ).toBe(true);
    expect(calls).toHaveLength(1);
  });

  test("refreshes JWKS once when a rotated kid appears", async () => {
    const oldKey = await makeKey("old");
    const newKey = await makeKey("new");
    let published = [oldKey];
    const { fetchFn, calls } = jwksFetch(() => published);
    const { env } = makeEnv(accessEnv());
    const auth = async (token: string, now: number) =>
      authenticateOperatorRequest(
        req("/v1/operator/me", {
          headers: { "cf-access-jwt-assertion": token },
        }),
        env,
        { fetchFn, now },
      );
    expect((await auth(await signJwt(oldKey, {}), NOW)).ok).toBe(true);
    published = [oldKey, newKey];
    // Within the anti-hammering window an unknown kid does not refetch.
    expect((await auth(await signJwt(newKey, {}), NOW + 1000)).ok).toBe(false);
    expect(calls).toHaveLength(1);
    // After the window, an unknown kid triggers exactly one refresh.
    expect((await auth(await signJwt(newKey, {}), NOW + 60_000)).ok).toBe(true);
    expect(calls).toHaveLength(2);
    expect((await auth(await signJwt(oldKey, {}), NOW + 61_000)).ok).toBe(true);
    expect(calls).toHaveLength(2);
  });

  test("accepts the CF_Authorization cookie for reads", async () => {
    const key = await makeKey("k1");
    const { fetchFn } = jwksFetch(() => [key]);
    const { env } = makeEnv(accessEnv());
    const result = await authenticateOperatorRequest(
      req("/v1/operator/tenants", {
        headers: {
          cookie: `theme=dark; CF_Authorization=${await signJwt(key, {})}`,
        },
      }),
      env,
      { fetchFn, now: NOW },
    );
    expect(result.ok).toBe(true);
  });

  test("requires a same-origin request for cookie-authenticated mutations", async () => {
    const key = await makeKey("k1");
    const { fetchFn } = jwksFetch(() => [key]);
    const { env } = makeEnv(accessEnv());
    const cookie = `CF_Authorization=${await signJwt(key, {})}`;
    const patch = (headers: Record<string, string>) =>
      authenticateOperatorRequest(
        req("/v1/operator/tenants/ws-alice/plan", {
          method: "PATCH",
          headers: { cookie, "content-type": "application/json", ...headers },
        }),
        env,
        { fetchFn, now: NOW },
      );
    expect(await patch({})).toMatchObject({ status: 403 });
    expect(await patch({ origin: "https://evil.example" })).toMatchObject({
      status: 403,
      error: "operator_forbidden",
    });
    expect((await patch({ origin: PROD })).ok).toBe(true);
  });

  test("treats cookie-authenticated OPTIONS as unsafe but HEAD as a read", async () => {
    const key = await makeKey("k1");
    const { fetchFn } = jwksFetch(() => [key]);
    const { env } = makeEnv(accessEnv());
    const cookie = `CF_Authorization=${await signJwt(key, {})}`;
    const auth = (method: string) =>
      authenticateOperatorRequest(
        req("/v1/operator/tenants", { method, headers: { cookie } }),
        env,
        { fetchFn, now: NOW },
      );
    expect((await auth("HEAD")).ok).toBe(true);
    expect(await auth("OPTIONS")).toMatchObject({ status: 403 });
  });

  test("rejects empty segments and unsupported critical header parameters", async () => {
    const key = await makeKey("k1");
    const { fetchFn, calls } = jwksFetch(() => [key]);
    const { env } = makeEnv(accessEnv());
    const auth = async (token: string) =>
      authenticateOperatorRequest(
        req("/v1/operator/me", {
          headers: { "cf-access-jwt-assertion": token },
        }),
        env,
        { fetchFn, now: NOW },
      );
    const [, body, signature] = (await signJwt(key, {})).split(".");
    expect(await auth(`.${body}.${signature}`)).toMatchObject({ status: 401 });
    expect(
      await auth(await signJwt(key, {}, { crit: ["exp"], exp: NOW_S + 60 })),
    ).toMatchObject({ status: 401 });
    expect(calls).toHaveLength(0);
  });

  test("does not cache an empty or failed JWKS response", async () => {
    const key = await makeKey("k1");
    let mode: "empty" | "error" | "ok" = "empty";
    let cancelled = 0;
    const calls: string[] = [];
    const fetchFn = (async (input: RequestInfo | URL) => {
      calls.push(String(input));
      if (mode === "error") {
        const stream = new ReadableStream({
          cancel() {
            cancelled += 1;
          },
        });
        return new Response(stream, { status: 500 });
      }
      return new Response(
        JSON.stringify({ keys: mode === "ok" ? [key.jwk] : [] }),
        { headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof fetch;
    const { env } = makeEnv(accessEnv());
    const token = await signJwt(key, {});
    const auth = (now: number) =>
      authenticateOperatorRequest(
        req("/v1/operator/me", {
          headers: { "cf-access-jwt-assertion": token },
        }),
        env,
        { fetchFn, now },
      );
    expect(await auth(NOW)).toMatchObject({ status: 503 });
    mode = "error";
    expect(await auth(NOW + 1000)).toMatchObject({ status: 503 });
    expect(cancelled).toBe(1);
    mode = "ok";
    expect((await auth(NOW + 2000)).ok).toBe(true);
    expect(calls).toHaveLength(3);
  });

  test.each([
    ["expired", { exp: NOW_S - 1 }],
    ["missing exp", { exp: undefined }],
    ["wrong audience", { aud: ["someone-else"] }],
    ["wrong issuer", { iss: "https://attacker.cloudflareaccess.com" }],
    ["future nbf", { nbf: NOW_S + 120 }],
  ])("rejects %s tokens with 401", async (_name, claims) => {
    const key = await makeKey("k1");
    const { fetchFn } = jwksFetch(() => [key]);
    const { env } = makeEnv(accessEnv());
    const result = await authenticateOperatorRequest(
      req("/v1/operator/me", {
        headers: { "cf-access-jwt-assertion": await signJwt(key, claims) },
      }),
      env,
      { fetchFn, now: NOW },
    );
    expect(result).toMatchObject({
      ok: false,
      status: 401,
      error: "operator_unauthorized",
    });
  });

  test("tolerates small nbf clock skew and a string aud", async () => {
    const key = await makeKey("k1");
    const { fetchFn } = jwksFetch(() => [key]);
    const { env } = makeEnv(accessEnv());
    const result = await authenticateOperatorRequest(
      req("/v1/operator/me", {
        headers: {
          "cf-access-jwt-assertion": await signJwt(key, {
            nbf: NOW_S + 20,
            aud: AUD,
          }),
        },
      }),
      env,
      { fetchFn, now: NOW },
    );
    expect(result.ok).toBe(true);
  });

  test("rejects a token signed by an unpublished key and non-RS256 headers", async () => {
    const published = await makeKey("k1");
    const forger = await makeKey("k1");
    const { fetchFn } = jwksFetch(() => [published]);
    const { env } = makeEnv(accessEnv());
    const auth = async (token: string) =>
      authenticateOperatorRequest(
        req("/v1/operator/me", {
          headers: { "cf-access-jwt-assertion": token },
        }),
        env,
        { fetchFn, now: NOW },
      );
    expect(await auth(await signJwt(forger, {}))).toMatchObject({
      status: 401,
    });
    expect(
      await auth(await signJwt(published, {}, { alg: "HS256" })),
    ).toMatchObject({ status: 401 });
    const [head, body] = (await signJwt(published, {})).split(".");
    expect(await auth(`${head}.${body}.`)).toMatchObject({ status: 401 });
    expect(await auth("not-a-jwt")).toMatchObject({ status: 401 });
  });

  test("forbids authenticated identities missing from the operator allowlist", async () => {
    const key = await makeKey("k1");
    const { fetchFn } = jwksFetch(() => [key]);
    const { env } = makeEnv(accessEnv());
    const result = await authenticateOperatorRequest(
      req("/v1/operator/me", {
        headers: {
          "cf-access-jwt-assertion": await signJwt(key, {
            email: "intruder@example.com",
          }),
        },
      }),
      env,
      { fetchFn, now: NOW },
    );
    expect(result).toMatchObject({
      ok: false,
      status: 403,
      error: "operator_forbidden",
    });
  });

  test("fails closed without an explicit operator allowlist", async () => {
    const key = await makeKey("k1");
    const { fetchFn, calls } = jwksFetch(() => [key]);
    const { env } = makeEnv(
      accessEnv({
        OPENMEMORY_OPERATOR_EMAILS: undefined,
        OPENMEMORY_PRO_EMAILS: OPERATOR,
      }),
    );
    const result = await authenticateOperatorRequest(
      req("/v1/operator/me", {
        headers: { "cf-access-jwt-assertion": await signJwt(key, {}) },
      }),
      env,
      { fetchFn, now: NOW },
    );
    expect(result).toMatchObject({ ok: false, status: 503 });
    expect(calls).toHaveLength(0);
  });
});

describe("operator secret fallback", () => {
  test("accepts the secret header and bearer token", async () => {
    const { env } = makeEnv({ OPENMEMORY_OPERATOR_SECRET: SECRET });
    for (const headers of <Record<string, string>[]>[
      secretHeaders,
      { authorization: `Bearer ${SECRET}` },
    ])
      expect(
        await authenticateOperatorRequest(
          req("/v1/operator/me", { headers }),
          env,
        ),
      ).toEqual({
        ok: true,
        actorEmail: "operator-secret",
        authMethod: "operator_secret",
      });
  });

  test("trims surrounding whitespace from the configured secret", async () => {
    const { env } = makeEnv({ OPENMEMORY_OPERATOR_SECRET: `  ${SECRET}\n` });
    expect(
      await authenticateOperatorRequest(
        req("/v1/operator/me", { headers: secretHeaders }),
        env,
      ),
    ).toMatchObject({ ok: true, authMethod: "operator_secret" });
  });

  test("rejects a wrong secret and missing credentials", async () => {
    const { env } = makeEnv({ OPENMEMORY_OPERATOR_SECRET: SECRET });
    const attempts: Record<string, string>[] = [
      { "x-openmemory-operator-secret": `${SECRET}x` },
      { authorization: "Bearer nope" },
      {},
    ];
    for (const headers of attempts)
      expect(
        await authenticateOperatorRequest(
          req("/v1/operator/me", { headers }),
          env,
        ),
      ).toMatchObject({ ok: false, status: 401 });
  });

  test("ignores secrets shorter than 24 characters and fails closed", async () => {
    const weak = "short-secret-123";
    const { env } = makeEnv({ OPENMEMORY_OPERATOR_SECRET: weak });
    expect(
      await authenticateOperatorRequest(
        req("/v1/operator/me", {
          headers: { "x-openmemory-operator-secret": weak },
        }),
        env,
      ),
    ).toMatchObject({
      ok: false,
      status: 503,
      error: "operator_not_configured",
    });
  });

  test("falls back to the secret when an Access assertion is stale", async () => {
    const key = await makeKey("k1");
    const { fetchFn } = jwksFetch(() => [key]);
    const { env } = makeEnv(accessEnv({ OPENMEMORY_OPERATOR_SECRET: SECRET }));
    const result = await authenticateOperatorRequest(
      req("/v1/operator/me", {
        headers: {
          "cf-access-jwt-assertion": await signJwt(key, { exp: NOW_S - 5 }),
          ...secretHeaders,
        },
      }),
      env,
      { fetchFn, now: NOW },
    );
    expect(result).toMatchObject({ ok: true, authMethod: "operator_secret" });
  });
});

describe("unconfigured and local development access", () => {
  test("fails closed with 503 on production hosts", async () => {
    const { env } = makeEnv();
    const response = await handleOperatorRequest(
      env,
      req("/v1/operator/me", {
        headers: { "x-openmemory-operator-email": OPERATOR },
      }),
    );
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      error: "operator_not_configured",
    });
  });

  test("allows a declared operator email only on localhost", async () => {
    const { env } = makeEnv();
    const local = "http://127.0.0.1:54150";
    expect(
      await authenticateOperatorRequest(
        req(
          "/v1/operator/me",
          { headers: { "x-openmemory-operator-email": "Dev@Example.com" } },
          local,
        ),
        env,
      ),
    ).toEqual({
      ok: true,
      actorEmail: "dev@example.com",
      authMethod: "local_dev",
    });
    expect(
      await authenticateOperatorRequest(req("/v1/operator/me", {}, local), env),
    ).toMatchObject({ status: 401 });
    const { env: allowlisted } = makeEnv({
      OPENMEMORY_OPERATOR_EMAILS: OPERATOR,
    });
    expect(
      await authenticateOperatorRequest(
        req(
          "/v1/operator/me",
          { headers: { "x-openmemory-operator-email": "dev@example.com" } },
          local,
        ),
        allowlisted,
      ),
    ).toMatchObject({ status: 403 });
  });

  test("disables local dev access once a real mechanism is configured", async () => {
    const { env } = makeEnv({ OPENMEMORY_OPERATOR_SECRET: SECRET });
    expect(
      await authenticateOperatorRequest(
        req(
          "/v1/operator/me",
          { headers: { "x-openmemory-operator-email": OPERATOR } },
          "http://localhost:54150",
        ),
        env,
      ),
    ).toMatchObject({ ok: false, status: 401 });
  });
});

describe("operator routes", () => {
  const call = async <T = JsonBody>(
    env: Env,
    path: string,
    init: RequestInit = {},
    now = NOW,
  ) => {
    const response = await handleOperatorRequest(
      env,
      req(path, {
        ...init,
        headers: { ...secretHeaders, ...(init.headers ?? {}) },
      }),
      { now },
    );
    return { status: response.status, body: (await response.json()) as T };
  };
  const patchPlan = (env: Env, workspaceId: string, body: unknown, now = NOW) =>
    call(
      env,
      `/v1/operator/tenants/${workspaceId}/plan`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      },
      now,
    );

  test("matches only operator paths", () => {
    expect(isOperatorRoute("/v1/operator")).toBe(true);
    expect(isOperatorRoute("/v1/operator/tenants")).toBe(true);
    expect(isOperatorRoute("/v1/operators")).toBe(false);
    expect(isOperatorRoute("/v1/workspaces")).toBe(false);
  });

  test("GET /v1/operator/me reports the session and configured methods", async () => {
    const { env } = makeEnv({ OPENMEMORY_OPERATOR_SECRET: SECRET });
    expect(await call(env, "/v1/operator/me")).toEqual({
      status: 200,
      body: {
        actorEmail: "operator-secret",
        authMethod: "operator_secret",
        configuredMethods: { cloudflareAccess: false, operatorSecret: true },
      },
    });
  });

  test("GET /v1/operator/me rejects unauthenticated callers", async () => {
    const { env } = makeEnv({ OPENMEMORY_OPERATOR_SECRET: SECRET });
    const response = await handleOperatorRequest(env, req("/v1/operator/me"));
    expect(response.status).toBe(401);
  });

  test("GET /v1/operator/tenants lists tenants newest first with member counts", async () => {
    const { env } = makeEnv({
      OPENMEMORY_OPERATOR_SECRET: SECRET,
      OPENMEMORY_PRO_EMAILS: "Carol@example.com",
    });
    const { status, body } = await call<TenantList>(
      env,
      "/v1/operator/tenants",
    );
    expect(status).toBe(200);
    expect(body.total).toBe(3);
    expect(body.limit).toBe(50);
    expect(body.offset).toBe(0);
    expect(body.tenants.map((t) => t.workspaceId)).toEqual([
      "ws-carol",
      "ws-bob",
      "ws-alice",
    ]);
    expect(body.tenants[0]).toMatchObject({
      workspaceName: "Carol Co",
      ownerUserId: "carol",
      ownerEmail: "carol@example.com",
      ownerName: "Carol",
      ownerImage: null,
      plan: "free",
      effectivePlan: "pro",
      proViaAllowlist: true,
      memberCount: 0,
      createdAt: new Date(300_000).toISOString(),
    });
    expect(body.tenants[1]).toMatchObject({
      plan: "pro",
      effectivePlan: "pro",
      proViaAllowlist: false,
      memberCount: 1,
    });
    expect(body.tenants[2]).toMatchObject({
      plan: "free",
      effectivePlan: "free",
      memberCount: 2,
    });
  });

  test("GET /v1/operator/tenants searches and filters by effective plan", async () => {
    const { env } = makeEnv({
      OPENMEMORY_OPERATOR_SECRET: SECRET,
      OPENMEMORY_PRO_EMAILS: "carol@example.com",
    });
    const ids = async (query: string) =>
      (
        await call<TenantList>(env, `/v1/operator/tenants${query}`)
      ).body.tenants.map((t) => t.workspaceId);
    expect(await ids("?q=BUILDERS")).toEqual(["ws-bob"]);
    expect(await ids("?q=alice%40example")).toEqual(["ws-alice"]);
    expect(await ids("?q=ws-car")).toEqual(["ws-carol"]);
    expect(await ids("?q=%25")).toHaveLength(3);
    expect(await ids("?plan=pro")).toEqual(["ws-carol", "ws-bob"]);
    expect(await ids("?plan=free")).toEqual(["ws-alice"]);
    const page = await call<TenantList>(
      env,
      "/v1/operator/tenants?limit=1&offset=1",
    );
    expect(page.body).toMatchObject({ total: 3, limit: 1, offset: 1 });
    expect(page.body.tenants.map((t) => t.workspaceId)).toEqual(["ws-bob"]);
  });

  test("GET /v1/operator/tenants validates query params", async () => {
    const { env } = makeEnv({ OPENMEMORY_OPERATOR_SECRET: SECRET });
    for (const query of ["?plan=enterprise", "?limit=500", "?offset=-1"])
      expect((await call(env, `/v1/operator/tenants${query}`)).status).toBe(
        400,
      );
  });

  test("PATCH promotes, demotes, and writes audit rows", async () => {
    const { env, sqlite } = makeEnv({ OPENMEMORY_OPERATOR_SECRET: SECRET });
    const promoted = await patchPlan(env, "ws-alice", {
      plan: "pro",
      reason: "Design partner | early access",
    });
    expect(promoted).toEqual({
      status: 200,
      body: {
        ok: true,
        workspaceId: "ws-alice",
        previousPlan: "free",
        plan: "pro",
        effectivePlan: "pro",
        proViaAllowlist: false,
        changed: true,
        updatedAt: new Date(NOW).toISOString(),
      },
    });
    expect(
      sqlite.prepare("SELECT plan FROM workspace WHERE id='ws-alice'").get(),
    ).toEqual({ plan: "pro" });

    const demoted = await patchPlan(env, "ws-alice", { plan: "free" }, NOW + 5);
    expect(demoted.body).toMatchObject({
      previousPlan: "pro",
      plan: "free",
      effectivePlan: "free",
      changed: true,
    });

    const audit = sqlite
      .prepare(
        "SELECT workspace_id, subject_user_id, action FROM workspace_audit WHERE action LIKE 'operator.%' ORDER BY id",
      )
      .all();
    expect(audit).toHaveLength(2);
    expect(audit[0]).toMatchObject({
      workspace_id: "ws-alice",
      subject_user_id: "alice",
    });
    expect(parseOperatorAuditAction(String(audit[0].action))).toEqual({
      kind: "operator.plan_updated",
      fromPlan: "free",
      toPlan: "pro",
      actorEmail: "operator-secret",
      reason: "Design partner | early access",
    });
  });

  test("PATCH is a no-op without audit when the plan is unchanged", async () => {
    const { env, sqlite } = makeEnv({ OPENMEMORY_OPERATOR_SECRET: SECRET });
    const result = await patchPlan(env, "ws-bob", { plan: "pro" });
    expect(result.body).toMatchObject({ changed: false, previousPlan: "pro" });
    expect(
      sqlite
        .prepare(
          "SELECT count(*) AS n FROM workspace_audit WHERE action LIKE 'operator.%'",
        )
        .get(),
    ).toEqual({ n: 0 });
  });

  test("PATCH reports effective pro for allowlisted owners after demotion", async () => {
    const { env } = makeEnv({
      OPENMEMORY_OPERATOR_SECRET: SECRET,
      OPENMEMORY_PRO_EMAILS: "bob@example.com",
    });
    const result = await patchPlan(env, "ws-bob", { plan: "free" });
    expect(result.body).toMatchObject({
      plan: "free",
      effectivePlan: "pro",
      proViaAllowlist: true,
    });
  });

  test("PATCH rejects unknown workspaces, invalid bodies, and non-JSON", async () => {
    const { env, sqlite } = makeEnv({ OPENMEMORY_OPERATOR_SECRET: SECRET });
    expect(await patchPlan(env, "ws-missing", { plan: "pro" })).toEqual({
      status: 404,
      body: { error: "workspace_not_found" },
    });
    expect(
      (await patchPlan(env, "ws-alice", { plan: "enterprise" })).status,
    ).toBe(400);
    expect(
      (await patchPlan(env, "ws-alice", { plan: "pro", extra: true })).status,
    ).toBe(400);
    expect(
      (
        await patchPlan(env, "ws-alice", {
          plan: "pro",
          reason: "x".repeat(241),
        })
      ).status,
    ).toBe(400);
    const textBody = await call(env, "/v1/operator/tenants/ws-alice/plan", {
      method: "PATCH",
      headers: { "content-type": "text/plain" },
      body: JSON.stringify({ plan: "pro" }),
    });
    expect(textBody.status).toBe(415);
    expect(
      sqlite.prepare("SELECT plan FROM workspace WHERE id='ws-alice'").get(),
    ).toEqual({ plan: "free" });
  });

  test("GET /v1/operator/audit lists operator entries newest first", async () => {
    const { env, sqlite } = makeEnv({ OPENMEMORY_OPERATOR_SECRET: SECRET });
    sqlite
      .prepare(
        "INSERT INTO workspace_audit(id,workspace_id,subject_user_id,member_id,action,created_at) VALUES('legacy','ws-alice','alice',NULL,'member.removed',?)",
      )
      .run(NOW_S + 100);
    await patchPlan(env, "ws-alice", { plan: "pro", reason: "trial" });
    await patchPlan(env, "ws-carol", { plan: "pro" }, NOW + 1);
    await patchPlan(env, "ws-alice", { plan: "free" }, NOW + 2);

    const { status, body } = await call<AuditList>(env, "/v1/operator/audit");
    expect(status).toBe(200);
    expect(body.limit).toBe(50);
    expect(
      body.entries.map((e) => [e.workspaceId, e.fromPlan, e.toPlan]),
    ).toEqual([
      ["ws-alice", "pro", "free"],
      ["ws-carol", "free", "pro"],
      ["ws-alice", "free", "pro"],
    ]);
    expect(body.entries[2]).toMatchObject({
      action: "operator.plan_updated",
      workspaceName: "Alice Lab",
      subjectUserId: "alice",
      actorEmail: "operator-secret",
      reason: "trial",
    });
    const limited = await call<AuditList>(env, "/v1/operator/audit?limit=1");
    expect(limited.body.entries).toHaveLength(1);
    expect((await call(env, "/v1/operator/audit?limit=0")).status).toBe(400);
  });

  describe("GET /v1/operator/tenants/:workspaceId/usage", () => {
    // A fake tenant graph plus Vectorize index holding `indexed` memory ids.
    const graphEnv = (
      input: {
        activeMemories?: number;
        dailyWrites?: number;
        indexable?: string[];
        purgeable?: string[];
        indexed?: string[];
        semantic?: boolean;
      } = {},
    ) => {
      const indexable = input.indexable ?? [];
      const purgeable = input.purgeable ?? [];
      const tenants: string[] = [];
      const usageNow: number[] = [];
      const graph = {
        async getUsageSnapshot(now: number) {
          usageNow.push(now);
          return {
            activeMemories: input.activeMemories ?? indexable.length,
            dailyWrites: input.dailyWrites ?? 0,
            dailyRecalls: 25,
            dailyExports: 0,
            dayUtc: "2026-12-20",
            resetsAt: "2026-12-21T00:00:00.000Z",
          };
        },
        async getIndexInventory() {
          return {
            indexableMemories: indexable.length,
            purgeableMemories: purgeable.length,
            indexableMemoryIds: indexable,
            purgeableMemoryIds: purgeable,
          };
        },
        async getIngestionGeneration() {
          return 0;
        },
      };
      const overrides = {
        OPENMEMORY_OPERATOR_SECRET: SECRET,
        MEMORY_GRAPHS: {
          idFromName(name: string) {
            tenants.push(name);
            return name;
          },
          get: () => graph,
        },
        ...(input.semantic === false
          ? {}
          : {
              AI: {},
              MEMORY_VECTORS: {
                async getByIds(ids: string[]) {
                  const present = new Set(
                    (input.indexed ?? []).map((id) =>
                      semanticVectorId("alice", id),
                    ),
                  );
                  return ids
                    .filter((id) => present.has(id))
                    .map((id) => ({ id }));
                },
              },
            }),
      } as unknown as Partial<Env>;
      return { ...makeEnv(overrides), tenants, usageNow };
    };
    const usage = (env: Env, workspaceId: string) =>
      call<TenantUsage>(env, `/v1/operator/tenants/${workspaceId}/usage`);

    test("reports usage against the plan and a current vector index", async () => {
      const { env, tenants, usageNow } = graphEnv({
        indexable: ["m1", "m2"],
        purgeable: ["old"],
        indexed: ["m1", "m2"],
        dailyWrites: 10,
      });
      const { status, body } = await usage(env, "ws-alice");
      expect(status).toBe(200);
      expect(body).toEqual({
        workspaceId: "ws-alice",
        tenantId: "alice",
        plan: "free",
        effectivePlan: "free",
        proViaAllowlist: false,
        quota: {
          activeMemories: {
            used: 2,
            limit: 250,
            ratio: 0.008,
            exceeded: false,
          },
          dailyWrites: { used: 10, limit: 50, ratio: 0.2, exceeded: false },
          dailyRecalls: { used: 25, limit: 100, ratio: 0.25, exceeded: false },
          dailyExports: { used: 0, limit: 3, ratio: 0, exceeded: false },
        },
        overQuota: [],
        dayUtc: "2026-12-20",
        resetsAt: "2026-12-21T00:00:00.000Z",
        semanticIndex: {
          status: "current",
          configured: true,
          expectedVectors: 2,
          staleVectorCandidates: 1,
          checkedVectorSample: 2,
          missingVectors: 0,
          staleVectors: 0,
          repairRecommended: false,
        },
      });
      expect(new Set(tenants)).toEqual(new Set(["alice"]));
      expect(usageNow).toEqual([NOW]);
    });

    test("flags a tenant over its plan limits", async () => {
      const { env } = graphEnv({ activeMemories: 600, dailyWrites: 50 });
      const { body } = await usage(env, "ws-alice");
      expect(body.overQuota).toEqual(["activeMemories"]);
      expect(body.quota.activeMemories).toEqual({
        used: 600,
        limit: 250,
        ratio: 2.4,
        exceeded: true,
      });
      // At the limit is not over it.
      expect(body.quota.dailyWrites.exceeded).toBe(false);
    });

    test("measures usage against the effective plan for allowlisted owners", async () => {
      const { env } = graphEnv({ activeMemories: 600 });
      env.OPENMEMORY_PRO_EMAILS = "Alice@Example.com";
      const { body } = await usage(env, "ws-alice");
      expect(body).toMatchObject({
        plan: "free",
        effectivePlan: "pro",
        proViaAllowlist: true,
        overQuota: [],
      });
      expect(body.quota.activeMemories.limit).toBe(25_000);
    });

    test("counts missing and stale vectors without returning memory ids", async () => {
      const { env } = graphEnv({
        indexable: ["m1", "m2", "m3"],
        purgeable: ["old1", "old2"],
        indexed: ["m1", "old2"],
      });
      const { body } = await usage(env, "ws-alice");
      expect(body.semanticIndex).toEqual({
        status: "needs_repair",
        configured: true,
        expectedVectors: 3,
        staleVectorCandidates: 2,
        checkedVectorSample: 3,
        missingVectors: 2,
        staleVectors: 1,
        repairRecommended: true,
      });
      expect(JSON.stringify(body)).not.toMatch(/m2|m3|old2/);
    });

    test("reports an unconfigured index when Vectorize is not bound", async () => {
      const { env } = graphEnv({ indexable: ["m1"], semantic: false });
      const { body } = await usage(env, "ws-alice");
      expect(body.semanticIndex).toMatchObject({
        status: "unconfigured",
        configured: false,
        expectedVectors: 1,
        repairRecommended: true,
      });
    });

    test("rejects unknown workspaces, a missing graph binding, and other methods", async () => {
      const { env } = graphEnv();
      expect(await usage(env, "ws-missing")).toEqual({
        status: 404,
        body: { error: "workspace_not_found" },
      });
      expect(await usage(env, "%E0%A4%A")).toEqual({
        status: 400,
        body: { error: "invalid_request" },
      });
      expect(
        (
          await call(env, "/v1/operator/tenants/ws-alice/usage", {
            method: "POST",
          })
        ).status,
      ).toBe(404);
      const { env: bare } = makeEnv({ OPENMEMORY_OPERATOR_SECRET: SECRET });
      expect(await usage(bare, "ws-alice")).toEqual({
        status: 503,
        body: { error: "memory_graphs_unavailable" },
      });
    });

    test("requires operator credentials", async () => {
      const { env, tenants } = graphEnv();
      const response = await handleOperatorRequest(
        env,
        req("/v1/operator/tenants/ws-alice/usage"),
      );
      expect(response.status).toBe(401);
      expect(tenants).toEqual([]);
    });
  });

  test("unknown operator paths return 404 after authentication", async () => {
    const { env } = makeEnv({ OPENMEMORY_OPERATOR_SECRET: SECRET });
    expect((await call(env, "/v1/operator/nope")).status).toBe(404);
    expect(
      (await call(env, "/v1/operator/tenants", { method: "DELETE" })).status,
    ).toBe(404);
  });

  test("GET /v1/operator/tenants treats empty limit/offset as defaults", async () => {
    const { env } = makeEnv({ OPENMEMORY_OPERATOR_SECRET: SECRET });
    const { status, body } = await call<TenantList>(
      env,
      "/v1/operator/tenants?limit=&offset=",
    );
    expect(status).toBe(200);
    expect(body).toMatchObject({ total: 3, limit: 50, offset: 0 });
    const audit = await call<AuditList>(env, "/v1/operator/audit?limit=");
    expect(audit.status).toBe(200);
    expect(audit.body.limit).toBe(50);
  });

  test("GET /v1/operator/tenants matches the pro allowlist case-insensitively", async () => {
    const { env, sqlite } = makeEnv({
      OPENMEMORY_OPERATOR_SECRET: SECRET,
      OPENMEMORY_PRO_EMAILS: "carol@example.com",
    });
    sqlite
      .prepare("UPDATE user SET email=? WHERE id='carol'")
      .run(" Carol@Example.com ");
    const ids = async (query: string) =>
      (
        await call<TenantList>(env, `/v1/operator/tenants${query}`)
      ).body.tenants.map((t) => t.workspaceId);
    expect(await ids("?plan=pro")).toEqual(["ws-carol", "ws-bob"]);
    expect(await ids("?plan=free")).toEqual(["ws-alice"]);
  });

  test("GET /v1/operator/tenants keeps member-count lookups under D1's bound-parameter cap", async () => {
    const sqlite = database();
    for (let i = 0; i < 150; i++)
      sqlite
        .prepare(
          "INSERT INTO workspace(id,owner_user_id,name,plan,created_at,updated_at) VALUES(?,?,?,?,?,?)",
        )
        .run(`ws-bulk-${i}`, "dave", `Bulk ${i}`, "free", 1000 + i, 1000 + i);
    sqlite
      .prepare(
        "INSERT INTO workspace_member(id,workspace_id,user_id,email,role,status,accepted_at,created_at,updated_at) VALUES('mb','ws-bulk-0','alice','alice@example.com','member','active',1,1,1)",
      )
      .run();
    const db = d1(sqlite);
    const maxBound = { value: 0 };
    const guarded = {
      ...db,
      prepare(query: string) {
        const statement = db.prepare(query);
        const bind = statement.bind.bind(statement);
        statement.bind = (...values: (string | number | null)[]) => {
          maxBound.value = Math.max(maxBound.value, values.length);
          if (values.length > 100)
            throw new Error(`too many SQL variables: ${values.length}`);
          return bind(...values);
        };
        return statement;
      },
    };
    const env = {
      AUTH_DB: guarded,
      OPENMEMORY_OPERATOR_SECRET: SECRET,
    } as unknown as Env;
    const { status, body } = await call<TenantList>(
      env,
      "/v1/operator/tenants?limit=200",
    );
    expect(status).toBe(200);
    expect(body.total).toBe(153);
    expect(body.tenants).toHaveLength(153);
    expect(maxBound.value).toBeLessThanOrEqual(100);
    const counts = new Map(
      body.tenants.map((t) => [t.workspaceId, t.memberCount]),
    );
    expect(counts.get("ws-bulk-0")).toBe(1);
    expect(counts.get("ws-alice")).toBe(2);
    expect(counts.get("ws-bob")).toBe(1);
  });

  test("PATCH rejects malformed percent-encoding in the workspace id", async () => {
    const { env } = makeEnv({ OPENMEMORY_OPERATOR_SECRET: SECRET });
    expect(await patchPlan(env, "%ZZ", { plan: "pro" })).toEqual({
      status: 400,
      body: { error: "invalid_request" },
    });
  });

  test("PATCH returns 409 without auditing when the plan changes concurrently", async () => {
    const sqlite = database();
    const db = d1(sqlite);
    const racing = {
      ...db,
      prepare(query: string) {
        // Simulate another operator committing between the read and the write.
        if (/^update\s+"workspace"/i.test(query))
          sqlite.exec("UPDATE workspace SET plan='pro' WHERE id='ws-alice'");
        return db.prepare(query);
      },
    };
    const env = {
      AUTH_DB: racing,
      OPENMEMORY_OPERATOR_SECRET: SECRET,
    } as unknown as Env;
    expect(await patchPlan(env, "ws-alice", { plan: "pro" })).toEqual({
      status: 409,
      body: { error: "conflict" },
    });
    expect(
      sqlite
        .prepare(
          "SELECT count(*) AS n FROM workspace_audit WHERE action LIKE 'operator.%'",
        )
        .get(),
    ).toEqual({ n: 0 });
  });

  test("CORS preflight for operator routes allows operator credential headers", () => {
    const { env } = makeEnv();
    const headers = corsHeaders(
      req("/v1/operator/tenants", {
        method: "OPTIONS",
        headers: {
          origin: PROD,
          "access-control-request-method": "PATCH",
          "access-control-request-headers":
            "x-openmemory-operator-secret, cf-access-jwt-assertion",
        },
      }),
      env,
    );
    expect(headers.get("access-control-allow-origin")).toBe(PROD);
    const allowed = (headers.get("access-control-allow-headers") ?? "")
      .split(",")
      .map((value) => value.trim());
    expect(allowed).toEqual(
      expect.arrayContaining([
        "x-openmemory-operator-secret",
        "x-openmemory-operator-email",
        "cf-access-jwt-assertion",
      ]),
    );
  });
});
