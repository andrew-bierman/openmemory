import { isTypingTarget } from "../workspace/global-shortcuts";

/**
 * The keyboard shortcuts of the memory table.
 *
 * The table is a long list, so it has to be usable without the mouse:
 * `/` puts the cursor in the search field, the arrow keys (or `j`/`k`) move
 * the active row and `Enter` opens it in the inspector.
 */

export type TableShortcut =
  "focus-search" | "move-down" | "move-up" | "open" | "toggle-select";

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
  // A row checkbox is not a text field: the table keys keep working after a
  // click on it (Space still toggles it natively).
  const isCheckbox =
    tag === "INPUT" &&
    (event.target as { type?: unknown } | undefined)?.type === "checkbox";
  // Typing in a field never moves the table.
  if (
    (tag === "INPUT" && !isCheckbox) ||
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
  if (event.key === "x") {
    return "toggle-select";
  }
  if (event.key === "Enter") {
    // A focused row action keeps its own Enter behaviour.
    if (tag === "BUTTON" || tag === "A" || isCheckbox) {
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

export type InspectorShortcut = "close" | "next" | "previous";

/** The inspector's keys: `]` next memory, `[` previous, `Escape` closes. */
export function resolveInspectorShortcut(
  event: ShortcutEvent,
): InspectorShortcut | null {
  if (
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    isTypingTarget(event.target)
  ) {
    return null;
  }
  if (event.key === "]") {
    return "next";
  }
  if (event.key === "[") {
    return "previous";
  }
  if (event.key === "Escape") {
    return "close";
  }
  return null;
}

/**
 * The memory the inspector moves to. It stops at both ends (unlike the
 * table cursor) so a held key never silently loops a long list; a memory
 * that is not in the loaded rows moves to the first or last row.
 */
export function adjacentMemoryId(
  memories: ReadonlyArray<{ id: string }>,
  currentId: string,
  direction: "next" | "previous",
) {
  if (memories.length === 0) {
    return null;
  }
  const index = memories.findIndex((memory) => memory.id === currentId);
  if (index === -1) {
    return (direction === "next" ? memories[0] : memories.at(-1))?.id ?? null;
  }
  const target = memories[direction === "next" ? index + 1 : index - 1];
  return target?.id ?? null;
}
