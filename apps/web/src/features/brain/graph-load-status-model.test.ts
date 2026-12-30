import { describe, expect, test } from "bun:test";
import { GRAPH_NODE_CAP_ALL } from "./brain-search";
import {
  computeGraphLoadProgress,
  type GraphLoadProgressInput,
} from "./graph-load-status-model";

function makeInput(
  overrides: Partial<GraphLoadProgressInput> = {},
): GraphLoadProgressInput {
  return {
    edgesLoading: false,
    edgesTotal: 40,
    error: null,
    hasMoreMemories: false,
    isAwaitingMemories: false,
    isLoadingMemories: false,
    loadedEdges: 40,
    loadedMemories: 20,
    memoriesTotal: 20,
    memoriesTotalIsLowerBound: false,
    memoriesUnavailable: false,
    ...overrides,
  };
}

describe("computeGraphLoadProgress", () => {
  test("reports ready state and average links per node when fully loaded", () => {
    const progress = computeGraphLoadProgress(makeInput(), 5000);
    expect(progress.tone).toBe("complete");
    expect(progress.statusBadge).toBe("Ready");
    expect(progress.memoryPercent).toBe(100);
    expect(progress.avgDegree).toBe(4);
    expect(progress.showProgressBar).toBe(false);
    expect(progress.isCapped).toBe(false);
  });

  test("shows streaming percentage and progress bar while pages are loading", () => {
    const progress = computeGraphLoadProgress(
      makeInput({
        isLoadingMemories: true,
        loadedEdges: 120,
        loadedMemories: 400,
        memoriesTotal: 1000,
      }),
      5000,
    );
    expect(progress.tone).toBe("loading");
    expect(progress.statusBadge).toBe("Streaming 40%");
    expect(progress.memoryPercent).toBe(40);
    expect(progress.showProgressBar).toBe(true);
    expect(progress.avgDegree).toBe(0.6);
  });

  test("clamps lower-bound total percentage at 99 while capped or streaming", () => {
    const progress = computeGraphLoadProgress(
      makeInput({
        hasMoreMemories: true,
        loadedMemories: 500,
        memoriesTotal: 500,
        memoriesTotalIsLowerBound: true,
      }),
      500,
    );
    expect(progress.tone).toBe("capped");
    expect(progress.isCapped).toBe(true);
    expect(progress.memoryPercent).toBe(99);
    expect(progress.statusBadge).toBe("Capped (99%)");
    expect(progress.showProgressBar).toBe(true);
  });

  test("clears capped state when cap is all and prioritizes error tone", () => {
    const uncapped = computeGraphLoadProgress(
      makeInput({
        hasMoreMemories: true,
        loadedMemories: 600,
        memoriesTotal: 600,
      }),
      GRAPH_NODE_CAP_ALL,
    );
    expect(uncapped.isCapped).toBe(false);
    expect(uncapped.tone).toBe("complete");

    const errored = computeGraphLoadProgress(
      makeInput({
        edgesTotal: null,
        error: "Network timeout",
        isLoadingMemories: true,
      }),
      5000,
    );
    expect(errored.tone).toBe("error");
    expect(errored.statusBadge).toBe("Error");
    expect(errored.showProgressBar).toBe(false);
    expect(errored.avgDegree).toBeNull();
  });
});
