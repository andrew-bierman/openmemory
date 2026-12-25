import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { CLI_SCOPE, CliError } from "../types";
import { credentialsPath, loginWithDevice, readCredentials } from "./index";
import {
  BASE_URL,
  fakeFetch,
  type Handler,
  json,
  makeRuntime,
  makeTempDir,
  removeTempDir,
  sequence,
  START,
} from "./testing";

const DISCOVERY = "/.well-known/oauth-authorization-server/api/auth";
const REGISTER = "/api/auth/oauth2/register";
const DEVICE = "/api/auth/device/code";
const TOKEN = "/api/auth/oauth2/token";
const GRANT = "urn:ietf:params:oauth:grant-type:device_code";
const SECRETS = ["device-secret", "access-new", "refresh-new"];

let root: string;
beforeEach(() => {
  root = makeTempDir();
});
afterEach(() => {
  removeTempDir(root);
});

const metadata = (extra = {}) => ({
  issuer: `${BASE_URL}/api/auth`,
  device_authorization_endpoint: `${BASE_URL}${DEVICE}`,
  token_endpoint: `${BASE_URL}${TOKEN}`,
  registration_endpoint: `${BASE_URL}${REGISTER}`,
  ...extra,
});
const authorization = (extra = {}) => ({
  device_code: "device-secret",
  user_code: "ABCD2345",
  verification_uri: `${BASE_URL}/device`,
  verification_uri_complete: `${BASE_URL}/device?user_code=ABCD2345`,
  expires_in: 600,
  interval: 5,
  ...extra,
});
const issued: Handler = () =>
  json({
    access_token: "access-new",
    refresh_token: "refresh-new",
    expires_in: 3600,
    scope: "memory:read memory:write",
  });
const oauthError =
  (error: string, extra = {}): Handler =>
  () =>
    json({ error, ...extra }, 400);
const pending = oauthError("authorization_pending");

function setup(routes: Record<string, Handler> = {}) {
  const server = fakeFetch({
    [DISCOVERY]: () => json(metadata()),
    [REGISTER]: () => json({ client_id: "client-new" }, 201),
    [DEVICE]: () => json(authorization()),
    [TOKEN]: issued,
    ...routes,
  });
  const fake = makeRuntime({
    configDir: join(root, "config"),
    fetch: server.fetch,
  });
  return { ...fake, server };
}

async function failure(promise: Promise<unknown>) {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(CliError);
  return (error as CliError).message;
}

describe("device login", () => {
  test("registers, shows the code, polls and stores the sign-in", async () => {
    const { runtime, server, sleeps, output } = setup({
      [TOKEN]: sequence(pending, pending, issued),
    });
    const result = await loginWithDevice(runtime);

    expect(server.to(REGISTER)[0]?.json).toEqual({
      client_name: expect.stringMatching(/^OpenMemory CLI( on [^.]+)?$/),
      grant_types: [GRANT, "refresh_token"],
      response_types: [],
      token_endpoint_auth_method: "none",
      scope: CLI_SCOPE,
    });
    expect(server.to(DEVICE)[0]?.form).toEqual({
      client_id: "client-new",
      scope: CLI_SCOPE,
      resource: `${BASE_URL}/mcp`,
    });
    expect(server.to(TOKEN)).toHaveLength(3);
    expect(server.to(TOKEN)[0]?.form).toEqual({
      grant_type: GRANT,
      device_code: "device-secret",
      client_id: "client-new",
      resource: `${BASE_URL}/mcp`,
    });
    expect(server.calls.every((call) => call.redirect === "manual")).toBe(true);
    expect(sleeps).toEqual([5000, 5000, 5000]);

    expect(result).toEqual({
      baseUrl: BASE_URL,
      clientId: "client-new",
      accessToken: "access-new",
      refreshToken: "refresh-new",
      expiresAt: START + 15_000 + 3_600_000,
      scope: "memory:read memory:write",
    });
    expect(readCredentials(runtime)).toEqual(result);
    expect(statSync(credentialsPath(runtime)).mode & 0o777).toBe(0o600);
    expect(statSync(runtime.configDir).mode & 0o777).toBe(0o700);

    expect(output()).toContain(`${BASE_URL}/device\n`);
    expect(output()).toContain("ABCD-2345");
    for (const secret of SECRETS) expect(output()).not.toContain(secret);
  });

  test("waits 5s by default, and slow_down adds 5s for good", async () => {
    const { runtime, sleeps } = setup({
      [DEVICE]: () => json(authorization({ interval: undefined })),
      [TOKEN]: sequence(
        pending,
        oauthError("slow_down"),
        pending,
        oauthError("slow_down"),
        pending,
        issued,
      ),
    });
    await loginWithDevice(runtime);
    expect(sleeps).toEqual([5000, 5000, 10_000, 10_000, 15_000, 15_000]);
  });

  test("backs off on network errors, 5xx and 429, then resumes", async () => {
    const { runtime, sleeps, output } = setup({
      [TOKEN]: sequence(
        () => Promise.reject(new TypeError("device-secret unreachable")),
        () => new Response("<html>", { status: 502 }),
        () => json({}, 429, { "retry-after": "45" }),
        pending,
        issued,
      ),
    });
    await loginWithDevice(runtime);
    expect(sleeps).toEqual([5000, 10_000, 20_000, 45_000, 5000]);
    expect(output()).not.toContain("device-secret");
  });

  test("understands a Retry-After date", async () => {
    const { runtime, sleeps } = setup({
      [TOKEN]: sequence(
        () =>
          json({}, 429, {
            "retry-after": new Date(START + 65_000).toUTCString(),
          }),
        issued,
      ),
    });
    await loginWithDevice(runtime);
    expect(sleeps).toEqual([5000, 60_000]);
  });

  test.each([
    ["access_denied", "denied"],
    ["expired_token", "expired"],
    ["invalid_grant", "invalid_grant"],
  ])("%s ends the sign-in", async (code, expected) => {
    const { runtime, server } = setup({
      [TOKEN]: sequence(pending, oauthError(code)),
    });
    expect(await failure(loginWithDevice(runtime))).toContain(expected);
    expect(server.to(TOKEN)).toHaveLength(2);
    expect(existsSync(credentialsPath(runtime))).toBe(false);
  });

  test("stops at expires_in, whether pending or unreachable", async () => {
    for (const reply of [pending, () => json({}, 503)]) {
      const { runtime, server } = setup({
        [DEVICE]: () => json(authorization({ expires_in: 12 })),
        [TOKEN]: reply,
      });
      expect(await failure(loginWithDevice(runtime))).toContain("expired");
      expect(runtime.now()).toBe(START + 12_000);
      expect(server.to(TOKEN).length).toBeLessThanOrEqual(2);
    }
  });

  test("points to browser login when the server has no device flow", async () => {
    const variants: Record<string, Handler>[] = [
      {
        [DISCOVERY]: () =>
          json(metadata({ device_authorization_endpoint: undefined })),
      },
      { [DISCOVERY]: () => new Response("", { status: 404 }) },
      { [DEVICE]: () => new Response("", { status: 404 }) },
    ];
    for (const routes of variants) {
      const { runtime } = setup(routes);
      const message = await failure(loginWithDevice(runtime));
      expect(message).toContain("does not support device login");
      expect(message).toContain("openmemory login --browser");
    }
  });

  test("an outage is not mistaken for missing support", async () => {
    const { runtime, server } = setup({ [DISCOVERY]: () => json({}, 503) });
    expect(await failure(loginWithDevice(runtime))).toContain("unavailable");
    expect(server.calls).toHaveLength(3);
  });

  test("reports a refused registration", async () => {
    const { runtime, server } = setup({
      [REGISTER]: oauthError("invalid_client_metadata", {
        error_description: "bad\u001B[31m name\u0007\nnext",
      }),
    });
    expect(await failure(loginWithDevice(runtime))).toBe(
      "Registering this machine failed (HTTP 400): invalid_client_metadata: bad name next",
    );
    expect(server.to(DEVICE)).toHaveLength(0);
  });

  test.each([
    "device_authorization_endpoint",
    "token_endpoint",
    "registration_endpoint",
  ])("refuses a %s on another origin", async (field) => {
    const { runtime, server } = setup({
      [DISCOVERY]: () =>
        json(metadata({ [field]: "https://evil.test/collect" })),
    });
    expect(await failure(loginWithDevice(runtime))).toContain(field);
    expect(server.calls).toHaveLength(1);
  });

  test("refuses redirects", async () => {
    const { runtime, server } = setup({
      [TOKEN]: () =>
        new Response(null, {
          status: 307,
          headers: { location: "https://evil.test" },
        }),
    });
    expect(await failure(loginWithDevice(runtime))).toContain("redirect");
    expect(server.to(TOKEN)).toHaveLength(1);
  });

  test("refuses unsafe server addresses before any request", async () => {
    for (const baseUrl of [
      "http://memory.test",
      "http://localhost.evil.test",
      "ftp://memory.test",
      "https://user:pass@memory.test",
      "nonsense",
    ]) {
      const { runtime, server } = setup();
      await failure(loginWithDevice({ ...runtime, baseUrl }));
      expect(server.calls).toHaveLength(0);
    }
  });

  test("refuses an approval page on another origin", async () => {
    const { runtime, output } = setup({
      [DEVICE]: () =>
        json(authorization({ verification_uri: "https://evil.test/device" })),
    });
    expect(await failure(loginWithDevice(runtime))).toContain("approval page");
    expect(output()).toBe("");
  });

  test("hides a pre-filled link that is off-origin or holds the device code", async () => {
    for (const link of [
      "https://evil.test/device?user_code=ABCD2345",
      `${BASE_URL}/device?code=device-secret`,
    ]) {
      const { runtime, output } = setup({
        [DEVICE]: () =>
          json(authorization({ verification_uri_complete: link })),
      });
      await loginWithDevice(runtime);
      expect(output()).not.toContain(link);
      expect(output()).toContain("ABCD-2345");
    }
  });

  test("control characters never reach the terminal", async () => {
    const { runtime, output } = setup({
      [DEVICE]: () =>
        json(
          authorization({
            user_code: "\u001B]0;x\u0007ABCD\u009B2345",
            verification_uri: `${BASE_URL}/device\u001B[2J\u202E`,
          }),
        ),
    });
    await loginWithDevice(runtime);
    expect(output()).not.toMatch(/[^\P{C}\n]/u);
  });

  test("does not repeat secrets the server echoes", async () => {
    const { runtime } = setup({
      [TOKEN]: oauthError("invalid_grant", {
        error_description: "unknown code device-secret",
      }),
    });
    const message = await failure(loginWithDevice(runtime));
    expect(message).toContain("[redacted]");
    expect(message).not.toContain("device-secret");
  });

  test("rejects a success reply without a token", async () => {
    const { runtime } = setup({ [TOKEN]: () => new Response("<html>") });
    expect(await failure(loginWithDevice(runtime))).toContain(
      "no access token",
    );
  });

  test("works end to end against a real loopback server", async () => {
    let base = "";
    let polls = 0;
    let lastPoll = 0;
    const seen: Record<string, string>[] = [];
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      routes: {
        [DISCOVERY]: () =>
          json({
            issuer: `${base}/api/auth`,
            device_authorization_endpoint: `${base}${DEVICE}`,
            token_endpoint: `${base}${TOKEN}`,
            registration_endpoint: `${base}${REGISTER}`,
          }),
        [REGISTER]: {
          POST: async (request) => {
            const body = (await request.json()) as Record<string, unknown>;
            return "redirect_uris" in body
              ? json({ error: "invalid_client_metadata" }, 400)
              : json({ client_id: "real-client" }, 201);
          },
        },
        [DEVICE]: {
          POST: async (request) => {
            const form = new URLSearchParams(await request.text());
            return form.get("client_id") === "real-client" &&
              form.get("resource") === `${base}/mcp`
              ? json({
                  device_code: "device-secret",
                  user_code: "WXYZ6789",
                  verification_uri: `${base}/device`,
                  verification_uri_complete: `${base}/device?user_code=WXYZ6789`,
                  expires_in: 30,
                  interval: 0.05,
                })
              : json({ error: "invalid_request" }, 400);
          },
        },
        [TOKEN]: {
          POST: async (request) => {
            const form = new URLSearchParams(await request.text());
            seen.push(Object.fromEntries(form));
            const early = Date.now() - lastPoll < 45;
            lastPoll = Date.now();
            if (early) return json({ error: "slow_down" }, 400);
            if (++polls < 3)
              return json({ error: "authorization_pending" }, 400);
            return json({
              access_token: "access-new",
              refresh_token: "refresh-new",
              expires_in: 3600,
            });
          },
        },
      },
    });
    base = `http://127.0.0.1:${server.port}`;
    try {
      const { runtime, output } = makeRuntime({
        configDir: join(root, "real"),
        baseUrl: `${base}/`,
        fetch: (input, init) => fetch(input, init),
        now: Date.now,
        sleep: Bun.sleep,
      });
      const result = await loginWithDevice(runtime);
      expect(result).toMatchObject({
        baseUrl: base,
        clientId: "real-client",
        accessToken: "access-new",
        refreshToken: "refresh-new",
        scope: CLI_SCOPE,
      });
      expect(
        JSON.parse(readFileSync(credentialsPath(runtime), "utf8")),
      ).toEqual(result);
      expect(seen).toHaveLength(3);
      expect(seen[2]?.device_code).toBe("device-secret");
      expect(output()).toContain("WXYZ-6789");
      for (const secret of SECRETS) expect(output()).not.toContain(secret);
    } finally {
      await server.stop(true);
    }
  });
});
