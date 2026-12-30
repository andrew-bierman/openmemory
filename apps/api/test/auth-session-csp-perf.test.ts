import { describe, expect, test, vi } from "vitest";
import {
  getSessionToken,
  handleOpenMemoryAuthRequest,
} from "../src/better-auth";
import type { Env } from "../src/env";
import { buildWebPageCsp, extractInlineScriptBodies } from "../src/web-csp";

describe("better-auth fast paths and session cookie parsing", () => {
  test("serves /api/auth/get-session and protected resource metadata without cloning request or failing config checks", async () => {
    const unconfiguredMetadata = await handleOpenMemoryAuthRequest(
      {} as Env,
      new Request(
        "https://openmemory.example.com/.well-known/oauth-protected-resource/mcp",
      ),
    );
    expect(unconfiguredMetadata.status).toBe(503);

    const req = new Request(
      "https://openmemory.example.com/.well-known/oauth-protected-resource/mcp",
    );
    const cloneSpy = vi.spyOn(req, "clone");
    const metadataResponse = await handleOpenMemoryAuthRequest(
      { BETTER_AUTH_SECRET: "a-very-long-test-secret-for-fastpath" } as Env,
      req,
    );
    expect(cloneSpy).not.toHaveBeenCalled();
    expect(metadataResponse.status).toBe(200);
    expect(metadataResponse.headers.get("cache-control")).toBe(
      "public, max-age=300",
    );
    expect(await metadataResponse.json()).toEqual({
      resource: "https://openmemory.example.com/mcp",
      authorization_servers: ["https://openmemory.example.com/api/auth"],
      scopes_supported: [
        "openid",
        "profile",
        "offline_access",
        "memory:read",
        "memory:write",
        "memory:shared:read",
      ],
      bearer_methods_supported: ["header"],
    });

    const sessionReq = new Request(
      "https://openmemory.example.com/api/auth/get-session",
    );
    const sessionCloneSpy = vi.spyOn(sessionReq, "clone");
    const sessionResponse = await handleOpenMemoryAuthRequest(
      { BETTER_AUTH_SECRET: "a-very-long-test-secret-for-fastpath" } as Env,
      sessionReq,
    );
    expect(sessionCloneSpy).not.toHaveBeenCalled();
    expect(sessionResponse.status).toBe(200);
    expect(await sessionResponse.json()).toBeNull();
  });

  test("parses session cookies accurately across __Secure- priority, = in values, and percent-encoding", () => {
    expect(
      getSessionToken(new Headers({ cookie: "theme=dark; tz=UTC" })),
    ).toBeUndefined();
    expect(
      getSessionToken(
        new Headers({
          cookie:
            "foo=bar; better-auth.session_token=plain-tok.sig1; __Secure-better-auth.session_token=sec-tok.sig2",
        }),
      ),
    ).toBe("sec-tok");
    expect(
      getSessionToken(
        new Headers({
          cookie: "better-auth.session_token=tok%3D123.sig%3D456",
        }),
      ),
    ).toBe("tok=123");
    expect(
      getSessionToken(
        new Headers({
          cookie: "better-auth.session_token=tok=raw.sig",
        }),
      ),
    ).toBe("tok=raw");
    expect(
      getSessionToken(
        new Headers({
          cookie: "better-auth.session_token=%E0%A4%A.sig",
        }),
      ),
    ).toBeUndefined();
    expect(
      getSessionToken(
        new Headers({
          cookie: "better-auth.session_token=.sig",
        }),
      ),
    ).toBeUndefined();
  });
});

describe("web-csp static fast path, deduplication, and SHA-256 hash cache", () => {
  test("skips SHA-256 for empty HTML and caches/deduplicates repeated inline scripts", async () => {
    const digestSpy = vi.spyOn(crypto.subtle, "digest");
    try {
      const emptyCsp = await buildWebPageCsp(
        "<html><body><p>No scripts</p></body></html>",
        "https://openmemory.example.com/",
      );
      expect(emptyCsp).toContain("script-src 'self';");
      expect(digestSpy).not.toHaveBeenCalled();

      const uniqueScript = `window.__perf_${Date.now()}=1;`;
      const html = `<html><body><script>${uniqueScript}</script><script>${uniqueScript}</script></body></html>`;
      expect(extractInlineScriptBodies(html)).toEqual([
        uniqueScript,
        uniqueScript,
      ]);

      const first = await buildWebPageCsp(
        html,
        "https://openmemory.example.com/",
      );
      expect(digestSpy).toHaveBeenCalledTimes(1);

      const second = await buildWebPageCsp(
        html,
        "https://openmemory.example.com/",
      );
      expect(second).toBe(first);
      expect(digestSpy).toHaveBeenCalledTimes(1);
    } finally {
      digestSpy.mockRestore();
    }
  });
});
