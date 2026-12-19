import { describe, expect, test } from "vitest";
import { checkDeepReadiness } from "../src/deep-readiness";
import type { Env } from "../src/env";

function makeAuthDb(options: {
  pingFails?: boolean;
  tables?: string[];
}): Env["AUTH_DB"] {
  const tables = options.tables ?? [
    "user",
    "session",
    "passwordless_otp",
    "send_budget",
  ];
  return {
    prepare(query: string) {
      return {
        bind() {
          return this;
        },
        async first() {
          if (query.includes("SELECT 1")) {
            if (options.pingFails) throw new Error("d1_down");
            return { ok: 1 };
          }
          return null;
        },
        async all() {
          if (query.includes("sqlite_master")) {
            return { results: tables.map((name) => ({ name })) };
          }
          return { results: [] };
        },
      };
    },
  } as unknown as Env["AUTH_DB"];
}

function makeHealthyEnv(overrides: Partial<Env> = {}): Env {
  return {
    MEMORY_GRAPHS: {} as Env["MEMORY_GRAPHS"],
    EMBEDDING_MODEL: "@cf/baai/bge-small-en-v1.5",
    AUTH_DB: makeAuthDb({}),
    EMAIL: {
      send: async () => ({ messageId: "msg-1" }),
    },
    EMAIL_FROM: "login@biermancollective.com",
    EMAIL_MODE: "production",
    BETTER_AUTH_SECRET: "test-secret-0123456789abcdef0123456789",
    OPENMEMORY_AUTH_ALLOWED_EMAILS: "owner@example.test",
    ...overrides,
  };
}

describe("checkDeepReadiness", () => {
  test("returns 200 when D1, auth schema, email delivery, passwordless, and DO bindings are ready", async () => {
    const result = await checkDeepReadiness(makeHealthyEnv());
    expect(result.status).toBe(200);
    expect(result.body).toEqual({
      ok: true,
      service: "openmemory-api",
      checks: {
        authDb: true,
        authSchema: true,
        emailDelivery: true,
        passwordless: true,
        durableObjects: true,
      },
    });
  });

  test("returns 503 when AUTH_DB fails or is missing", async () => {
    const missing = await checkDeepReadiness(
      makeHealthyEnv({ AUTH_DB: undefined }),
    );
    expect(missing.status).toBe(503);
    expect(missing.body.ok).toBe(false);
    expect(missing.body.checks.authDb).toBe(false);

    const broken = await checkDeepReadiness(
      makeHealthyEnv({ AUTH_DB: makeAuthDb({ pingFails: true }) }),
    );
    expect(broken.status).toBe(503);
    expect(broken.body.ok).toBe(false);
    expect(broken.body.checks.authDb).toBe(false);
  });

  test("returns 503 when required D1 migration tables like send_budget are missing", async () => {
    const result = await checkDeepReadiness(
      makeHealthyEnv({
        AUTH_DB: makeAuthDb({
          tables: ["user", "session", "passwordless_otp"],
        }),
      }),
    );
    expect(result.status).toBe(503);
    expect(result.body.ok).toBe(false);
    expect(result.body.checks.authDb).toBe(true);
    expect(result.body.checks.authSchema).toBe(false);
  });

  test("returns 503 when EMAIL binding is missing", async () => {
    const result = await checkDeepReadiness(
      makeHealthyEnv({ EMAIL: undefined }),
    );
    expect(result.status).toBe(503);
    expect(result.body.ok).toBe(false);
    expect(result.body.checks.emailDelivery).toBe(false);
    expect(result.body.checks.passwordless).toBe(false);
  });
});
