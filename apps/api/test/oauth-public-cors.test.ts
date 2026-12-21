import { describe, expect, test } from "vitest";
import { corsHeaders } from "../src/cors";
import type { Env } from "../src/env";

const PROD = "https://openmemory.example.com";
const BROWSER_CLIENT = "https://claude.ai";
const env = { BETTER_AUTH_URL: PROD } as unknown as Env;

function preflight(path: string, origin = BROWSER_CLIENT) {
  return corsHeaders(
    new Request(`${PROD}${path}`, {
      method: "OPTIONS",
      headers: {
        origin,
        "access-control-request-method": "POST",
        "access-control-request-headers": "content-type, mcp-protocol-version",
      },
    }),
    env,
  );
}

describe("CORS for the public OAuth endpoints", () => {
  test.each([
    "/.well-known/oauth-authorization-server",
    "/.well-known/oauth-authorization-server/api/auth",
    "/.well-known/openid-configuration",
    "/.well-known/openid-configuration/api/auth",
    "/.well-known/oauth-protected-resource/mcp",
    "/api/auth/oauth2/register",
    "/api/auth/oauth2/token",
    "/api/auth/jwks",
  ])("answers a browser preflight from any origin on %s", (path) => {
    const headers = preflight(path);
    expect(headers.get("access-control-allow-origin")).toBe("*");
    expect(headers.get("access-control-allow-credentials")).toBeNull();
    expect(headers.get("access-control-allow-methods")).toContain("POST");
    const allowed = (headers.get("access-control-allow-headers") ?? "")
      .split(",")
      .map((value) => value.trim());
    expect(allowed).toEqual(
      expect.arrayContaining(["content-type", "mcp-protocol-version"]),
    );
  });

  test.each([
    "/api/auth/get-session",
    "/api/auth/sign-in/email-otp",
    "/api/auth/oauth2/authorize",
    "/api/auth/oauth2/consent",
    "/api/auth/oauth2/register/extra",
    "/.well-known/oauth-authorization-serverx",
    "/v1/memories",
    "/mcp",
  ])("gives no wildcard to the cookie or tenant route %s", (path) => {
    const headers = preflight(path);
    expect(headers.get("access-control-allow-origin")).toBeNull();
    expect(headers.get("access-control-allow-credentials")).toBeNull();
  });

  test("keeps credentials for the first-party origin on a public path", () => {
    const headers = preflight("/api/auth/oauth2/token", PROD);
    expect(headers.get("access-control-allow-origin")).toBe(PROD);
    expect(headers.get("access-control-allow-credentials")).toBe("true");
  });
});
