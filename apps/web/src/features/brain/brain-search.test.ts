import { describe, expect, test } from "vitest";
import {
  DEFAULT_GRAPH_NODE_CAP,
  parseGraphLimitParam,
  resolveGraphNodeCap,
  validateBrainSearch,
} from "./brain-search";

describe("graphLimit search param", () => {
  test("accepts positive integers and `all`", () => {
    expect(parseGraphLimitParam(2500)).toBe(2500);
    expect(parseGraphLimitParam("250")).toBe(250);
    expect(parseGraphLimitParam("all")).toBe("all");
  });

  test("drops the default cap and invalid values", () => {
    expect(parseGraphLimitParam(DEFAULT_GRAPH_NODE_CAP)).toBeUndefined();
    expect(parseGraphLimitParam(0)).toBeUndefined();
    expect(parseGraphLimitParam(-5)).toBeUndefined();
    expect(parseGraphLimitParam(12.5)).toBeUndefined();
    expect(parseGraphLimitParam("lots")).toBeUndefined();
    expect(parseGraphLimitParam(null)).toBeUndefined();
  });

  test("resolves to a numeric render cap", () => {
    expect(resolveGraphNodeCap(undefined)).toBe(DEFAULT_GRAPH_NODE_CAP);
    expect(resolveGraphNodeCap(500)).toBe(500);
    expect(resolveGraphNodeCap("all")).toBe(Number.POSITIVE_INFINITY);
  });

  test("validateBrainSearch keeps graph filters alongside the cap", () => {
    expect(
      validateBrainSearch({
        graphLimit: "all",
        graphRelationship: "supports",
        graphSearch: "cloudflare",
        graphType: "all",
      }),
    ).toEqual({
      graphLimit: "all",
      graphRelationship: "supports",
      graphSearch: "cloudflare",
      graphType: undefined,
    });
  });
});
