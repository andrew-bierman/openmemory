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
  NativeSelect,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@openmemory/ui";
import {
  type ColumnDef,
  flexRender,
  getCoreRowModel,
  getFilteredRowModel,
  getPaginationRowModel,
  getSortedRowModel,
  type SortingState,
  type Updater,
  useReactTable,
} from "@tanstack/react-table";
import { Eye, Trash2 } from "lucide-react";
import { lazy, Suspense, useDeferredValue, useMemo } from "react";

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
          <Badge variant="outline">{row.original.status}</Badge>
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
        header: "",
        cell: ({ row }) => (
          <div className="flex flex-nowrap items-center justify-end gap-1.5">
            <Button
              className="h-7 px-2 text-xs"
              onClick={() => void onInspect(row.original.id)}
              size="sm"
              type="button"
              variant="outline"
            >
              <Eye aria-hidden="true" className="h-3.5 w-3.5" />
              Inspect
            </Button>
            <Button
              className="h-7 px-2 text-xs"
              onClick={() => void onForget(row.original.id)}
              size="sm"
              type="button"
              variant="outline"
            >
              <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
              Forget
            </Button>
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
    getPaginationRowModel: getPaginationRowModel(),
    getSortedRowModel: getSortedRowModel(),
    globalFilterFn: (row, _columnId, filterValue) => {
      const needle = String(filterValue).trim().toLowerCase();
      if (!needle) {
        return true;
      }

      return searchIndexById.get(row.original.id)?.includes(needle) ?? false;
    },
    initialState: {
      pagination: { pageIndex: 0, pageSize: 5 },
    },
    onGlobalFilterChange: (updater) => {
      const nextValue =
        typeof updater === "function" ? updater(globalFilter) : updater;
      onGlobalFilterChange(String(nextValue));
    },
    onSortingChange,
    state: { globalFilter: deferredGlobalFilter, sorting },
  });
  const filteredRowCount = table.getFilteredRowModel().rows.length;
  const currentPage = table.getState().pagination.pageIndex + 1;
  const pageCount = Math.max(1, table.getPageCount());

  if (memories.length === 0) {
    return (
      <div className="px-4 py-8 text-center">
        <h3 className="text-sm font-semibold text-foreground">
          No memories yet
        </h3>
        <p className="mt-1 text-xs text-muted-foreground">
          Add a memory or ingest a source to populate this graph.
        </p>
      </div>
    );
  }

  return (
    <div className="min-w-0 max-w-full overflow-hidden rounded-lg border border-border bg-card">
      <div className="flex min-w-0 flex-col gap-2.5 border-b border-border px-3.5 py-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 items-baseline gap-2">
          <strong className="text-sm font-semibold text-foreground">
            Memory records
          </strong>
          <span className="text-xs text-muted-foreground tabular-nums">
            {filteredRowCount} of {memories.length} rows
          </span>
        </div>
        <div className="grid w-full min-w-0 grid-cols-1 gap-2 sm:w-auto sm:min-w-[300px] sm:grid-cols-[minmax(0,1fr)_136px]">
          <Input
            aria-label="Search memory records"
            onChange={(event) => onGlobalFilterChange(event.target.value)}
            placeholder="Filter memories"
            value={globalFilter}
          />
          <NativeSelect
            aria-label="Filter memories by type"
            onChange={(event) => onTypeFilterChange(event.target.value)}
            value={typeFilter}
          >
            <option value="all">All types</option>
            {memoryTypes.map((memoryType) => (
              <option key={memoryType} value={memoryType}>
                {memoryType}
              </option>
            ))}
          </NativeSelect>
        </div>
      </div>
      <div className="w-full max-w-full min-w-0 overflow-x-auto">
        <Table className="min-w-[560px] table-fixed text-[13px]">
          <TableHeader>
            {table.getHeaderGroups().map((headerGroup) => (
              <TableRow key={headerGroup.id}>
                {headerGroup.headers.map((header) => (
                  <TableHead
                    className={getColumnWidthClass(header.column.id)}
                    key={header.id}
                  >
                    {header.isPlaceholder ? null : (
                      <button
                        className="inline-flex min-h-7 cursor-pointer items-center whitespace-nowrap border-0 bg-transparent p-0 font-inherit uppercase text-inherit transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default"
                        disabled={!header.column.getCanSort()}
                        onClick={header.column.getToggleSortingHandler()}
                        type="button"
                      >
                        {flexRender(
                          header.column.columnDef.header,
                          header.getContext(),
                        )}
                        {header.column.getIsSorted() === "asc" ? " ↑" : null}
                        {header.column.getIsSorted() === "desc" ? " ↓" : null}
                      </button>
                    )}
                  </TableHead>
                ))}
              </TableRow>
            ))}
          </TableHeader>
          <TableBody>
            {table.getRowModel().rows.map((row) => (
              <TableRow key={row.id}>
                {row.getVisibleCells().map((cell) => (
                  <TableCell
                    className={getColumnWidthClass(cell.column.id)}
                    key={cell.id}
                  >
                    {flexRender(cell.column.columnDef.cell, cell.getContext())}
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <div className="flex flex-col items-stretch justify-between gap-2.5 border-t border-border px-3.5 py-2.5 text-xs text-muted-foreground sm:flex-row sm:items-center">
        <div className="flex items-center justify-between gap-2 sm:justify-start">
          <span className="whitespace-nowrap">Rows per page</span>
          <NativeSelect
            aria-label="Rows per page"
            className="h-8 w-[74px]"
            onChange={(event) => table.setPageSize(Number(event.target.value))}
            value={String(table.getState().pagination.pageSize)}
          >
            {[5, 10, 20].map((pageSize) => (
              <option key={pageSize} value={pageSize}>
                {pageSize}
              </option>
            ))}
          </NativeSelect>
        </div>
        <span className="whitespace-nowrap tabular-nums">
          Page {currentPage} of {pageCount}
        </span>
        <div className="flex items-center justify-between gap-2 sm:justify-end">
          <Button
            disabled={!table.getCanPreviousPage()}
            onClick={() => table.previousPage()}
            size="sm"
            type="button"
            variant="outline"
          >
            Previous
          </Button>
          <Button
            disabled={!table.getCanNextPage()}
            onClick={() => table.nextPage()}
            size="sm"
            type="button"
            variant="outline"
          >
            Next
          </Button>
        </div>
      </div>
    </div>
  );
}

function getColumnWidthClass(columnId: string) {
  switch (columnId) {
    case "type":
      return "w-[92px]";
    case "status":
      return "w-[82px]";
    case "signals":
      return "w-[68px]";
    case "updatedAt":
      return "w-[96px]";
    case "actions":
      return "w-[184px]";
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
