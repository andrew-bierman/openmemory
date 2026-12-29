import { describe, expect, test } from "bun:test";
import {
  bulkForgetMessage,
  pruneSelection,
  runBounded,
  selectionState,
  toggleAll,
  toggleId,
  toggleRange,
} from "./memory-selection";

const rows = [
  { id: "a", status: "active" },
  { id: "b", status: "active" },
  { id: "c", status: "forgotten" },
  { id: "d", status: "active" },
  { id: "e", status: "active" },
];

describe("selection", () => {
  test("toggleId adds and removes without mutating", () => {
    const empty = new Set<string>();
    const one = toggleId(empty, "a");
    expect([...one]).toEqual(["a"]);
    expect(empty.size).toBe(0);
    expect(toggleId(one, "a").size).toBe(0);
  });

  test("shift range selects between anchor and target, skipping forgotten", () => {
    const next = toggleRange(new Set(["a"]), rows, "a", "e");
    expect([...next].sort()).toEqual(["a", "b", "d", "e"]);
  });

  test("shift range works upwards and clears when the target is selected", () => {
    const all = new Set(["a", "b", "d", "e"]);
    const next = toggleRange(all, rows, "e", "b");
    expect([...next]).toEqual(["a"]);
  });

  test("shift range without a usable anchor toggles one row", () => {
    expect([...toggleRange(new Set(), rows, null, "d")]).toEqual(["d"]);
    expect([...toggleRange(new Set(), rows, "gone", "d")]).toEqual(["d"]);
    expect(toggleRange(new Set(["a"]), rows, "a", "gone").size).toBe(1);
  });

  test("toggleAll selects every forgettable row, then clears", () => {
    const all = toggleAll(new Set(), rows);
    expect([...all].sort()).toEqual(["a", "b", "d", "e"]);
    expect(toggleAll(all, rows).size).toBe(0);
    expect(toggleAll(new Set(["a"]), rows).size).toBe(4);
    expect(toggleAll(new Set(), []).size).toBe(0);
  });

  test("selectionState reports none, some and all", () => {
    expect(selectionState(new Set(), rows)).toBe("none");
    expect(selectionState(new Set(["a"]), rows)).toBe("some");
    expect(selectionState(new Set(["a", "b", "d", "e"]), rows)).toBe("all");
  });

  test("pruneSelection drops ids that left the list or were forgotten", () => {
    const pruned = pruneSelection(new Set(["a", "c", "zzz"]), rows);
    expect([...pruned]).toEqual(["a"]);
  });

  test("pruneSelection returns the same set when nothing changed", () => {
    const same = new Set(["a", "b"]);
    expect(pruneSelection(same, rows)).toBe(same);
    const empty = new Set<string>();
    expect(pruneSelection(empty, rows)).toBe(empty);
  });
});

describe("runBounded", () => {
  test("never exceeds the concurrency and keeps input order", async () => {
    let active = 0;
    let peak = 0;
    const ids = Array.from({ length: 12 }, (_, index) => `m${index}`);
    const result = await runBounded(
      ids,
      async () => {
        active += 1;
        peak = Math.max(peak, active);
        await new Promise((resolve) => setTimeout(resolve, 2));
        active -= 1;
      },
      3,
    );
    expect(peak).toBe(3);
    expect(result.succeeded).toEqual(ids);
    expect(result.failed).toEqual([]);
  });

  test("collects failures and keeps going", async () => {
    const result = await runBounded(
      ["a", "b", "c", "d"],
      async (id) => {
        if (id === "b" || id === "d") {
          throw new Error("nope");
        }
      },
      2,
    );
    expect(result).toEqual({ failed: ["b", "d"], succeeded: ["a", "c"] });
  });

  test("handles an empty list", async () => {
    expect(await runBounded([], async () => undefined, 4)).toEqual({
      failed: [],
      succeeded: [],
    });
  });
});

describe("bulkForgetMessage", () => {
  test("describes full, partial and failed batches", () => {
    expect(bulkForgetMessage({ failed: [], succeeded: ["a"] })).toBe(
      "Forgot 1 memory",
    );
    expect(bulkForgetMessage({ failed: [], succeeded: ["a", "b"] })).toBe(
      "Forgot 2 memories",
    );
    expect(bulkForgetMessage({ failed: ["c"], succeeded: ["a", "b"] })).toBe(
      "Forgot 2 memories; 1 failed",
    );
    expect(bulkForgetMessage({ failed: ["a", "b"], succeeded: [] })).toBe(
      "Couldn’t forget 2 memories",
    );
  });
});
