import {
  auth,
  type OAuthClientProvider,
} from "@modelcontextprotocol/sdk/client/auth.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type {
  OAuthClientInformationMixed,
  OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  getCookieHeader,
  getJson,
  getRedirectUrl,
  startWorker,
  type WorkerProcess,
} from "./support/local-worker";

// The official SDK client over streamable HTTP, with OAuth tokens from the real
// authorize, consent and token routes of a local Worker.
const redirectUrl = "http://127.0.0.1:33418/callback";
let worker: WorkerProcess;
let cookie = "";

beforeAll(async () => {
  worker = await startWorker();
  const signIn = await worker.fetch("/api/__test/session", {
    method: "POST",
    headers: { origin: worker.baseUrl },
    body: JSON.stringify({ email: "audit@example.test", name: "Audit" }),
  });
  expect(signIn.status).toBe(200);
  cookie = getCookieHeader(signIn);
}, 120_000);
afterAll(async () => {
  await worker?.stop();
});

/** Registers a client, consents in the "browser" and exchanges the code. */
async function authorize(scope: string) {
  const state = {
    info: undefined as OAuthClientInformationMixed | undefined,
    tokens: undefined as OAuthTokens | undefined,
    url: undefined as URL | undefined,
    verifier: "",
  };
  const provider: OAuthClientProvider = {
    redirectUrl,
    clientMetadata: {
      client_name: "Audit",
      redirect_uris: [redirectUrl],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      scope,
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
      state.url = url;
    },
    saveCodeVerifier: (verifier) => {
      state.verifier = verifier;
    },
    codeVerifier: () => state.verifier,
  };
  const serverUrl = `${worker.baseUrl}/mcp`;
  expect(await auth(provider, { serverUrl, scope })).toBe("REDIRECT");
  const path = state.url!.pathname + state.url!.search;
  let location = await getRedirectUrl(
    await worker.fetch(path, { redirect: "manual", headers: { cookie } }),
  );
  if (location.pathname === "/consent") {
    const consent = await getJson<{ url: string }>(
      await worker.fetch("/api/auth/oauth2/consent", {
        method: "POST",
        headers: {
          cookie,
          origin: worker.baseUrl,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          accept: true,
          scope: location.searchParams.get("scope"),
          oauth_query: location.search.slice(1),
        }),
      }),
    );
    location = new URL(consent.url);
  }
  const authorizationCode = location.searchParams.get("code") ?? "";
  expect(await auth(provider, { serverUrl, authorizationCode })).toBe(
    "AUTHORIZED",
  );
  state.url = undefined;
  const client = new Client({ name: "audit", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(serverUrl), {
      authProvider: provider,
    }),
  );
  return { client, state };
}

const post = (token: string, body: unknown, headers = {}) =>
  worker.fetch("/mcp", {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...headers,
    },
    body: JSON.stringify(body),
  });

describe("calls that leave out optional arguments", () => {
  let client: Client;
  beforeAll(async () => {
    ({ client } = await authorize(
      "openid memory:read memory:write memory:shared:read",
    ));
  }, 60_000);
  afterAll(() => client?.close());

  // `arguments` is optional in tools/call, and tools/list marks nothing here as
  // required, so the SDK sends the call without it.
  test.each(["profile", "snapshot_list", "shared_workspaces"])(
    "%s works without arguments",
    async (name) => {
      const { tools } = await client.listTools();
      const tool = tools.find((entry) => entry.name === name);
      expect(tool?.inputSchema.required ?? []).toEqual([]);
      const explicit = await client.callTool({ name, arguments: {} });
      expect(explicit.isError).toBeFalsy();
      expect(await client.callTool({ name })).toEqual(explicit);
    },
  );

  test("the context prompt works without arguments", async () => {
    const explicit = await client.getPrompt({ name: "context", arguments: {} });
    expect(await client.getPrompt({ name: "context" })).toEqual(explicit);
  });
});

test("a missing scope is a challenge the SDK client can act on", async () => {
  const { client, state } = await authorize("openid memory:read");
  const call = { name: "remember", arguments: { content: "Needs write" } };
  const response = await post(state.tokens!.access_token, {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: call,
  });
  expect(response.status).toBe(403);
  await client.callTool(call).catch(() => {});
  await client.close();
  const challenge = response.headers.get("www-authenticate") ?? "";
  expect.soft(challenge).toMatch(/^Bearer .*error="insufficient_scope"/);
  // Replaces the grant, so it has to name the scopes already held as well.
  expect.soft(challenge).toMatch(/scope="[^"]*memory:read[^"]*memory:write/);
  expect.soft(state.url?.searchParams.get("scope")).toContain("memory:write");
}, 60_000);

test("an origin off the allowlist gets no CORS grant on a /mcp response", async () => {
  const { client, state } = await authorize("openid memory:read");
  await client.close();
  const response = await post(
    state.tokens!.access_token,
    { jsonrpc: "2.0", id: 1, method: "tools/list" },
    { origin: "https://not-allowed.example" },
  );
  expect(response.status).toBe(200);
  expect(response.headers.get("access-control-allow-origin")).toBeNull();
}, 60_000);

test("metadata too large to store is refused as input, not as an outage", async () => {
  const { client } = await authorize("openid memory:read memory:write");
  const input = { content: "big", metadata: { blob: "y".repeat(3_000_000) } };
  const result = await client.callTool({ name: "remember", arguments: input });
  await client.close();
  expect(result.isError).toBe(true);
  expect.soft(JSON.stringify(result.content)).not.toContain("Try again");
  const response = await worker.fetch("/v1/memories", {
    method: "POST",
    headers: {
      cookie,
      origin: worker.baseUrl,
      "content-type": "application/json",
    },
    body: JSON.stringify(input),
  });
  expect.soft([400, 413, 422]).toContain(response.status);
}, 60_000);
