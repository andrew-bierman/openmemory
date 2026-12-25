import { describe, expect, test, vi } from "vitest";
import type { Env } from "../src/env";
import {
  checkOAuthRegistrationRateLimit,
  DEVICE_AUTHORIZATION_LIMITS,
  DEVICE_VERIFICATION_LIMITS,
  OAUTH_REGISTRATION_LIMITS,
} from "../src/operational-controls";

const base = "https://openmemory.test/api/auth";
const call = (method: string, path: string, ip: string) =>
  new Request(`${base}${path}`, {
    method,
    headers: { "cf-connecting-ip": ip },
  });

function limiterEnv() {
  const counts = new Map<string, number>();
  const env = {
    MEMORY_GRAPHS: {
      idFromName: (name: string) => name,
      get: () => ({
        checkRateLimit: async ({
          key,
          limit,
        }: {
          key: string;
          limit: number;
        }) => {
          const count = (counts.get(key) ?? 0) + 1;
          counts.set(key, count);
          return { limited: count > limit, limit, headers: {} };
        },
      }),
    },
  } as unknown as Env;
  return { env, counts };
}

describe("device authorization rate limits", () => {
  test("stops one caller that keeps asking for codes, and only for codes", async () => {
    const { env, counts } = limiterEnv();
    const ask = (ip: string) =>
      checkOAuthRegistrationRateLimit(call("POST", "/device/code", ip), env);
    for (let index = 0; index < DEVICE_AUTHORIZATION_LIMITS.caller; index++)
      expect((await ask("203.0.113.1"))?.limited).toBe(false);
    expect((await ask("203.0.113.1"))?.limited).toBe(true);
    expect((await ask("203.0.113.2"))?.limited).toBe(false);
    // Registering, which the CLI does first, has its own budget.
    const registration = await checkOAuthRegistrationRateLimit(
      call("POST", "/oauth2/register", "203.0.113.1"),
      env,
    );
    expect(registration).toMatchObject({
      limited: false,
      limit: OAUTH_REGISTRATION_LIMITS.global,
    });
    expect([...counts.keys()].sort()).toEqual([
      "device-code:caller:203.0.113.1",
      "device-code:caller:203.0.113.2",
      "device-code:global",
      "oauth-register:caller:203.0.113.1",
      "oauth-register:global",
    ]);
  });

  test("caps codes across callers", async () => {
    const { env } = limiterEnv();
    let limited = 0;
    for (let index = 0; index <= DEVICE_AUTHORIZATION_LIMITS.global; index++) {
      const result = await checkOAuthRegistrationRateLimit(
        call("POST", "/device/code", `198.51.100.${index}`),
        env,
      );
      if (result?.limited) limited++;
    }
    expect(limited).toBe(1);
  });

  test("counts looking up, approving and denying as guesses at one code", async () => {
    const { env, counts } = limiterEnv();
    const attempts = [
      ["GET", "/device?user_code=AAAAAAAA"],
      ["POST", "/device/approve"],
      ["POST", "/device/deny"],
    ] as const;
    let allowed = 0;
    for (let index = 0; index < 60; index++) {
      const [method, path] = attempts[index % 3] ?? attempts[0];
      const result = await checkOAuthRegistrationRateLimit(
        call(method, path, "203.0.113.3"),
        env,
      );
      if (!result?.limited) allowed++;
    }
    expect(allowed).toBe(DEVICE_VERIFICATION_LIMITS.caller);
    expect([...counts.keys()]).toEqual(["device-verify:caller:203.0.113.3"]);
  });

  test("leaves polling and the verification page to the general limit", async () => {
    const { env, counts } = limiterEnv();
    for (const request of [
      call("POST", "/oauth2/token", "203.0.113.4"),
      call("OPTIONS", "/device/code", "203.0.113.4"),
      new Request("https://openmemory.test/device?user_code=AAAAAAAA"),
    ])
      expect(
        await checkOAuthRegistrationRateLimit(request, env),
      ).toBeUndefined();
    expect(counts.size).toBe(0);
  });

  test("refuses when the shared limiter is unavailable", async () => {
    const env = {
      MEMORY_GRAPHS: {
        idFromName: (name: string) => name,
        get: () => ({
          checkRateLimit: async () => {
            throw new Error("overloaded");
          },
        }),
      },
    } as unknown as Env;
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(
        await checkOAuthRegistrationRateLimit(
          call("POST", "/device/code", "203.0.113.5"),
          env,
        ),
      ).toMatchObject({ limited: true, retryAfterSeconds: 5 });
      expect(String(errorSpy.mock.calls[0]?.[0])).toContain(
        '"limiter":"device_authorization"',
      );
    } finally {
      errorSpy.mockRestore();
    }
  });
});
