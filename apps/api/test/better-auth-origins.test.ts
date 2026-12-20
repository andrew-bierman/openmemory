import { describe, expect, test } from "vitest";
import {
  getSessionToken,
  handleOpenMemoryAuthRequest,
  resolveAuthBaseUrl,
  resolveTrustedOrigins,
} from "../src/better-auth";
import type { Env } from "../src/env";

describe("better-auth custom domain origins", () => {
  test("resolves request origin when BETTER_AUTH_URL is unset", () => {
    const request = new Request(
      "https://openmemory.biermancollective.com/.well-known/oauth-protected-resource/mcp",
    );
    expect(resolveAuthBaseUrl({} as Env, request)).toBe(
      "https://openmemory.biermancollective.com",
    );
  });

  test("prefers BETTER_AUTH_URL when configured", () => {
    const request = new Request("https://openmemory.biermancollective.com/");
    expect(
      resolveAuthBaseUrl(
        {
          BETTER_AUTH_URL: "https://openmemory.biermancollective.com/",
        } as Env,
        request,
      ),
    ).toBe("https://openmemory.biermancollective.com");
  });

  test("includes OPENMEMORY_BASE_URL and OPENMEMORY_CORS_ALLOWED_ORIGINS in trustedOrigins", () => {
    const origins = resolveTrustedOrigins(
      {
        OPENMEMORY_BASE_URL: "https://openmemory.biermancollective.com/mcp",
        OPENMEMORY_CORS_ALLOWED_ORIGINS:
          "https://openmemory.biermancollective.com, https://app.biermancollective.com/path, not-a-url",
      } as Env,
      "https://legacy.openmemory.test",
    );

    expect(origins).toEqual([
      "https://legacy.openmemory.test",
      "https://openmemory.biermancollective.com",
      "https://app.biermancollective.com",
    ]);
  });

  test("trusts local *.localhost worktree origins when baseURL is local", () => {
    const origins = resolveTrustedOrigins(
      {} as Env,
      "https://api.my-branch.openmemory.localhost",
    );

    expect(origins).toContain("https://api.my-branch.openmemory.localhost");
    expect(origins).toContain("http://127.0.0.1:54152");
    expect(origins).toContain("http://localhost:54152");
    expect(origins).toContain("http://*.localhost");
    expect(origins).toContain("http://*.localhost:*");
    expect(origins).toContain("https://*.localhost");
    expect(origins).toContain("https://*.localhost:*");
  });

  test("allows ephemeral local dev secret on *.localhost origins", async () => {
    const response = await handleOpenMemoryAuthRequest(
      {} as Env,
      new Request(
        "https://my-branch.openmemory.localhost/api/auth/get-session",
      ),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toBeNull();
  });

  test("handles malformed percent-encoded session cookies without throwing URIError", async () => {
    const headers = new Headers({
      cookie: "better-auth.session_token=%E0%A4%A.signature",
    });
    expect(getSessionToken(headers)).toBeUndefined();

    const response = await handleOpenMemoryAuthRequest(
      { BETTER_AUTH_SECRET: "test-secret-that-is-long-enough" } as Env,
      new Request("https://openmemory.test/api/auth/get-session", {
        headers,
      }),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toBeNull();
  });

  test("fails closed with 503 when BETTER_AUTH_SECRET is missing on non-local origins", async () => {
    const response = await handleOpenMemoryAuthRequest(
      {} as Env,
      new Request("https://openmemory.test/api/auth/get-session"),
    );
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      error: "auth_not_configured",
    });

    // Local development still works with an ephemeral per-isolate secret.
    const localResponse = await handleOpenMemoryAuthRequest(
      {} as Env,
      new Request("http://127.0.0.1:8787/api/auth/get-session"),
    );
    expect(localResponse.status).toBe(200);
    expect(await localResponse.json()).toBeNull();
  });
});
