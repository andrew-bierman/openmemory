import { describe, expect, test } from "bun:test";
import { type CommandPaletteItem, nextActiveItem } from "@openmemory/ui";

function item(id: string, disabled = false): CommandPaletteItem {
  return {
    disabled,
    id,
    label: id,
    onSelect: () => undefined,
  };
}

const items = [item("a"), item("b", true), item("c"), item("d")];

describe("nextActiveItem", () => {
  test("moves down past a disabled item", () => {
    expect(nextActiveItem(items, "a", 1)?.id).toBe("c");
  });

  test("moves up past a disabled item", () => {
    expect(nextActiveItem(items, "c", -1)?.id).toBe("a");
  });

  test("wraps around at the end", () => {
    expect(nextActiveItem(items, "d", 1)?.id).toBe("a");
  });

  test("wraps around at the start", () => {
    expect(nextActiveItem(items, "a", -1)?.id).toBe("d");
  });

  test("jumps to the first item", () => {
    expect(nextActiveItem(items, "c", "first")?.id).toBe("a");
  });

  test("jumps to the last item", () => {
    expect(nextActiveItem(items, "a", "last")?.id).toBe("d");
  });

  test("an unknown active id moves to the first item", () => {
    expect(nextActiveItem(items, "gone", 1)?.id).toBe("a");
    expect(nextActiveItem(items, "gone", -1)?.id).toBe("d");
  });

  test("no selectable item means no move", () => {
    expect(nextActiveItem([item("a", true)], "a", 1)).toBeNull();
  });

  test("an empty list means no move", () => {
    expect(nextActiveItem([], null, 1)).toBeNull();
  });
});
