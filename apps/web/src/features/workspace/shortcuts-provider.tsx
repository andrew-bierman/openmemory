import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@openmemory/ui";
import { useNavigate } from "@tanstack/react-router";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  CHORD_TIMEOUT_MS,
  resolveGlobalShortcut,
  SHORTCUT_GROUPS,
} from "./global-shortcuts";
import { useWorkspaceUi } from "./workspace-context";

type ShortcutsContextValue = {
  openShortcuts: () => void;
};

const ShortcutsContext = createContext<ShortcutsContextValue | null>(null);

export function useShortcutsHelp() {
  const value = useContext(ShortcutsContext);
  if (!value) {
    throw new Error("useShortcutsHelp must be used inside ShortcutsProvider.");
  }
  return value;
}

function Key({ children }: Readonly<{ children: string }>) {
  return (
    <kbd className="inline-flex min-w-6 items-center justify-center rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-[11px] font-medium text-foreground">
      {children}
    </kbd>
  );
}

function ShortcutsDialog({
  onOpenChange,
  open,
}: Readonly<{ onOpenChange: (open: boolean) => void; open: boolean }>) {
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent data-testid="shortcuts-dialog">
        <DialogHeader>
          <DialogTitle>Keyboard shortcuts</DialogTitle>
          <DialogDescription>
            Press <Key>?</Key> anywhere to open this list.
          </DialogDescription>
        </DialogHeader>
        <div className="grid max-h-[60vh] gap-4 overflow-y-auto">
          {SHORTCUT_GROUPS.map((group) => (
            <section aria-label={group.title} key={group.title}>
              <h3 className="m-0 mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                {group.title}
              </h3>
              <ul className="m-0 grid list-none gap-1 p-0">
                {group.shortcuts.map((shortcut) => (
                  <li
                    className="flex items-center justify-between gap-3 text-sm"
                    key={shortcut.label}
                  >
                    <span>{shortcut.label}</span>
                    <span className="flex shrink-0 items-center gap-1">
                      {shortcut.keys.map((key, index) => (
                        <span className="flex items-center gap-1" key={key}>
                          {index > 0 ? (
                            <span className="text-xs text-muted-foreground">
                              then
                            </span>
                          ) : null}
                          <Key>{key}</Key>
                        </span>
                      ))}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Registers the workspace-wide shortcuts (`?`, `c`, `g` chords) and owns the
 * help dialog, which the command palette can also open.
 */
export function ShortcutsProvider({
  children,
}: Readonly<{ children: ReactNode }>) {
  const navigate = useNavigate();
  const { openCapture } = useWorkspaceUi();
  const [helpOpen, setHelpOpen] = useState(false);
  const openShortcuts = useCallback(() => setHelpOpen(true), []);
  const chordPending = useRef(false);
  const chordTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const clearChord = () => {
      chordPending.current = false;
      if (chordTimer.current) {
        clearTimeout(chordTimer.current);
        chordTimer.current = null;
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      const result = resolveGlobalShortcut(event, chordPending.current);
      clearChord();
      if (result.pending) {
        chordPending.current = true;
        chordTimer.current = setTimeout(clearChord, CHORD_TIMEOUT_MS);
      }
      if (!result.handled) {
        return;
      }
      event.preventDefault();
      const { action } = result;
      if (!action) {
        return;
      }
      if (action.type === "help") {
        setHelpOpen(true);
      } else if (action.type === "capture") {
        openCapture();
      } else {
        void navigate({ resetScroll: false, to: action.to });
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      clearChord();
    };
  }, [navigate, openCapture]);

  const value = useMemo(() => ({ openShortcuts }), [openShortcuts]);
  return (
    <ShortcutsContext.Provider value={value}>
      {children}
      <ShortcutsDialog onOpenChange={setHelpOpen} open={helpOpen} />
    </ShortcutsContext.Provider>
  );
}
