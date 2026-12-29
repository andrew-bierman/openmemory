import { describe, expect, test } from "vitest";
import {
  loggableErrorMessage,
  ServiceUnavailableError,
} from "../src/service-errors";
import {
  isLocalHostname,
  isRecord,
  mapBoundedConcurrency,
  parsePositiveInteger,
  resolveResourceBaseUrl,
} from "../src/utils";

describe("service-errors", () => {
  test("ServiceUnavailableError sets name, status 503, code, and cause", () => {
    const root = new Error("D1_ERROR: connection reset");
    const err = new ServiceUnavailableError("plan_lookup_unavailable", {
      cause: root,
    });
    expect(err.name).toBe("ServiceUnavailableError");
    expect(err.status).toBe(503);
    expect(err.code).toBe("plan_lookup_unavailable");
    expect(err.cause).toBe(root);
    expect(loggableErrorMessage(err)).toBe(
      "plan_lookup_unavailable: D1_ERROR: connection reset",
    );
  });

  test("loggableErrorMessage redacts Drizzle SQL text and handles blank/non-Error values", () => {
    const sqlLeak = new Error(
      "Failed query: select * from session where token = 'secret_tok'",
      { cause: new Error("SQLITE_BUSY") },
    );
    expect(loggableErrorMessage(sqlLeak)).toBe(
      "database query failed: SQLITE_BUSY",
    );
    expect(loggableErrorMessage(new Error("Failed query: select 1"))).toBe(
      "database query failed",
    );
    expect(
      loggableErrorMessage(
        new ServiceUnavailableError("auth_unavailable", { cause: sqlLeak }),
      ),
    ).toBe("auth_unavailable: database query failed: SQLITE_BUSY");
    expect(loggableErrorMessage(new Error("   "))).toBe("unknown error");
    expect(loggableErrorMessage("raw string")).toBe("unknown error");
  });
});

describe("api utils", () => {
  test("parsePositiveInteger validates bounds and allowZero", () => {
    expect(parsePositiveInteger(undefined, 10)).toBe(10);
    expect(parsePositiveInteger(" 42.9 ", 10)).toBe(42);
    expect(parsePositiveInteger("0", 10)).toBe(10);
    expect(parsePositiveInteger("0", 10, { allowZero: true })).toBe(0);
    expect(parsePositiveInteger("Infinity", 10)).toBe(10);
    expect(parsePositiveInteger("-5", 10, { allowZero: true })).toBe(10);
  });

  test("resolveResourceBaseUrl strips trailing /api/auth only", () => {
    expect(resolveResourceBaseUrl("https://openmemory.test/api/auth")).toBe(
      "https://openmemory.test",
    );
    expect(resolveResourceBaseUrl("https://openmemory.test")).toBe(
      "https://openmemory.test",
    );
  });

  test("isLocalHostname and isRecord classify inputs cleanly", () => {
    expect(isLocalHostname("localhost")).toBe(true);
    expect(isLocalHostname("app.localhost")).toBe(true);
    expect(isLocalHostname("127.0.0.1")).toBe(true);
    expect(isLocalHostname("[::1]")).toBe(true);
    expect(isLocalHostname("openmemory.dev")).toBe(false);
    expect(isRecord({})).toBe(true);
    expect(isRecord(null)).toBe(false);
    expect(isRecord("str")).toBe(false);
  });

  test("mapBoundedConcurrency preserves order and caps in-flight concurrency", async () => {
    let active = 0;
    let peak = 0;
    const output = await mapBoundedConcurrency([1, 2, 3, 4, 5], 2, async (n) => {
      active += 1;
      peak = Math.max(peak, active);
      await Promise.resolve();
      active -= 1;
      return n * 10;
    });
    expect(output).toEqual([10, 20, 30, 40, 50]);
    expect(peak).toBeLessThanOrEqual(2);
    expect(await mapBoundedConcurrency([], 2, async (n) => n)).toEqual([]);
  });
});
