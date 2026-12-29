import { describe, expect, test, vi } from "vitest";
import type { Env } from "../src/env";
import {
  writeErrorAnalytics,
  writeRequestAnalytics,
} from "../src/observability";
import {
  allowCimdMetadataFetch,
  checkGlobalRateLimit,
  checkRateLimit,
  jsonResponse,
} from "../src/operational-controls";

describe("operational controls", () => {
  test("applies configurable per-key request limits", () => {
    const env = {
      EMBEDDING_MODEL: "@cf/test/embedding",
      OPENMEMORY_RATE_LIMIT_PER_MINUTE: "2",
    } as unknown as Env;
    const request = new Request("https://openmemory.test/v1/memories", {
      headers: {
        "cf-connecting-ip": "203.0.113.10",
        "x-openmemory-user-id": "tenant-a",
      },
    });

    expect(checkRateLimit(request, env, 1_000)).toMatchObject({
      limited: false,
      remaining: 1,
      scope: "isolate",
    });
    const allowed = checkRateLimit(request, env, 2_000);
    expect(allowed).toMatchObject({
      limited: false,
      remaining: 0,
    });
    expect(allowed.headers["retry-after"]).toBeUndefined();
    const blocked = checkRateLimit(request, env, 3_000);
    expect(blocked).toMatchObject({
      limited: true,
      remaining: 0,
      retryAfterSeconds: 58,
    });
    expect(blocked.headers["retry-after"]).toBe("58");
    expect(checkRateLimit(request, env, 62_000)).toMatchObject({
      limited: false,
      remaining: 1,
    });
  });

  test("skips request limits when disabled", () => {
    const env = {
      EMBEDDING_MODEL: "@cf/test/embedding",
      OPENMEMORY_RATE_LIMIT_ENABLED: "false",
      OPENMEMORY_RATE_LIMIT_PER_MINUTE: "1",
    } as unknown as Env;
    const request = new Request("https://openmemory.test/health");

    const first = checkRateLimit(request, env, 1_000);
    expect(first).toMatchObject({
      enabled: false,
      limited: false,
      remaining: 1,
      scope: "disabled",
    });
    expect(first.headers).toEqual({});
    expect(checkRateLimit(request, env, 2_000)).toMatchObject({
      enabled: false,
      limited: false,
      remaining: 1,
    });
  });

  test("does not trust spoofable tenant headers for the request bucket", () => {
    const env = {
      EMBEDDING_MODEL: "@cf/test/embedding",
      OPENMEMORY_RATE_LIMIT_PER_MINUTE: "1",
    } as unknown as Env;

    const first = new Request("https://openmemory.test/v1/memories", {
      headers: {
        authorization: "Bearer shared-token",
        "cf-connecting-ip": "203.0.113.55",
        "x-openmemory-user-id": "tenant-a",
      },
    });
    const second = new Request("https://openmemory.test/v1/memories", {
      headers: {
        authorization: "Bearer shared-token",
        "cf-connecting-ip": "203.0.113.55",
        "x-openmemory-user-id": "tenant-b",
      },
    });

    expect(checkRateLimit(first, env, 10_000)).toMatchObject({
      limited: false,
      remaining: 0,
    });
    expect(checkRateLimit(second, env, 11_000)).toMatchObject({
      limited: true,
      remaining: 0,
    });
  });

  test("ignores spoofed forwarding headers and random credentials in bucket keys", () => {
    const env = {
      EMBEDDING_MODEL: "@cf/test/embedding",
      OPENMEMORY_RATE_LIMIT_PER_MINUTE: "1",
    } as unknown as Env;

    const first = new Request("https://openmemory.test/v1/memories", {
      headers: {
        authorization: "Bearer random-token-1",
        cookie: "better-auth.session_token=random-cookie-1",
        "cf-connecting-ip": "203.0.113.99",
        "x-forwarded-for": "198.51.100.1",
        "x-real-ip": "198.51.100.2",
      },
    });
    const second = new Request("https://openmemory.test/v1/memories", {
      headers: {
        authorization: "Bearer random-token-2",
        cookie: "better-auth.session_token=random-cookie-2",
        "cf-connecting-ip": "203.0.113.99",
        "x-forwarded-for": "198.51.100.99",
        "x-real-ip": "198.51.100.100",
      },
    });

    const firstResult = checkRateLimit(first, env, 50_000);
    expect(firstResult.limited).toBe(false);
    expect(firstResult.headers["retry-after"]).toBeUndefined();

    const secondResult = checkRateLimit(second, env, 51_000);
    expect(secondResult.limited).toBe(true);
    expect(secondResult.headers["retry-after"]).toBe("59");

    // Without cf-connecting-ip, spoofed x-forwarded-for / x-real-ip cannot split buckets.
    const noCfFirst = new Request("https://openmemory.test/v1/memories", {
      headers: {
        "x-forwarded-for": "198.51.100.10",
        "x-real-ip": "198.51.100.11",
      },
    });
    const noCfSecond = new Request("https://openmemory.test/v1/memories", {
      headers: {
        "x-forwarded-for": "198.51.100.20",
        "x-real-ip": "198.51.100.21",
      },
    });
    // Other test files in this process share that bucket, at the real time.
    const later = Date.now() + 3_600_000;
    expect(checkRateLimit(noCfFirst, env, later).limited).toBe(false);
    expect(checkRateLimit(noCfSecond, env, later + 1_000).limited).toBe(true);
  });

  test("uses global limiter binding without incrementing isolate fallback", async () => {
    const env = {
      EMBEDDING_MODEL: "@cf/test/embedding",
      OPENMEMORY_RATE_LIMIT_PER_MINUTE: "1",
      MEMORY_GRAPHS: {
        idFromName: (name: string) => name,
        get: () => ({
          checkRateLimit: async () => ({
            enabled: true,
            headers: { "x-ratelimit-scope": "global" },
            limit: 1,
            limited: false,
            remaining: 0,
            retryAfterSeconds: 60,
            scope: "global" as const,
          }),
        }),
      },
    } as unknown as Env;
    const request = new Request("https://openmemory.test/v1/memories", {
      headers: {
        authorization: "Bearer global-binding-test",
        "cf-connecting-ip": "203.0.113.80",
      },
    });

    await expect(
      checkGlobalRateLimit(request, env, 20_000),
    ).resolves.toMatchObject({
      scope: "global",
      limited: false,
    });
    expect(checkRateLimit(request, env, 21_000)).toMatchObject({
      scope: "isolate",
      limited: false,
      remaining: 0,
    });
  });

  test("a throwing limiter Durable Object falls back to the isolate limiter", async () => {
    const env = {
      EMBEDDING_MODEL: "@cf/test/embedding",
      OPENMEMORY_RATE_LIMIT_PER_MINUTE: "2",
      MEMORY_GRAPHS: {
        idFromName: (name: string) => name,
        get: () => ({
          checkRateLimit: async () => {
            throw new Error("Durable Object is overloaded");
          },
        }),
      },
    } as unknown as Env;
    const request = new Request("https://openmemory.test/v1/memories", {
      headers: { "cf-connecting-ip": "203.0.113.81" },
    });
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      await expect(
        checkGlobalRateLimit(request, env, 30_000, "req_limiter"),
      ).resolves.toMatchObject({
        limited: false,
        remaining: 1,
        scope: "isolate",
      });
      expect(errorSpy).toHaveBeenCalledTimes(1);
      expect(JSON.parse(String(errorSpy.mock.calls[0]?.[0]))).toEqual({
        event: "openmemory.rate_limit_failed_open",
        limiter: "global",
        requestId: "req_limiter",
        message: "Durable Object is overloaded",
      });

      // The fallback is still a cap, not an open door.
      await checkGlobalRateLimit(request, env, 31_000);
      await expect(
        checkGlobalRateLimit(request, env, 32_000),
      ).resolves.toMatchObject({ limited: true, scope: "isolate" });
    } finally {
      errorSpy.mockRestore();
    }
  });

  test("a missing limiter binding falls back to the isolate limiter", async () => {
    const env = {
      EMBEDDING_MODEL: "@cf/test/embedding",
      OPENMEMORY_RATE_LIMIT_PER_MINUTE: "1",
    } as unknown as Env;
    const request = new Request("https://openmemory.test/v1/memories", {
      headers: { "cf-connecting-ip": "203.0.113.82" },
    });
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(
      checkGlobalRateLimit(request, env, 40_000),
    ).resolves.toMatchObject({ limited: false, scope: "isolate" });
    await expect(
      checkGlobalRateLimit(request, env, 41_000),
    ).resolves.toMatchObject({ limited: true, scope: "isolate" });
    // Local and test mode, not a failure: nothing is logged.
    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  test("a throwing limiter refuses CIMD metadata fetches", async () => {
    const env = {
      MEMORY_GRAPHS: {
        idFromName: () => {
          throw new Error("binding unavailable");
        },
      },
    } as unknown as Env;
    const request = new Request(
      "https://openmemory.test/api/auth/oauth2/authorize",
      { headers: { "cf-connecting-ip": "203.0.113.83" } },
    );
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      await expect(
        allowCimdMetadataFetch(
          env,
          request,
          "https://client.example/metadata.json",
          50_000,
        ),
      ).resolves.toBe(false);
      expect(errorSpy).toHaveBeenCalledTimes(1);
      expect(JSON.parse(String(errorSpy.mock.calls[0]?.[0]))).toEqual({
        event: "openmemory.rate_limit_failed_closed",
        limiter: "cimd_fetch",
        message: "binding unavailable",
      });
    } finally {
      errorSpy.mockRestore();
    }
  });

  test("CIMD metadata fetches use the isolate budget without the binding", async () => {
    const env = {} as unknown as Env;
    const request = new Request(
      "https://openmemory.test/api/auth/oauth2/authorize",
      { headers: { "cf-connecting-ip": "203.0.113.84" } },
    );
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    try {
      const url = "https://client.example/metadata.json";
      let allowed = 0;
      while (await allowCimdMetadataFetch(env, request, url, 60_000)) {
        allowed += 1;
        if (allowed > 100) break;
      }
      expect(allowed).toBe(60);
      expect(errorSpy).not.toHaveBeenCalled();
    } finally {
      errorSpy.mockRestore();
      warnSpy.mockRestore();
    }
  });

  test("json responses always advertise JSON content", async () => {
    const response = jsonResponse({ ok: true }, { status: 202 });

    expect(response.status).toBe(202);
    expect(response.headers.get("content-type")).toBe("application/json");
    await expect(response.json()).resolves.toEqual({ ok: true });
  });

  test("writes request datapoints to Analytics Engine", () => {
    const datapoints: unknown[] = [];
    const env = {
      EMBEDDING_MODEL: "@cf/test/embedding",
      OPENMEMORY_ANALYTICS: {
        writeDataPoint: (event: unknown) => datapoints.push(event),
      },
    } as unknown as Env;
    const request = new Request("https://openmemory.test/v1/memories", {
      method: "POST",
    }) as Request & { cf?: { colo?: string } };
    request.cf = { colo: "DEN" };
    const response = new Response("rate limited", { status: 429 });

    writeRequestAnalytics(env, {
      durationMs: 123,
      rateLimited: true,
      request,
      requestId: "req_test",
      response,
    });

    expect(datapoints).toEqual([
      {
        blobs: [
          "openmemory.request",
          "POST",
          "/v1/memories",
          "4xx",
          "429",
          "true",
          "DEN",
        ],
        doubles: [429, 123, 1],
        indexes: ["/v1/memories"],
      },
    ]);
  });

  test("writes error datapoints to Analytics Engine", () => {
    const datapoints: unknown[] = [];
    const env = {
      EMBEDDING_MODEL: "@cf/test/embedding",
      OPENMEMORY_ANALYTICS: {
        writeDataPoint: (event: unknown) => datapoints.push(event),
      },
    } as unknown as Env;

    writeErrorAnalytics(env, {
      event: "openmemory.source_ingestion_error",
      message: "source failed",
      request: new Request("https://openmemory.test/v1/sources/async"),
    });

    expect(datapoints).toEqual([
      {
        blobs: [
          "openmemory.source_ingestion_error",
          "/v1/sources/async",
          "source failed",
        ],
        doubles: [1],
        indexes: ["openmemory.source_ingestion_error"],
      },
    ]);
  });

  test("allowCimdMetadataFetch rejects non-http(s)/opaque URLs without touching buckets and fails closed on DO error", async () => {
    const checkRateLimitStub = vi.fn(async () => {
      throw new Error("limiter unavailable");
    });
    const env = {
      MEMORY_GRAPHS: {
        idFromName: (name: string) => name,
        get: () => ({ checkRateLimit: checkRateLimitStub }),
      },
    } as unknown as Env;
    const req = new Request("https://openmemory.test/oauth/authorize", {
      headers: { "cf-connecting-ip": "203.0.113.10" },
    });

    expect(await allowCimdMetadataFetch(env, req, "data:text/plain,hi")).toBe(
      false,
    );
    expect(await allowCimdMetadataFetch(env, req, "not-a-url")).toBe(false);
    expect(checkRateLimitStub).not.toHaveBeenCalled();

    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(
        await allowCimdMetadataFetch(
          env,
          req,
          "https://client.example.com/meta.json",
        ),
      ).toBe(false);
      expect(checkRateLimitStub).toHaveBeenCalledTimes(1);
    } finally {
      errSpy.mockRestore();
    }
  });
});
