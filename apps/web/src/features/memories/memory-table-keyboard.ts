/**
 * The keyboard shortcuts of the memory table.
 *
 * The table is a long list, so it has to be usable without the mouse:
 * `/` puts the cursor in the search field, the arrow keys (or `j`/`k`) move
 * the active row and `Enter` opens it in the inspector.
 */

export type TableShortcut = "focus-search" | "move-down" | "move-up" | "open";

export type ShortcutEvent = {
  altKey?: boolean;
  ctrlKey?: boolean;
  key: string;
  metaKey?: boolean;
  target?: unknown;
};

function tagNameOf(target: unknown) {
  if (typeof target !== "object" || target === null) {
    return "";
  }
  const tagName = (target as { tagName?: unknown }).tagName;
  return typeof tagName === "string" ? tagName.toUpperCase() : "";
}

function isContentEditable(target: unknown) {
  if (typeof target !== "object" || target === null) {
    return false;
  }
  return Boolean((target as { isContentEditable?: unknown }).isContentEditable);
}

/**
 * The shortcut a key press asks for, or `null` when the key belongs to
 * something else (a text field, a row action, a browser shortcut).
 */
export function resolveTableShortcut(
  event: ShortcutEvent,
): TableShortcut | null {
  if (event.metaKey || event.ctrlKey || event.altKey) {
    return null;
  }
  const tag = tagNameOf(event.target);
  // Typing in a field never moves the table.
  if (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    isContentEditable(event.target)
  ) {
    return null;
  }
  if (event.key === "/") {
    return "focus-search";
  }
  if (event.key === "ArrowDown" || event.key === "j") {
    return "move-down";
  }
  if (event.key === "ArrowUp" || event.key === "k") {
    return "move-up";
  }
  if (event.key === "Enter") {
    // A focused row action keeps its own Enter behaviour.
    if (tag === "BUTTON" || tag === "A") {
      return null;
    }
    return "open";
  }
  return null;
}

/**
 * The row the keyboard moves to: the next one, the previous one, or the
 * first/last row. The list wraps around at both ends.
 */
export function nextActiveRow(
  rowCount: number,
  activeIndex: number | null,
  shortcut: "move-down" | "move-up",
) {
  if (rowCount <= 0) {
    return null;
  }
  if (activeIndex === null) {
    return shortcut === "move-down" ? 0 : rowCount - 1;
  }
  const next = shortcut === "move-down" ? activeIndex + 1 : activeIndex - 1;
  if (next < 0) {
    return rowCount - 1;
  }
  if (next >= rowCount) {
    return 0;
  }
  return next;
}
