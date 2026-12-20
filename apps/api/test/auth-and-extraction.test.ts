import { describe, expect, test } from "vitest";
import {
  isLocalDevelopmentRequest,
  resolveAuth,
  resolveTenant,
} from "../src/auth";
import type { Env } from "../src/env";
import { parseMemoryExtractionMessage } from "../src/extraction-worker";

describe("auth helpers", () => {
  test("verifies API tokens with constant-time comparison and case-insensitive record lookup", async () => {
    const env = { OPENMEMORY_API_TOKEN: "super-secret-token" } as Env;

    await expect(
      resolveAuth(env, { Authorization: "Bearer super-secret-token" }),
    ).resolves.toEqual({ ok: true });
    await expect(
      resolveAuth(env, { AUTHORIZATION: "Bearer super-secret-token" }),
    ).resolves.toEqual({ ok: true });
    await expect(
      resolveAuth(env, { Authorization: "Bearer wrong-token" }),
    ).resolves.toMatchObject({ ok: false, error: "unauthorized" });
    await expect(
      resolveAuth(env, { Authorization: "super-secret-token" }),
    ).resolves.toMatchObject({ ok: false, error: "unauthorized" });
    await expect(resolveAuth(env, {})).resolves.toMatchObject({
      ok: false,
      error: "unauthorized",
    });

    expect(resolveTenant({ "X-OpenMemory-User-Id": "Alice" })).toEqual({
      tenantId: "alice",
    });
  });

  test("recognizes loopback hosts and RFC 6761 *.localhost subdomains as local development", () => {
    expect(
      isLocalDevelopmentRequest(new Request("http://[::1]:8787/v1/memories")),
    ).toBe(true);
    expect(
      isLocalDevelopmentRequest(
        new Request("http://localhost:8787/v1/memories"),
      ),
    ).toBe(true);
    expect(
      isLocalDevelopmentRequest(
        new Request("http://127.0.0.1:8787/v1/memories"),
      ),
    ).toBe(true);
    expect(
      isLocalDevelopmentRequest(
        new Request("https://my-branch.openmemory.localhost/v1/memories"),
      ),
    ).toBe(true);
    expect(
      isLocalDevelopmentRequest(
        new Request("http://api.openmemory.localhost:1355/v1/memories"),
      ),
    ).toBe(true);
    expect(
      isLocalDevelopmentRequest(
        new Request("https://openmemory.test/v1/memories"),
      ),
    ).toBe(false);
    expect(
      isLocalDevelopmentRequest(
        new Request("https://localhost.evil.test/v1/memories"),
      ),
    ).toBe(false);
    expect(
      isLocalDevelopmentRequest(
        new Request("https://notlocalhost/v1/memories"),
      ),
    ).toBe(false);
  });
});

describe("memory extraction queue validation", () => {
  test("rejects missing, empty, or invalid memoryId and tenantId instead of coercing undefined", () => {
    for (const invalid of [
      null,
      {},
      { memoryId: "mem_1" },
      { tenantId: "tenant-a" },
      { memoryId: undefined, tenantId: "tenant-a" },
      { memoryId: "mem_1", tenantId: undefined },
      { memoryId: "", tenantId: "tenant-a" },
      { memoryId: "mem_1", tenantId: "   " },
      { memoryId: 123, tenantId: "tenant-a" },
      { memoryId: "mem_1", tenantId: null },
    ]) {
      expect(() => parseMemoryExtractionMessage(invalid)).toThrow();
    }

    expect(
      parseMemoryExtractionMessage({
        memoryId: "mem_1",
        tenantId: "tenant-a",
        generation: 2,
        reason: "update",
      }),
    ).toMatchObject({
      version: 1,
      memoryId: "mem_1",
      tenantId: "tenant-a",
      generation: 2,
      reason: "update",
    });
  });
});
