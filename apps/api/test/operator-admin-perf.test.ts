import { existsSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, test } from "vitest";
import type { Env } from "../src/env";
import {
  authenticateOperatorRequest,
  clearOperatorJwksCache,
  listOperatorTenants,
  parseOperatorAuditAction,
} from "../src/operator-admin";
import * as operatorAuth from "../src/operator-auth";

const TEAM = "biermancollective";
const ISSUER = `https://${TEAM}.cloudflareaccess.com`;
const AUD = "operator-app-audience-tag";
const OPERATOR = "andrew@example.com";
const NOW = Date.UTC(2026, 11, 20, 12, 0, 0);
const NOW_S = Math.floor(NOW / 1000);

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

async function signJwt(key: KeyPair, teamDomain = TEAM) {
  const head = encodeJson({ alg: "RS256", typ: "JWT", kid: key.kid });
  const body = encodeJson({
    iss: `https://${teamDomain}.cloudflareaccess.com`,
    aud: [AUD],
    email: OPERATOR,
    iat: NOW_S - 10,
    nbf: NOW_S - 10,
    exp: NOW_S + 600,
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

function makeAccessEnv(overrides: Partial<Env> = {}): Env {
  return {
    CF_ACCESS_TEAM_DOMAIN: TEAM,
    CF_ACCESS_AUD: AUD,
    OPENMEMORY_OPERATOR_EMAILS: OPERATOR,
    ...overrides,
  } as unknown as Env;
}

function reqWithJwt(token: string) {
  return new Request("https://openmemory.example.com/v1/operator/me", {
    headers: { "cf-access-jwt-assertion": token },
  });
}

function createSqliteD1(sqlite: DatabaseSync) {
  return {
    prepare(query: string) {
      let params: (string | number | null)[] = [];
      const stmt = {
        bind(...values: (string | number | null)[]) {
          params = values;
          return stmt;
        },
        async all() {
          const rows = sqlite.prepare(query).all(...params);
          return { results: rows, success: true, meta: {} };
        },
        async raw() {
          const prepared = sqlite.prepare(query) as ReturnType<
            DatabaseSync["prepare"]
          > & { setReturnArrays(enabled: boolean): void };
          prepared.setReturnArrays(true);
          return prepared.all(...params) as unknown as unknown[][];
        },
        async first() {
          const row = sqlite.prepare(query).get(...params);
          return row ?? null;
        },
        async run() {
          const result = sqlite.prepare(query).run(...params);
          return {
            success: true,
            meta: { changes: Number(result.changes) },
            results: [],
          };
        },
      };
      return stmt;
    },
  } as unknown as Env["AUTH_DB"];
}

function seedManyTenants(count: number) {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys=ON");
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
    if (existsSync(file)) sqlite.exec(readFileSync(file, "utf8"));
  }
  const insertUser = sqlite.prepare(
    "INSERT INTO user(id,name,email,email_verified,created_at,updated_at) VALUES(?,?,?,1,100,100)",
  );
  const insertWorkspace = sqlite.prepare(
    "INSERT INTO workspace(id,owner_user_id,name,plan,created_at,updated_at) VALUES(?,?,?,?,?,?)",
  );
  const insertMember = sqlite.prepare(
    "INSERT INTO workspace_member(id,workspace_id,user_id,email,role,status,accepted_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,100,100)",
  );
  for (let i = 0; i < count; i += 1) {
    const userId = `user-${String(i).padStart(3, "0")}`;
    const wsId = `ws-${String(i).padStart(3, "0")}`;
    const email = `${userId}@example.com`;
    insertUser.run(userId, `User ${i}`, email);
    insertWorkspace.run(
      wsId,
      userId,
      `Workspace ${i}`,
      i % 5 === 0 ? "pro" : "free",
      1000 + i,
      1000 + i,
    );
    insertMember.run(
      `mem-${i}-owner`,
      wsId,
      userId,
      email,
      "admin",
      "active",
      100,
    );
    if (i % 2 === 0) {
      insertMember.run(
        `mem-${i}-extra`,
        wsId,
        null,
        `guest-${i}@example.com`,
        "member",
        "active",
        100,
      );
    }
  }
  return sqlite;
}

describe("operator-auth modularization and JWKS performance", () => {
  beforeEach(() => {
    clearOperatorJwksCache();
  });

  test("operator-admin re-exports operator-auth entry points", () => {
    expect(authenticateOperatorRequest).toBe(
      operatorAuth.authenticateOperatorRequest,
    );
    expect(clearOperatorJwksCache).toBe(operatorAuth.clearOperatorJwksCache);
  });

  test("coalesces concurrent JWKS fetches for the same team domain", async () => {
    const key = await makeKey("coalesce-k1");
    const token = await signJwt(key);
    let releaseFetch!: () => void;
    const fetchGate = new Promise<void>((resolve) => {
      releaseFetch = resolve;
    });
    const calls: string[] = [];
    const fetchFn = (async (input: RequestInfo | URL) => {
      calls.push(String(input));
      await fetchGate;
      return new Response(JSON.stringify({ keys: [key.jwk] }), {
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const env = makeAccessEnv();
    const pending = Array.from({ length: 5 }, () =>
      authenticateOperatorRequest(reqWithJwt(token), env, {
        fetchFn,
        now: NOW,
      }),
    );

    // Wait one tick so all 5 concurrent callers attach to the single in-flight fetch.
    await Promise.resolve();
    expect(calls).toEqual([`${ISSUER}/cdn-cgi/access/certs`]);
    releaseFetch();

    const results = await Promise.all(pending);
    expect(results).toHaveLength(5);
    for (const result of results) {
      expect(result).toEqual({
        ok: true,
        actorEmail: OPERATOR,
        authMethod: "cloudflare_access",
      });
    }
    expect(calls).toHaveLength(1);
  });

  test("evicts failed in-flight JWKS fetches so retries recover immediately", async () => {
    const key = await makeKey("retry-k1");
    const token = await signJwt(key);
    let shouldFail = true;
    let fetchCount = 0;
    const fetchFn = (async () => {
      fetchCount += 1;
      if (shouldFail) {
        return new Response("upstream down", { status: 502 });
      }
      return new Response(JSON.stringify({ keys: [key.jwk] }), {
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const env = makeAccessEnv();
    const firstWave = await Promise.all([
      authenticateOperatorRequest(reqWithJwt(token), env, {
        fetchFn,
        now: NOW,
      }),
      authenticateOperatorRequest(reqWithJwt(token), env, {
        fetchFn,
        now: NOW,
      }),
    ]);
    expect(fetchCount).toBe(1);
    for (const result of firstWave) {
      expect(result).toMatchObject({ ok: false, status: 503 });
    }

    shouldFail = false;
    const recovered = await authenticateOperatorRequest(
      reqWithJwt(token),
      env,
      { fetchFn, now: NOW + 1000 },
    );
    expect(recovered.ok).toBe(true);
    expect(fetchCount).toBe(2);
  });

  test("imports valid RSA JWKs in parallel while skipping malformed keys", async () => {
    const [k1, k2] = await Promise.all([
      makeKey("parallel-k1"),
      makeKey("parallel-k2"),
    ]);
    const [t1, t2] = await Promise.all([signJwt(k1), signJwt(k2)]);
    const fetchFn = (async () =>
      new Response(
        JSON.stringify({
          keys: [
            { kty: "RSA", kid: "broken", alg: "RS256", use: "sig", n: "!!", e: "AQAB" },
            k1.jwk,
            k2.jwk,
          ],
        }),
        { headers: { "content-type": "application/json" } },
      )) as unknown as typeof fetch;

    const env = makeAccessEnv();
    const [r1, r2] = await Promise.all([
      authenticateOperatorRequest(reqWithJwt(t1), env, { fetchFn, now: NOW }),
      authenticateOperatorRequest(reqWithJwt(t2), env, { fetchFn, now: NOW }),
    ]);
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
  });

  test("bounds the JWKS cache to 16 team domains via LRU eviction", async () => {
    const key = await makeKey("lru-k1");
    const calls: string[] = [];
    const fetchFn = (async (input: RequestInfo | URL) => {
      calls.push(String(input));
      return new Response(JSON.stringify({ keys: [key.jwk] }), {
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;

    // Populate 17 distinct team domains so team-00 is evicted.
    for (let i = 0; i < 17; i += 1) {
      const team = `team-${String(i).padStart(2, "0")}`;
      const token = await signJwt(key, team);
      const result = await authenticateOperatorRequest(
        reqWithJwt(token),
        makeAccessEnv({ CF_ACCESS_TEAM_DOMAIN: team }),
        { fetchFn, now: NOW + i },
      );
      expect(result.ok).toBe(true);
    }
    expect(calls).toHaveLength(17);

    // team-01 should still be cached, while team-00 must refetch.
    const team01 = await authenticateOperatorRequest(
      reqWithJwt(await signJwt(key, "team-01")),
      makeAccessEnv({ CF_ACCESS_TEAM_DOMAIN: "team-01" }),
      { fetchFn, now: NOW + 100 },
    );
    expect(team01.ok).toBe(true);
    expect(calls).toHaveLength(17);

    const team00 = await authenticateOperatorRequest(
      reqWithJwt(await signJwt(key, "team-00")),
      makeAccessEnv({ CF_ACCESS_TEAM_DOMAIN: "team-00" }),
      { fetchFn, now: NOW + 101 },
    );
    expect(team00.ok).toBe(true);
    expect(calls).toHaveLength(18);
  });

  test("listOperatorTenants chunks >80 workspaces and resolves allowlisted plans in O(1)", async () => {
    const sqlite = seedManyTenants(95);
    const env = {
      AUTH_DB: createSqliteD1(sqlite),
      OPENMEMORY_PRO_EMAILS: "USER-001@example.com, user-094@example.com",
    } as unknown as Env;

    const result = await listOperatorTenants(env, { limit: 100, offset: 0 });
    expect(result.total).toBe(95);
    expect(result.tenants).toHaveLength(95);

    const byId = new Map(result.tenants.map((t) => [t.workspaceId, t]));
    expect(byId.get("ws-000")).toMatchObject({
      plan: "pro",
      effectivePlan: "pro",
      proViaAllowlist: false,
      memberCount: 2,
    });
    expect(byId.get("ws-001")).toMatchObject({
      plan: "free",
      effectivePlan: "pro",
      proViaAllowlist: true,
      memberCount: 1,
    });
    expect(byId.get("ws-094")).toMatchObject({
      plan: "free",
      effectivePlan: "pro",
      proViaAllowlist: true,
      memberCount: 2,
    });
    expect(byId.get("ws-083")).toMatchObject({
      plan: "free",
      effectivePlan: "free",
      proViaAllowlist: false,
      memberCount: 1,
    });
  });

  test("parseOperatorAuditAction handles valid, unknown, and malformed fields", () => {
    expect(
      parseOperatorAuditAction(
        "operator.plan_updated:free->pro|actor=ops%40example.com|reason=VIP%20tier",
      ),
    ).toEqual({
      kind: "operator.plan_updated",
      fromPlan: "free",
      toPlan: "pro",
      actorEmail: "ops@example.com",
      reason: "VIP tier",
    });
    expect(
      parseOperatorAuditAction(
        "operator.plan_updated:enterprise->pro|actor=%E0%A4%A",
      ),
    ).toEqual({
      kind: "operator.plan_updated",
      fromPlan: null,
      toPlan: "pro",
      actorEmail: "%E0%A4%A",
      reason: null,
    });
  });
});
