import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  auth,
  buildDiscoveryUrls,
  type OAuthClientProvider,
} from "@modelcontextprotocol/sdk/client/auth.js";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "vitest";
import { handleOpenMemoryAuthRequest } from "../src/better-auth";
import { createWorkersCimdFetch } from "../src/cimd";
import type { Env } from "../src/env";

// Client ID Metadata Documents against real Better Auth on local D1. Only the
// network under the Workers transport is replaced, so the transport's own
// checks run for every case.
const origin = "https://cimd.openmemory.test";
const redirectUri = "http://127.0.0.1:33419/callback";
const clientUrl = "https://client.example.com/oauth/metadata.json";
let mf: {
  getD1Database(name: string): Promise<unknown>;
  dispose(): Promise<void>;
};
let env: Env;
let cookie = "";
let ip = "";
let nextIp = 1;

type Stub = (signal?: AbortSignal | null) => Response | Promise<Response>;
const documents = new Map<string, Stub>();
const fetched: { url: string; init: RequestInit | undefined }[] = [];
const stubNetwork = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  fetched.push({ url, init });
  const respond = documents.get(url);
  if (!respond) return new Response("not found", { status: 404 });
  return respond(init?.signal);
}) as typeof fetch;
const cimdFetch = createWorkersCimdFetch(stubNetwork);

const json = (body: unknown, init: ResponseInit = {}) =>
  new Response(JSON.stringify(body), {
    status: 200,
    ...init,
    headers: { "content-type": "application/json", ...init.headers },
  });
const documentFor = (url: string, extra: Record<string, unknown> = {}) => ({
  client_id: url,
  client_name: "Stub CIMD App",
  redirect_uris: [redirectUri],
  token_endpoint_auth_method: "none",
  grant_types: ["authorization_code", "refresh_token"],
  response_types: ["code"],
  ...extra,
});
const publish = (url: string, extra?: Record<string, unknown>) =>
  documents.set(url, () => json(documentFor(url, extra)));

const serve: typeof fetch = async (input, init) => {
  const request = new Request(input, init);
  request.headers.set("cf-connecting-ip", ip);
  return handleOpenMemoryAuthRequest(env, request, { cimdFetch });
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
    OPENMEMORY_PRO_EMAILS: "cimd@example.test",
    BETTER_AUTH_SECRET: "local-test-cimd-secret-with-sufficient-entropy",
    EMAIL_FROM: "login@biermancollective.com",
    EMAIL_MODE: "production",
    EMAIL: {
      send: async (message: { text: string }) => {
        otp = message.text.match(/\b\d{6}\b/)?.[0] ?? "";
        return { messageId: "<msg-1@biermancollective.com>" };
      },
    },
  } as unknown as Env;
  ip = "192.0.2.200";
  const email = "cimd@example.test";
  await post("/email-otp/send-verification-otp", { email, type: "sign-in" });
  const signIn = await post("/sign-in/email-otp", { email, otp });
  cookie = (signIn.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
}, 120_000);
afterAll(async () => {
  await mf?.dispose();
});
beforeEach(() => {
  documents.clear();
  fetched.length = 0;
  // Each case is its own caller, so the fetch budget never crosses cases.
  ip = `192.0.2.${nextIp++}`;
});

function sdkClient(clientMetadataUrl: string) {
  const state = {
    info: undefined as { client_id: string } | undefined,
    tokens: undefined as Awaited<ReturnType<OAuthClientProvider["tokens"]>>,
    authorizationUrl: undefined as URL | undefined,
    verifier: "",
  };
  const provider: OAuthClientProvider = {
    redirectUrl: redirectUri,
    clientMetadataUrl,
    clientMetadata: {
      client_name: "Stub CIMD App",
      redirect_uris: [redirectUri],
      token_endpoint_auth_method: "none",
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
    invalidateCredentials: () => {},
  };
  const options = { serverUrl: `${origin}/mcp`, fetchFn: serve };
  return {
    state,
    provider,
    start: () => auth(provider, options),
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

// A raw authorization request as a browser would send it, signed in.
async function authorizeRaw(
  clientId: string,
  overrides: Record<string, string> = {},
) {
  const query = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: "openid memory:read",
    code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
    code_challenge_method: "S256",
    resource: `${origin}/mcp`,
    ...overrides,
  });
  const response = await serve(`${origin}/api/auth/oauth2/authorize?${query}`, {
    headers: { cookie, accept: "text/html" },
  });
  const location = new URL(response.headers.get("location") ?? "", origin);
  return { response, location };
}

// What must hold whenever a client is refused: the user is never sent to a
// consent screen or handed a code on this client's say-so.
async function expectRefused(
  clientId: string,
  overrides?: Record<string, string>,
) {
  const { response, location } = await authorizeRaw(clientId, overrides);
  expect(location.pathname, await response.clone().text()).not.toBe("/consent");
  expect(location.searchParams.get("code")).toBeNull();
  expect(location.href).not.toContain("127.0.0.1:33419/callback?code=");
  const refused =
    response.status >= 400 || location.searchParams.get("error") !== null;
  expect(refused, `${response.status} ${location.href}`).toBe(true);
}

describe("Client ID Metadata Documents", () => {
  test("metadata advertises client_id_metadata_document_supported", async () => {
    for (const { url } of buildDiscoveryUrls(`${origin}/api/auth`)) {
      const response = await serve(url);
      expect(response.status, url.href).toBe(200);
      const metadata = (await response.json()) as Record<string, unknown>;
      expect(metadata.client_id_metadata_document_supported, url.href).toBe(
        true,
      );
    }
  });

  test("completes authorize and token with an https URL as client_id", async () => {
    publish(clientUrl);
    const client = sdkClient(clientUrl);
    expect(await client.start()).toBe("REDIRECT");
    expect(
      new URL(client.state.authorizationUrl ?? "").searchParams.get(
        "client_id",
      ),
    ).toBe(clientUrl);
    expect(await client.finish()).toBe("AUTHORIZED");
    expect(client.state.tokens?.access_token).toBeTruthy();
    expect(client.state.tokens?.refresh_token).toBeTruthy();
    // Every request to the document went out as a manual-redirect GET. Each
    // request builds its own provider, so a flow revalidates a few times.
    expect(fetched.length).toBeGreaterThan(0);
    for (const call of fetched) {
      expect(call.url).toBe(clientUrl);
      expect(call.init?.redirect).toBe("manual");
      expect(call.init?.method).toBe("GET");
    }
  });

  test("refreshes a token for a URL client", async () => {
    publish(clientUrl);
    const client = sdkClient(clientUrl);
    await client.start();
    await client.finish();
    const first = client.state.tokens?.refresh_token;
    client.state.authorizationUrl = undefined;
    expect(await client.start()).toBe("AUTHORIZED");
    expect(client.state.tokens?.refresh_token).not.toBe(first);
  });

  test("does not look at the network for a client_id that is not a URL", async () => {
    await expectRefused("not-a-registered-client");
    expect(fetched).toHaveLength(0);
  });

  test("refuses a plain http client_id without fetching it", async () => {
    const url = "http://client.example.com/oauth/metadata.json";
    publish(url);
    await expectRefused(url);
    expect(fetched).toHaveLength(0);
  });

  // The parser folds every spelling below to a private or loopback address.
  test.each([
    "https://127.0.0.1/metadata.json",
    "https://localhost/metadata.json",
    "https://2130706433/metadata.json",
    "https://0x7f000001/metadata.json",
    "https://0177.0.0.1/metadata.json",
    "https://[::1]/metadata.json",
    "https://[::ffff:127.0.0.1]/metadata.json",
    "https://[::ffff:7f00:1]/metadata.json",
    "https://10.0.0.5/metadata.json",
    "https://172.16.0.5/metadata.json",
    "https://192.168.1.5/metadata.json",
    "https://169.254.169.254/latest/meta-data/",
    "https://[fe80::1]/metadata.json",
    "https://[fd00::1]/metadata.json",
    "https://metadata.google.internal/metadata.json",
  ])("refuses %s without fetching it", async (url) => {
    publish(url);
    await expectRefused(url);
    expect(fetched).toHaveLength(0);
  });

  test("refuses a document served behind a redirect", async () => {
    documents.set(
      clientUrl,
      () =>
        new Response(null, {
          status: 302,
          headers: { location: "https://other.example.com/metadata.json" },
        }),
    );
    publish("https://other.example.com/metadata.json");
    await expectRefused(clientUrl);
    expect(fetched.map((call) => call.url)).toEqual([clientUrl]);
  });

  test("refuses a document over 5 KB", async () => {
    documents.set(clientUrl, () =>
      json(documentFor(clientUrl, { padding: "x".repeat(6_000) })),
    );
    await expectRefused(clientUrl);
  });

  test("refuses a body that grows past 5 KB without a content-length", async () => {
    const huge = JSON.stringify(
      documentFor(clientUrl, { padding: "x".repeat(200_000) }),
    );
    documents.set(
      clientUrl,
      () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode(huge));
              controller.close();
            },
          }),
          { headers: { "content-type": "application/json" } },
        ),
    );
    await expectRefused(clientUrl);
  });

  test("refuses a document whose client_id is another URL", async () => {
    documents.set(clientUrl, () =>
      json(documentFor("https://client.example.com/other.json")),
    );
    await expectRefused(clientUrl);
  });

  test("refuses a document that is not JSON", async () => {
    documents.set(
      clientUrl,
      () =>
        new Response("<html></html>", {
          headers: { "content-type": "text/html" },
        }),
    );
    await expectRefused(clientUrl);
  });

  test("refuses a redirect_uri the document does not list", async () => {
    publish(clientUrl);
    const attacker = "https://attacker.example.net/callback";
    const { response, location } = await authorizeRaw(clientUrl, {
      redirect_uri: attacker,
    });
    expect(location.origin).not.toBe("https://attacker.example.net");
    expect(location.searchParams.get("code")).toBeNull();
    expect(response.headers.get("location") ?? "").not.toContain("attacker");
  });

  test("refuses a document that does not list redirect_uris", async () => {
    documents.set(clientUrl, () =>
      json({ client_id: clientUrl, client_name: "No redirects" }),
    );
    await expectRefused(clientUrl);
  });

  test("gives up on a document that never answers", async () => {
    documents.set(
      clientUrl,
      (signal) =>
        new Promise<Response>((_, reject) =>
          signal?.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError")),
          ),
        ),
    );
    const started = Date.now();
    await expectRefused(clientUrl);
    const elapsed = Date.now() - started;
    expect(elapsed).toBeLessThan(9_000);
  }, 20_000);

  test("does not remember a failure or a malformed document", async () => {
    documents.set(clientUrl, () => new Response("oops", { status: 500 }));
    await expectRefused(clientUrl);
    documents.set(
      clientUrl,
      () =>
        new Response("{", { headers: { "content-type": "application/json" } }),
    );
    await expectRefused(clientUrl);
    publish(clientUrl);
    const client = sdkClient(clientUrl);
    expect(await client.start()).toBe("REDIRECT");
    expect(await client.finish()).toBe("AUTHORIZED");
  });

  test("rate-limits fetches triggered by one caller", async () => {
    // Each URL is new, so every request needs a fetch.
    let allowed = 0;
    for (let index = 0; index < 70; index++) {
      const url = `https://client${index}.example.com/metadata.json`;
      publish(url);
      const before = fetched.length;
      await authorizeRaw(url);
      if (fetched.length > before) allowed++;
    }
    expect(allowed).toBe(60);
  }, 60_000);
});
