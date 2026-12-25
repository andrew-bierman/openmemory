/**
 * What a value backed by a query can honestly show:
 * - `loading`: never resolved, but still can. Show a placeholder.
 * - `ready`: data is on hand (background refetches and later errors keep it).
 * - `error`: the request failed, or its `queryFn` turned a failure into `null`.
 * - `disabled`: the query will not run, e.g. nobody is signed in.
 */
export type LoadState = "disabled" | "error" | "loading" | "ready";

type QuerySnapshot = { data: unknown; isError: boolean };

/** `isAwaiting` comes from `useAwaitingData` (or `isUnresolved` below). */
export function toLoadState(
  query: QuerySnapshot,
  isAwaiting: boolean,
): LoadState {
  if (query.data !== undefined && query.data !== null) {
    return "ready";
  }
  if (query.isError || query.data === null) {
    return "error";
  }
  return isAwaiting ? "loading" : "disabled";
}

/** "Awaiting" rule for queries that are always enabled. */
export function isUnresolved(query: QuerySnapshot) {
  return query.data === undefined && !query.isError;
}

/**
 * State of a value read from `preferred`, else from `fallback`. It stays
 * `loading` until the preferred source settles, so the value cannot flip.
 */
export function withFallbackState(
  preferred: LoadState,
  fallback: LoadState,
): LoadState {
  return preferred === "ready" || preferred === "loading"
    ? preferred
    : fallback;
}
