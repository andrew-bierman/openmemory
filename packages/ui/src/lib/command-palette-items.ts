import type { ReactNode } from "react";

/**
 * The items of the command palette and the keyboard navigation between
 * them. They live outside the component file so the component stays a
 * component (and Fast Refresh keeps its state).
 */

export type CommandPaletteItem = {
  /** Disabled items are skipped by the keyboard navigation. */
  disabled?: boolean;
  /** Heading the item is listed under, e.g. "Memories". */
  group?: string;
  /** Stable id, also used as the `aria-activedescendant` target. */
  id: string;
  /** Text shown in the item (and used for the accessible name). */
  label: string;
  /** Runs when the item is chosen with the mouse or the keyboard. */
  onSelect: () => void;
  /** Renders the item instead of its plain label, e.g. with highlights. */
  render?: (state: { isActive: boolean }) => ReactNode;
  /** Right-aligned shortcut hint, e.g. "⏎". */
  shortcut?: string;
};

/**
 * The option the keyboard should move to. Exported so the navigation can be
 * covered without a browser.
 */
export function nextActiveItem(
  items: readonly CommandPaletteItem[],
  activeId: string | null,
  direction: 1 | -1 | "first" | "last",
) {
  const selectable = items.filter((item) => !item.disabled);
  if (selectable.length === 0) {
    return null;
  }
  if (direction === "first") {
    return selectable.at(0) ?? null;
  }
  if (direction === "last") {
    return selectable.at(-1) ?? null;
  }
  const current = selectable.findIndex((item) => item.id === activeId);
  const next =
    current < 0
      ? direction === 1
        ? 0
        : selectable.length - 1
      : (current + direction + selectable.length) % selectable.length;
  return selectable.at(next) ?? null;
}
