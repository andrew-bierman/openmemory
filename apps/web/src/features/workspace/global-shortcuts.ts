/**
 * The workspace-wide keyboard shortcuts.
 *
 * Single keys (`?`, `c`) and two-key chords (`g` then `m`) work anywhere in
 * the workspace except while the user is typing. The resolver is a pure
 * function so the chord timing and the "typing" guard are unit tested
 * without a browser.
 */

export type GlobalRoute =
  "/" | "/brain" | "/connect" | "/history" | "/ingest" | "/lab" | "/settings";

export type GlobalAction =
  { type: "capture" } | { type: "help" } | { type: "go"; to: GlobalRoute };

export type GlobalShortcutEvent = {
  altKey?: boolean;
  ctrlKey?: boolean;
  key: string;
  metaKey?: boolean;
  repeat?: boolean;
  target?: unknown;
};

export type GlobalShortcutResult = {
  action: GlobalAction | null;
  /** Whether the key started a chord that the next key completes. */
  pending: boolean;
  /** Whether the event was consumed (the caller prevents the default). */
  handled: boolean;
};

/** How long `g` waits for the second key of a chord. */
export const CHORD_TIMEOUT_MS = 1500;

/** The second key of a `g` chord and where it goes. */
export const GO_CHORDS: Readonly<
  Record<string, { label: string; to: GlobalRoute }>
> = {
  b: { label: "Brain", to: "/brain" },
  c: { label: "Connect", to: "/connect" },
  h: { label: "History", to: "/history" },
  i: { label: "Ingest", to: "/ingest" },
  l: { label: "Memory Lab", to: "/lab" },
  m: { label: "Memories", to: "/" },
  s: { label: "Settings", to: "/settings" },
};

export type ShortcutGroup = {
  title: string;
  shortcuts: ReadonlyArray<{ keys: readonly string[]; label: string }>;
};

/** What the help dialog lists. Kept next to the resolver so they agree. */
export const SHORTCUT_GROUPS: readonly ShortcutGroup[] = [
  {
    shortcuts: [
      { keys: ["⌘/Ctrl", "K"], label: "Open the command palette" },
      { keys: ["?"], label: "Show keyboard shortcuts" },
      { keys: ["C"], label: "Capture a memory" },
      ...Object.entries(GO_CHORDS).map(([key, { label }]) => ({
        keys: ["G", key.toUpperCase()],
        label: `Go to ${label}`,
      })),
    ],
    title: "Anywhere",
  },
  {
    shortcuts: [
      { keys: ["/"], label: "Search memory records" },
      { keys: ["J", "↓"], label: "Next row" },
      { keys: ["K", "↑"], label: "Previous row" },
      { keys: ["Enter"], label: "Open the active row" },
      { keys: ["X"], label: "Select the active row for bulk actions" },
    ],
    title: "Memory table",
  },
  {
    shortcuts: [
      { keys: ["]"], label: "Inspect the next memory" },
      { keys: ["["], label: "Inspect the previous memory" },
      { keys: ["Esc"], label: "Close the inspector" },
    ],
    title: "Memory inspector",
  },
];

/** Whether a key press belongs to a text field, a menu or a dialog. */
export function isTypingTarget(target: unknown) {
  if (typeof target !== "object" || target === null) {
    return false;
  }
  const element = target as {
    closest?: unknown;
    isContentEditable?: unknown;
    tagName?: unknown;
  };
  const tag =
    typeof element.tagName === "string" ? element.tagName.toUpperCase() : "";
  if (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    element.isContentEditable === true
  ) {
    return true;
  }
  if (typeof element.closest === "function") {
    // Open dialogs and menus own the keyboard until they close.
    return Boolean(
      (element.closest as (selector: string) => unknown).call(
        target,
        '[role="dialog"], [role="menu"], [role="listbox"], [role="combobox"]',
      ),
    );
  }
  return false;
}

const IGNORED: GlobalShortcutResult = {
  action: null,
  handled: false,
  pending: false,
};

/**
 * What one key press does, given whether a `g` chord is waiting for its
 * second key. Unknown second keys cancel the chord without being consumed so
 * normal shortcuts (`j`, `k`, `/`) still work right after a stray `g`.
 */
export function resolveGlobalShortcut(
  event: GlobalShortcutEvent,
  chordPending: boolean,
): GlobalShortcutResult {
  if (
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    event.repeat ||
    isTypingTarget(event.target)
  ) {
    return IGNORED;
  }
  if (chordPending) {
    const chord = GO_CHORDS[event.key.toLowerCase()];
    if (chord) {
      return {
        action: { to: chord.to, type: "go" },
        handled: true,
        pending: false,
      };
    }
    // Not a chord: cancel it, then treat the key like any other press.
    return resolveGlobalShortcut(event, false);
  }
  if (event.key === "g") {
    return { action: null, handled: true, pending: true };
  }
  if (event.key === "?") {
    return { action: { type: "help" }, handled: true, pending: false };
  }
  if (event.key === "c") {
    return { action: { type: "capture" }, handled: true, pending: false };
  }
  return IGNORED;
}
