import type {
  MemoryListSort,
  MemoryListStatus,
  MemoryPageQuery,
} from "@openmemory/client";
import type { SortingState } from "@tanstack/react-table";

export type MemoryTableSorting = SortingState;

export type MemoriesSearch = {
  memorySearch?: string;
  memorySort?: string;
  memoryStatus?: string;
  memoryType?: string;
  recallAsOf?: string;
  recallQuery?: string;
};

/** Rows per `GET /v1/memories` page in the Memories table. */
export const MEMORY_TABLE_PAGE_SIZE = 50;

/** Table column id -> server `sort` value. Other columns are not sortable. */
const SERVER_SORT_BY_COLUMN: Record<string, MemoryListSort> = {
  createdAt: "created",
  signals: "signals",
  type: "type",
  updatedAt: "updated",
};
export const SORTABLE_MEMORY_COLUMNS = new Set(
  Object.keys(SERVER_SORT_BY_COLUMN),
);

export const DEFAULT_MEMORY_STATUS: MemoryListStatus = "active";
export const MEMORY_STATUS_OPTIONS: ReadonlyArray<{
  label: string;
  value: MemoryListStatus;
}> = [
  { label: "Active", value: "active" },
  { label: "Superseded", value: "superseded" },
  { label: "Archived", value: "archived" },
  { label: "Forgotten", value: "forgotten" },
  { label: "All but forgotten", value: "historical" },
  { label: "Everything", value: "all" },
];
const MEMORY_STATUSES = new Set<string>(
  MEMORY_STATUS_OPTIONS.map((option) => option.value),
);

const DEFAULT_MEMORY_SORT: MemoryTableSorting = [
  { id: "updatedAt", desc: true },
];

export function parseTextParam(value: unknown) {
  return typeof value === "string" && value.trim() ? value : undefined;
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function parseDateParam(value: unknown) {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!ISO_DATE_RE.test(trimmed)) return undefined;
  const ms = Date.parse(`${trimmed}T00:00:00.000Z`);
  if (!Number.isFinite(ms)) return undefined;
  return new Date(ms).toISOString().slice(0, 10) === trimmed
    ? trimmed
    : undefined;
}

export function toAsOfIsoTimestamp(dateParam: string | undefined) {
  return dateParam ? `${dateParam}T23:59:59.999Z` : undefined;
}

export function parseFilterParam(value: unknown) {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed && trimmed !== "all" ? trimmed : undefined;
}

export function parseMemorySortParam(value: unknown) {
  if (typeof value !== "string") {
    return undefined;
  }
  const parts = value.split(".");
  if (parts.length !== 2) {
    return undefined;
  }
  const [columnId, direction] = parts;
  if (
    columnId &&
    SORTABLE_MEMORY_COLUMNS.has(columnId) &&
    (direction === "asc" || direction === "desc")
  ) {
    return `${columnId}.${direction}`;
  }
  return undefined;
}

/** `active` is the default, so it never appears in the URL. */
export function parseMemoryStatusParam(value: unknown) {
  return typeof value === "string" &&
    MEMORY_STATUSES.has(value) &&
    value !== DEFAULT_MEMORY_STATUS
    ? value
    : undefined;
}

export function validateMemoriesSearch(
  search: Record<string, unknown>,
): MemoriesSearch {
  return {
    memorySearch: parseTextParam(search.memorySearch),
    memorySort: parseMemorySortParam(search.memorySort),
    memoryStatus: parseMemoryStatusParam(search.memoryStatus),
    memoryType: parseFilterParam(search.memoryType),
    recallAsOf: parseDateParam(search.recallAsOf),
    recallQuery: parseTextParam(search.recallQuery),
  };
}

/** Keeps only the Memories search params (drops legacy/other-view keys). */
export function pickMemoriesSearch(search: MemoriesSearch): MemoriesSearch {
  return {
    memorySearch: search.memorySearch,
    memorySort: search.memorySort,
    memoryStatus: search.memoryStatus,
    memoryType: search.memoryType,
    recallAsOf: search.recallAsOf,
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
  if (!firstSort || !SORTABLE_MEMORY_COLUMNS.has(firstSort.id)) {
    return undefined;
  }
  if (firstSort.id === "updatedAt" && firstSort.desc) {
    return undefined;
  }
  return `${firstSort.id}.${firstSort.desc ? "desc" : "asc"}`;
}

/** The server query (minus `cursor`) for the table's URL filters and sort. */
export function toMemoryPageQuery(
  search: MemoriesSearch,
): Omit<MemoryPageQuery, "cursor"> {
  const [sort] = parseMemorySort(search.memorySort);
  const q = search.memorySearch?.trim();
  return {
    limit: MEMORY_TABLE_PAGE_SIZE,
    order: sort?.desc === false ? "asc" : "desc",
    q: q || undefined,
    sort: SERVER_SORT_BY_COLUMN[sort?.id ?? "updatedAt"] ?? "updated",
    status:
      (parseMemoryStatusParam(search.memoryStatus) as
        MemoryListStatus | undefined) ?? DEFAULT_MEMORY_STATUS,
    type: parseFilterParam(search.memoryType),
  };
}
