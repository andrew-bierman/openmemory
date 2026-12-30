import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, test } from "vitest";
import { checkDeepReadiness } from "../src/deep-readiness";
import type { Env } from "../src/env";

const migrationsDir = new URL("../drizzle/", import.meta.url);
const journal = JSON.parse(
  readFileSync(new URL("meta/_journal.json", migrationsDir), "utf8"),
) as { entries: { tag: string }[] };

// The probe's real queries run on local SQLite carrying every D1 migration, so
// `breakage` removes something the way an unapplied migration would.
function makeAuthDb(breakage?: string): Env["AUTH_DB"] {
  const sqlite = new DatabaseSync(":memory:");
  for (const { tag } of journal.entries) {
    sqlite.exec(
      readFileSync(new URL(`${tag}.sql`, migrationsDir), "utf8"),
    );
  }
  if (breakage) sqlite.exec(`PRAGMA foreign_keys = OFF; ${breakage}`);
  return {
    prepare(query: string) {
      let args: (string | number | null)[] = [];
      const statement = {
        bind(...values: (string | number | null)[]) {
          args = values;
          return statement;
        },
        // Drizzle reads selected fields through `.raw()`.
        async raw() {
          return sqlite
            .prepare(query)
            .all(...args)
            .map((row) => Object.values(row));
        },
      };
      return statement;
    },
  } as unknown as Env["AUTH_DB"];
}

const unreachableAuthDb = {
  prepare() {
    throw new Error("d1_down");
  },
} as unknown as Env["AUTH_DB"];

function makeHealthyEnv(overrides: Partial<Env> = {}): Env {
  return {
    MEMORY_GRAPHS: {} as Env["MEMORY_GRAPHS"],
    EMBEDDING_MODEL: "@cf/baai/bge-small-en-v1.5",
    AUTH_DB: makeAuthDb(),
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
        socialAuth: false,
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
      makeHealthyEnv({ AUTH_DB: unreachableAuthDb }),
    );
    expect(broken.status).toBe(503);
    expect(broken.body.ok).toBe(false);
    expect(broken.body.checks.authDb).toBe(false);
  });

  test.each([
    "user",
    "session",
    "passwordless_otp",
    "send_budget",
    "workspace",
    "workspace_member",
  ])("returns 503 when the required D1 table %s is missing", async (table) => {
    const result = await checkDeepReadiness(
      makeHealthyEnv({ AUTH_DB: makeAuthDb(`DROP TABLE "${table}"`) }),
    );
    expect(result.status).toBe(503);
    expect(result.body.ok).toBe(false);
    expect(result.body.checks.authDb).toBe(true);
    expect(result.body.checks.authSchema).toBe(false);
  });

  test("returns 503 when workspace.plan column from 0009 migration is missing", async () => {
    const result = await checkDeepReadiness(
      makeHealthyEnv({
        AUTH_DB: makeAuthDb("ALTER TABLE workspace DROP COLUMN plan"),
      }),
    );
    expect(result.status).toBe(503);
    expect(result.body.ok).toBe(false);
    expect(result.body.checks.authDb).toBe(true);
    expect(result.body.checks.authSchema).toBe(false);
  });

  test("returns 503 when EMAIL binding is missing and no social OAuth provider is configured", async () => {
    const result = await checkDeepReadiness(
      makeHealthyEnv({ EMAIL: undefined }),
    );
    expect(result.status).toBe(503);
    expect(result.body.ok).toBe(false);
    expect(result.body.checks.emailDelivery).toBe(false);
    expect(result.body.checks.passwordless).toBe(false);
    expect(result.body.checks.socialAuth).toBe(false);
  });

  test("returns 200 in GitHub-OAuth-only mode even without EMAIL binding", async () => {
    const result = await checkDeepReadiness(
      makeHealthyEnv({
        EMAIL: undefined,
        GITHUB_CLIENT_ID: "gh-client-id",
        GITHUB_CLIENT_SECRET: "gh-client-secret",
      }),
    );
    expect(result.status).toBe(200);
    expect(result.body.ok).toBe(true);
    expect(result.body.checks.emailDelivery).toBe(false);
    expect(result.body.checks.socialAuth).toBe(true);
  });
});
