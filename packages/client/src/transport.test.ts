import { describe, expect, test } from "vitest";
import { createOpenMemoryClient } from ".";
import {
  createRetryingFetch,
  isRetryableStatus,
  mapBoundedConcurrency,
  parseRetryAfterMs,
  sleepWithSignal,
} from "./transport";

function fakeFetch(
  impl: (
    input: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1],
  ) => Promise<Response>,
): typeof fetch {
  return Object.assign(impl, { preconnect: fetch.preconnect });
}

describe("isRetryableStatus", () => {
  test("returns true only for transient 429/502/503/504 statuses", () => {
    for (const status of [429, 502, 503, 504]) {
      expect(isRetryableStatus(status)).toBe(true);
    }
    for (const status of [200, 204, 400, 401, 403, 404, 409, 422, 500]) {
      expect(isRetryableStatus(status)).toBe(false);
    }
  });
});

describe("parseRetryAfterMs", () => {
  test("returns undefined for missing, blank, negative, or invalid values", () => {
    expect(parseRetryAfterMs(undefined)).toBeUndefined();
    expect(parseRetryAfterMs(null)).toBeUndefined();
    expect(parseRetryAfterMs("")).toBeUndefined();
    expect(parseRetryAfterMs("   ")).toBeUndefined();
    expect(parseRetryAfterMs("-1")).toBeUndefined();
    expect(parseRetryAfterMs("not-a-date")).toBeUndefined();
  });

  test("parses integer and fractional delta-seconds into milliseconds", () => {
    expect(parseRetryAfterMs("0")).toBe(0);
    expect(parseRetryAfterMs("2")).toBe(2000);
    expect(parseRetryAfterMs(" 1.5 ")).toBe(1500);
  });

  test("parses HTTP-date values relative to nowMs and clamps past dates to 0", () => {
    const nowMs = Date.parse("2026-06-30T12:00:00Z");
    expect(parseRetryAfterMs("Tue, 30 Jun 2026 12:00:05 GMT", nowMs)).toBe(
      5000,
    );
    expect(parseRetryAfterMs("Tue, 30 Jun 2026 11:59:50 GMT", nowMs)).toBe(0);
  });
});

describe("sleepWithSignal", () => {
  test("resolves immediately when delayMs <= 0", async () => {
    await expect(sleepWithSignal(0)).resolves.toBeUndefined();
    await expect(sleepWithSignal(-10)).resolves.toBeUndefined();
  });

  test("rejects immediately when signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort("cancelled");
    await expect(sleepWithSignal(50, controller.signal)).rejects.toMatchObject({
      name: "AbortError",
    });

    const customController = new AbortController();
    const customReason = new Error("custom abort");
    customController.abort(customReason);
    await expect(
      sleepWithSignal(50, customController.signal),
    ).rejects.toBe(customReason);
  });

  test("rejects promptly when signal aborts during sleep", async () => {
    const controller = new AbortController();
    const pending = sleepWithSignal(5000, controller.signal);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });
});

describe("createRetryingFetch", () => {
  test("returns baseFetch directly when retry is disabled or non-finite", () => {
    const base = fakeFetch(async () => new Response("ok"));
    expect(createRetryingFetch(base)).toBe(base);
    expect(createRetryingFetch(base, { maxRetries: 0 })).toBe(base);
    expect(createRetryingFetch(base, { maxRetries: -2 })).toBe(base);
    expect(createRetryingFetch(base, { maxRetries: Number.NaN })).toBe(base);
    expect(createRetryingFetch(base, { maxRetries: Number.POSITIVE_INFINITY })).toBe(
      base,
    );
  });

  test("preserves preconnect on the wrapped fetch", () => {
    const base = Object.assign(async () => new Response("ok"), {
      preconnect: fetch.preconnect,
    });
    const wrapped = createRetryingFetch(base, { maxRetries: 1 });
    expect(wrapped).not.toBe(base);
    expect(wrapped.preconnect).toBe(fetch.preconnect);
  });

  test("retries GET and HEAD on 429/503 and does not retry 400/401", async () => {
    let getCalls = 0;
    let headCalls = 0;
    let badRequestCalls = 0;
    let unauthorizedCalls = 0;

    const wrapped = createRetryingFetch(
      fakeFetch(async (input, init) => {
        const url =
          input instanceof Request ? input.url : input.toString();
        const method =
          init?.method ?? (input instanceof Request ? input.method : "GET");
        if (url.endsWith("/429")) {
          getCalls += 1;
          return getCalls < 2
            ? new Response("slow down", {
                status: 429,
                headers: { "retry-after": "0" },
              })
            : new Response("ok", { status: 200 });
        }
        if (url.endsWith("/head-503")) {
          expect(method.toUpperCase()).toBe("HEAD");
          headCalls += 1;
          return headCalls < 2
            ? new Response(null, { status: 503 })
            : new Response(null, { status: 200 });
        }
        if (url.endsWith("/400")) {
          badRequestCalls += 1;
          return new Response("bad", { status: 400 });
        }
        unauthorizedCalls += 1;
        return new Response("unauthorized", { status: 401 });
      }),
      { maxRetries: 3, baseDelayMs: 0, maxDelayMs: 5 },
    );

    const okGet = await wrapped("https://api.openmemory.test/429", {
      method: " get ",
    });
    expect(okGet.status).toBe(200);
    expect(getCalls).toBe(2);

    const okHead = await wrapped(
      new Request("https://api.openmemory.test/head-503", { method: "HEAD" }),
    );
    expect(okHead.status).toBe(200);
    expect(headCalls).toBe(2);

    const badReq = await wrapped("https://api.openmemory.test/400");
    expect(badReq.status).toBe(400);
    expect(badRequestCalls).toBe(1);

    const unauth = await wrapped("https://api.openmemory.test/401");
    expect(unauth.status).toBe(401);
    expect(unauthorizedCalls).toBe(1);
  });

  test("caps maxRetries at 5 and cancels failed response bodies before retrying", async () => {
    let attempts = 0;
    let cancelled = 0;
    const wrapped = createRetryingFetch(
      fakeFetch(async () => {
        attempts += 1;
        const body = new ReadableStream({
          cancel() {
            cancelled += 1;
          },
        });
        return new Response(body, { status: 503 });
      }),
      { maxRetries: 10, baseDelayMs: 0, maxDelayMs: 0 },
    );

    const finalResponse = await wrapped("https://api.openmemory.test/flaky");
    expect(finalResponse.status).toBe(503);
    expect(attempts).toBe(6);
    expect(cancelled).toBe(5);
  });

  test("never retries non-idempotent methods on transient statuses or network errors", async () => {
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      let statusAttempts = 0;
      const wrappedStatus = createRetryingFetch(
        fakeFetch(async () => {
          statusAttempts += 1;
          return new Response("busy", { status: 503 });
        }),
        { maxRetries: 3, baseDelayMs: 0, maxDelayMs: 0 },
      );
      const res = await wrappedStatus("https://api.openmemory.test/write", {
        method,
      });
      expect(res.status).toBe(503);
      expect(statusAttempts).toBe(1);

      let errAttempts = 0;
      const wrappedError = createRetryingFetch(
        fakeFetch(async () => {
          errAttempts += 1;
          throw new Error("socket hang up");
        }),
        { maxRetries: 3, baseDelayMs: 0, maxDelayMs: 0 },
      );
      await expect(
        wrappedError("https://api.openmemory.test/write", { method }),
      ).rejects.toThrow("socket hang up");
      expect(errAttempts).toBe(1);
    }
  });

  test("retries transient network errors on GET and rethrows after exhausting maxRetries", async () => {
    let attempts = 0;
    const wrapped = createRetryingFetch(
      fakeFetch(async () => {
        attempts += 1;
        if (attempts < 3) {
          throw new Error("ECONNRESET");
        }
        return new Response("recovered", { status: 200 });
      }),
      { maxRetries: 2, baseDelayMs: 0, maxDelayMs: 0 },
    );
    const res = await wrapped("https://api.openmemory.test/net");
    expect(res.status).toBe(200);
    expect(attempts).toBe(3);

    let failAttempts = 0;
    const alwaysFails = createRetryingFetch(
      fakeFetch(async () => {
        failAttempts += 1;
        throw new Error("persistent network error");
      }),
      { maxRetries: 2, baseDelayMs: 0, maxDelayMs: 0 },
    );
    await expect(
      alwaysFails("https://api.openmemory.test/net"),
    ).rejects.toThrow("persistent network error");
    expect(failAttempts).toBe(3);
  });

  test("aborts retry backoff immediately when AbortSignal fires", async () => {
    const controller = new AbortController();
    let attempts = 0;
    const wrapped = createRetryingFetch(
      fakeFetch(async () => {
        attempts += 1;
        setTimeout(() => controller.abort(), 5);
        return new Response("unavailable", {
          status: 503,
          headers: { "retry-after": "10" },
        });
      }),
      { maxRetries: 3, baseDelayMs: 1000, maxDelayMs: 5000 },
    );

    await expect(
      wrapped("https://api.openmemory.test/abort", { signal: controller.signal }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(attempts).toBe(1);
  });

  test("reads AbortSignal from Request and skips retry if already aborted on error", async () => {
    const controller = new AbortController();
    let attempts = 0;
    const wrapped = createRetryingFetch(
      fakeFetch(async () => {
        attempts += 1;
        controller.abort();
        throw new Error("aborted fetch");
      }),
      { maxRetries: 3, baseDelayMs: 0, maxDelayMs: 0 },
    );

    const request = new Request("https://api.openmemory.test/req-abort", {
      signal: controller.signal,
    });
    await expect(wrapped(request)).rejects.toThrow("aborted fetch");
    expect(attempts).toBe(1);
  });
});

describe("mapBoundedConcurrency", () => {
  test("returns empty array without invoking fn for empty inputs", async () => {
    let called = false;
    const result = await mapBoundedConcurrency([], 4, async () => {
      called = true;
      return 1;
    });
    expect(result).toEqual([]);
    expect(called).toBe(false);
  });

  test("rejects immediately when signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    let called = false;
    await expect(
      mapBoundedConcurrency(
        [1, 2, 3],
        2,
        async (item) => {
          called = true;
          return item;
        },
        controller.signal,
      ),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(called).toBe(false);
  });

  test("preserves input order and enforces concurrency bounds (including max cap 16)", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const items = Array.from({ length: 24 }, (_, idx) => idx);
    const results = await mapBoundedConcurrency(items, 50, async (item) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) =>
        setTimeout(resolve, item % 2 === 0 ? 10 : 1),
      );
      inFlight -= 1;
      return item * 2;
    });

    expect(results).toEqual(items.map((item) => item * 2));
    expect(maxInFlight).toBeLessThanOrEqual(16);
    expect(maxInFlight).toBeGreaterThan(1);
  });

  test("falls back to default concurrency when concurrency is invalid", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const items = Array.from({ length: 12 }, (_, idx) => idx);
    await mapBoundedConcurrency(items, 0, async (item) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 10));
      inFlight -= 1;
      return item;
    });
    expect(maxInFlight).toBeLessThanOrEqual(6);
  });

  test("stops starting remaining items when signal aborts mid-batch", async () => {
    const controller = new AbortController();
    const started: number[] = [];

    await expect(
      mapBoundedConcurrency(
        [0, 1, 2, 3, 4, 5],
        2,
        async (item) => {
          started.push(item);
          if (item === 1) {
            controller.abort();
          }
          await new Promise((resolve) => setTimeout(resolve, 10));
          return item;
        },
        controller.signal,
      ),
    ).rejects.toMatchObject({ name: "AbortError" });

    expect(started.length).toBeLessThan(6);
  });

  test("propagates errors from worker callbacks", async () => {
    await expect(
      mapBoundedConcurrency([1, 2, 3], 2, async (item) => {
        if (item === 2) {
          throw new Error("boom");
        }
        return item;
      }),
    ).rejects.toThrow("boom");
  });
});

describe("client retry, cancellation, and batch edge cases", () => {
  test("client retry skips 400/401 and retries 429/503 on GET", async () => {
    let calls400 = 0;
    let calls401 = 0;
    let calls503 = 0;

    const api = createOpenMemoryClient("https://api.openmemory.test", {
      tenantId: "sdk-user",
      retry: { maxRetries: 2, baseDelayMs: 0, maxDelayMs: 0 },
      fetch: fakeFetch(async (input) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.endsWith("/mem_400")) {
          calls400 += 1;
          return Response.json(
            { error: "bad_request", message: "invalid id" },
            { status: 400 },
          );
        }
        if (url.endsWith("/mem_401")) {
          calls401 += 1;
          return Response.json(
            { error: "unauthorized", message: "missing token" },
            { status: 401 },
          );
        }
        calls503 += 1;
        if (calls503 === 1) {
          return Response.json(
            { error: "unavailable", message: "warming up" },
            { status: 503 },
          );
        }
        return Response.json({
          id: "mem_503",
          content: "ok",
          tags: [],
          entityIds: [],
          type: "fact",
          status: "active",
          isLatest: true,
          createdAt: "2026-06-30T00:00:00Z",
          updatedAt: "2026-06-30T00:00:00Z",
        });
      }),
    });

    await expect(api.getMemory("mem_400")).rejects.toMatchObject({
      name: "OpenMemoryApiError",
      status: 400,
      code: "bad_request",
    });
    expect(calls400).toBe(1);

    await expect(api.getMemory("mem_401")).rejects.toMatchObject({
      name: "OpenMemoryApiError",
      status: 401,
      code: "unauthorized",
    });
    expect(calls401).toBe(1);

    const recovered = await api.getMemory("mem_503");
    expect(recovered.id).toBe("mem_503");
    expect(calls503).toBe(2);
  });

  test("batchGetMemories and batchCreateMemories handle empty arrays and pre-aborted signals", async () => {
    let fetchCalls = 0;
    const api = createOpenMemoryClient("https://api.openmemory.test", {
      tenantId: "sdk-user",
      fetch: fakeFetch(async () => {
        fetchCalls += 1;
        return Response.json({});
      }),
    });

    expect(await api.batchGetMemories([])).toEqual([]);
    expect(await api.batchCreateMemories([])).toEqual([]);
    expect(fetchCalls).toBe(0);

    const controller = new AbortController();
    controller.abort();
    await expect(
      api.batchGetMemories(["m1"], { signal: controller.signal }),
    ).rejects.toMatchObject({ name: "AbortError" });
    await expect(
      api.batchCreateMemories([{ content: "a" }], { signal: controller.signal }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(fetchCalls).toBe(0);
  });
});
