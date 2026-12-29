import { describe, expect, test } from "vitest";
import { shouldCommitGraph } from "./graph-stream";

describe("shouldCommitGraph", () => {
  test("shows the first page immediately and always the final set", () => {
    expect(shouldCommitGraph(0, 200, true)).toBe(true);
    expect(shouldCommitGraph(200, 210, true)).toBe(false);
    expect(shouldCommitGraph(200, 210, false)).toBe(true);
    // Deletions shrink the set and still land once streaming ends.
    expect(shouldCommitGraph(200, 10, false)).toBe(true);
  });

  test("skips empty intermediate frames while streaming", () => {
    expect(shouldCommitGraph(0, 0, true)).toBe(false);
    expect(shouldCommitGraph(200, 0, true)).toBe(false);
    expect(shouldCommitGraph(0, 0, false)).toBe(true);
    expect(shouldCommitGraph(200, 0, false)).toBe(true);
  });

  test("redraws a 5,000-memory stream a handful of times", () => {
    let shown = 0;
    let redraws = 0;
    for (let loaded = 200; loaded <= 5000; loaded += 200) {
      if (shouldCommitGraph(shown, loaded, loaded < 5000)) {
        shown = loaded;
        redraws += 1;
      }
    }
    expect(shown).toBe(5000);
    expect(redraws).toBe(6);
  });
});
