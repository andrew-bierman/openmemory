import type {
  GraphEdge,
  GraphRelationshipDefinition,
  Memory,
} from "@openmemory/client";
import type { MemoryLabConfig } from "@openmemory/core";
import {
  Badge,
  Button,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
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
  type ColumnDef,
  flexRender,
  getCoreRowModel,
  getFilteredRowModel,
  getSortedRowModel,
  type SortDirection,
  type SortingState,
  type Updater,
  useReactTable,
} from "@tanstack/react-table";
import { useWindowVirtualizer } from "@tanstack/react-virtual";
import { ArrowDown, ArrowUp, Eye, Trash2 } from "lucide-react";
import {
  lazy,
  type ReactNode,
  Suspense,
  useDeferredValue,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

const BrainKnowledgeMap = lazy(() =>
  import("./brain-graph")
    .then((module) => ({
      default: module.BrainKnowledgeMap,
    }))
    .catch(() => ({
      default: () => (
        <div
          className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-200"
          role="alert"
        >
          Unable to load the Knowledge Map explorer. Try refreshing the page.
        </div>
      ),
    })),
);

export type MemoryTableSorting = SortingState;

const ROW_ESTIMATE_PX = 56;

/**
 * Window-virtualized rows: the document stays the only scroller, and only the
 * rows near the viewport mount, so large graphs render without a page cap.
 */
function useWindowRows(count: number) {
  const bodyRef = useRef<HTMLTableSectionElement | null>(null);
  const [scrollMargin, setScrollMargin] = useState(0);
  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (!body) {
      return;
    }
    const next = Math.round(body.getBoundingClientRect().top + window.scrollY);
    setScrollMargin((previous) => (previous === next ? previous : next));
  });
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
  icon,
  label,
  onClick,
}: Readonly<{ icon: ReactNode; label: string; onClick: () => void }>) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          aria-label={label}
          className="size-10 text-muted-foreground hover:text-foreground sm:size-8"
          onClick={onClick}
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

export function MemoryDataTable({
  globalFilter,
  memories,
  onForget,
  onGlobalFilterChange,
  onInspect,
  onSortingChange,
  onTypeFilterChange,
  sorting,
  typeFilter,
}: Readonly<{
  globalFilter: string;
  memories: Memory[];
  onForget: (id: string) => Promise<void>;
  onGlobalFilterChange: (value: string) => void;
  onInspect: (id: string) => Promise<void>;
  onSortingChange: (updater: Updater<MemoryTableSorting>) => void;
  onTypeFilterChange: (value: string) => void;
  sorting: MemoryTableSorting;
  typeFilter: string;
}>) {
  const memoryTypes = useMemo(
    () =>
      Array.from(new Set(memories.map((memory) => memory.type))).sort(
        (left, right) => left.localeCompare(right),
      ),
    [memories],
  );
  const filteredMemories = useMemo(() => {
    if (typeFilter === "all") {
      return memories;
    }

    return memories.filter((memory) => memory.type === typeFilter);
  }, [memories, typeFilter]);
  // Lowercased haystack per row, built once per data change instead of on
  // every keystroke for every row.
  const searchIndexById = useMemo(() => {
    const index = new Map<string, string>();
    for (const memory of filteredMemories) {
      index.set(
        memory.id,
        [
          memory.content,
          memory.type,
          memory.status,
          ...memory.tags,
          ...memory.entityIds,
        ]
          .join(" ")
          .toLowerCase(),
      );
    }
    return index;
  }, [filteredMemories]);
  // Typing stays responsive: the input reflects every keystroke while the
  // table filters against a deferred copy of the query.
  const deferredGlobalFilter = useDeferredValue(globalFilter);
  const columns = useMemo<ColumnDef<Memory>[]>(
    () => [
      {
        accessorKey: "type",
        header: "Type",
        cell: ({ row }) => <Badge>{row.original.type}</Badge>,
      },
      {
        accessorKey: "content",
        header: "Memory",
        cell: ({ row }) => (
          <button
            className="line-clamp-3 cursor-pointer break-words border-0 bg-transparent p-0 text-left text-[13px] font-medium leading-snug text-foreground transition-colors hover:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() => void onInspect(row.original.id)}
            type="button"
          >
            {row.original.content}
          </button>
        ),
      },
      {
        accessorKey: "status",
        header: "Status",
        cell: ({ row }) => (
          <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
            <StatusDot
              tone={row.original.status === "active" ? "ok" : "idle"}
            />
            {row.original.status}
          </span>
        ),
      },
      {
        id: "signals",
        accessorFn: (memory) => memory.tags.length + memory.entityIds.length,
        header: "Signals",
        cell: ({ getValue }) => (
          <span className="text-xs text-muted-foreground tabular-nums">
            {getValue<number>()}
          </span>
        ),
      },
      {
        accessorKey: "updatedAt",
        header: "Updated",
        sortDescFirst: true,
        cell: ({ row }) => (
          <time
            className="whitespace-nowrap text-xs text-muted-foreground tabular-nums"
            dateTime={row.original.updatedAt}
          >
            {formatShortDate(row.original.updatedAt)}
          </time>
        ),
      },
      {
        id: "actions",
        enableSorting: false,
        header: () => <span className="sr-only">Actions</span>,
        cell: ({ row }) => (
          <div className="flex flex-nowrap items-center justify-end">
            <RowAction
              icon={<Eye aria-hidden="true" className="size-4" />}
              label="Inspect"
              onClick={() => void onInspect(row.original.id)}
            />
            <RowAction
              icon={<Trash2 aria-hidden="true" className="size-4" />}
              label="Forget"
              onClick={() => void onForget(row.original.id)}
            />
          </div>
        ),
      },
    ],
    [onForget, onInspect],
  );
  const table = useReactTable({
    columns,
    data: filteredMemories,
    getFilteredRowModel: getFilteredRowModel(),
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    globalFilterFn: (row, _columnId, filterValue) => {
      const needle = String(filterValue).trim().toLowerCase();
      if (!needle) {
        return true;
      }

      return searchIndexById.get(row.original.id)?.includes(needle) ?? false;
    },
    onGlobalFilterChange: (updater) => {
      const nextValue =
        typeof updater === "function" ? updater(globalFilter) : updater;
      onGlobalFilterChange(String(nextValue));
    },
    onSortingChange,
    state: { globalFilter: deferredGlobalFilter, sorting },
  });
  const rows = table.getRowModel().rows;
  const { bodyRef, items, paddingBottom, paddingTop, virtualizer } =
    useWindowRows(rows.length);
  const columnCount = table.getVisibleLeafColumns().length;

  if (memories.length === 0) {
    return (
      <div className="px-4 py-8 text-center">
        <h3 className="text-sm font-semibold text-foreground">
          No memories yet
        </h3>
        <p className="mt-1 text-xs text-muted-foreground">
          Add a memory or ingest a source.
        </p>
      </div>
    );
  }

  return (
    <div className="min-w-0 max-w-full rounded-lg border border-border bg-card">
      <div className="flex min-w-0 flex-col gap-2.5 border-b border-border px-3.5 py-3 sm:flex-row sm:items-center sm:justify-between">
        <span className="text-xs text-muted-foreground tabular-nums">
          {rows.length} of {memories.length} rows
        </span>
        <div className="grid w-full min-w-0 grid-cols-[minmax(0,1fr)_128px] gap-2 sm:w-auto sm:min-w-[320px]">
          <Input
            aria-label="Search memory records"
            className="h-10 sm:h-9"
            onChange={(event) => onGlobalFilterChange(event.target.value)}
            placeholder="Filter memories"
            type="search"
            value={globalFilter}
          />
          <Select onValueChange={onTypeFilterChange} value={typeFilter}>
            <SelectTrigger
              aria-label="Filter memories by type"
              className="h-10 sm:h-9"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent align="end">
              <SelectItem value="all">All types</SelectItem>
              {memoryTypes.map((memoryType) => (
                <SelectItem key={memoryType} value={memoryType}>
                  {memoryType}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>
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
                      className="inline-flex min-h-7 cursor-pointer items-center gap-1 whitespace-nowrap border-0 bg-transparent p-0 font-inherit uppercase text-inherit transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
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
          {paddingTop > 0 ? (
            <tr aria-hidden="true">
              <td colSpan={columnCount} style={{ height: paddingTop }} />
            </tr>
          ) : null}
          {items.map((item) => {
            const row = rows[item.index];
            if (!row) {
              return null;
            }
            return (
              <TableRow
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
              <td colSpan={columnCount} style={{ height: paddingBottom }} />
            </tr>
          ) : null}
        </TableBody>
      </Table>
      {rows.length === 0 ? (
        <p className="px-4 py-6 text-center text-xs text-muted-foreground">
          No memories match these filters.
        </p>
      ) : null}
    </div>
  );
}

function getColumnWidthClass(columnId: string) {
  switch (columnId) {
    case "type":
      return "w-[92px]";
    case "status":
      return "hidden w-[96px] md:table-cell";
    case "signals":
      return "hidden w-[72px] lg:table-cell";
    case "updatedAt":
      return "hidden w-[84px] sm:table-cell";
    case "actions":
      return "w-[88px] sm:w-[76px]";
    default:
      return undefined;
  }
}

export function KnowledgeMap(
  props: Readonly<{
    graphRelationship: string;
    graphSearch: string;
    graphType: string;
    memories: Memory[];
    memoryLabConfig?: MemoryLabConfig;
    neighbors: GraphEdge[];
    onGraphRelationshipChange: (value: string) => void;
    onGraphSearchChange: (value: string) => void;
    onGraphTypeChange: (value: string) => void;
    onInspect: (id: string) => Promise<void>;
    onUpdateMemoryLabConfig?: (
      updater: (previous: MemoryLabConfig) => MemoryLabConfig,
    ) => void;
    relationshipCatalog: GraphRelationshipDefinition[];
    selectedMemoryId: string | null;
  }>,
) {
  return (
    <Suspense
      fallback={
        <div className="grid min-h-[360px] place-items-center">
          <p className="text-sm text-muted-foreground">
            Loading Knowledge Map...
          </p>
        </div>
      }
    >
      <BrainKnowledgeMap {...props} />
    </Suspense>
  );
}

function formatShortDate(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return "Unknown";
  }

  return date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
}
