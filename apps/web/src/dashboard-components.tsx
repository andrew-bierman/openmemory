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
import { lazy, Suspense, useMemo } from "react";

const BrainKnowledgeMap = lazy(() =>
  import("./brain-graph")
    .then((module) => ({
      default: module.BrainKnowledgeMap,
    }))
    .catch(() => ({
      default: () => (
        <div className="error">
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
            className="table-memory-button"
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
          <span className="muted">{getValue<number>()}</span>
        ),
      },
      {
        accessorKey: "updatedAt",
        header: "Updated",
        sortDescFirst: true,
        cell: ({ row }) => (
          <time dateTime={row.original.updatedAt}>
            {formatShortDate(row.original.updatedAt)}
          </time>
        ),
      },
      {
        id: "actions",
        enableSorting: false,
        header: "",
        cell: ({ row }) => (
          <div className="table-actions">
            <Button
              onClick={() => void onInspect(row.original.id)}
              size="sm"
              type="button"
              variant="outline"
            >
              <Eye aria-hidden="true" />
              Inspect
            </Button>
            <Button
              onClick={() => void onForget(row.original.id)}
              size="sm"
              type="button"
              variant="outline"
            >
              <Trash2 aria-hidden="true" />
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

      const memory = row.original;
      return [
        memory.content,
        memory.type,
        memory.status,
        ...memory.tags,
        ...memory.entityIds,
      ]
        .join(" ")
        .toLowerCase()
        .includes(needle);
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
    state: { globalFilter, sorting },
  });
  const filteredRowCount = table.getFilteredRowModel().rows.length;
  const currentPage = table.getState().pagination.pageIndex + 1;
  const pageCount = Math.max(1, table.getPageCount());

  if (memories.length === 0) {
    return (
      <div className="empty-state">
        <h3>No memories yet</h3>
        <p>
          Capture a memory or ingest a source to populate this tenant graph.
        </p>
      </div>
    );
  }

  return (
    <div className="data-table-shell">
      <div className="data-table-toolbar">
        <div>
          <strong>Memory records</strong>
          <span>
            {filteredRowCount} of {memories.length} rows
          </span>
        </div>
        <div className="table-filters">
          <Input
            aria-label="Search memory records"
            onChange={(event) => onGlobalFilterChange(event.target.value)}
            placeholder="Filter memories"
            value={globalFilter}
          />
          <Select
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
          </Select>
        </div>
      </div>
      <div className="data-table-scroll">
        <Table className="data-table">
          <TableHeader>
            {table.getHeaderGroups().map((headerGroup) => (
              <TableRow key={headerGroup.id}>
                {headerGroup.headers.map((header) => (
                  <TableHead key={header.id}>
                    {header.isPlaceholder ? null : (
                      <button
                        className="table-sort-button"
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
                  <TableCell key={cell.id}>
                    {flexRender(cell.column.columnDef.cell, cell.getContext())}
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <div className="data-table-pagination">
        <div>
          <span>Rows per page</span>
          <Select
            aria-label="Rows per page"
            onChange={(event) => table.setPageSize(Number(event.target.value))}
            value={String(table.getState().pagination.pageSize)}
          >
            {[5, 10, 20].map((pageSize) => (
              <option key={pageSize} value={pageSize}>
                {pageSize}
              </option>
            ))}
          </Select>
        </div>
        <span>
          Page {currentPage} of {pageCount}
        </span>
        <div>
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
        <div className="brain-loading">
          <p className="muted">Loading Knowledge Map...</p>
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
