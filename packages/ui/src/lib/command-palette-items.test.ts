import { describe, expect, test } from "vitest";
import {
  type CommandPaletteItem,
  rankCommandPaletteItems,
} from "./command-palette-items";

function item(
  id: string,
  label: string,
  options: { disabled?: boolean; group?: string } = {},
): CommandPaletteItem {
  return {
    disabled: options.disabled,
    group: options.group,
    id,
    label,
    onSelect: () => undefined,
  };
}

const ids = (items: readonly CommandPaletteItem[]) => items.map((i) => i.id);

describe("rankCommandPaletteItems", () => {
  test("returns a copy in original order for a blank query", () => {
    const items = [item("a", "Alpha"), item("b", "Beta")];
    const ranked = rankCommandPaletteItems(items, "   ");
    expect(ids(ranked)).toEqual(["a", "b"]);
    expect(ranked).not.toBe(items);
  });

  test("ranks exact, prefix, substring, then fuzzy matches within a group", () => {
    const items = [
      item("fuzzy", "M e m o r y", { group: "Actions" }),
      item("substring", "Open memory settings", { group: "Actions" }),
      item("prefix", "Memory Lab", { group: "Actions" }),
      item("exact", "Memory", { group: "Actions" }),
    ];
    expect(ids(rankCommandPaletteItems(items, "memory"))).toEqual([
      "exact",
      "prefix",
      "substring",
      "fuzzy",
    ]);
  });

  test("matches fuzzy subsequences case-insensitively and drops non-matches", () => {
    const items = [
      item("brain", "Brain", { group: "Go to" }),
      item("capture", "Capture a memory", { group: "Actions" }),
      item("other", "Settings", { group: "Go to" }),
    ];
    expect(ids(rankCommandPaletteItems(items, "BRN"))).toEqual(["brain"]);
    expect(ids(rankCommandPaletteItems(items, "cpt"))).toEqual(["capture"]);
    expect(rankCommandPaletteItems(items, "xyz")).toEqual([]);
  });

  test("matches multi-token queries against label and group", () => {
    const items = [
      item("lab", "Memory Lab", { group: "Go to" }),
      item("other", "Settings", { group: "Go to" }),
    ];
    expect(ids(rankCommandPaletteItems(items, "lab go"))).toEqual(["lab"]);
    expect(ids(rankCommandPaletteItems(items, "memory lab"))).toEqual(["lab"]);
  });

  test("keeps groups in first-appearance order instead of sorting globally", () => {
    const items = [
      item("substring", "Memory Lab", { group: "Go to" }),
      item("exact", "Lab", { group: "Actions" }),
    ];
    // "Lab" is an exact match but lives in the later group, so the
    // earlier group's match stays first and groups do not fragment.
    expect(ids(rankCommandPaletteItems(items, "lab"))).toEqual([
      "substring",
      "exact",
    ]);
  });

  test("keeps disabled items and stable order for equal ranks", () => {
    const items = [
      item("first", "Memory one", { group: "Memories" }),
      item("disabled", "Memory two", { disabled: true, group: "Memories" }),
      item("last", "Memory three", { group: "Memories" }),
    ];
    expect(ids(rankCommandPaletteItems(items, "memory"))).toEqual([
      "first",
      "disabled",
      "last",
    ]);
  });
});
