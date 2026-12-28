import { describe, expect, test } from "vitest";
import {
  clampPagination,
  memoryVisibilityWhere,
  parsePaginationParam,
} from "../src/pagination";

describe("graph pagination helpers", () => {
  test("clamps pagination bounds safely and truncates floats", () => {
    expect(clampPagination(250, 200, 1, 1000)).toBe(250);
    expect(clampPagination(0, 200, 1, 1000)).toBe(1);
    expect(clampPagination(-5, 0, 0, Number.MAX_SAFE_INTEGER)).toBe(0);
    expect(clampPagination(50_000, 1000, 1, 5000)).toBe(5000);
    expect(clampPagination(12.9, 200, 1, 1000)).toBe(12);
    expect(clampPagination(Number.NaN, 200, 1, 1000)).toBe(200);
    expect(clampPagination(Number.POSITIVE_INFINITY, 200, 1, 1000)).toBe(200);
  });

  test("parses query string pagination params with defaults", () => {
    expect(parsePaginationParam(undefined, 200, 1, 1000)).toBe(200);
    expect(parsePaginationParam("", 200, 1, 1000)).toBe(200);
    expect(parsePaginationParam("   ", 0, 0, 5000)).toBe(0);
    expect(parsePaginationParam("not-a-number", 200, 1, 1000)).toBe(200);
    expect(parsePaginationParam("500", 200, 1, 1000)).toBe(500);
    expect(parsePaginationParam("9999", 200, 1, 1000)).toBe(1000);
    expect(parsePaginationParam("-10", 0, 0, Number.MAX_SAFE_INTEGER)).toBe(0);
  });

  test("clamps numeric overflow strings to the bound instead of the fallback", () => {
    expect(parsePaginationParam("1e309", 200, 1, 1000)).toBe(1000);
    expect(parsePaginationParam("9".repeat(400), 200, 1, 1000)).toBe(1000);
    expect(parsePaginationParam("1e309", 0, 0, Number.MAX_SAFE_INTEGER)).toBe(
      Number.MAX_SAFE_INTEGER,
    );
    expect(
      parsePaginationParam("9".repeat(400), 0, 0, Number.MAX_SAFE_INTEGER),
    ).toBe(Number.MAX_SAFE_INTEGER);
    expect(parsePaginationParam("-1e309", 0, 0, Number.MAX_SAFE_INTEGER)).toBe(
      0,
    );
    // Literal non-finite tokens are not numeric query values.
    expect(parsePaginationParam("Infinity", 200, 1, 1000)).toBe(200);
  });

  test("keeps fallback defaults inside the requested bounds", () => {
    expect(parsePaginationParam("nope", 5000, 1, 1000)).toBe(1000);
    expect(parsePaginationParam("", -5, 0, 100)).toBe(0);
    expect(parsePaginationParam(undefined, 0, 10, 100)).toBe(10);
    expect(clampPagination(Number.NaN, 5000, 1, 1000)).toBe(1000);
  });

  test("builds visibility predicates for active and historical queries", () => {
    expect(memoryVisibilityWhere(false)).toBe(
      "status = 'active' and is_latest = 1",
    );
    expect(memoryVisibilityWhere(true)).toBe("status != 'forgotten'");
    expect(memoryVisibilityWhere(false, "src")).toBe(
      "src.status = 'active' and src.is_latest = 1",
    );
    expect(memoryVisibilityWhere(true, "dst")).toBe(
      "dst.status != 'forgotten'",
    );
  });
});
