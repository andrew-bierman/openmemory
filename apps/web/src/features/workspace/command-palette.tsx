import type { Memory } from "@openmemory/client";
import { MEMORY_LAB_PRESET_LIST } from "@openmemory/core";
import {
  Badge,
  Button,
  CommandPalette,
  type CommandPaletteItem,
  rankCommandPaletteItems,
} from "@openmemory/ui";
import { useNavigate } from "@tanstack/react-router";
import { Network } from "lucide-react";
import {
  createContext,
  memo,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";
import { toast } from "sonner";
import { useDebouncedValue } from "../../lib/use-debounced-value";
import { useMemoryLabConfig } from "../../memory-lab-store";
import { lensLabel } from "../lenses/lens-model";
import { EMPTY_LENSES, useLensesQuery } from "../lenses/lens-queries";
import { useSwitchLens } from "../lenses/use-switch-lens";
import {
  buildMemorySearchIndex,
  highlightSegments,
  type MatchRange,
  searchMemoryIndex,
} from "../memories/memory-fuzzy";
import { CopyTextButton } from "./copy-text-button";
import { useMemoryPages, usePrefetchMemory } from "./queries";
import { useShortcutsHelp } from "./shortcuts-provider";
import { useWorkspace, useWorkspaceUi } from "./workspace-context";

/**
 * The workspace command palette.
 *
 * It answers two questions without leaving the keyboard: "where do I go?"
 * (the navigation, preset, lens, and workspace actions) and "which memory was
 * that?" (a fuzzy search over the loaded memories, refined by the server when
 * the query is long enough). Every keystroke is answered locally from a
 * pre-built index, and the dialog only mounts while open so closed pages do
 * zero background indexing work.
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
const EMPTY_RANGES: readonly MatchRange[] = [];

type PaletteCommand = {
  description?: string;
  group: string;
  id: string;
  keywords?: readonly string[];
  label: string;
  run: () => void;
  shortcut?: string;
};

type PaletteItem = CommandPaletteItem & {
  description?: string;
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
const HighlightedContent = memo(function HighlightedContent({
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
});

/** The preview of the active memory, next to the result list. */
const MemoryPreview = memo(function MemoryPreview({
  memory,
  onOpenInBrain,
  onPrefetch,
}: Readonly<{
  memory: Memory;
  onOpenInBrain: (memoryId: string) => void;
  onPrefetch: (memoryId: string) => void;
}>) {
  return (
    <div className="flex flex-col gap-2.5">
      <p className="m-0 text-[11px] uppercase tracking-wide text-muted-foreground">
        {memory.type} · {formatDate(memory.updatedAt)}
      </p>
      <p className="m-0 text-sm leading-snug wrap-anywhere text-foreground">
        {memory.content}
      </p>
      {memory.tags.length > 0 ? (
        <div className="flex flex-wrap gap-1">
          {memory.tags.map((tag) => (
            <Badge key={tag}>{tag}</Badge>
          ))}
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-1.5 border-t border-border pt-2">
        <Button
          className="h-7 gap-1 px-2 text-xs"
          onClick={() => onOpenInBrain(memory.id)}
          onFocus={() => onPrefetch(memory.id)}
          onMouseEnter={() => onPrefetch(memory.id)}
          size="sm"
          type="button"
          variant="outline"
        >
          <Network aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
          Open in Brain
        </Button>
        <CopyTextButton label="Copy memory content" text={memory.content} />
      </div>
    </div>
  );
});

function usePaletteCommands(onClose: () => void): PaletteCommand[] {
  const navigate = useNavigate();
  const { openCapture } = useWorkspaceUi();
  const { openShortcuts } = useShortcutsHelp();
  const { lensId } = useWorkspace();
  const lenses = useLensesQuery().data ?? EMPTY_LENSES;
  const switchLens = useSwitchLens();
  const memoryLab = useMemoryLabConfig();

  return useMemo<PaletteCommand[]>(() => {
    const baseCommands: PaletteCommand[] = [
      {
        description: "Browse and recall workspace memories.",
        group: "Go to",
        id: "go-memories",
        keywords: ["home", "recall", "table"],
        label: "Memories",
        run: () => {
          onClose();
          void navigate({ resetScroll: false, to: "/" });
        },
        shortcut: "g m",
      },
      {
        description: "Explore the 2D/3D knowledge graph and clusters.",
        group: "Go to",
        id: "go-brain",
        keywords: ["graph", "map", "3d", "clusters"],
        label: "Brain",
        run: () => {
          onClose();
          void navigate({ resetScroll: false, to: "/brain" });
        },
        shortcut: "g b",
      },
      {
        description: "Tune retrieval weights, presets, and decay models.",
        group: "Go to",
        id: "go-lab",
        keywords: ["tuning", "weights", "config"],
        label: "Memory Lab",
        run: () => {
          onClose();
          void navigate({ resetScroll: false, to: "/lab" });
        },
        shortcut: "g l",
      },
      {
        description: "Import transcripts, notes, or external sources.",
        group: "Go to",
        id: "go-ingest",
        keywords: ["import", "upload", "sources"],
        label: "Ingest",
        run: () => {
          onClose();
          void navigate({ resetScroll: false, to: "/ingest" });
        },
        shortcut: "g i",
      },
      {
        description: "Connect Claude, Cursor, Codex, and MCP clients.",
        group: "Go to",
        id: "go-connect",
        keywords: ["mcp", "cli", "setup"],
        label: "Connect",
        run: () => {
          onClose();
          void navigate({ resetScroll: false, to: "/connect" });
        },
        shortcut: "g c",
      },
      {
        description: "Inspect and restore workspace snapshots.",
        group: "Go to",
        id: "go-history",
        keywords: ["snapshots", "restore", "backup"],
        label: "History",
        run: () => {
          onClose();
          void navigate({ resetScroll: false, to: "/history" });
        },
        shortcut: "g h",
      },
      {
        description: "Manage account, OAuth grants, and runtime settings.",
        group: "Go to",
        id: "go-settings",
        keywords: ["account", "oauth", "preferences"],
        label: "Settings",
        run: () => {
          onClose();
          void navigate({ resetScroll: false, to: "/settings" });
        },
        shortcut: "g s",
      },
      {
        description: "Open the quick capture dialog to save a new memory.",
        group: "Actions",
        id: "capture-memory",
        keywords: ["remember", "new", "add", "create"],
        label: "Capture a memory",
        run: () => {
          onClose();
          openCapture();
        },
        shortcut: "c",
      },
      {
        description: "View all workspace keyboard shortcuts.",
        group: "Actions",
        id: "keyboard-shortcuts",
        keywords: ["help", "hotkeys", "keys"],
        label: "Keyboard shortcuts",
        run: () => {
          onClose();
          openShortcuts();
        },
        shortcut: "?",
      },
    ];

    const presetCommands: PaletteCommand[] = MEMORY_LAB_PRESET_LIST.map(
      (preset) => {
        const isActive = memoryLab.config.preset === preset.id;
        return {
          description: `Limit ${preset.config.retrieval.resultLimit} · ${preset.config.visualization.defaultRenderer.toUpperCase()} Brain${isActive ? " (Active)" : ""}`,
          group: "Presets",
          id: `preset:${preset.id}`,
          keywords: [
            "preset",
            "lab",
            "retrieval",
            preset.id,
            preset.shortLabel,
          ],
          label: `Preset: ${preset.label}`,
          run: () => {
            onClose();
            memoryLab.selectPreset(preset.id);
            toast.success(`Switched preset to ${preset.label}`);
          },
          shortcut: isActive ? "active" : undefined,
        };
      },
    );

    const lensCommands: PaletteCommand[] =
      lenses.length > 0
        ? [
            {
              description:
                lensId === null
                  ? "Viewing all workspace memories (Active)."
                  : "Show all workspace memories without a lens filter.",
              group: "Lenses",
              id: "lens:all",
              keywords: ["lens", "all", "reset", "view"],
              label: "Lens: All memories",
              run: () => {
                onClose();
                void switchLens(null);
              },
              shortcut: lensId === null ? "active" : undefined,
            },
            ...lenses.map((lens) => {
              const name = lensLabel(lens);
              const isActive = lensId === lens.id;
              return {
                description: isActive
                  ? `Currently viewing lens ${name}.`
                  : `Filter the workspace through lens ${name}.`,
                group: "Lenses",
                id: `lens:${lens.id}`,
                keywords: ["lens", "filter", lens.id, name],
                label: `Lens: ${name}`,
                run: () => {
                  onClose();
                  void switchLens(lens.id);
                },
                shortcut: isActive ? "active" : undefined,
              };
            }),
          ]
        : [];

    return [...baseCommands, ...presetCommands, ...lensCommands];
  }, [
    lensId,
    lenses,
    memoryLab,
    navigate,
    onClose,
    openCapture,
    openShortcuts,
    switchLens,
  ]);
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
  const prefetchMemory = usePrefetchMemory();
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

  const openMemoryInBrain = useCallback(
    (memoryId: string) => {
      onClose();
      void navigate({
        params: { memoryId },
        resetScroll: false,
        to: "/brain/$memoryId",
      });
    },
    [navigate, onClose],
  );

  const commands = usePaletteCommands(onClose);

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
            <HighlightedContent
              content={memory.content}
              ranges={EMPTY_RANGES}
            />
          ),
        }));
    // Rank the commands directly: the pre-filter used to drop fuzzy-only
    // matches (e.g. "brn" -> "Brain") before ranking ever saw them, and
    // re-sorted by rank, so group order came from the filtered list.
    const commandItems: PaletteItem[] = rankCommandPaletteItems(
      commands.map((command) => ({
        description: command.description,
        group: command.group,
        id: command.id,
        keywords: command.keywords,
        label: command.label,
        onSelect: command.run,
        shortcut: command.shortcut,
      })),
      trimmed,
    );
    return [...memoryItems, ...commandItems];
  }, [commands, matches, openMemory, query, recent.memories]);

  const itemById = useMemo(
    () => new Map(items.map((item) => [item.id, item])),
    [items],
  );

  const renderPreview = useCallback(
    (item: CommandPaletteItem) => {
      const detailed = itemById.get(item.id);
      if (detailed?.memory) {
        return (
          <MemoryPreview
            memory={detailed.memory}
            onOpenInBrain={openMemoryInBrain}
            onPrefetch={prefetchMemory}
          />
        );
      }
      return (
        <div className="flex flex-col gap-1.5">
          <p className="m-0 text-xs font-medium text-foreground">
            {item.label}
          </p>
          <p className="m-0 text-xs text-muted-foreground">
            {detailed?.description ?? "Press ↵ to run this command."}
          </p>
        </div>
      );
    },
    [itemById, openMemoryInBrain, prefetchMemory],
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
      {isOpen ? (
        <CommandPaletteDialog
          onClose={closePalette}
          onQueryChange={setQuery}
          open={isOpen}
          query={query}
        />
      ) : null}
    </CommandPaletteContext.Provider>
  );
}
