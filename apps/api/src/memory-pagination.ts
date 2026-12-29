import {
  GRAPH_EDGE_PAGE_DEFAULT_LIMIT,
  GRAPH_EDGE_PAGE_MAX_LIMIT,
  GRAPH_NEIGHBOR_DEFAULT_LIMIT,
  GRAPH_NEIGHBOR_MAX_LIMIT,
  MEMORY_LIST_ORDERS,
  MEMORY_LIST_SORTS,
  MEMORY_LIST_STATUSES,
  MEMORY_PAGE_DEFAULT_LIMIT,
  MEMORY_PAGE_MAX_LIMIT,
  MEMORY_SEARCH_MAX_CHARS,
  MEMORY_TYPES,
  type MemoryListOrder,
  type MemoryListSort,
  type MemoryListStatus,
  type MemoryType,
} from "@openmemory/core";

// Keyset ("seek") pagination for memory and edge listings. Cursors are opaque
// to callers: base64url JSON plus a checksum. A cursor only positions a scan
// inside the caller's own tenant graph, so it carries no secret, but it is
// bound to the filters that produced it and any edit is rejected with 400.

const CURSOR_VERSION = 1;
// Fits an edge cursor holding two 200-character ids outside ASCII.
const MAX_CURSOR_LENGTH = 4096;
const MAX_ID_LENGTH = 200;
const MAX_SORT_VALUE_LENGTH = 64;
const MAX_TAG_LENGTH = 80;

/** Query params that opt `GET /v1/memories` into the `{ items, nextCursor }` page shape. */
const MEMORY_PAGE_PARAMS = [
  "cursor",
  "q",
  "type",
  "status",
  "sort",
  "order",
  "tag",
  "lens",
] as const;

export type RawQuery = Record<string, string | undefined>;

export type MemoryPageFilters = {
  q?: string;
  type?: MemoryType;
  status: MemoryListStatus;
  sort: MemoryListSort;
  order: MemoryListOrder;
  tag?: string;
  /** List only what this lens shows. Kept as sent, so a blank id is unknown. */
  lens?: string;
};

export type MemoryPageAfter = { key: string | number; id: string };

export type MemoryPageRequest = MemoryPageFilters & {
  limit: number;
  after?: MemoryPageAfter;
  /** Filter fingerprint the next cursor is bound to. */
  fingerprint: string;
};

export type EdgePageAfter = {
  sourceId: string;
  relationship: string;
  targetId: string;
};

export type EdgePageRequest = {
  limit: number;
  includeHistorical: boolean;
  after?: EdgePageAfter;
  fingerprint: string;
};

export type PageParseError = {
  error: "invalid_memory_query" | "invalid_cursor";
  message: string;
};

type ParseResult<T> =
  { ok: true; value: T } | { ok: false; error: PageParseError };

const invalidQuery = (message: string): ParseResult<never> => ({
  ok: false,
  error: { error: "invalid_memory_query", message },
});

const invalidCursor = (
  message = "The cursor is malformed, was edited, or belongs to a different query. Restart from the first page.",
): ParseResult<never> => ({
  ok: false,
  error: { error: "invalid_cursor", message },
});

/**
 * True when the request asks for the page envelope: `format=page` or any of
 * the filter/cursor params. Requests with only `limit`/`offset`/
 * `includeHistorical` keep the legacy bare-array response.
 */
export function wantsMemoryPage(query: RawQuery) {
  if (query.format === "page") return true;
  return MEMORY_PAGE_PARAMS.some((param) => query[param] !== undefined);
}

export function wantsEdgePage(query: RawQuery) {
  return query.format === "page" || query.cursor !== undefined;
}

function parseLimit(
  value: string | undefined,
  fallback: number,
  max: number,
): ParseResult<number> {
  if (value === undefined || value.trim() === "") {
    return { ok: true, value: fallback };
  }
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed) || /^0+$/.test(trimmed)) {
    return invalidQuery("limit must be a positive integer.");
  }
  const parsed = Number(trimmed);
  // Values above the maximum are clamped, not rejected; nextCursor continues.
  // Decimal strings beyond Number.MAX_SAFE_INTEGER (or Infinity) clamp to max.
  return {
    ok: true,
    value: Number.isFinite(parsed) ? Math.min(parsed, max) : max,
  };
}

function parseEnum<const T extends readonly string[]>(
  name: string,
  value: string | undefined,
  allowed: T,
  fallback: T[number],
): ParseResult<T[number]> {
  if (value === undefined || value === "") {
    return { ok: true, value: fallback };
  }
  if (!(allowed as readonly string[]).includes(value)) {
    return invalidQuery(`${name} must be one of: ${allowed.join(", ")}.`);
  }
  return { ok: true, value: value as T[number] };
}

/**
 * `scope` is the resolved tenant id (a sandbox has its own), so a cursor
 * issued for one graph is rejected on another instead of silently
 * positioning a scan there.
 */
export function parseMemoryPageQuery(
  query: RawQuery,
  scope: string,
): ParseResult<MemoryPageRequest> {
  if (query.offset !== undefined) {
    return invalidQuery(
      "offset is not supported with cursor pagination. Use the nextCursor from the previous page.",
    );
  }
  const limit = parseLimit(
    query.limit,
    MEMORY_PAGE_DEFAULT_LIMIT,
    MEMORY_PAGE_MAX_LIMIT,
  );
  if (!limit.ok) return limit;

  const legacyStatus =
    query.includeHistorical === "true" ? "historical" : "active";
  const status = parseEnum(
    "status",
    query.status,
    MEMORY_LIST_STATUSES,
    legacyStatus,
  );
  if (!status.ok) return status;
  const sort = parseEnum("sort", query.sort, MEMORY_LIST_SORTS, "updated");
  if (!sort.ok) return sort;
  const order = parseEnum("order", query.order, MEMORY_LIST_ORDERS, "desc");
  if (!order.ok) return order;

  let type: MemoryType | undefined;
  if (query.type !== undefined && query.type !== "" && query.type !== "all") {
    if (!(MEMORY_TYPES as readonly string[]).includes(query.type)) {
      return invalidQuery(`type must be one of: ${MEMORY_TYPES.join(", ")}.`);
    }
    type = query.type as MemoryType;
  }

  const q = query.q?.trim() ? query.q.trim() : undefined;
  if (q !== undefined && q.length > MEMORY_SEARCH_MAX_CHARS) {
    return invalidQuery(
      `q must be at most ${MEMORY_SEARCH_MAX_CHARS} characters.`,
    );
  }
  // FTS5 reads the search phrase as a C string and fails on a NUL.
  if (q?.includes("\0")) {
    return invalidQuery("q must not contain NUL characters.");
  }
  const tag = query.tag?.trim() ? query.tag.trim() : undefined;
  if (tag !== undefined && tag.length > MAX_TAG_LENGTH) {
    return invalidQuery(`tag must be at most ${MAX_TAG_LENGTH} characters.`);
  }
  if (tag?.includes("\0")) {
    return invalidQuery("tag must not contain NUL characters.");
  }

  const filters: MemoryPageFilters = {
    q,
    type,
    status: status.value,
    sort: sort.value,
    order: order.value,
    tag,
    lens: query.lens,
  };
  const fingerprint = memoryFilterFingerprint(scope, filters);
  const request: MemoryPageRequest = {
    ...filters,
    limit: limit.value,
    fingerprint,
  };

  if (query.cursor !== undefined) {
    const decoded = decodeCursor(query.cursor);
    if (!decoded || decoded.k !== "m" || decoded.f !== fingerprint) {
      return invalidCursor();
    }
    const after = parseMemoryAfter(decoded.a, filters.sort);
    if (!after) return invalidCursor();
    request.after = after;
  }

  return { ok: true, value: request };
}

export function parseEdgePageQuery(
  query: RawQuery,
  scope: string,
): ParseResult<EdgePageRequest> {
  if (query.offset !== undefined) {
    return invalidQuery(
      "offset is not supported with cursor pagination. Use the nextCursor from the previous page.",
    );
  }
  const limit = parseLimit(
    query.limit,
    GRAPH_EDGE_PAGE_DEFAULT_LIMIT,
    GRAPH_EDGE_PAGE_MAX_LIMIT,
  );
  if (!limit.ok) return limit;
  const includeHistorical = query.includeHistorical === "true";
  const fingerprint = hashString(
    JSON.stringify(["edges", scope, includeHistorical]),
  );
  const request: EdgePageRequest = {
    limit: limit.value,
    includeHistorical,
    fingerprint,
  };
  if (query.cursor !== undefined) {
    const decoded = decodeCursor(query.cursor);
    if (!decoded || decoded.k !== "e" || decoded.f !== fingerprint) {
      return invalidCursor();
    }
    const after = parseEdgeAfter(decoded.a);
    if (!after) return invalidCursor();
    request.after = after;
  }
  return { ok: true, value: request };
}

export function parseNeighborLimit(query: RawQuery): ParseResult<number> {
  return parseLimit(
    query.limit,
    GRAPH_NEIGHBOR_DEFAULT_LIMIT,
    GRAPH_NEIGHBOR_MAX_LIMIT,
  );
}

export function memoryFilterFingerprint(
  scope: string,
  filters: MemoryPageFilters,
) {
  return hashString(
    JSON.stringify([
      "memories",
      scope,
      filters.sort,
      filters.order,
      filters.status,
      filters.type ?? null,
      filters.tag ?? null,
      filters.q ?? null,
      ...(filters.lens === undefined ? [] : [filters.lens]),
    ]),
  );
}

export function encodeMemoryCursor(
  fingerprint: string,
  after: MemoryPageAfter,
) {
  return encodeCursor({ k: "m", f: fingerprint, a: [after.key, after.id] });
}

export function encodeEdgeCursor(fingerprint: string, after: EdgePageAfter) {
  return encodeCursor({
    k: "e",
    f: fingerprint,
    a: [after.sourceId, after.relationship, after.targetId],
  });
}

type CursorPayload = { k: "m" | "e"; f: string; a: unknown[] };

function encodeCursor(payload: CursorPayload) {
  const json = JSON.stringify({ v: CURSOR_VERSION, ...payload });
  return `${toBase64Url(json)}.${hashString(json)}`;
}

function decodeCursor(cursor: string): CursorPayload | undefined {
  if (cursor.length === 0 || cursor.length > MAX_CURSOR_LENGTH) {
    return undefined;
  }
  const separator = cursor.lastIndexOf(".");
  if (separator <= 0) return undefined;
  const body = cursor.slice(0, separator);
  const checksum = cursor.slice(separator + 1);
  let json: string;
  try {
    json = fromBase64Url(body);
  } catch {
    return undefined;
  }
  if (hashString(json) !== checksum) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return undefined;
  }
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    !("v" in parsed) ||
    parsed.v !== CURSOR_VERSION ||
    !("k" in parsed) ||
    (parsed.k !== "m" && parsed.k !== "e") ||
    !("f" in parsed) ||
    typeof parsed.f !== "string" ||
    !("a" in parsed) ||
    !Array.isArray(parsed.a)
  ) {
    return undefined;
  }
  return { k: parsed.k, f: parsed.f, a: parsed.a };
}

const isBoundedString = (value: unknown, max: number): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= max;

function parseMemoryAfter(
  tuple: unknown[],
  sort: MemoryListSort,
): MemoryPageAfter | undefined {
  if (tuple.length !== 2) return undefined;
  const [key, id] = tuple;
  if (!isBoundedString(id, MAX_ID_LENGTH)) return undefined;
  if (sort === "signals") {
    if (typeof key !== "number" || !Number.isSafeInteger(key) || key < 0) {
      return undefined;
    }
    return { key, id };
  }
  if (!isBoundedString(key, MAX_SORT_VALUE_LENGTH)) return undefined;
  return { key, id };
}

function parseEdgeAfter(tuple: unknown[]): EdgePageAfter | undefined {
  if (tuple.length !== 3) return undefined;
  const [sourceId, relationship, targetId] = tuple;
  if (
    !isBoundedString(sourceId, MAX_ID_LENGTH) ||
    !isBoundedString(relationship, MAX_TAG_LENGTH) ||
    !isBoundedString(targetId, MAX_ID_LENGTH)
  ) {
    return undefined;
  }
  return { sourceId, relationship, targetId };
}

/** FNV-1a 32-bit, base36. Detects edits; it is not a secret signature. */
function hashString(value: string) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

function toBase64Url(value: string) {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function fromBase64Url(value: string) {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error("invalid base64url");
  const padded = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(padded + "=".repeat((4 - (padded.length % 4)) % 4));
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

/** Quotes a string as one FTS5 phrase; on a trigram table this is a substring match. */
export function trigramPhrase(value: string) {
  return `"${value.replace(/"/g, '""')}"`;
}
