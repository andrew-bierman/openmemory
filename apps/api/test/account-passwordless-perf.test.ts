import { existsSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { Env } from "../src/env";
import {
  clearPasswordlessKeyCache,
  digestPasswordlessValue,
  isAllowedAuthEmail,
} from "../src/passwordless";
import {
  acceptWorkspaceInvitation,
  createWorkspaceInvitation,
} from "../src/workspace-access";

async function referenceHmacHex(secret: string, value: string): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(value));
  return Array.from(new Uint8Array(sig), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

function createWorkspaceDb() {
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
  for (const id of ["owner", "guest"]) {
    db.prepare(
      "INSERT INTO user(id,name,email,email_verified,created_at,updated_at) VALUES(?,?,?,1,1,1)",
    ).run(id, id, `${id}@example.com`);
  }
  db.exec(
    "INSERT INTO workspace(id, owner_user_id, name, plan, created_at, updated_at) VALUES('ws-1','owner','Team','pro',1,1);" +
      "INSERT INTO workspace_member(id,workspace_id,user_id,email,role,status,accepted_at,created_at,updated_at) VALUES('m-owner','ws-1','owner','owner@example.com','owner','active',1,1,1);",
  );
  return db;
}

function createD1WithConcurrencyTracker(sqlite: DatabaseSync) {
  let activeCountQueries = 0;
  let maxConcurrentCountQueries = 0;
  const gate = (() => {
    let seen = 0;
    let release!: () => void;
    const promise = new Promise<void>((resolve) => {
      release = resolve;
    });
    return {
      async arrive() {
        seen += 1;
        if (seen >= 2) release();
        await promise;
      },
    };
  })();

  function prepare(sql: string) {
    let args: (string | number | null)[] = [];
    const isCount = /select count\(\*\)/i.test(sql);
    const statement = {
      bind(...values: (string | number | null)[]) {
        args = values;
        return statement;
      },
      async first() {
        return sqlite.prepare(sql).get(...args) ?? null;
      },
      async raw() {
        if (isCount) {
          activeCountQueries += 1;
          maxConcurrentCountQueries = Math.max(
            maxConcurrentCountQueries,
            activeCountQueries,
          );
          try {
            await gate.arrive();
            return sqlite
              .prepare(sql)
              .all(...args)
              .map((row) => Object.values(row));
          } finally {
            activeCountQueries -= 1;
          }
        }
        return sqlite
          .prepare(sql)
          .all(...args)
          .map((row) => Object.values(row));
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
    getMaxConcurrentCountQueries: () => maxConcurrentCountQueries,
    env: {
      AUTH_DB: {
        prepare,
        async batch(statements: ReturnType<typeof prepare>[]) {
          sqlite.exec("BEGIN");
          try {
            const results = statements.map((s) => ({
              results: sqlite.prepare(s.sql).all(...s.values()),
            }));
            sqlite.exec("COMMIT");
            return results;
          } catch (error) {
            sqlite.exec("ROLLBACK");
            throw error;
          }
        },
      },
    } as unknown as Env,
  };
}

describe("passwordless HMAC key cache and email allowlist fast paths", () => {
  beforeEach(() => {
    clearPasswordlessKeyCache();
  });

  test("matches reference HMAC-SHA256 hex and reuses cached CryptoKey across concurrent calls", async () => {
    const secret = "test-better-auth-secret-value-for-hmac-cache";
    const env = { BETTER_AUTH_SECRET: secret } as unknown as Env;
    const importSpy = vi.spyOn(crypto.subtle, "importKey");

    try {
      const [a, b, c] = await Promise.all([
        digestPasswordlessValue(env, "throttle:send:ip:127.0.0.1"),
        digestPasswordlessValue(env, "throttle:send:email:user@example.com"),
        digestPasswordlessValue(env, "otp:user@example.com:123456"),
      ]);
      const d = await digestPasswordlessValue(env, "otp:user@example.com:123456");

      expect(importSpy).toHaveBeenCalledTimes(1);
      expect(c).toBe(d);
      expect(a).toBe(
        await referenceHmacHex(secret, "throttle:send:ip:127.0.0.1"),
      );
      expect(b).toBe(
        await referenceHmacHex(secret, "throttle:send:email:user@example.com"),
      );
      expect(c).toBe(
        await referenceHmacHex(secret, "otp:user@example.com:123456"),
      );
    } finally {
      importSpy.mockRestore();
    }
  });

  test("bounds cached HMAC keys to 16 entries via LRU eviction", async () => {
    const importSpy = vi.spyOn(crypto.subtle, "importKey");
    try {
      for (let i = 0; i < 17; i += 1) {
        await digestPasswordlessValue(
          { BETTER_AUTH_SECRET: `secret-${i}-padding-entropy` } as unknown as Env,
          "payload",
        );
      }
      expect(importSpy).toHaveBeenCalledTimes(17);

      // secret-1 is still cached; secret-0 was evicted as oldest.
      await digestPasswordlessValue(
        { BETTER_AUTH_SECRET: "secret-1-padding-entropy" } as unknown as Env,
        "payload",
      );
      expect(importSpy).toHaveBeenCalledTimes(17);

      await digestPasswordlessValue(
        { BETTER_AUTH_SECRET: "secret-0-padding-entropy" } as unknown as Env,
        "payload",
      );
      expect(importSpy).toHaveBeenCalledTimes(18);
    } finally {
      importSpy.mockRestore();
    }
  });

  test("isAllowedAuthEmail matches trimmed case-insensitive entries without false matches", () => {
    const env = {
      OPENMEMORY_AUTH_ALLOWED_EMAILS:
        " Alice@Example.com , , bob@example.com ,  ",
    } as unknown as Env;
    expect(isAllowedAuthEmail(env, "alice@example.com")).toBe(true);
    expect(isAllowedAuthEmail(env, "  BOB@EXAMPLE.COM  ")).toBe(true);
    expect(isAllowedAuthEmail(env, "")).toBe(false);
    expect(isAllowedAuthEmail(env, "   ")).toBe(false);
    expect(isAllowedAuthEmail(env, "carol@example.com")).toBe(false);
    expect(isAllowedAuthEmail({} as Env, "alice@example.com")).toBe(false);
  });
});

describe("workspace-access parallel seat counts and token hashing", () => {
  test("createWorkspaceInvitation runs seat count queries concurrently and accepts generated hex token", async () => {
    const sqlite = createWorkspaceDb();
    const { env, getMaxConcurrentCountQueries } =
      createD1WithConcurrencyTracker(sqlite);

    const invite = await createWorkspaceInvitation(env, "owner", "ws-1", {
      email: "guest@example.com",
      role: "member",
    });

    expect(getMaxConcurrentCountQueries()).toBe(2);
    expect(invite.token).toMatch(/^[a-f0-9]{64}$/);

    const accepted = await acceptWorkspaceInvitation(
      env,
      "guest",
      invite.invitationId,
      invite.token,
    );
    expect(accepted).toMatchObject({
      workspaceId: "ws-1",
      role: "member",
    });
  });
});
