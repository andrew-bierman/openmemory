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
  /** Extra search terms, e.g. synonyms a caller matches on. */
  keywords?: readonly string[];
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

/** True when every character of `needle` appears in `haystack`, in order. */
function isSubsequence(needle: string, haystack: string): boolean {
  let index = 0;
  for (const character of haystack) {
    if (character === needle[index]) {
      index += 1;
    }
  }
  return index === needle.length;
}

/**
 * Lower is a better match: exact label, label prefix, label substring,
 * every query token in the label or group, then a fuzzy subsequence of the
 * label. Returns null when the item does not match at all.
 */
function commandPaletteRank(
  item: CommandPaletteItem,
  needle: string,
  tokens: readonly string[],
): number | null {
  const label = item.label.toLowerCase();
  const group = (item.group ?? "").toLowerCase();
  if (label === needle) {
    return 0;
  }
  if (label.startsWith(needle)) {
    return 1;
  }
  if (label.includes(needle)) {
    return 2;
  }
  if (
    tokens.every(
      (token) =>
        label.includes(token) ||
        group.includes(token) ||
        (item.keywords ?? []).some((keyword) =>
          keyword.toLowerCase().includes(token),
        ),
    )
  ) {
    return 3;
  }
  if (isSubsequence(needle, label)) {
    return 4;
  }
  return null;
}

/**
 * Filters and ranks items for a query, keeping groups intact: groups keep
 * their first-appearance order and items are ranked only within a group,
 * so the palette's consecutive-group rendering never fragments. Disabled
 * items are kept (keyboard navigation skips them) and a blank query returns
 * the items in their original order.
 */
export function rankCommandPaletteItems(
  items: readonly CommandPaletteItem[],
  query: string,
): CommandPaletteItem[] {
  const needle = query.trim().toLowerCase();
  if (!needle) {
    return [...items];
  }
  const tokens = needle.split(/\s+/).filter(Boolean);
  const groupOrder = new Map<string, number>();
  for (const item of items) {
    const key = item.group ?? "";
    if (!groupOrder.has(key)) {
      groupOrder.set(key, groupOrder.size);
    }
  }
  const scored: Array<{
    group: number;
    index: number;
    item: CommandPaletteItem;
    rank: number;
  }> = [];
  for (const [index, item] of items.entries()) {
    const rank = commandPaletteRank(item, needle, tokens);
    if (rank !== null) {
      scored.push({
        group: groupOrder.get(item.group ?? "") ?? 0,
        index,
        item,
        rank,
      });
    }
  }
  scored.sort(
    (left, right) =>
      left.group - right.group ||
      left.rank - right.rank ||
      left.index - right.index,
  );
  return scored.map((entry) => entry.item);
}
