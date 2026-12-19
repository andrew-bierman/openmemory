import { describe, expect, test } from "vitest";
import { resolveAuthBaseUrl, resolveTrustedOrigins } from "../src/better-auth";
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
});
