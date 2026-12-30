import { describe, expect, it } from "vitest";
import {
  isAnalyticsLifecycleActive,
  isAnalyticsTypeActive,
  toggleAnalyticsLifecycleFilter,
  toggleAnalyticsTypeFilter,
} from "./overview-filter";

describe("overview-filter", () => {
  it("toggles memory type filters on and off cleanly", () => {
    expect(toggleAnalyticsTypeFilter(undefined, "decision")).toBe("decision");
    expect(toggleAnalyticsTypeFilter("decision", "decision")).toBeUndefined();
    expect(toggleAnalyticsTypeFilter("decision", "insight")).toBe("insight");
    expect(toggleAnalyticsTypeFilter("decision", "all")).toBeUndefined();
    expect(toggleAnalyticsTypeFilter(undefined, "  ")).toBeUndefined();
  });

  it("toggles lifecycle status filters and keeps default active omitted", () => {
    expect(toggleAnalyticsLifecycleFilter(undefined, "historical")).toBe(
      "historical",
    );
    expect(toggleAnalyticsLifecycleFilter(undefined, "forgotten")).toBe(
      "forgotten",
    );
    expect(
      toggleAnalyticsLifecycleFilter("historical", "historical"),
    ).toBeUndefined();
    expect(
      toggleAnalyticsLifecycleFilter("forgotten", "active"),
    ).toBeUndefined();
    expect(toggleAnalyticsLifecycleFilter(undefined, "active")).toBeUndefined();
  });

  it("detects active type and lifecycle rows accurately", () => {
    expect(isAnalyticsTypeActive(undefined, "decision")).toBe(false);
    expect(isAnalyticsTypeActive("decision", "decision")).toBe(true);
    expect(isAnalyticsTypeActive("decision", "insight")).toBe(false);

    expect(isAnalyticsLifecycleActive(undefined, "active")).toBe(true);
    expect(isAnalyticsLifecycleActive(undefined, "historical")).toBe(false);
    expect(isAnalyticsLifecycleActive("historical", "historical")).toBe(true);
    expect(isAnalyticsLifecycleActive("historical", "active")).toBe(false);
  });
});
