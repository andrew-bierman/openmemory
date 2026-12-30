import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { beforeAll, describe, expect, test, vi } from "vitest";
import { constantTimeEqual, readBearerToken } from "../src/auth";
import { corsHeaders } from "../src/cors";
import type { Env } from "../src/env";
import { verifyOAuthAccessToken } from "../src/oauth-access-token";
import {
  createBoundRefreshToken,
  createGrantClaimsResolver,
  readTokenClientId,
} from "../src/oauth-grant";
import { classifyV1BearerAccess } from "../src/v1-bearer-access";

const ORIGIN = "https://openmemory.example.com";
const ISSUER = `${ORIGIN}/api/auth`;
const AUDIENCE = `${ORIGIN}/mcp`;
const SUBJECT = "user-perf";
const CLIENT_ID = "client-perf";

let keyPair: Awaited<ReturnType<typeof generateKeyPair>>;
let publicKeyJson: string;

beforeAll(async () => {
  keyPair = await generateKeyPair("EdDSA");
  publicKeyJson = JSON.stringify(await exportJWK(keyPair.publicKey));
});

async function signAccessToken(
  overrides: Record<string, unknown> = {},
  issuedAt = Math.floor(Date.now() / 1000) - 10,
) {
  return new SignJWT({
    tenantId: SUBJECT,
    grantId: "grant-perf",
    grantVersion: "ver-1",
    azp: CLIENT_ID,
    scope: "memory:read memory:write",
    ...overrides,
  })
    .setProtectedHeader({ alg: "EdDSA", kid: "kid-perf" })
    .setSubject(SUBJECT)
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setIssuedAt(issuedAt)
    .setExpirationTime(issuedAt + 3600)
    .sign(keyPair.privateKey);
}

describe("verifyOAuthAccessToken hot-path optimizations", () => {
  test("overlaps user allowlist and consent D1 lookups in parallel", async () => {
    const issuedAt = Math.floor(Date.now() / 1000) - 10;
    const token = await signAccessToken({}, issuedAt);

    let inFlight = 0;
    let maxInFlight = 0;
    let releaseQueries!: () => void;
    const barrier = new Promise<void>((resolve) => {
      releaseQueries = resolve;
    });

    const authDb = {
      prepare(sql: string) {
        if (sql.includes('from "jwks"')) {
          return {
            bind() {
              return this;
            },
            raw: async () => [["kid-perf", publicKeyJson]],
          };
        }
        if (sql.toLowerCase().includes("email_verified")) {
          return {
            bind: () => ({
              raw: async () => {
                inFlight += 1;
                maxInFlight = Math.max(maxInFlight, inFlight);
                if (inFlight === 2) releaseQueries();
                await barrier;
                inFlight -= 1;
                return [["member@example.test", 1]];
              },
            }),
          };
        }
        if (sql.includes('from "oauth_consent"')) {
          return {
            bind: () => ({
              raw: async () => {
                inFlight += 1;
                maxInFlight = Math.max(maxInFlight, inFlight);
                if (inFlight === 2) releaseQueries();
                await barrier;
                inFlight -= 1;
                return [
                  [
                    "grant-perf",
                    "ver-1",
                    0,
                    "memory:read memory:write",
                    issuedAt - 5,
                  ],
                ];
              },
            }),
          };
        }
        return { bind: () => ({ raw: async () => [] }) };
      },
    } as unknown as Env["AUTH_DB"];

    const env = {
      AUTH_DB: authDb,
      OPENMEMORY_AUTH_ALLOWED_EMAILS: "member@example.test",
    } as unknown as Env;

    const result = await verifyOAuthAccessToken(env, token, {
      issuer: ISSUER,
      audience: AUDIENCE,
    });

    expect(maxInFlight).toBe(2);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.scopes.has("memory:read")).toBe(true);
      expect(result.scopes.has("memory:write")).toBe(true);
    }
  });

  test.each([
    { scopes: "memory:read memory:write", expectedOk: true },
    { scopes: '["memory:read","memory:write"]', expectedOk: true },
    { scopes: "memory:read", expectedOk: false },
    { scopes: "123", expectedOk: false },
    { scopes: '{"memory:read":true}', expectedOk: false },
    { scopes: "true", expectedOk: false },
  ])(
    "validates stored grant scopes consistently for $scopes",
    async ({ scopes, expectedOk }) => {
      const issuedAt = Math.floor(Date.now() / 1000) - 10;
      const token = await signAccessToken({}, issuedAt);
      const authDb = {
        prepare(sql: string) {
          if (sql.includes('from "jwks"')) {
            return {
              bind() {
                return this;
              },
              raw: async () => [["kid-perf", publicKeyJson]],
            };
          }
          if (sql.toLowerCase().includes("email_verified")) {
            return {
              bind: () => ({
                raw: async () => [["member@example.test", 1]],
              }),
            };
          }
          if (sql.includes('from "oauth_consent"')) {
            return {
              bind: () => ({
                raw: async () => [
                  ["grant-perf", "ver-1", 0, scopes, issuedAt - 5],
                ],
              }),
            };
          }
          return { bind: () => ({ raw: async () => [] }) };
        },
      } as unknown as Env["AUTH_DB"];

      const env = {
        AUTH_DB: authDb,
        OPENMEMORY_AUTH_ALLOWED_EMAILS: "member@example.test",
      } as unknown as Env;

      const result = await verifyOAuthAccessToken(env, token, {
        issuer: ISSUER,
        audience: AUDIENCE,
      });

      expect(result.ok).toBe(expectedOk);
      if (!expectedOk && !result.ok) {
        expect(result.reason).toBe("inactive_grant");
      }
    },
  );

  test("cancels error response body when HTTP JWKS fetch fails", async () => {
    const token = await signAccessToken();
    const cancel = vi.fn(async () => undefined);
    const originalFetch = globalThis.fetch;
    globalThis.fetch = Object.assign(
      vi.fn(async () => ({
        ok: false,
        status: 503,
        body: { cancel },
      })),
      { preconnect: () => {} },
    ) as unknown as typeof fetch;

    try {
      const result = await verifyOAuthAccessToken({} as Env, token, {
        issuer: ISSUER,
        audience: AUDIENCE,
      });
      expect(result).toEqual({ ok: false, reason: "unavailable" });
      expect(cancel).toHaveBeenCalledTimes(1);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe("OAuth grant resolver single-clone and fail-fast behavior", () => {
  test("does not clone non-token auth requests", () => {
    const req = new Request(`${ORIGIN}/api/auth/get-session`, {
      method: "GET",
    });
    const cloneSpy = vi.spyOn(req, "clone");
    createGrantClaimsResolver({} as Env, req);
    expect(cloneSpy).not.toHaveBeenCalled();
  });

  test("clones /oauth2/token requests once and rejects unbound refresh tokens before hitting D1", async () => {
    const prepare = vi.fn(() => ({
      bind: () => ({ raw: async () => [["grant-perf", "ver-1"]] }),
    }));
    const env = { AUTH_DB: { prepare } } as unknown as Env;

    const req = new Request(`${ORIGIN}/api/auth/oauth2/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "client_id=client-A&grant_type=refresh_token&refresh_token=om_rt_legacy",
    });
    const cloneSpy = vi.spyOn(req, "clone");
    const resolver = createGrantClaimsResolver(env, req);

    expect(cloneSpy).toHaveBeenCalledTimes(1);
    await expect(resolver.prepare("user-A", "refresh_token")).rejects.toThrow();
    expect(prepare).not.toHaveBeenCalled();
  });

  test("creates 64-hex-nonce bound refresh tokens and validates JSON refresh bodies in one pass", async () => {
    const refreshToken = createBoundRefreshToken({
      grantId: "grant-1",
      grantVersion: "ver-9",
    });
    expect(refreshToken).toMatch(/^g1\.[a-f0-9]{64}\..+$/);

    const prepare = vi.fn(() => ({
      bind: () => ({ raw: async () => [["grant-1", "ver-9"]] }),
    }));
    const env = { AUTH_DB: { prepare } } as unknown as Env;

    const req = new Request(`${ORIGIN}/api/auth/oauth2/token`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_id: "client-A",
        grant_type: "refresh_token",
        refresh_token: `om_rt_${refreshToken}`,
      }),
    });
    const resolver = createGrantClaimsResolver(env, req);
    await req.text();
    await resolver.prepare("user-A", "refresh_token");
    expect(await resolver.claims("user-A")).toEqual({
      tenantId: "user-A",
      grantId: "grant-1",
      grantVersion: "ver-9",
    });
    expect(prepare).toHaveBeenCalledTimes(1);

    const basicReq = new Request(`${ORIGIN}/api/auth/oauth2/token`, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        authorization: `Basic ${btoa("client-basic:top-secret")}`,
      },
      body: "",
    });
    expect(await readTokenClientId(basicReq)).toBe("client-basic");
  });
});

describe("corsHeaders, auth helpers, and v1 bearer classification", () => {
  test("handles same-origin, configured allowlists, localhost, and headerless requests consistently", () => {
    const env = {
      BETTER_AUTH_URL: ORIGIN,
      OPENMEMORY_CORS_ALLOWED_ORIGINS:
        " , https://app.partner.test/sub , null , https://console.partner.test ",
    } as unknown as Env;

    const sameOrigin = corsHeaders(
      new Request(`${ORIGIN}/v1/memories`, {
        headers: { origin: ORIGIN },
      }),
      env,
    );
    expect(sameOrigin.get("access-control-allow-origin")).toBe(ORIGIN);
    expect(sameOrigin.get("access-control-allow-credentials")).toBe("true");

    const allowlisted = corsHeaders(
      new Request(`${ORIGIN}/v1/memories`, {
        headers: { origin: "https://console.partner.test" },
      }),
      env,
    );
    expect(allowlisted.get("access-control-allow-origin")).toBe(
      "https://console.partner.test",
    );

    const headerless = corsHeaders(new Request(`${ORIGIN}/v1/memories`), env);
    expect(headerless.get("vary")).toBe("Origin");
    expect(headerless.get("access-control-allow-origin")).toBeNull();

    const localDev = corsHeaders(
      new Request("http://127.0.0.1:8787/v1/memories", {
        headers: { origin: "http://localhost:5173" },
      }),
      {} as Env,
    );
    expect(localDev.get("access-control-allow-origin")).toBe(
      "http://localhost:5173",
    );
  });

  test("preserves bearer token parsing, constantTimeEqual, and v1 access classification", async () => {
    expect(readBearerToken("bearer   abc.def.ghi  ")).toBe("abc.def.ghi");
    expect(readBearerToken("Basic abc")).toBeUndefined();
    expect(await constantTimeEqual("secret-token", "secret-token")).toBe(true);
    expect(await constantTimeEqual("secret-token", "secret-tokeN")).toBe(false);

    expect(classifyV1BearerAccess("POST", "/v1/memories///")).toBe("write");
    expect(classifyV1BearerAccess("POST", "/v1/recall/")).toBe("read");
    expect(classifyV1BearerAccess("POST", "/v1/memories/mem-1/feedback")).toBe(
      "write",
    );
    expect(
      classifyV1BearerAccess("POST", "/v1/dream/runs/run-1/apply"),
    ).toBe("write");
    expect(classifyV1BearerAccess("PATCH", "/v1/memories/mem-1")).toBe("write");
    expect(classifyV1BearerAccess("DELETE", "/v1/memories")).toBe(
      "session_only",
    );
    expect(classifyV1BearerAccess("GET", "/v1/plugins")).toBe("session_only");
    expect(classifyV1BearerAccess("GET", "/v1/sandboxes/sb-1")).toBe(
      "session_only",
    );
  });
});
