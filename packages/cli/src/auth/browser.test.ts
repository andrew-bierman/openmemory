import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { CLI_SCOPE } from "../types";
import { loginWithBrowser, readCredentials } from "./index";
import {
  BASE_URL,
  fakeFetch,
  type Handler,
  json,
  makeRuntime,
  makeTempDir,
  removeTempDir,
} from "./testing";

const REGISTER = "/api/auth/oauth2/register";
const TOKEN = "/api/auth/oauth2/token";

let root: string;
beforeEach(() => {
  root = makeTempDir();
});
afterEach(() => {
  removeTempDir(root);
});

/** Runs a login, handing the printed sign-in URL to `visit`. */
function setup(
  visit: (authorize: URL) => Promise<void> | void,
  routes: Record<string, Handler> = {},
) {
  const server = fakeFetch({
    [REGISTER]: () => json({ client_id: "client-new" }, 201),
    [TOKEN]: () =>
      json({
        access_token: "access-new",
        refresh_token: "refresh-new",
        expires_in: 3600,
      }),
    ...routes,
  });
  const lines: string[] = [];
  const visits: Promise<void>[] = [];
  const { runtime } = makeRuntime({
    configDir: join(root, "config"),
    fetch: server.fetch,
    now: Date.now,
    sleep: Bun.sleep,
    err: (line) => {
      lines.push(line);
      if (line.includes("/oauth2/authorize"))
        visits.push(Promise.resolve(visit(new URL(line.trim()))));
    },
  });
  return { runtime, server, output: () => lines.join("\n"), visits };
}

function callbackUrl(authorize: URL, params: Record<string, string>) {
  const url = new URL(authorize.searchParams.get("redirect_uri") ?? "");
  url.search = new URLSearchParams(params).toString();
  return url;
}

const stateOf = (authorize: URL) => authorize.searchParams.get("state") ?? "";

async function expectClosed(url: URL | undefined) {
  expect(url).toBeDefined();
  if (url) await expect(fetch(url)).rejects.toThrow();
}

describe("browser login", () => {
  test("uses PKCE, ignores stray requests and closes the server", async () => {
    let callback: URL | undefined;
    let challenge: string | null = null;
    const { runtime, server, output, visits } = setup(async (authorize) => {
      challenge = authorize.searchParams.get("code_challenge");
      expect(Object.fromEntries(authorize.searchParams)).toMatchObject({
        response_type: "code",
        client_id: "client-new",
        scope: CLI_SCOPE,
        code_challenge_method: "S256",
        resource: `${BASE_URL}/mcp`,
      });
      const strays: Record<string, string>[] = [
        { state: "wrong", code: "stolen" },
        { state: "wrong", error: "access_denied" },
        { code: "no-state" },
      ];
      for (const stray of strays)
        expect((await fetch(callbackUrl(authorize, stray))).status).toBe(400);
      callback = callbackUrl(authorize, {
        state: stateOf(authorize),
        code: "good-code",
      });
      expect((await fetch(new URL("/favicon.ico", callback))).status).toBe(404);
      const response = await fetch(callback);
      expect(await response.text()).toContain("close this tab");
    });
    const result = await loginWithBrowser(runtime);
    await Promise.all(visits);

    expect(readCredentials(runtime)).toEqual(result);
    expect(result.accessToken).toBe("access-new");
    expect(server.to(TOKEN)).toHaveLength(1);
    const form = server.to(TOKEN)[0]?.form ?? {};
    expect(form.code).toBe("good-code");
    expect(
      createHash("sha256")
        .update(form.code_verifier ?? "")
        .digest("base64url"),
    ).toBe(String(challenge));
    expect(server.to(REGISTER)[0]?.json.redirect_uris).toEqual([
      form.redirect_uri,
    ]);
    for (const secret of [
      "access-new",
      "refresh-new",
      "good-code",
      form.code_verifier ?? "",
    ])
      expect(output()).not.toContain(secret);
    await expectClosed(callback);
  });

  test("reports a denial and closes the server", async () => {
    let callback: URL | undefined;
    const { runtime, server, visits } = setup(async (authorize) => {
      callback = callbackUrl(authorize, {
        state: stateOf(authorize),
        error: "access_denied",
      });
      expect(await (await fetch(callback)).text()).toContain("failed");
    });
    await expect(loginWithBrowser(runtime)).rejects.toThrow("denied");
    await Promise.all(visits);
    expect(server.to(TOKEN)).toHaveLength(0);
    await expectClosed(callback);
  });

  test("closes the server when the token exchange fails", async () => {
    let callback: URL | undefined;
    const { runtime, visits } = setup(
      async (authorize) => {
        callback = callbackUrl(authorize, {
          state: stateOf(authorize),
          code: "good-code",
        });
        await fetch(callback);
      },
      { [TOKEN]: () => json({ error: "invalid_grant" }, 400) },
    );
    await expect(loginWithBrowser(runtime)).rejects.toThrow("invalid_grant");
    await Promise.all(visits);
    expect(readCredentials(runtime)).toBeUndefined();
    await expectClosed(callback);
  });

  test("times out", async () => {
    let callback: URL | undefined;
    const { runtime } = setup((authorize) => {
      callback = callbackUrl(authorize, {});
    });
    const clock = makeRuntime({ configDir: runtime.configDir }).runtime;
    await expect(
      loginWithBrowser({ ...runtime, now: clock.now, sleep: clock.sleep }),
    ).rejects.toThrow("Timed out");
    await expectClosed(callback);
  });

  test("honours the port, and says when it is taken", async () => {
    const taken = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => new Response("other"),
    });
    try {
      const { runtime, server } = setup(() => {});
      await expect(
        loginWithBrowser(runtime, { port: taken.port }),
      ).rejects.toThrow(`Could not listen on 127.0.0.1:${taken.port}`);
      expect(server.calls).toHaveLength(0);
    } finally {
      await taken.stop(true);
    }
  });
});
