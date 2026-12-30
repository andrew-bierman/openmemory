import { describe, expect, test } from "vitest";
import type { Env } from "../src/env";
import {
  assertWorkspaceRequestOrigin,
  WorkspaceAccessError,
} from "../src/workspace-access";

describe("workspace-access origin and JSON enforcement fast paths", () => {
  const baseEnv = {
    OPENMEMORY_BASE_URL: "https://app.openmemory.test/path",
    BETTER_AUTH_URL: "https://auth.openmemory.test/api/auth",
    OPENMEMORY_CORS_ALLOWED_ORIGINS:
      "not-a-url, https://partner.openmemory.test/sub, https://console.openmemory.test",
  } as unknown as Env;

  test("rejects sec-fetch-site cross-site immediately", () => {
    const req = new Request("https://api.openmemory.test/v1/workspaces", {
      method: "POST",
      headers: {
        origin: "https://api.openmemory.test",
        "sec-fetch-site": "cross-site",
        "content-type": "application/json",
      },
    });
    expect(() => assertWorkspaceRequestOrigin(baseEnv, req)).toThrowError(
      WorkspaceAccessError,
    );
  });

  test("allows null-origin requests and enforces JSON content-type on write methods", () => {
    const okGet = new Request("https://api.openmemory.test/v1/workspaces", {
      method: "GET",
    });
    expect(() => assertWorkspaceRequestOrigin(baseEnv, okGet)).not.toThrow();

    const okPost = new Request("https://api.openmemory.test/v1/workspaces", {
      method: "POST",
      headers: { "content-type": "APPLICATION/JSON; charset=utf-8" },
    });
    expect(() => assertWorkspaceRequestOrigin(baseEnv, okPost)).not.toThrow();

    const badPost = new Request("https://api.openmemory.test/v1/workspaces", {
      method: "PATCH",
      headers: { "content-type": "text/plain" },
    });
    expect(() => assertWorkspaceRequestOrigin(baseEnv, badPost)).toThrow(
      "json_required",
    );

    expect(() =>
      assertWorkspaceRequestOrigin(baseEnv, badPost, { requireJson: false }),
    ).not.toThrow();
  });

  test("allows same-origin, configured base/CORS origins, and local origins while rejecting untrusted origins", () => {
    for (const origin of [
      "https://api.openmemory.test",
      "https://app.openmemory.test",
      "https://auth.openmemory.test",
      "https://partner.openmemory.test",
      "https://console.openmemory.test",
    ]) {
      const req = new Request("https://api.openmemory.test/v1/workspaces", {
        method: "POST",
        headers: { origin, "content-type": "application/json" },
      });
      expect(() => assertWorkspaceRequestOrigin(baseEnv, req)).not.toThrow();
    }

    const untrusted = new Request("https://api.openmemory.test/v1/workspaces", {
      method: "POST",
      headers: {
        origin: "https://evil.example.com",
        "content-type": "application/json",
      },
    });
    expect(() => assertWorkspaceRequestOrigin(baseEnv, untrusted)).toThrow(
      "invalid_origin",
    );

    const localReq = new Request("http://127.0.0.1:8787/v1/workspaces", {
      method: "POST",
      headers: {
        origin: "http://localhost:5173",
        "content-type": "application/json",
      },
    });
    expect(() => assertWorkspaceRequestOrigin({} as Env, localReq)).not.toThrow();
  });
});
