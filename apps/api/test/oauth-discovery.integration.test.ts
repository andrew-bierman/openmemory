import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  auth,
  buildDiscoveryUrls,
  type OAuthClientProvider,
} from "@modelcontextprotocol/sdk/client/auth.js";
import { ClientCredentialsProvider } from "@modelcontextprotocol/sdk/client/auth-extensions.js";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { handleOpenMemoryAuthRequest } from "../src/better-auth";
import type { Env } from "../src/env";
import { createOAuthClient } from "../src/oauth-connections";

// The official MCP SDK client against real Better Auth on local D1. Only the
// email transport is replaced.
const origin = "https://discovery.openmemory.test";
const redirectUri = "http://127.0.0.1:33418/callback";
// What the protected resource advertised before it listed offline_access.
const legacyScope =
  "openid profile memory:read memory:write memory:shared:read";
let mf: {
  getD1Database(name: string): Promise<unknown>;
  dispose(): Promise<void>;
};
let env: Env;
let cookie = "";

const serve: typeof fetch = async (input, init) => {
  const request = new Request(input, init);
  request.headers.set("cf-connecting-ip", "192.0.2.1");
  return handleOpenMemoryAuthRequest(env, request);
};
const post = (path: string, body: unknown) =>
  serve(`${origin}/api/auth${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", origin, cookie },
    body: JSON.stringify(body),
  });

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
  let otp = "";
  env = {
    AUTH_DB: db,
    BETTER_AUTH_URL: origin,
    OPENMEMORY_PRO_EMAILS: "discovery@example.test",
    BETTER_AUTH_SECRET: "local-test-discovery-secret-with-sufficient-entropy",
    EMAIL_FROM: "login@biermancollective.com",
    EMAIL_MODE: "production",
    EMAIL: {
      send: async (message: { text: string }) => {
        otp = message.text.match(/\b\d{6}\b/)?.[0] ?? "";
        return { messageId: "<msg-1@biermancollective.com>" };
      },
    },
  } as unknown as Env;
  const email = "discovery@example.test";
  await post("/email-otp/send-verification-otp", { email, type: "sign-in" });
  const signIn = await post("/sign-in/email-otp", { email, otp });
  cookie = (signIn.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
}, 120_000);
afterAll(async () => {
  await mf?.dispose();
});

// Stores a client row as an earlier version wrote it.
const storeAsBefore = (clientId: string, scopes: string) =>
  (env.AUTH_DB as NonNullable<Env["AUTH_DB"]>)
    .prepare("UPDATE oauth_client SET scopes = ? WHERE client_id = ?")
    .bind(scopes, clientId)
    .run();

function mcpClient(registeredScope?: string, clientId?: string) {
  const state = {
    info: clientId ? { client_id: clientId } : undefined,
    tokens: undefined as Awaited<ReturnType<OAuthClientProvider["tokens"]>>,
    authorizationUrl: undefined as URL | undefined,
    verifier: "",
  };
  const provider: OAuthClientProvider = {
    redirectUrl: redirectUri,
    clientMetadata: {
      client_name: "SDK client",
      redirect_uris: [redirectUri],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      ...(registeredScope ? { scope: registeredScope } : {}),
    },
    clientInformation: () => state.info,
    saveClientInformation: (info) => {
      state.info = info;
    },
    tokens: () => state.tokens,
    saveTokens: (tokens) => {
      state.tokens = tokens;
    },
    redirectToAuthorization: (url) => {
      state.authorizationUrl = url;
    },
    saveCodeVerifier: (verifier) => {
      state.verifier = verifier;
    },
    codeVerifier: () => state.verifier,
    invalidateCredentials: (scope) => {
      if (scope === "tokens") state.tokens = undefined;
    },
  };
  const options = { serverUrl: `${origin}/mcp`, fetchFn: serve };
  return {
    state,
    start: () => auth(provider, options),
    // The browser half: authorize with a session, consent, return to the client.
    async finish() {
      const authorize = await serve(state.authorizationUrl ?? origin, {
        headers: { cookie, accept: "text/html" },
      });
      let location = new URL(authorize.headers.get("location") ?? "", origin);
      if (location.pathname === "/consent") {
        const consent = await post("/oauth2/consent", {
          accept: true,
          scope: location.searchParams.get("scope"),
          oauth_query: location.search.slice(1),
        });
        const body = (await consent.json()) as { url: string };
        location = new URL(body.url, origin);
      }
      expect(location.searchParams.get("error")).toBeNull();
      return auth(provider, {
        ...options,
        authorizationCode: location.searchParams.get("code") ?? "",
      });
    },
  };
}

describe("OAuth discovery for MCP clients", () => {
  test("names the issuer, and every URL derived from it resolves", async () => {
    const resource = (await (
      await serve(`${origin}/.well-known/oauth-protected-resource/mcp`)
    ).json()) as { authorization_servers: string[] };
    expect(resource.authorization_servers).toEqual([`${origin}/api/auth`]);
    for (const { url } of buildDiscoveryUrls(`${origin}/api/auth`)) {
      const response = await serve(url);
      expect(response.status, url.href).toBe(200);
      const { issuer } = (await response.json()) as { issuer: string };
      expect(issuer, url.href).toBe(`${origin}/api/auth`);
    }
  });

  test("gives an SDK client a refresh token it can use", async () => {
    const client = mcpClient();
    expect(await client.start()).toBe("REDIRECT");
    expect(await client.finish()).toBe("AUTHORIZED");
    const first = client.state.tokens;
    expect(first?.refresh_token).toBeTruthy();
    client.state.authorizationUrl = undefined;
    expect(await client.start()).toBe("AUTHORIZED");
    expect(client.state.authorizationUrl).toBeUndefined();
    expect(client.state.tokens?.refresh_token).not.toBe(first?.refresh_token);
  });

  // 1.7 registers every dynamic client with all offered scopes, so a client
  // without offline_access is one stored before the upgrade.
  test("still authorizes a client registered without offline_access", async () => {
    const registration = await serve(`${origin}/api/auth/oauth2/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_name: "Registered earlier",
        redirect_uris: [redirectUri],
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        scope: legacyScope,
      }),
    });
    const { client_id } = (await registration.json()) as { client_id: string };
    await storeAsBefore(client_id, JSON.stringify(legacyScope.split(" ")));
    const client = mcpClient(undefined, client_id);
    expect(await client.start()).toBe("REDIRECT");
    expect(await client.finish()).toBe("AUTHORIZED");
    expect(client.state.tokens?.scope).toBe(legacyScope);
    expect(client.state.tokens?.refresh_token).toBeUndefined();
  });

  // RFC 7591 section 2: the server may ignore or narrow what it does not offer.
  test("registers a client that asks for scopes this server does not offer", async () => {
    const registration = await post("/oauth2/register", {
      client_name: "Wants everything",
      redirect_uris: [redirectUri],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      scope: "openid memory:read mcp:tools admin:all",
    });
    expect(registration.status).toBe(201);
    const body = (await registration.json()) as {
      client_id: string;
      scope: string;
    };
    // Better Auth 1.7 registers every dynamic client with the full offered set.
    expect(body.scope.split(" ").sort()).toEqual(
      [
        "openid",
        "profile",
        "email",
        "offline_access",
        "memory:read",
        "memory:write",
        "memory:shared:read",
      ].sort(),
    );
  });

  test("registers a client whose scopes are all unknown with the defaults", async () => {
    const registration = await post("/oauth2/register", {
      client_name: "Only unknown",
      redirect_uris: [redirectUri],
      token_endpoint_auth_method: "none",
      scope: "mcp:tools",
    });
    const text = await registration.clone().text();
    expect(registration.status, text).toBe(201);
    expect(((await registration.json()) as { scope: string }).scope).toContain(
      "memory:read",
    );
  });

  // These are stored by our own insert, not by Better Auth's registration.
  test("still authorizes a client created in the dashboard", async () => {
    const created = await createOAuthClient(
      env,
      new Request(`${origin}/v1/oauth/clients`, {
        method: "POST",
        headers: { cookie, "content-type": "application/json" },
        body: JSON.stringify({ redirectUris: [redirectUri] }),
      }),
    );
    expect(created.status).toBe(201);
    const { clientId } = created.body as { clientId: string };
    const client = mcpClient(undefined, clientId);
    expect(await client.start()).toBe("REDIRECT");
    expect(await client.finish()).toBe("AUTHORIZED");
    expect(client.state.tokens?.access_token).toBeTruthy();
  });

  // Every token here belongs to a user. 1.7 refuses the grant earlier, at the
  // client, instead of at the token claims.
  test("refuses client_credentials, which has no user", async () => {
    const registration = await post("/oauth2/register", {
      client_name: "Machine client",
      redirect_uris: [redirectUri],
      grant_types: ["client_credentials", "authorization_code"],
      response_types: ["code"],
      scope: "memory:read",
    });
    const { client_id, client_secret } = (await registration.json()) as {
      client_id: string;
      client_secret: string;
    };
    const provider = new ClientCredentialsProvider({
      clientId: client_id,
      clientSecret: client_secret,
    });
    await expect(
      auth(provider, { serverUrl: `${origin}/mcp`, fetchFn: serve }),
    ).rejects.toThrow(/client has no authorized client_credentials/);
  });
});

describe("dashboard-created clients", () => {
  async function dashboardClient(scopes?: string[]) {
    const created = await createOAuthClient(
      env,
      new Request(`${origin}/v1/oauth/clients`, {
        method: "POST",
        headers: { cookie, "content-type": "application/json" },
        body: JSON.stringify({ redirectUris: [redirectUri], scopes }),
      }),
    );
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    return (created.body as { clientId: string }).clientId;
  }
  async function authorize(clientId: string) {
    const client = mcpClient(undefined, clientId);
    expect(await client.start()).toBe("REDIRECT");
    expect(await client.finish()).toBe("AUTHORIZED");
    return client;
  }

  test("are granted only their registered scopes, with a refresh token", async () => {
    const client = await authorize(await dashboardClient(["memory:read"]));
    expect(client.state.tokens?.scope).toBe("offline_access memory:read");
    expect(client.state.tokens?.refresh_token).toBeTruthy();
    client.state.authorizationUrl = undefined;
    expect(await client.start()).toBe("AUTHORIZED");
    expect(client.state.authorizationUrl).toBeUndefined();
    expect(client.state.tokens?.scope).toBe("offline_access memory:read");
  });

  test("stored space-separated are restricted the same way", async () => {
    const clientId = await dashboardClient();
    await storeAsBefore(clientId, "openid profile memory:read memory:write");
    const client = await authorize(clientId);
    expect(client.state.tokens?.scope).toBe(
      "openid profile offline_access memory:read memory:write",
    );
    expect(client.state.tokens?.refresh_token).toBeTruthy();
  });

  // Refresh tokens issued while restrictions were ignored carry more than the
  // client registered. The SDK only recovers from invalid_grant.
  test("re-authorize when an earlier grant exceeds the registration", async () => {
    const clientId = await dashboardClient([
      "memory:read",
      "memory:write",
      "memory:shared:read",
    ]);
    const client = await authorize(clientId);
    expect(client.state.tokens?.scope).toContain("memory:shared:read");
    await storeAsBefore(clientId, "memory:read");
    client.state.authorizationUrl = undefined;
    expect(await client.start()).toBe("REDIRECT");
    expect(await client.finish()).toBe("AUTHORIZED");
    expect(client.state.tokens?.scope).toBe("offline_access memory:read");
  });
});
