import { describe, expect, test } from "vitest";
import type { Env } from "../src/env";
import {
  checkOAuthRegistrationRateLimit,
  isOAuthClientRegistrationRequest,
  OAUTH_REGISTRATION_LIMITS,
} from "../src/operational-controls";

const REGISTRATION_URL = "https://openmemory.test/api/auth/oauth2/register";

type Bucket = { count: number; resetAt: number };

// The shared Durable Object limiter: one fixed 60 second window per key.
function limiterEnv() {
  const buckets = new Map<string, Bucket>();
  const keys: string[] = [];
  const env = {
    MEMORY_GRAPHS: {
      idFromName: (name: string) => name,
      get: () => ({
        checkRateLimit: async ({
          key,
          limit,
          now,
        }: {
          key: string;
          limit: number;
          now: number;
        }) => {
          keys.push(key);
          const bucket = buckets.get(key);
          const current =
            bucket && bucket.resetAt > now
              ? bucket
              : { count: 0, resetAt: now + 60_000 };
          current.count += 1;
          buckets.set(key, current);

          return {
            enabled: true,
            headers: { "x-ratelimit-limit": String(limit) },
            limit,
            limited: current.count > limit,
            remaining: Math.max(0, limit - current.count),
            retryAfterSeconds: Math.max(
              1,
              Math.ceil((current.resetAt - now) / 1_000),
            ),
            scope: "global" as const,
          };
        },
      }),
    },
  } as unknown as Env;

  return { env, keys };
}

function registration(ip: string) {
  return new Request(REGISTRATION_URL, {
    method: "POST",
    headers: { "content-type": "application/json", "cf-connecting-ip": ip },
    body: JSON.stringify({ client_name: "MCP client" }),
  });
}

describe("unauthenticated OAuth client registration", () => {
  test("stops one caller that keeps registering", async () => {
    const { env, keys } = limiterEnv();
    const now = 1_000;

    for (
      let attempt = 1;
      attempt <= OAUTH_REGISTRATION_LIMITS.caller;
      attempt += 1
    ) {
      const result = await checkOAuthRegistrationRateLimit(
        registration("203.0.113.7"),
        env,
        now,
      );
      expect(result?.limited, `attempt ${attempt}`).toBe(false);
    }

    const limited = await checkOAuthRegistrationRateLimit(
      registration("203.0.113.7"),
      env,
      now,
    );
    expect(limited).toMatchObject({
      limited: true,
      remaining: 0,
      limit: OAUTH_REGISTRATION_LIMITS.caller,
    });
    expect(limited?.retryAfterSeconds).toBeGreaterThan(0);
    expect(keys).toContain("oauth-register:caller:203.0.113.7");
    expect(keys).toContain("oauth-register:global");
  });

  test("leaves another caller its own budget", async () => {
    const { env } = limiterEnv();
    const now = 2_000;

    for (
      let attempt = 1;
      attempt <= OAUTH_REGISTRATION_LIMITS.caller + 1;
      attempt += 1
    ) {
      await checkOAuthRegistrationRateLimit(
        registration("203.0.113.8"),
        env,
        now,
      );
    }

    const other = await checkOAuthRegistrationRateLimit(
      registration("203.0.113.9"),
      env,
      now,
    );
    expect(other?.limited).toBe(false);
  });

  test("caps the whole endpoint per minute, across callers", async () => {
    const { env, keys } = limiterEnv();
    const now = 3_000;

    for (
      let caller = 0;
      caller < OAUTH_REGISTRATION_LIMITS.global;
      caller += 1
    ) {
      const result = await checkOAuthRegistrationRateLimit(
        registration(`198.51.100.${caller}`),
        env,
        now,
      );
      expect(result?.limited, `caller ${caller}`).toBe(false);
    }

    const limited = await checkOAuthRegistrationRateLimit(
      registration("198.51.100.250"),
      env,
      now,
    );
    expect(limited).toMatchObject({
      limited: true,
      limit: OAUTH_REGISTRATION_LIMITS.global,
    });
    expect(keys.at(-1)).toBe("oauth-register:global");
  });

  test.each([
    ["a preflight", new Request(REGISTRATION_URL, { method: "OPTIONS" })],
    ["a read", new Request(REGISTRATION_URL)],
    [
      "a token request",
      new Request("https://openmemory.test/api/auth/oauth2/token", {
        method: "POST",
      }),
    ],
    [
      "a different path below the endpoint",
      new Request(`${REGISTRATION_URL}/extra`, { method: "POST" }),
    ],
    [
      "a dashboard request",
      new Request("https://openmemory.test/v1/oauth/clients", {
        method: "POST",
      }),
    ],
  ])("spends nothing on %s", async (_name, request) => {
    const { env, keys } = limiterEnv();

    expect(isOAuthClientRegistrationRequest(request)).toBe(false);
    await expect(
      checkOAuthRegistrationRateLimit(request, env, 4_000),
    ).resolves.toBeUndefined();
    expect(keys).toEqual([]);
  });

  test("still limits when the Durable Object binding is absent", async () => {
    const env = {} as unknown as Env;
    const now = 5_000;

    for (
      let attempt = 1;
      attempt <= OAUTH_REGISTRATION_LIMITS.caller;
      attempt += 1
    ) {
      const result = await checkOAuthRegistrationRateLimit(
        registration("192.0.2.77"),
        env,
        now,
      );
      expect(result?.limited, `attempt ${attempt}`).toBe(false);
    }

    const limited = await checkOAuthRegistrationRateLimit(
      registration("192.0.2.77"),
      env,
      now,
    );
    expect(limited).toMatchObject({ limited: true, scope: "isolate" });
  });
});
