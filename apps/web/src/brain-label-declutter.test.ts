import { describe, expect, it } from "vitest";
import { shouldDrawBrainLabel } from "./brain-label";

const base = { globalScale: 1, isEmphasized: false, nodeCount: 500 };

describe("shouldDrawBrainLabel", () => {
  it("labels every node in a small graph", () => {
    expect(shouldDrawBrainLabel({ ...base, nodeCount: 20, rank: 19 })).toBe(
      true,
    );
  });

  it("always labels selected, hovered or focused nodes", () => {
    expect(
      shouldDrawBrainLabel({ ...base, isEmphasized: true, rank: 499 }),
    ).toBe(true);
  });

  it("labels only the best-connected few of a dense graph at default zoom", () => {
    const labelled = Array.from({ length: 500 }, (_, rank) =>
      shouldDrawBrainLabel({ ...base, rank }),
    ).filter(Boolean).length;
    expect(labelled).toBeGreaterThan(0);
    expect(labelled).toBeLessThanOrEqual(50);
  });

  it("labels more nodes as the user zooms in, up to all of them", () => {
    const count = (globalScale: number) =>
      Array.from({ length: 500 }, (_, rank) =>
        shouldDrawBrainLabel({ ...base, globalScale, rank }),
      ).filter(Boolean).length;
    expect(count(2)).toBeGreaterThan(count(1));
    expect(count(4)).toBe(500);
  });
});
