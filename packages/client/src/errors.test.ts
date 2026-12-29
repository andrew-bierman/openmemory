import { describe, expect, test } from "vitest";
import { createOpenMemoryClient } from ".";
import {
  extractApiErrorDetails,
  formatEdenError,
  isAsyncIterable,
  isOpenMemoryApiError,
  nonEmptyString,
  OpenMemoryApiError,
} from "./errors";

function fakeFetch(
  impl: (
    input: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1],
  ) => Promise<Response>,
): typeof fetch {
  return Object.assign(impl, { preconnect: fetch.preconnect });
}

describe("OpenMemoryApiError", () => {
  test("preserves status, code, limitRequestUrl, and Error inheritance", () => {
    const err = new OpenMemoryApiError("Quota exceeded", 429, {
      code: "quota_exceeded",
      limitRequestUrl: "https://openmemory.test/limits",
    });
    expect(err).toBeInstanceOf(Error);
    expect(err).toBeInstanceOf(OpenMemoryApiError);
    expect(err.name).toBe("OpenMemoryApiError");
    expect(err.message).toBe("Quota exceeded");
    expect(err.status).toBe(429);
    expect(err.code).toBe("quota_exceeded");
    expect(err.limitRequestUrl).toBe("https://openmemory.test/limits");
  });

  test("isOpenMemoryApiError narrows only OpenMemoryApiError instances", () => {
    expect(isOpenMemoryApiError(new OpenMemoryApiError("err", 400))).toBe(true);
    expect(isOpenMemoryApiError(new Error("err"))).toBe(false);
    expect(
      isOpenMemoryApiError({ name: "OpenMemoryApiError", status: 500 }),
    ).toBe(false);
    expect(isOpenMemoryApiError(null)).toBe(false);
    expect(isOpenMemoryApiError(undefined)).toBe(false);
  });
});

describe("error helper predicates and extractors", () => {
  test("isAsyncIterable detects async iterables only", () => {
    async function* stream() {
      yield "chunk";
    }
    expect(isAsyncIterable(stream())).toBe(true);
    expect(isAsyncIterable({ [Symbol.asyncIterator]: () => ({}) })).toBe(true);
    expect(isAsyncIterable(null)).toBe(false);
    expect(isAsyncIterable("text")).toBe(false);
    expect(isAsyncIterable([1, 2])).toBe(false);
    expect(isAsyncIterable({})).toBe(false);
  });

  test("nonEmptyString rejects blanks and non-strings", () => {
    expect(nonEmptyString("hello")).toBe("hello");
    expect(nonEmptyString("  padded  ")).toBe("  padded  ");
    expect(nonEmptyString("")).toBeUndefined();
    expect(nonEmptyString("   \t\n ")).toBeUndefined();
    expect(nonEmptyString(null)).toBeUndefined();
    expect(nonEmptyString(42)).toBeUndefined();
    expect(nonEmptyString({})).toBeUndefined();
  });

  test("extractApiErrorDetails handles flat objects, Eden value wrappers, and invalid inputs", () => {
    expect(extractApiErrorDetails(null)).toEqual({});
    expect(extractApiErrorDetails("oops")).toEqual({});

    expect(
      extractApiErrorDetails({
        error: "invalid_request",
        limitRequestUrl: "https://openmemory.test/request",
        message: "Missing content",
      }),
    ).toEqual({
      code: "invalid_request",
      limitRequestUrl: "https://openmemory.test/request",
      message: "Missing content",
    });

    expect(
      extractApiErrorDetails({
        value: {
          error: "rate_limited",
          limitRequestUrl: "   ",
          message: "Slow down",
        },
      }),
    ).toEqual({
      code: "rate_limited",
      limitRequestUrl: undefined,
      message: "Slow down",
    });
  });

  test("formatEdenError formats empty, string, Error, Eden-value Error, object, and circular errors", () => {
    expect(formatEdenError(undefined)).toBe(
      "OpenMemory API returned an empty response.",
    );
    expect(formatEdenError("bad gateway")).toBe("bad gateway");
    expect(formatEdenError(new Error("network down"))).toBe("network down");

    const edenWrapped = Object.assign(new Error("ignored"), {
      value: { error: "bad_request" },
    });
    expect(formatEdenError(edenWrapped, 400)).toBe(
      "OpenMemory API request failed (400).",
    );
    expect(formatEdenError(edenWrapped)).toBe(
      "OpenMemory API request failed (no status).",
    );

    expect(formatEdenError({ error: "teapot" })).toBe('{"error":"teapot"}');

    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(formatEdenError(circular)).toBe("OpenMemory API request failed.");
  });
});

describe("client error normalization", () => {
  test("normalizes 400/401/429 JSON error payloads with limitRequestUrl", async () => {
    const api = createOpenMemoryClient("https://api.openmemory.test", {
      tenantId: "sdk-user",
      fetch: fakeFetch(async (input) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.endsWith("/mem_429")) {
          return Response.json(
            {
              error: "quota_exceeded",
              message: "Monthly quota reached",
              limitRequestUrl: "https://openmemory.test/quota",
            },
            { status: 429 },
          );
        }
        return Response.json(
          { error: "unauthorized", message: "Invalid API key" },
          { status: 401 },
        );
      }),
    });

    await expect(api.getMemory("mem_429")).rejects.toMatchObject({
      name: "OpenMemoryApiError",
      status: 429,
      code: "quota_exceeded",
      message: "Monthly quota reached",
      limitRequestUrl: "https://openmemory.test/quota",
    });

    await expect(api.getMemory("mem_401")).rejects.toMatchObject({
      name: "OpenMemoryApiError",
      status: 401,
      code: "unauthorized",
      message: "Invalid API key",
    });
  });

  test("normalizes non-JSON team/operator error responses without throwing SyntaxError", async () => {
    const api = createOpenMemoryClient("https://api.openmemory.test", {
      tenantId: "sdk-user",
      operatorSecret: "op-secret",
      fetch: fakeFetch(async () => {
        return new Response("<html>502 Bad Gateway</html>", {
          status: 502,
          headers: { "content-type": "text/html" },
        });
      }),
    });

    await expect(api.listOperatorAudit()).rejects.toMatchObject({
      name: "OpenMemoryApiError",
      status: 502,
      message: "Team request failed (502)",
    });
  });
});
