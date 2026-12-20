import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { getAccount, renameWorkspace } from "../src/account";
import { createOpenMemoryAuth } from "../src/better-auth";
import { checkDeepReadiness } from "../src/deep-readiness";
import type { Env } from "../src/env";

const origin = "https://resilience.openmemory.test";

let mf: {
  getD1Database(name: string): Promise<unknown>;
  dispose(): Promise<void>;
};
let db: NonNullable<Env["AUTH_DB"]>;

function makeEnv(overrides: Partial<Env> = {}): Env {
  return {
    AUTH_DB: db,
    MEMORY_GRAPHS: {} as Env["MEMORY_GRAPHS"],
    EMBEDDING_MODEL: "@cf/baai/bge-small-en-v1.5",
    BETTER_AUTH_URL: origin,
    BETTER_AUTH_SECRET: "local-test-resilience-secret-with-sufficient-entropy",
    OPENMEMORY_ALLOW_SIGN_UP: "true",
    EMAIL_FROM: "login@biermancollective.com",
    EMAIL_MODE: "production",
    EMAIL: {
      send: async () => ({ messageId: "<msg@biermancollective.com>" }),
    },
    ...overrides,
  } as Env;
}

beforeAll(async () => {
  const moduleName = "miniflare";
  const { Miniflare } = await import(moduleName);
  mf = new Miniflare({
    modules: true,
    script: "export default { fetch(){return new Response('local fixture')} }",
    d1Databases: ["AUTH_DB"],
  });
  db = (await mf.getD1Database("AUTH_DB")) as unknown as NonNullable<
    Env["AUTH_DB"]
  >;
  const directory = resolve(import.meta.dirname, "../drizzle");
  // Deliberately stop before 0009_workspace_plan.sql to model a Worker deploy
  // racing ahead of remote D1 migration 0009.
  const files = (await readdir(directory))
    .filter((name) => name.endsWith(".sql") && name < "0009_")
    .sort();
  for (const name of files) {
    const sql = await readFile(resolve(directory, name), "utf8");
    await db.exec(sql.replace(/--[^\n]*/g, "").replace(/\n/g, " "));
  }
}, 30_000);

afterAll(async () => {
  await mf?.dispose();
});

describe("pre-0009 D1 schema resilience", () => {
  test("deep readiness flags missing workspace.plan while getAccount and renameWorkspace still succeed", async () => {
    const ready = await checkDeepReadiness(makeEnv());
    expect(ready.status).toBe(503);
    expect(ready.body.checks.authDb).toBe(true);
    expect(ready.body.checks.authSchema).toBe(false);

    let capturedOtp = "";
    const env = makeEnv({
      EMAIL: {
        send: async (message) => {
          capturedOtp = message.text.match(/\b\d{6}\b/)?.[0] ?? "";
          return { messageId: "<msg@biermancollective.com>" };
        },
      },
      OPENMEMORY_PRO_EMAILS: "owner@example.test",
    });

    const sendReq = new Request(
      `${origin}/api/auth/email-otp/send-verification-otp`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin,
          "cf-connecting-ip": "192.0.2.10",
        },
        body: JSON.stringify({ email: "owner@example.test", type: "sign-in" }),
      },
    );
    const sendRes = await createOpenMemoryAuth(env, sendReq).handler(sendReq);
    expect(sendRes.status).toBe(200);
    expect(capturedOtp).toMatch(/^\d{6}$/);

    const verifyReq = new Request(`${origin}/api/auth/sign-in/email-otp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin,
        "cf-connecting-ip": "192.0.2.10",
      },
      body: JSON.stringify({ email: "owner@example.test", otp: capturedOtp }),
    });
    const verifyRes = await createOpenMemoryAuth(env, verifyReq).handler(
      verifyReq,
    );
    expect(verifyRes.status).toBe(200);
    const cookie = verifyRes.headers.get("set-cookie")?.split(";")[0] ?? "";
    expect(cookie).toContain("session_token");

    const accountEnv = { ...env, MEMORY_GRAPHS: undefined } as unknown as Env;
    const accountRes = await getAccount(
      accountEnv,
      new Request(`${origin}/v1/account`, { headers: { cookie } }),
    );
    expect(accountRes.status).toBe(200);
    if (accountRes.status === 200 && "workspace" in accountRes.body) {
      expect(accountRes.body.plan).toBe("pro");
      expect(accountRes.body.user.email).toBe("owner@example.test");
    }

    const renameRes = await renameWorkspace(
      accountEnv,
      new Request(`${origin}/v1/account/workspace`, {
        method: "PATCH",
        headers: { cookie, "content-type": "application/json" },
      }),
      { name: "Resilient Workspace" },
    );
    expect(renameRes.status).toBe(200);
    if (renameRes.status === 200 && "workspace" in renameRes.body) {
      expect(renameRes.body.workspace.name).toBe("Resilient Workspace");
    }
  }, 15_000);
});
