import * as DialogPrimitive from "@radix-ui/react-dialog";
import { Search } from "lucide-react";
import {
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  type CommandPaletteItem,
  nextActiveItem,
} from "../lib/command-palette-items";
import { cn } from "../lib/utils";

/**
 * A keyboard-first command palette.
 *
 * The palette owns the search text, the active option and the keyboard
 * handling, so a caller only has to hand it a list of items. The active
 * option is tracked by id: when the item list changes (a search narrows the
 * results) the active option falls back to the first item instead of
 * pointing at a row that is gone.
 */

export type CommandPaletteProps = {
  /** The items to choose from. */
  items: readonly CommandPaletteItem[];
  /** Accessible name of the dialog. */
  label: string;
  /** Called when the palette opens or closes. */
  onOpenChange: (open: boolean) => void;
  /** Called with the new search text. */
  onSearchValueChange: (value: string) => void;
  open: boolean;
  /** Rendered next to the active item, e.g. a preview of the memory. */
  renderPreview?: (item: CommandPaletteItem) => ReactNode;
  /** The current search text. */
  searchValue: string;
  /** Shown when no item matches the search. */
  emptyMessage?: string;
  /** Extra content under the search field, e.g. a hint row. */
  children?: ReactNode;
};

const GROUP_LABEL_CLASS =
  "px-3 pb-1 pt-3 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground";

export function CommandPalette({
  children,
  emptyMessage = "No matches",
  items,
  label,
  onOpenChange,
  onSearchValueChange,
  open,
  renderPreview,
  searchValue,
}: CommandPaletteProps) {
  const baseId = useId();
  const listId = `${baseId}-list`;
  const titleId = `${baseId}-title`;
  const inputId = `${baseId}-input`;
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);

  // The active option is the one with the remembered id, or the first item
  // when that id is gone (a new search result, a different filter).
  const activeItem = useMemo(
    () => items.find((item) => item.id === activeId) ?? items[0] ?? null,
    [activeId, items],
  );

  const handleOpenChange = useCallback(
    (next: boolean) => {
      // Closing forgets the remembered option, so the next open starts at
      // the top of the list.
      if (!next) {
        setActiveId(null);
      }
      onOpenChange(next);
    },
    [onOpenChange],
  );

  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLInputElement>) => {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        const next = nextActiveItem(items, activeItem?.id ?? null, 1);
        if (next) {
          setActiveId(next.id);
        }
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        const next = nextActiveItem(items, activeItem?.id ?? null, -1);
        if (next) {
          setActiveId(next.id);
        }
        return;
      }
      if (event.key === "Home") {
        event.preventDefault();
        const next = nextActiveItem(items, activeItem?.id ?? null, "first");
        if (next) {
          setActiveId(next.id);
        }
        return;
      }
      if (event.key === "End") {
        event.preventDefault();
        const next = nextActiveItem(items, activeItem?.id ?? null, "last");
        if (next) {
          setActiveId(next.id);
        }
        return;
      }
      if (event.key === "Enter") {
        event.preventDefault();
        if (activeItem && !activeItem.disabled) {
          activeItem.onSelect();
        }
      }
    },
    [activeItem, items],
  );

  const groups = useMemo(() => {
    const grouped: {
      group: string | undefined;
      items: CommandPaletteItem[];
    }[] = [];
    for (const item of items) {
      const last = grouped.at(-1);
      if (last && last.group === item.group) {
        last.items.push(item);
        continue;
      }
      grouped.push({ group: item.group, items: [item] });
    }
    return grouped;
  }, [items]);

  const preview =
    activeItem && renderPreview ? renderPreview(activeItem) : null;

  // The active option stays in view while the keyboard walks the list.
  useEffect(() => {
    if (!activeItem) {
      return;
    }
    const element = listRef.current?.ownerDocument.getElementById(
      activeItem.id,
    );
    element?.scrollIntoView({ block: "nearest" });
  }, [activeItem]);

  return (
    <DialogPrimitive.Root onOpenChange={handleOpenChange} open={open}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-zinc-950/45 backdrop-blur-[1px]" />
        <DialogPrimitive.Content
          aria-labelledby={titleId}
          className="fixed top-[10vh] left-1/2 z-50 grid w-[calc(100vw-1.5rem)] max-w-2xl -translate-x-1/2 gap-0 overflow-hidden rounded-xl border border-border bg-card text-card-foreground shadow-xl outline-none"
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            inputRef.current?.focus();
          }}
        >
          <DialogPrimitive.Title className="sr-only" id={titleId}>
            {label}
          </DialogPrimitive.Title>
          <div className="flex items-center gap-2 border-b border-border px-3">
            <Search
              aria-hidden="true"
              className="size-4 shrink-0 text-muted-foreground"
            />
            <input
              aria-activedescendant={activeItem?.id}
              aria-controls={listId}
              aria-expanded
              aria-label={label}
              autoComplete="off"
              className="h-12 w-full min-w-0 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
              id={inputId}
              onChange={(event) => {
                setActiveId(null);
                onSearchValueChange(event.target.value);
              }}
              onKeyDown={handleKeyDown}
              placeholder="Search…"
              ref={inputRef}
              role="combobox"
              type="text"
              value={searchValue}
            />
          </div>
          {children ? (
            <div className="border-b border-border">{children}</div>
          ) : null}
          <div className="flex min-h-0 items-stretch">
            <div
              aria-label="Results"
              className="max-h-[min(60vh,26rem)] min-h-0 min-w-0 flex-1 overflow-y-auto p-1.5"
              id={listId}
              ref={listRef}
              role="listbox"
            >
              {items.length === 0 ? (
                <p
                  className="px-3 py-6 text-center text-xs text-muted-foreground"
                  role="status"
                >
                  {emptyMessage}
                </p>
              ) : (
                groups.map((group) => (
                  <div key={group.group ?? "items"}>
                    {group.group ? (
                      <p className={GROUP_LABEL_CLASS}>{group.group}</p>
                    ) : null}
                    {group.items.map((item) => {
                      const isActive = item.id === activeItem?.id;
                      return (
                        <button
                          aria-label={item.label}
                          aria-selected={isActive}
                          className={cn(
                            "flex w-full min-w-0 items-center gap-3 rounded-md px-3 py-2 text-left text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                            isActive
                              ? "bg-accent text-accent-foreground"
                              : "text-foreground hover:bg-accent/60",
                            item.disabled ? "opacity-50" : undefined,
                          )}
                          data-active={isActive ? "true" : undefined}
                          disabled={item.disabled}
                          id={item.id}
                          key={item.id}
                          onClick={() => {
                            if (!item.disabled) {
                              item.onSelect();
                            }
                          }}
                          role="option"
                          type="button"
                        >
                          <span className="min-w-0 flex-1 truncate">
                            {item.render
                              ? item.render({ isActive })
                              : item.label}
                          </span>
                          {item.shortcut ? (
                            <kbd className="shrink-0 rounded border border-border px-1.5 py-0.5 text-[11px] text-muted-foreground">
                              {item.shortcut}
                            </kbd>
                          ) : null}
                        </button>
                      );
                    })}
                  </div>
                ))
              )}
            </div>
            {preview ? (
              <div className="hidden min-h-0 w-64 shrink-0 overflow-y-auto border-l border-border p-3 md:block">
                {preview}
              </div>
            ) : null}
          </div>
          <div className="flex items-center gap-3 border-t border-border px-3 py-2 text-[11px] text-muted-foreground">
            <span>
              <kbd className="rounded border border-border px-1">↑</kbd>{" "}
              <kbd className="rounded border border-border px-1">↓</kbd>{" "}
              navigate
            </span>
            <span>
              <kbd className="rounded border border-border px-1">↵</kbd> open
            </span>
            <span>
              <kbd className="rounded border border-border px-1">esc</kbd> close
            </span>
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
