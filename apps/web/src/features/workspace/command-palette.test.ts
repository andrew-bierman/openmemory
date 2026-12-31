import { describe, expect, test } from "bun:test";
import {
  type CommandPaletteItem,
  nextActiveItem,
  rankCommandPaletteItems,
} from "@openmemory/ui";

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

describe("rankCommandPaletteItems (workspace palette commands)", () => {
  // Mirrors the command list built by usePaletteCommands, in its original
  // order: Go to first, then Actions, then Presets.
  const commands: CommandPaletteItem[] = [
    {
      group: "Go to",
      id: "go-memories",
      keywords: ["home", "recall", "table"],
      label: "Memories",
      onSelect: () => undefined,
    },
    {
      group: "Go to",
      id: "go-brain",
      keywords: ["graph", "map"],
      label: "Brain",
      onSelect: () => undefined,
    },
    {
      group: "Actions",
      id: "capture",
      label: "Capture a memory",
      onSelect: () => undefined,
    },
    {
      group: "Presets",
      id: "preset-coding",
      keywords: ["lab", "preset"],
      label: "Preset: Coding & Decisions",
      onSelect: () => undefined,
    },
  ];

  test("finds fuzzy-only matches the old pre-filter dropped", () => {
    expect(rankCommandPaletteItems(commands, "brn").map((c) => c.id)).toEqual([
      "go-brain",
    ]);
    expect(rankCommandPaletteItems(commands, "cpt").map((c) => c.id)).toEqual([
      "capture",
    ]);
  });

  test("keeps groups in original command order, not rank order", () => {
    // "Brn" is an exact match in the later group; the fuzzy "Brain" in
    // the earlier group must still come first.
    const fuzzyFirst: CommandPaletteItem[] = [
      {
        group: "Go to",
        id: "go-brain",
        label: "Brain",
        onSelect: () => undefined,
      },
      {
        group: "Actions",
        id: "brn",
        label: "Brn",
        onSelect: () => undefined,
      },
    ];
    expect(rankCommandPaletteItems(fuzzyFirst, "brn").map((c) => c.id)).toEqual(
      ["go-brain", "brn"],
    );
  });

  test("returns all commands in original order for blank queries", () => {
    expect(rankCommandPaletteItems(commands, "   ").map((c) => c.id)).toEqual([
      "go-memories",
      "go-brain",
      "capture",
      "preset-coding",
    ]);
  });

  test("returns empty array when no command matches", () => {
    expect(rankCommandPaletteItems(commands, "needle")).toEqual([]);
  });
});
