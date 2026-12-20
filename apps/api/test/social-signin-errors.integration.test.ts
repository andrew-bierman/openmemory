import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { handleOpenMemoryAuthRequest } from "../src/better-auth";
import type { Env } from "../src/env";

// Real Better Auth on local D1. None of these paths reach github.com.
const origin = "https://social.openmemory.test";
let mf: {
  getD1Database(name: string): Promise<unknown>;
  dispose(): Promise<void>;
};
let env: Env;

beforeAll(async () => {
  const moduleName = "miniflare";
  const { Miniflare } = await import(moduleName);
  mf = new Miniflare({
    modules: true,
    script: "export default { fetch(){return new Response('local fixture')} }",
    d1Databases: ["AUTH_DB"],
  });
  const db = (await mf.getD1Database("AUTH_DB")) as unknown as NonNullable<
    Env["AUTH_DB"]
  >;
  const directory = resolve(import.meta.dirname, "../drizzle");
  for (const name of (await readdir(directory))
    .filter((name) => name.endsWith(".sql"))
    .sort()) {
    const sql = await readFile(resolve(directory, name), "utf8");
    await db.exec(sql.replace(/--[^\n]*/g, "").replace(/\n/g, " "));
  }
  env = {
    AUTH_DB: db,
    BETTER_AUTH_URL: origin,
    BETTER_AUTH_SECRET: "local-test-social-secret-with-sufficient-entropy",
    GITHUB_CLIENT_ID: "synthetic-client",
    GITHUB_CLIENT_SECRET: "synthetic-secret",
  } as unknown as Env;
}, 120_000);
afterAll(async () => {
  await mf?.dispose();
});

const call = (path: string, init: RequestInit = {}) =>
  handleOpenMemoryAuthRequest(
    env,
    new Request(`${origin}/api/auth${path}`, {
      ...init,
      headers: { origin, "cf-connecting-ip": "192.0.2.1", ...init.headers },
    }),
  );

function loginLocation(response: Response) {
  expect(response.status).toBe(302);
  const location = new URL(response.headers.get("location") ?? "", origin);
  expect(location.origin + location.pathname).toBe(`${origin}/login`);
  return location;
}

describe("failed social sign-in", () => {
  test.each([
    ["an unknown state", "code=abc&state=nope"],
    ["no state", "error=access_denied"],
  ])("returns to the login page with %s", async (_label, query) => {
    const location = loginLocation(await call(`/callback/github?${query}`));
    expect(location.searchParams.get("error")).toBeTruthy();
  });

  test("returns a denial to the login URL it started from", async () => {
    const start = await call("/sign-in/social", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        provider: "github",
        callbackURL: `${origin}/`,
        errorCallbackURL: `${origin}/login?redirect=%2Fconnect`,
      }),
    });
    const { url } = (await start.json()) as { url: string };
    const state = new URL(url).searchParams.get("state");
    const location = loginLocation(
      await call(`/callback/github?error=access_denied&state=${state}`, {
        headers: {
          cookie: start.headers
            .getSetCookie()
            .map((value) => value.split(";")[0])
            .join("; "),
        },
      }),
    );
    expect(location.searchParams.get("redirect")).toBe("/connect");
    expect(location.searchParams.get("error")).toBe("access_denied");
  });
});
