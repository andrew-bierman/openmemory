import { describe, expect, test } from "vitest";
import {
  assertFiniteQuotaAmount,
  assertQuotaOrNull,
  assertWriteQuotaLimits,
} from "../src/quota-limits";

describe("quota-limits guards", () => {
  test("assertWriteQuotaLimits accepts non-negative finite limits and rejects NaN/Infinity/negative", () => {
    expect(() =>
      assertWriteQuotaLimits({ maxMemories: 0, dailyWrites: 0 }),
    ).not.toThrow();
    expect(() =>
      assertWriteQuotaLimits({ maxMemories: 250, dailyWrites: 500 }),
    ).not.toThrow();

    for (const bad of [
      { maxMemories: Number.NaN, dailyWrites: 10 },
      { maxMemories: 10, dailyWrites: Number.POSITIVE_INFINITY },
      { maxMemories: -1, dailyWrites: 10 },
      { maxMemories: 10, dailyWrites: -5 },
    ]) {
      expect(() => assertWriteQuotaLimits(bad)).toThrow(TypeError);
    }
  });

  test("assertFiniteQuotaAmount allows finite signed deltas and rejects NaN/Infinity", () => {
    expect(() => assertFiniteQuotaAmount("memoryDelta", -2)).not.toThrow();
    expect(() => assertFiniteQuotaAmount("writeCost", 0)).not.toThrow();
    expect(() =>
      assertFiniteQuotaAmount("writeCost", Number.NaN),
    ).toThrow("A quota needs a finite writeCost");
    expect(() =>
      assertFiniteQuotaAmount("limit", Number.POSITIVE_INFINITY),
    ).toThrow("A quota needs a finite limit");
  });

  test("assertQuotaOrNull accepts null or object and rejects undefined", () => {
    expect(() => assertQuotaOrNull(null)).not.toThrow();
    expect(() =>
      assertQuotaOrNull({ maxMemories: 1, dailyWrites: 1 }),
    ).not.toThrow();
    expect(() => assertQuotaOrNull(undefined)).toThrow(TypeError);
  });
});
