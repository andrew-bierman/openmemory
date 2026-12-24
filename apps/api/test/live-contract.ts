import { expect } from "vitest";

const V1_WRITE_ROUTES = [
  "/v1/memories",
  "/v1/ingest",
  "/v1/sources",
  "/v1/conversations",
  "/v1/search",
  "/v1/context",
  "/v1/exports",
  "/v1/imports/preview",
  "/v1/graph/edges",
] as const;

export async function runUnauthenticatedContract(
  baseUrl: string,
  options: { isLocal?: boolean } = {},
) {
  const origin = new URL(baseUrl).origin;
  const isLocal = options.isLocal ?? false;

  // O1. Health and shell
  const healthRes = await fetch(`${baseUrl}/health`);
  expect(healthRes.status).toBe(200);
  const health = (await healthRes.json()) as {
    ok: boolean;
    service: string;
    features: string[];
  };
  expect(health).toMatchObject({ ok: true, service: "openmemory-api" });
  expect(health.features).toEqual(
    expect.arrayContaining(["graph-memory", "mcp-json-rpc"]),
  );

  const readyRes = await fetch(`${baseUrl}/health/ready`);
  const ready = (await readyRes.json()) as {
    ok: boolean;
    service: string;
    checks: {
      authDb: boolean;
      authSchema: boolean;
      emailDelivery: boolean;
      passwordless: boolean;
      durableObjects: boolean;
    };
  };
  expect(ready.service).toBe("openmemory-api");
  expect(typeof ready.ok).toBe("boolean");
  expect(typeof ready.checks.authDb).toBe("boolean");
  expect(typeof ready.checks.authSchema).toBe("boolean");
  expect(typeof ready.checks.durableObjects).toBe("boolean");
  if (!isLocal) {
    expect(readyRes.status).toBe(200);
    expect(ready).toMatchObject({
      ok: true,
      service: "openmemory-api",
      checks: {
        authDb: true,
        authSchema: true,
        emailDelivery: true,
        passwordless: true,
        durableObjects: true,
      },
    });
  }

  const rootRes = await fetch(`${baseUrl}/`);
  expect(rootRes.status).toBe(200);
  const rootHtml = await rootRes.text();
  expect(rootHtml).toContain("/assets/");
  expect(rootRes.headers.get("x-content-type-options")).toBe("nosniff");
  expect(rootRes.headers.get("strict-transport-security")).toBeTruthy();
  expect(
    rootRes.headers
      .get("content-security-policy")
      ?.includes("frame-ancestors 'none'") ||
      rootRes.headers.get("x-frame-options") === "DENY",
  ).toBe(true);

  for (const [path, title] of [
    ["/login", "OpenMemory Login"],
    ["/consent", "OpenMemory Consent"],
  ] as const) {
    const res = await fetch(`${baseUrl}${path}`);
    expect(res.status, path).toBe(200);
    expect(await res.text()).toContain(title);
    expect(res.headers.get("content-security-policy")).toContain(
      "frame-ancestors 'none'",
    );
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.get("strict-transport-security")).toBeTruthy();
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  }

  // O2. Auth discovery
  const authOk = await fetch(`${baseUrl}/api/auth/ok`);
  expect(authOk.status).toBe(200);
  expect(await authOk.json()).toEqual({ ok: true });

  const sessionRes = await fetch(`${baseUrl}/api/auth/get-session`);
  expect(sessionRes.status).toBe(200);
  expect(await sessionRes.json()).toBeNull();

  const capRes = await fetch(`${baseUrl}/api/auth/capabilities`);
  expect(capRes.status).toBe(200);
  const cap = (await capRes.json()) as {
    emailOTP: unknown;
    socialProviders: unknown;
  };
  expect(typeof cap.emailOTP).toBe("boolean");
  expect(Array.isArray(cap.socialProviders)).toBe(true);

  for (const metaPath of [
    "/.well-known/oauth-authorization-server",
    "/.well-known/openid-configuration",
  ]) {
    const metaRes = await fetch(`${baseUrl}${metaPath}`);
    expect(metaRes.status, metaPath).toBe(200);
    const meta = (await metaRes.json()) as {
      issuer: string;
      scopes_supported?: string[];
    };
    expect(meta.issuer.endsWith("/api/auth")).toBe(true);
    expect(meta.scopes_supported).toEqual(
      expect.arrayContaining([
        "memory:read",
        "memory:write",
        "memory:shared:read",
      ]),
    );
  }

  const prmRes = await fetch(
    `${baseUrl}/.well-known/oauth-protected-resource/mcp`,
  );
  expect(prmRes.status).toBe(200);
  const prm = (await prmRes.json()) as {
    resource: string;
    authorization_servers: string[];
  };
  expect(prm.resource.endsWith("/mcp")).toBe(true);
  expect(prm.authorization_servers.length).toBeGreaterThan(0);

  // O3. MCP auth challenge
  const mcpChallenge = await fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(isLocal ? { authorization: "Bearer invalid" } : {}),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "qa-contract", version: "1.0.0" },
      },
    }),
  });
  expect(mcpChallenge.status).toBe(401);
  const wwwAuth = mcpChallenge.headers.get("www-authenticate") ?? "";
  expect(wwwAuth).toContain("Bearer");
  expect(wwwAuth).toContain("/.well-known/oauth-protected-resource/mcp");

  // O4 & #109. Auth gating before body validation
  for (const path of ["/v1/account", "/v1/oauth/clients"]) {
    const res = await fetch(`${baseUrl}${path}`);
    expect(res.status, path).toBe(401);
    expect(await res.json()).toEqual({ error: "unauthorized" });
  }

  for (const path of [
    "/v1/memories",
    "/v1/profile",
    "/v1/readiness",
    "/v1/graph/stats",
  ]) {
    const res = await fetch(`${baseUrl}${path}`);
    expect(res.status, path).toBe(401);
    if (!isLocal) {
      const spoofed = await fetch(`${baseUrl}${path}`, {
        headers: { "x-openmemory-user-id": "anything" },
      });
      expect(spoofed.status, `spoofed ${path}`).toBe(401);
    }
  }

  for (const path of V1_WRITE_ROUTES) {
    for (const headers of [
      { "content-type": "application/json" },
      {
        "content-type": "application/json",
        authorization: "Bearer invalid",
      },
      // JWT-shaped, so it is verified as an OAuth access token and refused.
      {
        "content-type": "application/json",
        authorization: "Bearer not.a.token",
      },
    ] as Record<string, string>[]) {
      const res = await fetch(`${baseUrl}${path}`, {
        method: "POST",
        headers,
        body: "{}",
      });
      expect(res.status, `POST ${path}`).toBe(401);
      const bodyText = await res.text();
      expect(bodyText, `POST ${path} leaked schema`).not.toContain('"schema"');
    }
  }

  // O5. Email OTP input validation (no email sent)
  const invalidOtp = await fetch(
    `${baseUrl}/api/auth/email-otp/send-verification-otp`,
    {
      method: "POST",
      headers: { "content-type": "application/json", origin },
      body: JSON.stringify({ email: "not-an-email", type: "sign-in" }),
    },
  );
  expect(invalidOtp.status).toBe(400);

  // O6. Errors
  const notFound = await fetch(`${baseUrl}/v1/nope`);
  expect(notFound.status).toBe(404);

  // O7 & #108. CORS allowlist
  const evilOrigin = "https://evil.example.com";
  const evilPreflight = await fetch(`${baseUrl}/v1/memories`, {
    method: "OPTIONS",
    headers: {
      origin: evilOrigin,
      "access-control-request-method": "POST",
    },
  });
  expect(evilPreflight.headers.get("access-control-allow-origin")).toBeNull();
  expect(
    evilPreflight.headers.get("access-control-allow-credentials"),
  ).toBeNull();

  const evilGet = await fetch(`${baseUrl}/api/auth/get-session`, {
    headers: { origin: evilOrigin },
  });
  expect(evilGet.headers.get("access-control-allow-origin")).toBeNull();
  expect(evilGet.headers.get("access-control-allow-credentials")).toBeNull();

  const selfPreflight = await fetch(`${baseUrl}/v1/memories`, {
    method: "OPTIONS",
    headers: {
      origin,
      "access-control-request-method": "POST",
    },
  });
  expect(selfPreflight.headers.get("access-control-allow-origin")).toBe(origin);
  expect(selfPreflight.headers.get("access-control-allow-credentials")).toBe(
    "true",
  );
}
