import type { Memory } from "@openmemory/client";
import { Badge, CommandPalette, type CommandPaletteItem } from "@openmemory/ui";
import { useNavigate } from "@tanstack/react-router";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";
import { useDebouncedValue } from "../../lib/use-debounced-value";
import {
  buildMemorySearchIndex,
  highlightSegments,
  type MatchRange,
  searchMemoryIndex,
} from "../memories/memory-fuzzy";
import { useMemoryPages } from "./queries";
import { useShortcutsHelp } from "./shortcuts-provider";
import { useWorkspaceUi } from "./workspace-context";

/**
 * The workspace command palette.
 *
 * It answers two questions without leaving the keyboard: "where do I go?"
 * (the navigation commands) and "which memory was that?" (a fuzzy search
 * over the loaded memories, refined by the server when the query is long
 * enough). Every keystroke is answered locally from a pre-built index, so
 * the list never waits for the network.
 */

/** Memories kept in memory for the instant local search. */
const PALETTE_DATASET_SIZE = 200;
/** Rows the palette shows at most. */
const PALETTE_RESULT_LIMIT = 8;
/** Below this length the server search would list everything, so it waits. */
const PALETTE_SERVER_SEARCH_MIN_LENGTH = 2;
/** How long the palette waits before asking the server. */
const PALETTE_SERVER_SEARCH_DELAY_MS = 200;

/**
 * The shortcut has to be live as soon as the workspace is on screen, so it
 * is registered in the layout phase. `useLayoutEffect` warns while the app
 * renders on the server, where the passive effect is enough.
 */
const useBrowserLayoutEffect =
  typeof window === "undefined" ? useEffect : useLayoutEffect;

const RECENT_QUERY = {
  limit: PALETTE_DATASET_SIZE,
  order: "desc",
  sort: "updated",
  status: "historical",
} as const;

type PaletteCommand = {
  group: string;
  id: string;
  label: string;
  run: () => void;
};

type PaletteItem = CommandPaletteItem & {
  memory?: Memory;
  ranges?: readonly MatchRange[];
};

type CommandPaletteContextValue = {
  closePalette: () => void;
  isPaletteOpen: boolean;
  openPalette: () => void;
  togglePalette: () => void;
};

const CommandPaletteContext = createContext<CommandPaletteContextValue | null>(
  null,
);

export function useCommandPalette() {
  const value = useContext(CommandPaletteContext);
  if (!value) {
    throw new Error(
      "useCommandPalette must be used inside a CommandPaletteProvider.",
    );
  }
  return value;
}

function truncate(value: string, length = 140) {
  const single = value.replace(/\s+/g, " ").trim();
  return single.length > length ? `${single.slice(0, length - 1)}…` : single;
}

function formatDate(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return "Unknown";
  }
  return date.toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

/** The memory text with the matched parts highlighted. */
function HighlightedContent({
  content,
  ranges,
}: Readonly<{ content: string; ranges: readonly MatchRange[] }>) {
  const segments = highlightSegments(content, ranges);
  return (
    <>
      {segments.map((segment) =>
        segment.match ? (
          <mark
            className="rounded bg-amber-200 px-0.5 text-foreground dark:bg-amber-900/60 dark:text-amber-50"
            key={segment.start}
          >
            {segment.text}
          </mark>
        ) : (
          <span key={segment.start}>{segment.text}</span>
        ),
      )}
    </>
  );
}

/** The preview of the active memory, next to the result list. */
function MemoryPreview({ memory }: Readonly<{ memory: Memory }>) {
  return (
    <div className="flex flex-col gap-2">
      <p className="text-[11px] uppercase tracking-wide text-muted-foreground">
        {memory.type} · {formatDate(memory.updatedAt)}
      </p>
      <p className="text-sm leading-snug wrap-anywhere text-foreground">
        {memory.content}
      </p>
      {memory.tags.length > 0 ? (
        <div className="flex flex-wrap gap-1">
          {memory.tags.map((tag) => (
            <Badge key={tag}>{tag}</Badge>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function CommandPaletteDialog({
  onClose,
  onQueryChange,
  open,
  query,
}: Readonly<{
  onClose: () => void;
  onQueryChange: (value: string) => void;
  open: boolean;
  query: string;
}>) {
  const navigate = useNavigate();
  const { openCapture } = useWorkspaceUi();
  const { openShortcuts } = useShortcutsHelp();
  const recent = useMemoryPages(RECENT_QUERY, { enabled: open });
  const debouncedQuery = useDebouncedValue(
    query,
    PALETTE_SERVER_SEARCH_DELAY_MS,
  );
  const searchQuery = useMemo(
    () => ({
      limit: PALETTE_RESULT_LIMIT * 2,
      order: "desc" as const,
      q: debouncedQuery.trim(),
      sort: "updated" as const,
      status: "historical" as const,
    }),
    [debouncedQuery],
  );
  const serverResults = useMemoryPages(searchQuery, {
    enabled:
      open && debouncedQuery.trim().length >= PALETTE_SERVER_SEARCH_MIN_LENGTH,
  });

  // The server results come first: they are the best match for the query,
  // the loaded memories only widen the net.
  const dataset = useMemo(() => {
    const seen = new Set<string>();
    const merged: Memory[] = [];
    for (const memory of [...serverResults.memories, ...recent.memories]) {
      if (!seen.has(memory.id)) {
        seen.add(memory.id);
        merged.push(memory);
      }
    }
    return merged;
  }, [recent.memories, serverResults.memories]);
  const index = useMemo(() => buildMemorySearchIndex(dataset), [dataset]);
  const matches = useMemo(
    () => searchMemoryIndex(index, query, PALETTE_RESULT_LIMIT),
    [index, query],
  );

  const openMemory = useCallback(
    (memoryId: string) => {
      onClose();
      void navigate({
        params: { memoryId },
        resetScroll: false,
        to: "/memories/$memoryId",
      });
    },
    [navigate, onClose],
  );

  const commands = useMemo<PaletteCommand[]>(
    () => [
      {
        group: "Go to",
        id: "go-memories",
        label: "Memories",
        run: () => {
          onClose();
          void navigate({ resetScroll: false, to: "/" });
        },
      },
      {
        group: "Go to",
        id: "go-brain",
        label: "Brain",
        run: () => {
          onClose();
          void navigate({ resetScroll: false, to: "/brain" });
        },
      },
      {
        group: "Go to",
        id: "go-lab",
        label: "Memory Lab",
        run: () => {
          onClose();
          void navigate({ resetScroll: false, to: "/lab" });
        },
      },
      {
        group: "Go to",
        id: "go-ingest",
        label: "Ingest",
        run: () => {
          onClose();
          void navigate({ resetScroll: false, to: "/ingest" });
        },
      },
      {
        group: "Go to",
        id: "go-connect",
        label: "Connect",
        run: () => {
          onClose();
          void navigate({ resetScroll: false, to: "/connect" });
        },
      },
      {
        group: "Go to",
        id: "go-history",
        label: "History",
        run: () => {
          onClose();
          void navigate({ resetScroll: false, to: "/history" });
        },
      },
      {
        group: "Go to",
        id: "go-settings",
        label: "Settings",
        run: () => {
          onClose();
          void navigate({ resetScroll: false, to: "/settings" });
        },
      },
      {
        group: "Actions",
        id: "capture-memory",
        label: "Capture a memory",
        run: () => {
          onClose();
          openCapture();
        },
      },
      {
        group: "Actions",
        id: "keyboard-shortcuts",
        label: "Keyboard shortcuts",
        run: () => {
          onClose();
          openShortcuts();
        },
      },
    ],
    [navigate, onClose, openCapture, openShortcuts],
  );

  const items = useMemo<PaletteItem[]>(() => {
    const trimmed = query.trim();
    const memoryItems: PaletteItem[] = trimmed
      ? matches.map((match) => ({
          group: "Memories",
          id: `memory:${match.memory.id}`,
          label: truncate(match.memory.content),
          memory: match.memory,
          onSelect: () => openMemory(match.memory.id),
          ranges: match.ranges,
          render: () => (
            <HighlightedContent
              content={match.memory.content}
              ranges={match.ranges}
            />
          ),
        }))
      : recent.memories.slice(0, PALETTE_RESULT_LIMIT).map((memory) => ({
          group: "Recent memories",
          id: `memory:${memory.id}`,
          label: truncate(memory.content),
          memory,
          onSelect: () => openMemory(memory.id),
          render: () => (
            <HighlightedContent content={memory.content} ranges={[]} />
          ),
        }));
    const commandItems: PaletteItem[] = commands.map((command) => ({
      group: command.group,
      id: command.id,
      label: command.label,
      onSelect: command.run,
    }));
    return [...memoryItems, ...commandItems];
  }, [commands, matches, openMemory, query, recent.memories]);

  const memoryById = useMemo(() => {
    const map = new Map<string, Memory>();
    for (const item of items) {
      if (item.memory) {
        map.set(item.id, item.memory);
      }
    }
    return map;
  }, [items]);

  const renderPreview = useCallback(
    (item: CommandPaletteItem) => {
      const memory = memoryById.get(item.id);
      return memory ? (
        <MemoryPreview memory={memory} />
      ) : (
        <p className="text-xs text-muted-foreground">
          {item.label} — press ↵ to run it.
        </p>
      );
    },
    [memoryById],
  );

  return (
    <CommandPalette
      emptyMessage="No memories or commands match."
      items={items}
      label="Search memories and commands"
      onOpenChange={(next) => {
        if (!next) {
          onClose();
        }
      }}
      onSearchValueChange={onQueryChange}
      open={open}
      renderPreview={renderPreview}
      searchValue={query}
    />
  );
}

/**
 * Provides the palette to the workspace and opens it with the keyboard
 * shortcut (`⌘K` on macOS, `Ctrl+K` elsewhere).
 */
export function CommandPaletteProvider({
  children,
}: Readonly<{ children: ReactNode }>) {
  const [isOpen, setIsOpen] = useState(false);
  const [query, setQuery] = useState("");
  const openPalette = useCallback(() => setIsOpen(true), []);
  const closePalette = useCallback(() => {
    setIsOpen(false);
    setQuery("");
  }, []);
  const togglePalette = useCallback(() => setIsOpen((open) => !open), []);

  useBrowserLayoutEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() === "k" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        togglePalette();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [togglePalette]);

  const value = useMemo(
    () => ({
      closePalette,
      isPaletteOpen: isOpen,
      openPalette,
      togglePalette,
    }),
    [closePalette, isOpen, openPalette, togglePalette],
  );

  return (
    <CommandPaletteContext.Provider value={value}>
      {children}
      <CommandPaletteDialog
        onClose={closePalette}
        onQueryChange={setQuery}
        open={isOpen}
        query={query}
      />
    </CommandPaletteContext.Provider>
  );
}
