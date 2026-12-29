import { describe, expect, test } from "bun:test";
import {
  adjacentMemoryId,
  nextActiveRow,
  resolveInspectorShortcut,
  resolveTableShortcut,
  type ShortcutEvent,
} from "./memory-table-keyboard";

function element(tagName: string, extra: Record<string, unknown> = {}) {
  return { tagName, ...extra } as unknown as EventTarget;
}

function press(key: string, target?: unknown): ShortcutEvent {
  return { key, target };
}

describe("resolveTableShortcut", () => {
  test("the slash key focuses the search field", () => {
    expect(resolveTableShortcut(press("/"))).toBe("focus-search");
  });

  test("the arrow keys move the active row", () => {
    expect(resolveTableShortcut(press("ArrowDown"))).toBe("move-down");
    expect(resolveTableShortcut(press("ArrowUp"))).toBe("move-up");
  });

  test("j and k move the active row", () => {
    expect(resolveTableShortcut(press("j"))).toBe("move-down");
    expect(resolveTableShortcut(press("k"))).toBe("move-up");
  });

  test("enter opens the active row", () => {
    expect(resolveTableShortcut(press("Enter"))).toBe("open");
  });

  test("a text field keeps every key", () => {
    for (const tagName of ["INPUT", "TEXTAREA", "SELECT"]) {
      expect(resolveTableShortcut(press("j", element(tagName)))).toBeNull();
      expect(resolveTableShortcut(press("/", element(tagName)))).toBeNull();
      expect(resolveTableShortcut(press("Enter", element(tagName)))).toBeNull();
    }
  });

  test("an editable element keeps every key", () => {
    const editable = element("DIV", { isContentEditable: true });
    expect(resolveTableShortcut(press("j", editable))).toBeNull();
  });

  test("a focused row action keeps its enter", () => {
    expect(resolveTableShortcut(press("Enter", element("BUTTON")))).toBeNull();
    expect(resolveTableShortcut(press("Enter", element("A")))).toBeNull();
  });

  test("a browser shortcut is left alone", () => {
    expect(resolveTableShortcut({ key: "k", metaKey: true })).toBeNull();
    expect(resolveTableShortcut({ key: "k", ctrlKey: true })).toBeNull();
    expect(resolveTableShortcut({ key: "j", altKey: true })).toBeNull();
  });

  test("an unrelated key does nothing", () => {
    expect(resolveTableShortcut(press("a"))).toBeNull();
  });
});

describe("nextActiveRow", () => {
  test("the first move starts at the top or the bottom", () => {
    expect(nextActiveRow(10, null, "move-down")).toBe(0);
    expect(nextActiveRow(10, null, "move-up")).toBe(9);
  });

  test("the active row moves one step", () => {
    expect(nextActiveRow(10, 3, "move-down")).toBe(4);
    expect(nextActiveRow(10, 3, "move-up")).toBe(2);
  });

  test("the list wraps around at both ends", () => {
    expect(nextActiveRow(10, 9, "move-down")).toBe(0);
    expect(nextActiveRow(10, 0, "move-up")).toBe(9);
  });

  test("an empty list has no active row", () => {
    expect(nextActiveRow(0, null, "move-down")).toBeNull();
  });
});

describe("inspector shortcuts", () => {
  const rows = [{ id: "a" }, { id: "b" }, { id: "c" }];

  test("brackets move and Escape closes", () => {
    expect(resolveInspectorShortcut({ key: "]" })).toBe("next");
    expect(resolveInspectorShortcut({ key: "[" })).toBe("previous");
    expect(resolveInspectorShortcut({ key: "Escape" })).toBe("close");
    expect(resolveInspectorShortcut({ key: "x" })).toBeNull();
  });

  test("typing or modifiers disable them", () => {
    expect(
      resolveInspectorShortcut({ key: "]", target: { tagName: "TEXTAREA" } }),
    ).toBeNull();
    expect(
      resolveInspectorShortcut({ key: "Escape", metaKey: true }),
    ).toBeNull();
  });

  test("adjacent memory stops at both ends", () => {
    expect(adjacentMemoryId(rows, "b", "next")).toBe("c");
    expect(adjacentMemoryId(rows, "b", "previous")).toBe("a");
    expect(adjacentMemoryId(rows, "c", "next")).toBeNull();
    expect(adjacentMemoryId(rows, "a", "previous")).toBeNull();
  });

  test("an unloaded memory jumps to the first or last row", () => {
    expect(adjacentMemoryId(rows, "zzz", "next")).toBe("a");
    expect(adjacentMemoryId(rows, "zzz", "previous")).toBe("c");
    expect(adjacentMemoryId([], "a", "next")).toBeNull();
  });
});

describe("selection shortcut", () => {
  test("x toggles selection outside text fields", () => {
    expect(resolveTableShortcut({ key: "x" })).toBe("toggle-select");
    expect(
      resolveTableShortcut({ key: "x", target: { tagName: "INPUT" } }),
    ).toBeNull();
    expect(resolveTableShortcut({ key: "x", ctrlKey: true })).toBeNull();
  });

  test("a focused row checkbox keeps the table keys but not Enter", () => {
    const checkbox = { tagName: "INPUT", type: "checkbox" };
    expect(resolveTableShortcut({ key: "j", target: checkbox })).toBe(
      "move-down",
    );
    expect(resolveTableShortcut({ key: "x", target: checkbox })).toBe(
      "toggle-select",
    );
    expect(resolveTableShortcut({ key: "Enter", target: checkbox })).toBeNull();
  });
});
