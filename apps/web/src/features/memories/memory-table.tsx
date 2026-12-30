import type { Memory } from "@openmemory/client";
import { MEMORY_TYPES } from "@openmemory/core";
import {
  Badge,
  Button,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Skeleton,
  StatusDot,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@openmemory/ui";
import {
  type CellContext,
  type ColumnDef,
  type HeaderContext,
  flexRender,
  getCoreRowModel,
  type SortDirection,
  type Updater,
  useReactTable,
} from "@tanstack/react-table";
import { useWindowVirtualizer } from "@tanstack/react-virtual";
import { ArrowDown, ArrowUp, Eye, Loader2, Trash2, X } from "lucide-react";
import {
  memo,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { formatMemoryCount } from "../../lib/format";
import {
  memoryActionLabel,
  type MemoryRowAction,
} from "./memory-action-labels";
import {
  DEFAULT_MEMORY_STATUS,
  MEMORY_STATUS_OPTIONS,
  type MemoryTableSorting,
} from "./memories-search";
import { usePrefetchMemory } from "../workspace/queries";
import { BulkActionBar, SelectCheckbox } from "./memory-bulk";
import { selectionState } from "./memory-selection";
import {
  countActiveTableFilters,
  formatSelectedMemoriesMarkdown,
  formatShortDate,
  formatSignalsTooltip,
} from "./memory-table-format";
import { useMemorySelection } from "./use-memory-selection";
import { useMemoryTableKeyboard } from "./use-memory-table-keyboard";

const ROW_ESTIMATE_PX = 56;
/** Start the next page when the virtual window is this close to the end. */
const LOAD_MORE_THRESHOLD_ROWS = 12;
/** Debounce for the free-text filter before it hits the URL and server. */
const MEMORY_FILTER_DEBOUNCE_MS = 250;
const VISIBLE_COLUMN_IDS = [
  "select",
  "type",
  "content",
  "status",
  "signals",
  "updatedAt",
  "actions",
] as const;
const STATUS_LABEL_BY_VALUE = new Map<string, string>(
  MEMORY_STATUS_OPTIONS.map((option) => [option.value, option.label]),
);

/**
 * Window-virtualized rows: the document stays the only scroller, and only the
 * rows near the viewport mount, so large graphs render without a page cap.
 */
function useWindowRows(count: number) {
  const bodyRef = useRef<HTMLTableSectionElement | null>(null);
  const [scrollMargin, setScrollMargin] = useState(0);
  const hasRows = count > 0;
  // Re-measure the table's page offset whenever anything above it resizes
  // (analytics panel, banners), so the visible window stays aligned.
  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (!hasRows || !body) {
      return;
    }
    const measure = () => {
      const next = Math.round(
        body.getBoundingClientRect().top + window.scrollY,
      );
      setScrollMargin((previous) => (previous === next ? previous : next));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(document.body);
    return () => observer.disconnect();
  }, [hasRows]);
  const virtualizer = useWindowVirtualizer({
    count,
    estimateSize: () => ROW_ESTIMATE_PX,
    overscan: 8,
    scrollMargin,
  });
  const items = virtualizer.getVirtualItems();
  const first = items[0];
  const last = items.at(-1);
  const paddingTop = first ? first.start - scrollMargin : 0;
  const paddingBottom = last ? virtualizer.getTotalSize() - last.end : 0;
  return { bodyRef, items, paddingBottom, paddingTop, virtualizer };
}

function SortIcon({
  direction,
}: Readonly<{ direction: false | SortDirection }>) {
  if (direction === "asc") {
    return <ArrowUp aria-hidden="true" className="size-3" />;
  }
  if (direction === "desc") {
    return <ArrowDown aria-hidden="true" className="size-3" />;
  }
  return null;
}

function RowAction({
  ariaLabel,
  icon,
  label,
  onClick,
  onPrefetch,
}: Readonly<{
  ariaLabel: string;
  icon: ReactNode;
  label: string;
  onClick: () => void;
  onPrefetch?: () => void;
}>) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          aria-label={ariaLabel}
          className="size-10 text-muted-foreground hover:text-foreground sm:size-8"
          onClick={onClick}
          onFocus={onPrefetch}
          onMouseEnter={onPrefetch}
          size="icon"
          type="button"
          variant="ghost"
        >
          {icon}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

type MemoryTableMeta = {
  memories: readonly Memory[];
  onToggleAll: () => void;
  onToggleSelect: (id: string, shiftKey: boolean) => void;
  selected: ReadonlySet<string>;
  onForget: (id: string) => Promise<void>;
  onInspect: (id: string) => Promise<void>;
  onPrefetch: (id: string) => void;
};

type MemoryCellProps = CellContext<Memory, unknown>;

const tableMeta = (context: MemoryCellProps) =>
  context.table.options.meta as MemoryTableMeta;

function SelectCell(context: MemoryCellProps) {
  const { onToggleSelect, selected } = tableMeta(context);
  const { content, id, status } = context.row.original;
  if (status === "forgotten") {
    return null;
  }
  return (
    <SelectCheckbox
      checked={selected.has(id)}
      label={`Select memory: ${content.slice(0, 60)}`}
      onToggle={(shiftKey) => onToggleSelect(id, shiftKey)}
    />
  );
}

function SelectHeader(context: HeaderContext<Memory, unknown>) {
  const { memories, onToggleAll, selected } = context.table.options
    .meta as MemoryTableMeta;
  const state = selectionState(selected, memories);
  return (
    <SelectCheckbox
      checked={state === "all"}
      indeterminate={state === "some"}
      label="Select all loaded memories"
      onToggle={onToggleAll}
    />
  );
}

function ContentCell(context: MemoryCellProps) {
  const memory = context.row.original;
  const { onInspect, onPrefetch } = tableMeta(context);
  return (
    <button
      className="line-clamp-3 max-w-full cursor-pointer wrap-anywhere border-0 bg-transparent p-0 text-left text-[13px] font-medium leading-snug text-foreground transition-colors hover:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      onClick={() => void onInspect(memory.id)}
      onFocus={() => onPrefetch(memory.id)}
      onMouseEnter={() => onPrefetch(memory.id)}
      type="button"
    >
      {memory.content}
    </button>
  );
}

function StatusCell({ row }: MemoryCellProps) {
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
      <StatusDot tone={row.original.status === "active" ? "ok" : "idle"} />
      {row.original.status}
    </span>
  );
}

function SignalsCell({ getValue, row }: MemoryCellProps) {
  const count = Number(getValue());
  const tooltip = formatSignalsTooltip(row.original);
  return (
    <span
      className={
        count > 0
          ? "cursor-help text-xs text-muted-foreground tabular-nums"
          : "text-xs text-muted-foreground tabular-nums"
      }
      title={tooltip}
    >
      {count}
    </span>
  );
}

function UpdatedCell({ row }: MemoryCellProps) {
  return (
    <time
      className="whitespace-nowrap text-xs text-muted-foreground tabular-nums"
      dateTime={row.original.updatedAt}
    >
      {formatShortDate(row.original.updatedAt)}
    </time>
  );
}

function ActionsCell(context: MemoryCellProps) {
  const { onForget, onInspect, onPrefetch } = tableMeta(context);
  const { content, id, status } = context.row.original;
  // The buttons are icon-only, so the accessible name has to say which
  // memory the row acts on.
  const label = (action: MemoryRowAction) => memoryActionLabel(action, content);
  return (
    <div className="flex flex-nowrap items-center justify-end">
      <RowAction
        ariaLabel={label("Inspect")}
        icon={<Eye aria-hidden="true" className="size-4" />}
        label="Inspect"
        onClick={() => void onInspect(id)}
        onPrefetch={() => onPrefetch(id)}
      />
      {status !== "forgotten" && (
        <RowAction
          ariaLabel={label("Forget")}
          icon={<Trash2 aria-hidden="true" className="size-4" />}
          label="Forget"
          onClick={() => void onForget(id)}
        />
      )}
    </div>
  );
}

function TypeCell({ row }: MemoryCellProps) {
  return <Badge>{row.original.type}</Badge>;
}

function ActionsHeader() {
  return <span className="sr-only">Actions</span>;
}

// Sorting happens on the server: only columns it can order by are sortable
// (see `SORTABLE_MEMORY_COLUMNS`).
const MEMORY_COLUMNS: ColumnDef<Memory>[] = [
  {
    cell: SelectCell,
    enableSorting: false,
    header: SelectHeader,
    id: "select",
  },
  { accessorKey: "type", cell: TypeCell, header: "Type" },
  {
    accessorKey: "content",
    cell: ContentCell,
    enableSorting: false,
    header: "Memory",
  },
  {
    accessorKey: "status",
    cell: StatusCell,
    enableSorting: false,
    header: "Status",
  },
  {
    accessorFn: (memory) => memory.tags.length + memory.entityIds.length,
    cell: SignalsCell,
    header: "Signals",
    id: "signals",
    sortDescFirst: true,
  },
  {
    accessorKey: "updatedAt",
    cell: UpdatedCell,
    header: "Updated",
    sortDescFirst: true,
  },
  {
    cell: ActionsCell,
    enableSorting: false,
    header: ActionsHeader,
    id: "actions",
  },
];

/**
 * Free-text filter. The input is uncontrolled so typing never waits on the
 * router; it commits to the URL after {@link MEMORY_FILTER_DEBOUNCE_MS}.
 */
const DebouncedFilterInput = memo(function DebouncedFilterInput({
  inputRef,
  onCommit,
  value,
}: Readonly<{
  inputRef: RefObject<HTMLInputElement | null>;
  onCommit: (value: string) => void;
  value: string;
}>) {
  const timerRef = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timerRef.current), []);
  // URL changes from elsewhere (back/forward, links) replace the text unless
  // the user is typing in this field.
  useEffect(() => {
    const input = inputRef.current;
    if (input && document.activeElement !== input && input.value !== value) {
      input.value = value;
    }
  }, [inputRef, value]);
  return (
    <Input
      aria-label="Search memory records"
      className="h-10 sm:h-9"
      defaultValue={value}
      onChange={(event) => {
        const next = event.target.value;
        window.clearTimeout(timerRef.current);
        timerRef.current = window.setTimeout(
          () => onCommit(next),
          MEMORY_FILTER_DEBOUNCE_MS,
        );
      }}
      placeholder="Search memories"
      ref={inputRef}
      type="search"
    />
  );
});

const ActiveFilterChips = memo(function ActiveFilterChips({
  filter,
  onClearFilter,
  onClearStatus,
  onClearType,
  statusFilter,
  typeFilter,
}: Readonly<{
  filter: string;
  onClearFilter: () => void;
  onClearStatus: () => void;
  onClearType: () => void;
  statusFilter: string;
  typeFilter: string;
}>) {
  const activeCount = countActiveTableFilters({
    filter,
    statusFilter,
    typeFilter,
  });
  if (activeCount === 0) {
    return null;
  }
  const trimmedSearch = filter.trim();
  const statusLabel = STATUS_LABEL_BY_VALUE.get(statusFilter) ?? statusFilter;
  return (
    <div
      aria-label="Active table filters"
      className="flex min-w-0 flex-wrap items-center gap-1.5 border-b border-border bg-muted/25 px-3.5 py-2 text-xs"
    >
      <span className="text-[11px] font-medium text-muted-foreground">
        Filtered by:
      </span>
      {trimmedSearch ? (
        <Button
          aria-label={`Clear search filter ${trimmedSearch}`}
          className="h-6 gap-1 px-2 text-xs"
          onClick={onClearFilter}
          size="sm"
          type="button"
          variant="outline"
        >
          <span className="max-w-44 truncate">Search: “{trimmedSearch}”</span>
          <X aria-hidden="true" className="size-3 shrink-0" />
        </Button>
      ) : null}
      {typeFilter !== "all" ? (
        <Button
          aria-label={`Clear type filter ${typeFilter}`}
          className="h-6 gap-1 px-2 text-xs"
          onClick={onClearType}
          size="sm"
          type="button"
          variant="outline"
        >
          <span>Type: {typeFilter}</span>
          <X aria-hidden="true" className="size-3 shrink-0" />
        </Button>
      ) : null}
      {statusFilter !== DEFAULT_MEMORY_STATUS ? (
        <Button
          aria-label={`Clear status filter ${statusLabel}`}
          className="h-6 gap-1 px-2 text-xs"
          onClick={onClearStatus}
          size="sm"
          type="button"
          variant="outline"
        >
          <span>Status: {statusLabel}</span>
          <X aria-hidden="true" className="size-3 shrink-0" />
        </Button>
      ) : null}
    </div>
  );
});

/**
 * One cell per column, hidden like its header. A `colSpan` over columns that
 * are hidden on small screens adds phantom ones, squeezing the Memory column.
 */
const LoadingRows = memo(function LoadingRows({
  columnIds,
}: Readonly<{ columnIds: readonly string[] }>) {
  return (
    <>
      {Array.from({ length: 6 }, (_, index) => (
        <TableRow aria-hidden="true" key={index}>
          {columnIds.map((columnId) => (
            <TableCell className={getColumnWidthClass(columnId)} key={columnId}>
              <Skeleton className="h-8 w-full" />
            </TableCell>
          ))}
        </TableRow>
      ))}
    </>
  );
});

export type MemoryTablePaging = {
  error: string | null;
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
  /** First page of the current filters has not arrived yet. */
  isLoading: boolean;
  /** Rows on screen belong to the previous filters while new ones load. */
  isStale: boolean;
  /** The first page failed, so there is no count to show. */
  isUnavailable: boolean;
  onLoadMore: () => void;
  onRetry: () => void;
  total: number;
  totalIsLowerBound: boolean;
};

const MemoryTableToolbar = memo(function MemoryTableToolbar({
  filter,
  onFilterChange,
  onStatusFilterChange,
  onTypeFilterChange,
  paging,
  rowCount,
  searchInputRef,
  statusFilter,
  typeFilter,
}: Readonly<{
  filter: string;
  onFilterChange: (value: string) => void;
  onStatusFilterChange: (value: string) => void;
  onTypeFilterChange: (value: string) => void;
  paging: MemoryTablePaging;
  rowCount: number;
  searchInputRef: RefObject<HTMLInputElement | null>;
  statusFilter: string;
  typeFilter: string;
}>) {
  return (
    <div className="flex min-w-0 flex-col gap-2.5 border-b border-border px-3.5 py-3 lg:flex-row lg:items-center lg:justify-between">
      <span
        aria-live="polite"
        className="inline-flex items-center gap-1.5 text-xs text-muted-foreground tabular-nums"
        data-testid="memory-count"
      >
        {paging.isLoading ? (
          "Loading memories…"
        ) : paging.isUnavailable ? (
          "Memory count unavailable"
        ) : (
          <>
            {formatMemoryCount(paging.total, paging.totalIsLowerBound)}
            {rowCount < paging.total ? (
              <span>· {rowCount.toLocaleString("en-US")} loaded</span>
            ) : null}
          </>
        )}
        {paging.isStale ? (
          <Loader2
            aria-hidden="true"
            className="size-3 shrink-0 animate-spin"
          />
        ) : null}
      </span>
      <div className="grid w-full min-w-0 grid-cols-2 gap-2 sm:grid-cols-[minmax(0,1fr)_128px_150px] lg:w-auto lg:min-w-[460px]">
        <div className="col-span-2 min-w-0 sm:col-span-1">
          <DebouncedFilterInput
            inputRef={searchInputRef}
            onCommit={onFilterChange}
            value={filter}
          />
        </div>
        <Select onValueChange={onTypeFilterChange} value={typeFilter}>
          <SelectTrigger
            aria-label="Filter memories by type"
            className="h-10 sm:h-9"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent align="end">
            <SelectItem value="all">All types</SelectItem>
            {MEMORY_TYPES.map((memoryType) => (
              <SelectItem key={memoryType} value={memoryType}>
                {memoryType}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select onValueChange={onStatusFilterChange} value={statusFilter}>
          <SelectTrigger
            aria-label="Filter memories by status"
            className="h-10 sm:h-9"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent align="end">
            {MEMORY_STATUS_OPTIONS.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </div>
  );
});

export function MemoryDataTable({
  emptyMessage,
  filter,
  memories,
  onFilterChange,
  onForget,
  onForgetMany,
  onInspect,
  onSortingChange,
  onStatusFilterChange,
  onTypeFilterChange,
  paging,
  sorting,
  statusFilter,
  typeFilter,
}: Readonly<{
  /** Said in place of rows when there are none. */
  emptyMessage: string;
  filter: string;
  memories: Memory[];
  onFilterChange: (value: string) => void;
  onForget: (id: string) => Promise<void>;
  /** Forgets many memories; resolves with the ids that were forgotten. */
  onForgetMany: (ids: readonly string[]) => Promise<string[]>;
  onInspect: (id: string) => Promise<void>;
  onSortingChange: (updater: Updater<MemoryTableSorting>) => void;
  onStatusFilterChange: (value: string) => void;
  onTypeFilterChange: (value: string) => void;
  paging: MemoryTablePaging;
  sorting: MemoryTableSorting;
  statusFilter: string;
  typeFilter: string;
}>) {
  const onPrefetch = usePrefetchMemory();
  const { clearSelection, onToggleAll, onToggleSelect, selected } =
    useMemorySelection(memories);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const forgetSelected = useCallback(async () => {
    // Failed ids stay loaded and selected so they can be retried; forgotten
    // ones drop out when the refreshed page prunes them.
    await onForgetMany([...selected]);
  }, [onForgetMany, selected]);
  const copySelected = useCallback(async () => {
    const markdown = formatSelectedMemoriesMarkdown(memories, selected);
    if (!markdown || !navigator.clipboard?.writeText) {
      return false;
    }
    try {
      await navigator.clipboard.writeText(markdown);
      return true;
    } catch {
      return false;
    }
  }, [memories, selected]);
  const clearSearchFilter = useCallback(() => {
    const input = searchInputRef.current;
    if (input) {
      input.value = "";
    }
    onFilterChange("");
  }, [onFilterChange]);
  const clearTypeFilter = useCallback(
    () => onTypeFilterChange("all"),
    [onTypeFilterChange],
  );
  const clearStatusFilter = useCallback(
    () => onStatusFilterChange(DEFAULT_MEMORY_STATUS),
    [onStatusFilterChange],
  );
  const meta = useMemo<MemoryTableMeta>(
    () => ({
      memories,
      onForget,
      onInspect,
      onPrefetch,
      onToggleAll,
      onToggleSelect,
      selected,
    }),
    [
      memories,
      onForget,
      onInspect,
      onPrefetch,
      onToggleAll,
      onToggleSelect,
      selected,
    ],
  );
  const table = useReactTable({
    columns: MEMORY_COLUMNS,
    data: memories,
    enableSortingRemoval: false,
    getCoreRowModel: getCoreRowModel(),
    manualFiltering: true,
    manualSorting: true,
    meta,
    onSortingChange,
    state: { sorting },
  });
  const rows = table.getRowModel().rows;
  const { bodyRef, items, paddingBottom, paddingTop, virtualizer } =
    useWindowRows(rows.length);
  const { hasNextPage, isFetchingNextPage, onLoadMore } = paging;
  const lastVisibleIndex = items.at(-1)?.index ?? -1;
  // Keyboard-first: the table is usable without the mouse.
  const { activeIndex, activeLabel } = useMemoryTableKeyboard({
    memories,
    onInspect,
    onToggleSelect,
    searchInputRef,
  });
  // The active row scrolls into view, so the keyboard can walk the list.
  useEffect(() => {
    if (activeIndex !== null) {
      virtualizer.scrollToIndex(activeIndex, { align: "auto" });
    }
  }, [activeIndex, virtualizer]);
  // Infinite scroll: ask for the next page once the window nears the end.
  useEffect(() => {
    if (
      hasNextPage &&
      !isFetchingNextPage &&
      lastVisibleIndex >= rows.length - LOAD_MORE_THRESHOLD_ROWS
    ) {
      onLoadMore();
    }
  }, [hasNextPage, isFetchingNextPage, lastVisibleIndex, onLoadMore, rows]);

  return (
    <div
      aria-busy={paging.isLoading || paging.isStale || isFetchingNextPage}
      className="min-w-0 max-w-full rounded-lg border border-border bg-card"
    >
      <MemoryTableToolbar
        filter={filter}
        onFilterChange={onFilterChange}
        onStatusFilterChange={onStatusFilterChange}
        onTypeFilterChange={onTypeFilterChange}
        paging={paging}
        rowCount={rows.length}
        searchInputRef={searchInputRef}
        statusFilter={statusFilter}
        typeFilter={typeFilter}
      />
      <ActiveFilterChips
        filter={filter}
        onClearFilter={clearSearchFilter}
        onClearStatus={clearStatusFilter}
        onClearType={clearTypeFilter}
        statusFilter={statusFilter}
        typeFilter={typeFilter}
      />
      <BulkActionBar
        count={selected.size}
        onClear={clearSelection}
        onCopy={copySelected}
        onForget={forgetSelected}
      />
      <Table className="table-fixed text-[13px]">
        <TableHeader>
          {table.getHeaderGroups().map((headerGroup) => (
            <TableRow key={headerGroup.id}>
              {headerGroup.headers.map((header) => (
                <TableHead
                  aria-sort={
                    header.column.getIsSorted() === "asc"
                      ? "ascending"
                      : header.column.getIsSorted() === "desc"
                        ? "descending"
                        : undefined
                  }
                  className={getColumnWidthClass(header.column.id)}
                  key={header.id}
                >
                  {header.isPlaceholder ? null : header.column.getCanSort() ? (
                    <button
                      className="inline-flex min-h-7 pointer-coarse:min-h-10 cursor-pointer items-center gap-1 whitespace-nowrap border-0 bg-transparent p-0 font-inherit uppercase text-inherit transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      onClick={header.column.getToggleSortingHandler()}
                      type="button"
                    >
                      {flexRender(
                        header.column.columnDef.header,
                        header.getContext(),
                      )}
                      <SortIcon direction={header.column.getIsSorted()} />
                    </button>
                  ) : (
                    flexRender(
                      header.column.columnDef.header,
                      header.getContext(),
                    )
                  )}
                </TableHead>
              ))}
            </TableRow>
          ))}
        </TableHeader>
        <TableBody ref={bodyRef}>
          {paging.isLoading ? (
            <LoadingRows columnIds={VISIBLE_COLUMN_IDS} />
          ) : null}
          {paddingTop > 0 ? (
            <tr aria-hidden="true">
              <td style={{ height: paddingTop }} />
            </tr>
          ) : null}
          {items.map((item) => {
            const row = rows[item.index];
            if (!row) {
              return null;
            }
            const isActive = item.index === activeIndex;
            const isSelected = selected.has(row.original.id);
            return (
              <TableRow
                aria-selected={isSelected || undefined}
                className={
                  isActive
                    ? "bg-accent/60"
                    : isSelected
                      ? "bg-accent/30"
                      : undefined
                }
                data-active={isActive ? "true" : undefined}
                data-index={item.index}
                key={row.id}
                ref={virtualizer.measureElement}
              >
                {row.getVisibleCells().map((cell) => (
                  <TableCell
                    className={getColumnWidthClass(cell.column.id)}
                    key={cell.id}
                  >
                    {flexRender(cell.column.columnDef.cell, cell.getContext())}
                  </TableCell>
                ))}
              </TableRow>
            );
          })}
          {paddingBottom > 0 ? (
            <tr aria-hidden="true">
              <td style={{ height: paddingBottom }} />
            </tr>
          ) : null}
        </TableBody>
      </Table>
      <MemoryTableFooter
        emptyMessage={emptyMessage}
        paging={paging}
        rowCount={rows.length}
      />
      {rows.length > 0 ? (
        <p className="px-4 py-2 text-center text-[11px] text-muted-foreground">
          <kbd className="rounded border border-border px-1">↑</kbd>{" "}
          <kbd className="rounded border border-border px-1">↓</kbd> move ·{" "}
          <kbd className="rounded border border-border px-1">↵</kbd> open ·{" "}
          <kbd className="rounded border border-border px-1">x</kbd> select ·{" "}
          <kbd className="rounded border border-border px-1">/</kbd> search
        </p>
      ) : null}
      <span
        aria-live="polite"
        className="sr-only"
        data-testid="memory-active-row"
      >
        {activeLabel}
      </span>
    </div>
  );
}

const MemoryTableFooter = memo(function MemoryTableFooter({
  emptyMessage,
  paging,
  rowCount,
}: Readonly<{
  emptyMessage: string;
  paging: MemoryTablePaging;
  rowCount: number;
}>) {
  if (paging.error) {
    return (
      <div
        className="flex flex-wrap items-center justify-center gap-2 px-4 py-5 text-center text-xs text-destructive"
        role="alert"
      >
        <span>Couldn’t load memories: {paging.error}</span>
        <Button onClick={paging.onRetry} size="sm" variant="outline">
          Retry
        </Button>
      </div>
    );
  }
  if (paging.isLoading) {
    return null;
  }
  if (rowCount === 0) {
    return (
      <p className="px-4 py-6 text-center text-xs text-muted-foreground">
        {emptyMessage}
      </p>
    );
  }
  if (paging.isFetchingNextPage) {
    return (
      <p className="flex items-center justify-center gap-1.5 px-4 py-3 text-xs text-muted-foreground">
        <Loader2 aria-hidden="true" className="size-3 shrink-0 animate-spin" />
        Loading more memories…
      </p>
    );
  }
  if (paging.hasNextPage) {
    return (
      <div className="flex justify-center px-4 py-3">
        <Button onClick={paging.onLoadMore} size="sm" variant="outline">
          Load more
        </Button>
      </div>
    );
  }
  return (
    <p className="px-4 py-3 text-center text-xs text-muted-foreground tabular-nums">
      All {rowCount.toLocaleString("en-US")} loaded
    </p>
  );
});

function getColumnWidthClass(columnId: string) {
  switch (columnId) {
    case "select":
      return "hidden w-10 sm:table-cell";
    case "type":
      return "w-[92px]";
    case "status":
      return "hidden w-[96px] md:table-cell";
    case "signals":
      return "hidden w-[92px] lg:table-cell";
    case "updatedAt":
      return "hidden w-[84px] sm:table-cell";
    case "actions":
      return "w-[88px] sm:w-[76px]";
    default:
      return undefined;
  }
}
