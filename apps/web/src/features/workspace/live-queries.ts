import { focusManager } from "@tanstack/react-query";

/**
 * Opt-in for cheap reads that should follow changes made elsewhere (another
 * tab, an MCP client). Refetch-on-focus stays off by default because recall
 * is metered, previews are expensive, and some lists span many requests.
 * `staleTime` still applies, so rapid window switching does not refetch.
 */
export const LIVE_QUERY = { refetchOnWindowFocus: true } as const;

/** An infinite query refetches every loaded page, so cap what focus may do. */
export const MAX_FOCUS_REFETCH_PAGES = 5;

type PagedQueryState = { state: { data?: unknown } };

function loadedPageCount(query: PagedQueryState) {
  const data = query.state.data;
  return typeof data === "object" &&
    data !== null &&
    "pages" in data &&
    Array.isArray(data.pages)
    ? data.pages.length
    : 0;
}

/** Short lists follow focus; long ones wait for `useGraphFreshness`. */
export const LIVE_PAGED_QUERY = {
  refetchOnWindowFocus: (query: PagedQueryState) =>
    loadedPageCount(query) <= MAX_FOCUS_REFETCH_PAGES,
};

/**
 * Whether a memory/edge list should reload after graph stats changed at
 * `statsUpdatedAt`: only settled lists that are older than the new stats, so
 * a mutation that already refetches them does not trigger a second load.
 */
export function shouldRefreshPagesAfterStats(
  query: {
    queryKey: readonly unknown[];
    state: { data?: unknown; dataUpdatedAt: number; fetchStatus: string };
  },
  statsUpdatedAt: number,
) {
  const [root, domain] = query.queryKey;
  return (
    root === "openmemory" &&
    (domain === "memories" ||
      domain === "graph-edges" ||
      domain === "lens-graph") &&
    query.state.data !== undefined &&
    query.state.fetchStatus === "idle" &&
    query.state.dataUpdatedAt < statsUpdatedAt
  );
}

/**
 * TanStack Query only listens for `visibilitychange`, which never fires when
 * the dashboard sits beside a terminal or editor. Also treat window `focus`
 * as focus.
 */
export function listenForWindowFocus() {
  focusManager.setEventListener((onFocus) => {
    if (typeof window === "undefined") {
      return;
    }
    const listener = () => onFocus();
    window.addEventListener("visibilitychange", listener, false);
    window.addEventListener("focus", listener, false);
    return () => {
      window.removeEventListener("visibilitychange", listener);
      window.removeEventListener("focus", listener);
    };
  });
}
