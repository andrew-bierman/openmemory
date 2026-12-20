import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { handleOpenMemoryAuthRequest } from "../src/better-auth";
import type { Env } from "../src/env";

// The server side of "sign in, then continue the authorization": real Better
// Auth on local D1. Only the email transport and github.com are replaced.
const origin = "https://resume.openmemory.test";
const redirectUri = "http://127.0.0.1:33418/callback";
let mf: {
  getD1Database(name: string): Promise<unknown>;
  dispose(): Promise<void>;
};
let env: Env;
let otp = "";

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
    BETTER_AUTH_SECRET: "local-test-resume-secret-with-sufficient-entropy",
    GITHUB_CLIENT_ID: "synthetic-client",
    GITHUB_CLIENT_SECRET: "synthetic-secret",
    EMAIL_FROM: "login@biermancollective.com",
    EMAIL_MODE: "production",
    EMAIL: {
      send: async (message: { text: string }) => {
        otp = message.text.match(/\b\d{6}\b/)?.[0] ?? "";
        return { messageId: "<msg-1@biermancollective.com>" };
      },
    },
  } as unknown as Env;
}, 120_000);
afterAll(async () => {
  vi.unstubAllGlobals();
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
// The headers a browser's same-origin fetch() sends from the login page.
const post = (path: string, body: unknown) =>
  call(path, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "*/*",
      "sec-fetch-mode": "cors",
    },
    body: JSON.stringify(body),
  });

async function signedOutAuthorization() {
  const registration = await post("/oauth2/register", {
    client_name: "Signed-out MCP client",
    redirect_uris: [redirectUri],
    token_endpoint_auth_method: "none",
    grant_types: ["authorization_code"],
    response_types: ["code"],
    scope: "openid memory:read",
  });
  const { client_id } = (await registration.json()) as { client_id: string };
  const response = await call(
    `/oauth2/authorize?${new URLSearchParams({
      response_type: "code",
      client_id,
      redirect_uri: redirectUri,
      scope: "openid memory:read",
      state: "resume-me",
      code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
      code_challenge_method: "S256",
    })}`,
    { headers: { accept: "text/html", "sec-fetch-mode": "navigate" } },
  );
  const login = new URL(response.headers.get("location") ?? "", origin);
  expect(login.pathname).toBe("/login");
  return { client_id, oauth_query: login.search.slice(1) };
}

function expectConsent(location: string, clientId: string) {
  const consent = new URL(location, origin);
  expect(consent.pathname).toBe("/consent");
  expect(consent.searchParams.get("client_id")).toBe(clientId);
  expect(consent.searchParams.get("state")).toBe("resume-me");
}

describe("an authorization opened while signed out", () => {
  test("resumes at consent after email code sign-in", async () => {
    const { client_id, oauth_query } = await signedOutAuthorization();
    const email = "resume-email@example.test";
    await post("/email-otp/send-verification-otp", { email, type: "sign-in" });
    const response = await post("/sign-in/email-otp", {
      email,
      otp,
      oauth_query,
    });
    expect(response.headers.get("set-cookie")).toContain("session_token");
    const body = (await response.json()) as { redirect: boolean; url: string };
    expect(body.redirect).toBe(true);
    expectConsent(body.url, client_id);
  });

  test("resumes at consent after GitHub sign-in", async () => {
    const { client_id, oauth_query } = await signedOutAuthorization();
    const start = await post("/sign-in/social", {
      provider: "github",
      callbackURL: `${origin}/`,
      oauth_query,
    });
    const { url } = (await start.json()) as { url: string };
    const state = new URL(url).searchParams.get("state");
    const cookie = start.headers
      .getSetCookie()
      .map((value) => value.split(";")[0])
      .join("; ");
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const target = String(input instanceof Request ? input.url : input);
      if (target.startsWith("https://github.com/login/oauth/access_token"))
        return Response.json({ access_token: "synthetic-access-token" });
      if (target === "https://api.github.com/user")
        return Response.json({ id: 1, login: "octo", name: "Octo" });
      if (target === "https://api.github.com/user/emails")
        return Response.json([
          { email: "octo@example.test", primary: true, verified: true },
        ]);
      throw new Error(`Unexpected request to ${target}`);
    });
    const response = await call(`/callback/github?code=abc&state=${state}`, {
      headers: {
        cookie,
        accept: "text/html",
        "sec-fetch-mode": "navigate",
      },
    });
    vi.unstubAllGlobals();
    expect(response.status).toBe(302);
    expect(response.headers.get("set-cookie")).toContain("session_token");
    expectConsent(response.headers.get("location") ?? "", client_id);
  });

  test("rejects a tampered authorization instead of resuming it", async () => {
    const { oauth_query } = await signedOutAuthorization();
    const email = "resume-tampered@example.test";
    await post("/email-otp/send-verification-otp", { email, type: "sign-in" });
    const response = await post("/sign-in/email-otp", {
      email,
      otp,
      oauth_query: oauth_query.replace("127.0.0.1", "evil.test"),
    });
    expect(response.status).toBe(400);
    expect(response.headers.get("set-cookie")).toBeNull();
  });
});
