import type { D1Database } from "@cloudflare/workers-types";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import { type EmailDeliveryEnv, sendOtpEmail } from "../src/email-delivery";

// Runs the real reservation statement against local SQLite and the real
// 0008_send_budget migration, never D1 remote. Replaces the former Python test
// that extracted a raw SQL constant from the source.
function sqliteD1(sqlite: DatabaseSync) {
  const prepare = (query: string) => {
    let args: (string | number | null)[] = [];
    const statement = {
      bind(...values: (string | number | null)[]) {
        args = values;
        return statement;
      },
      async raw() {
        return sqlite
          .prepare(query)
          .all(...args)
          .map((row) => Object.values(row));
      },
    };
    return statement;
  };
  return { prepare } as unknown as D1Database;
}

const payload = {
  email: "recipient@example.test",
  otp: "012345",
  type: "sign-in" as const,
  expiresIn: 300,
};

function setup() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(
    readFileSync(
      new URL("../drizzle/0008_send_budget.sql", import.meta.url),
      "utf8",
    ),
  );
  const send = vi.fn(async () => ({ messageId: "<id@example.test>" }));
  const reserve = async ({
    expiry = 200,
    now = 100,
    run = "approved",
  }: { expiry?: number; now?: number; run?: string } = {}) => {
    const env: EmailDeliveryEnv = {
      EMAIL: { send },
      EMAIL_FROM: "login@example.test",
      EMAIL_MODE: "staging",
      EMAIL_RUN_ID: run,
      EMAIL_RUN_EXPIRES_AT: new Date(expiry * 1000).toISOString(),
      OPENMEMORY_ALLOW_SIGN_UP: "false",
      OPENMEMORY_AUTH_ALLOWED_EMAILS: payload.email,
      SEND_BUDGET_DB: sqliteD1(sqlite),
    };
    return sendOtpEmail(env, payload, { now: () => now * 1000 });
  };
  return { sqlite, send, reserve };
}

describe("send budget reservation on local SQLite", () => {
  it("caps a run at 12 sends and keeps its first expiry", async () => {
    const { sqlite, send, reserve } = setup();
    const results = [];
    for (let attempt = 0; attempt < 32; attempt++)
      results.push(await reserve());
    expect(results.filter((r) => r.ok)).toHaveLength(12);
    expect(results.filter((r) => !r.ok && r.status === 429)).toHaveLength(20);
    expect(send).toHaveBeenCalledTimes(12);
    // A spent run stays spent under a new expiry; a late clock is refused before the database.
    expect(await reserve({ expiry: 300 })).toEqual({ ok: false, status: 429 });
    expect(await reserve({ now: 201 })).toEqual({ ok: false, status: 503 });
    // A new run that is already expired never starts.
    expect(await reserve({ run: "expired-new", expiry: 50 })).toMatchObject({
      ok: false,
    });
    expect(
      sqlite.prepare("SELECT attempts, expires_at FROM send_budget").all(),
    ).toEqual([{ attempts: 12, expires_at: 200_000 }]);
  });

  it("refuses a different expiry while the run still has budget", async () => {
    const { sqlite, send, reserve } = setup();
    expect(await reserve()).toEqual({ ok: true, status: 204 });
    expect(await reserve({ expiry: 300 })).toEqual({ ok: false, status: 429 });
    expect(send).toHaveBeenCalledTimes(1);
    expect(
      sqlite.prepare("SELECT attempts, expires_at FROM send_budget").all(),
    ).toEqual([{ attempts: 1, expires_at: 200_000 }]);
  });

  it("counts attempts one at a time before the cap", async () => {
    const { sqlite, reserve } = setup();
    for (let attempt = 1; attempt <= 3; attempt++) {
      expect(await reserve()).toEqual({ ok: true, status: 204 });
      expect(sqlite.prepare("SELECT attempts FROM send_budget").get()).toEqual({
        attempts: attempt,
      });
    }
  });
});
