import type { MemoryTableSorting } from "../../dashboard-components";

export type MemoriesSearch = {
  memorySearch?: string;
  memorySort?: string;
  memoryType?: string;
  recallQuery?: string;
};

const DEFAULT_MEMORY_SORT: MemoryTableSorting = [
  { id: "updatedAt", desc: true },
];
const MEMORY_SORT_COLUMNS = new Set([
  "content",
  "signals",
  "status",
  "type",
  "updatedAt",
]);

export function parseTextParam(value: unknown) {
  return typeof value === "string" && value.trim() ? value : undefined;
}

export function parseFilterParam(value: unknown) {
  return typeof value === "string" && value.trim() && value !== "all"
    ? value
    : undefined;
}

export function parseMemorySortParam(value: unknown) {
  if (typeof value !== "string") {
    return undefined;
  }
  const [columnId, direction] = value.split(".");
  if (
    columnId &&
    MEMORY_SORT_COLUMNS.has(columnId) &&
    (direction === "asc" || direction === "desc")
  ) {
    return `${columnId}.${direction}`;
  }
  return undefined;
}

export function validateMemoriesSearch(
  search: Record<string, unknown>,
): MemoriesSearch {
  return {
    memorySearch: parseTextParam(search.memorySearch),
    memorySort: parseMemorySortParam(search.memorySort),
    memoryType: parseFilterParam(search.memoryType),
    recallQuery: parseTextParam(search.recallQuery),
  };
}

/** Keeps only the Memories search params (drops legacy/other-view keys). */
export function pickMemoriesSearch(search: MemoriesSearch): MemoriesSearch {
  return {
    memorySearch: search.memorySearch,
    memorySort: search.memorySort,
    memoryType: search.memoryType,
    recallQuery: search.recallQuery,
  };
}

export function parseMemorySort(value: string | undefined): MemoryTableSorting {
  const parsed = parseMemorySortParam(value);
  if (!parsed) {
    return [...DEFAULT_MEMORY_SORT];
  }
  const [columnId, direction] = parsed.split(".");
  return [{ id: columnId, desc: direction === "desc" }];
}

export function serializeMemorySort(sorting: MemoryTableSorting) {
  const [firstSort] = sorting;
  if (!firstSort || !MEMORY_SORT_COLUMNS.has(firstSort.id)) {
    return undefined;
  }
  if (firstSort.id === "updatedAt" && firstSort.desc) {
    return undefined;
  }
  return `${firstSort.id}.${firstSort.desc ? "desc" : "asc"}`;
}
