import type { Memory } from "@openmemory/client";
import { type RefObject, useEffect, useState } from "react";
import { nextActiveRow, resolveTableShortcut } from "./memory-table-keyboard";

export type MemoryTableKeyboard = {
  /** Index of the active row, or `null` when the keyboard has not moved. */
  activeIndex: number | null;
  /** What a screen reader hears about the active row. */
  activeLabel: string;
};

/**
 * The keyboard of the memory table: `/` focuses the search field, the arrow
 * keys (or `j`/`k`) move the active row and `Enter` opens it, `x` selects it for bulk actions.
 */
export function useMemoryTableKeyboard({
  memories,
  onInspect,
  onToggleSelect,
  searchInputRef,
}: Readonly<{
  memories: Memory[];
  onInspect: (id: string) => Promise<void>;
  onToggleSelect: (id: string) => void;
  searchInputRef: RefObject<HTMLInputElement | null>;
}>): MemoryTableKeyboard {
  const [activeRowIndex, setActiveRowIndex] = useState<number | null>(null);
  // A new result set can be shorter than the active row, so the active row
  // only counts while it still points at a row.
  const activeIndex =
    activeRowIndex !== null && activeRowIndex < memories.length
      ? activeRowIndex
      : null;
  const activeMemory = activeIndex === null ? undefined : memories[activeIndex];

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const shortcut = resolveTableShortcut(event);
      if (!shortcut) {
        return;
      }
      if (shortcut === "focus-search") {
        event.preventDefault();
        searchInputRef.current?.focus();
        return;
      }
      if (shortcut === "toggle-select") {
        if (!activeMemory) {
          return;
        }
        event.preventDefault();
        onToggleSelect(activeMemory.id);
        return;
      }
      if (shortcut === "open") {
        if (!activeMemory) {
          return;
        }
        event.preventDefault();
        void onInspect(activeMemory.id);
        return;
      }
      event.preventDefault();
      setActiveRowIndex((current) =>
        nextActiveRow(memories.length, current, shortcut),
      );
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    activeMemory,
    memories.length,
    onInspect,
    onToggleSelect,
    searchInputRef,
  ]);

  return {
    activeIndex,
    activeLabel:
      activeIndex !== null && activeMemory
        ? `Row ${activeIndex + 1} of ${memories.length}: ${activeMemory.content.slice(0, 80)}`
        : "",
  };
}
