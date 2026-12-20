import { describe, expect, test } from "vitest";
import { checkDeepReadiness } from "../src/deep-readiness";
import type { Env } from "../src/env";

function makeAuthDb(options: {
  pingFails?: boolean;
  tables?: string[];
  workspaceColumns?: string[];
}): Env["AUTH_DB"] {
  const tables = options.tables ?? [
    "user",
    "session",
    "passwordless_otp",
    "send_budget",
    "workspace",
    "workspace_member",
  ];
  const workspaceColumns = options.workspaceColumns ?? [
    "id",
    "owner_user_id",
    "name",
    "plan",
    "created_at",
    "updated_at",
  ];
  return {
    prepare(query: string) {
      return {
        bind() {
          return this;
        },
        // Drizzle reads selected fields through `.raw()`.
        async raw() {
          if (query.includes('from "sqlite_master"')) {
            if (query.includes('"name" in')) {
              return tables.map((name) => [name]);
            }
            if (options.pingFails) throw new Error("d1_down");
            return [[tables.length]];
          }
          if (query.includes('from "workspace"')) {
            if (!workspaceColumns.includes("plan")) {
              throw new Error("no such column: plan");
            }
            return [["free"]];
          }
          return [];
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

  test("returns 503 when workspace.plan column from 0009 migration is missing", async () => {
    const result = await checkDeepReadiness(
      makeHealthyEnv({
        AUTH_DB: makeAuthDb({
          workspaceColumns: [
            "id",
            "owner_user_id",
            "name",
            "created_at",
            "updated_at",
          ],
        }),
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
