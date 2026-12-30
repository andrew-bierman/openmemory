import { describe, expect, test } from "bun:test";
import { type CommandPaletteItem, nextActiveItem } from "@openmemory/ui";
import {
  filterPaletteCommands,
  type PaletteFilterableCommand,
} from "./command-palette-filter";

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

describe("filterPaletteCommands", () => {
  const commands: PaletteFilterableCommand[] = [
    { group: "Go to", id: "go-memories", label: "Memories" },
    {
      group: "Go to",
      id: "go-brain",
      keywords: ["graph", "map"],
      label: "Brain",
    },
    { group: "Actions", id: "capture", label: "Capture a memory" },
    {
      group: "Presets",
      id: "preset-coding",
      keywords: ["lab", "preset"],
      label: "Preset: Coding & Decisions",
    },
  ];

  test("returns all commands in original order for blank queries", () => {
    expect(filterPaletteCommands(commands, "   ").map((c) => c.id)).toEqual([
      "go-memories",
      "go-brain",
      "capture",
      "preset-coding",
    ]);
  });

  test("ranks exact and prefix label matches ahead of substring and keyword matches", () => {
    expect(filterPaletteCommands(commands, "brain").map((c) => c.id)).toEqual([
      "go-brain",
    ]);
    expect(filterPaletteCommands(commands, "capture").map((c) => c.id)).toEqual(
      ["capture"],
    );
    expect(
      filterPaletteCommands(commands, "preset coding").map((c) => c.id),
    ).toEqual(["preset-coding"]);
    expect(filterPaletteCommands(commands, "graph").map((c) => c.id)).toEqual([
      "go-brain",
    ]);
  });

  test("returns empty array when no command matches", () => {
    expect(filterPaletteCommands(commands, "needle")).toEqual([]);
  });
});
