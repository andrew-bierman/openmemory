import { Card } from "@openmemory/ui";
import { Link, useNavigate } from "@tanstack/react-router";
import type { Updater } from "@tanstack/react-table";
import { Network, X } from "lucide-react";
import { useCallback, useEffect, useEffectEvent, useMemo, useRef } from "react";
import { getDashboardMetrics } from "../../dashboard-model";
import { formatError } from "../../lib/format";
import { ErrorBanner } from "../workspace/error-banner";
import type { LoadState } from "../workspace/load-state";
import {
  EMPTY_GRAPH_EDGES,
  EMPTY_OAUTH_CONNECTIONS,
} from "../workspace/query-keys";
import {
  useAccountQuery,
  useGraphStatsQuery,
  useMemoryPages,
  useMemoryQuery,
  useNeighborMemories,
  useNeighborsQuery,
  useOAuthConnectionsQuery,
  useProfileQuery,
  useReadinessQuery,
} from "../workspace/queries";
import {
  useSessionLoadState,
  useTenantLoadState,
} from "../workspace/use-load-state";
import { AnalyticsPanel } from "./analytics-panel";
import { MissingLensNotice } from "../lenses/lens-controls";
import { useActiveLens } from "../lenses/lens-queries";
import { useForgetMemories, useForgetMemory } from "./memory-actions";
import { MemoryDetail } from "./memory-detail";
import {
  adjacentMemoryId,
  resolveInspectorShortcut,
} from "./memory-table-keyboard";
import { MemoryMetricCards } from "./memory-metrics";
import { MemoryDataTable, type MemoryTablePaging } from "./memory-table";
import {
  DEFAULT_MEMORY_STATUS,
  type MemoriesSearch,
  type MemoryTableSorting,
  parseMemorySort,
  pickMemoriesSearch,
  serializeMemorySort,
  toMemoryPageQuery,
  validateMemoriesSearch,
} from "./memories-search";
import { OnboardingEmptyState } from "./onboarding-empty-state";
import {
  toggleAnalyticsLifecycleFilter,
  toggleAnalyticsTypeFilter,
} from "./overview-filter";
import { ContextAndProfile, RecallForm } from "./recall-panel";

const carryMemoriesSearch = (previous: Record<string, unknown>) =>
  validateMemoriesSearch(previous);

export type UpdateMemoriesSearch = (
  patch: Partial<MemoriesSearch>,
  options?: { replace?: boolean },
) => void;

function useMemoriesQueryError() {
  const errors = [
    useAccountQuery().error,
    useProfileQuery().error,
    useGraphStatsQuery().error,
  ];
  const first = errors.find(Boolean);
  return first ? formatError(first) : null;
}

/** The table's current server page (shared cache with the table itself). */
function useTablePages(search: MemoriesSearch) {
  const { memorySearch, memorySort, memoryStatus, memoryType } = search;
  const query = useMemo(
    () =>
      toMemoryPageQuery({ memorySearch, memorySort, memoryStatus, memoryType }),
    [memorySearch, memorySort, memoryStatus, memoryType],
  );
  return useMemoryPages(query);
}

const INSPECTOR_MESSAGES: Record<Exclude<LoadState, "ready">, string> = {
  disabled: "Sign in to view this memory.",
  error: "Couldn’t load this memory.",
  loading: "Loading memory…",
};

function MemoryInspector({
  memoryId,
  search,
}: Readonly<{ memoryId: string; search: MemoriesSearch }>) {
  const navigate = useNavigate();
  const loaded = useTablePages(search).memories;
  const memoryQuery = useMemoryQuery(memoryId);
  const neighborsQuery = useNeighborsQuery(memoryId);
  const neighbors = neighborsQuery.data ?? EMPTY_GRAPH_EDGES;
  const loadState = useTenantLoadState();
  const memoryState = loadState(memoryQuery);
  const neighborMemories = useNeighborMemories(memoryId, neighbors, loaded);
  const forget = useForgetMemory();
  const inspect = useCallback(
    (nextId: string) => {
      void navigate({
        params: { memoryId: nextId },
        resetScroll: false,
        search: pickMemoriesSearch(search),
        to: "/memories/$memoryId",
      });
    },
    [navigate, search],
  );
  const closeInspector = useCallback(() => {
    void navigate({
      resetScroll: false,
      search: pickMemoriesSearch(search),
      to: "/",
    });
  }, [navigate, search]);
  const onInspectorKey = useEffectEvent((event: KeyboardEvent) => {
    const shortcut = resolveInspectorShortcut(event);
    if (!shortcut) {
      return;
    }
    if (shortcut === "close") {
      closeInspector();
      return;
    }
    const nextId = adjacentMemoryId(loaded, memoryId, shortcut);
    if (nextId) {
      event.preventDefault();
      inspect(nextId);
    }
  });
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => onInspectorKey(event);
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
  return (
    <Card
      aria-label="Memory inspector"
      className="min-w-0 overflow-hidden p-4"
      data-testid="memory-inspector"
    >
      <div className="mb-3 flex items-center justify-between gap-2">
        <Link
          className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
          params={{ memoryId }}
          resetScroll
          to="/brain/$memoryId"
        >
          <Network aria-hidden="true" className="h-3.5 w-3.5" />
          Open in Brain
        </Link>
        <Link
          aria-label="Close memory inspector"
          className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          resetScroll={false}
          search={pickMemoriesSearch(search)}
          to="/"
        >
          <X aria-hidden="true" className="h-4 w-4" />
        </Link>
      </div>
      {memoryState !== "ready" ? (
        <p className="m-0 text-xs text-muted-foreground">
          {INSPECTOR_MESSAGES[memoryState]}
        </p>
      ) : (
        <MemoryDetail
          memories={neighborMemories}
          memory={memoryQuery.data ?? null}
          neighbors={neighbors}
          neighborsState={loadState(neighborsQuery)}
          onForget={forget}
          onInspect={inspect}
        />
      )}
    </Card>
  );
}

function hasActiveFilters(search: MemoriesSearch) {
  return Boolean(
    search.memorySearch?.trim() ||
    search.memoryType ||
    (search.memoryStatus && search.memoryStatus !== DEFAULT_MEMORY_STATUS),
  );
}

function MemoriesTableCard({
  search,
  updateSearch,
}: Readonly<{
  search: MemoriesSearch;
  updateSearch: UpdateMemoriesSearch;
}>) {
  const navigate = useNavigate();
  const sectionRef = useRef<HTMLElement | null>(null);
  const { memories, query, total, totalIsLowerBound } = useTablePages(search);
  const tableState = useTenantLoadState()(query);
  const { lensId, missing } = useActiveLens();
  const forget = useForgetMemory();
  const forgetMany = useForgetMemories();
  const sorting = useMemo(
    () => parseMemorySort(search.memorySort),
    [search.memorySort],
  );
  // New filters show a new result set: bring the top of the list (not the
  // page) back into view when the user has scrolled past it.
  const updateFilters = useCallback(
    (patch: Partial<MemoriesSearch>) => {
      const section = sectionRef.current;
      if (section && section.getBoundingClientRect().top < 0) {
        section.scrollIntoView({ block: "start" });
      }
      updateSearch(patch);
    },
    [updateSearch],
  );
  // Reads filters from the previous location so the callback (and the
  // table's memoized columns) stay stable while the user types.
  const inspect = useCallback(
    async (memoryId: string) => {
      await navigate({
        params: { memoryId },
        resetScroll: false,
        search: carryMemoriesSearch,
        to: "/memories/$memoryId",
      });
    },
    [navigate],
  );
  const updateFilter = useCallback(
    (value: string) =>
      updateFilters({ memorySearch: value.trim() ? value : undefined }),
    [updateFilters],
  );
  const updateType = useCallback(
    (value: string) =>
      updateFilters({ memoryType: value === "all" ? undefined : value }),
    [updateFilters],
  );
  const updateStatus = useCallback(
    (value: string) =>
      updateFilters({
        memoryStatus: value === DEFAULT_MEMORY_STATUS ? undefined : value,
      }),
    [updateFilters],
  );
  const updateSorting = useCallback(
    (updater: Updater<MemoryTableSorting>) => {
      const next = typeof updater === "function" ? updater(sorting) : updater;
      updateFilters({ memorySort: serializeMemorySort(next) });
    },
    [sorting, updateFilters],
  );
  const { fetchNextPage, refetch } = query;
  const loadMore = useCallback(() => {
    void fetchNextPage({ cancelRefetch: false });
  }, [fetchNextPage]);
  const retry = useCallback(() => {
    void refetch();
  }, [refetch]);
  const paging: MemoryTablePaging = {
    error: query.error ? formatError(query.error) : null,
    hasNextPage: query.hasNextPage,
    isFetchingNextPage: query.isFetchingNextPage,
    isLoading: tableState === "loading",
    isStale: query.isPlaceholderData,
    isUnavailable: tableState === "error",
    onLoadMore: loadMore,
    onRetry: retry,
    total,
    totalIsLowerBound,
  };
  const isUnfiltered = !hasActiveFilters(search);
  const isEmptyGraph =
    lensId === null &&
    query.isSuccess &&
    !query.isPlaceholderData &&
    total === 0 &&
    isUnfiltered;

  return (
    <section
      aria-labelledby="memory-records-title"
      className="panel min-w-0 scroll-mt-16"
      ref={sectionRef}
    >
      <h2 className="sr-only" id="memory-records-title">
        Memory records
      </h2>
      {missing ? (
        <MissingLensNotice />
      ) : isEmptyGraph || tableState === "disabled" ? (
        <OnboardingEmptyState />
      ) : (
        <MemoryDataTable
          emptyMessage={
            lensId !== null && isUnfiltered
              ? "This lens holds no memories yet."
              : "No memories match these filters."
          }
          filter={search.memorySearch ?? ""}
          memories={memories}
          onFilterChange={updateFilter}
          onForget={forget}
          onForgetMany={forgetMany}
          onInspect={inspect}
          onSortingChange={updateSorting}
          onStatusFilterChange={updateStatus}
          onTypeFilterChange={updateType}
          paging={paging}
          sorting={sorting}
          statusFilter={search.memoryStatus ?? DEFAULT_MEMORY_STATUS}
          typeFilter={search.memoryType ?? "all"}
        />
      )}
    </section>
  );
}

/**
 * Memories & Recall: KPIs, collapsible analytics, recall bar, the memory
 * table, and the Context/Profile sidebar. On `/memories/$memoryId` the
 * sidebar also shows the focused memory and its graph neighbors.
 */
export function MemoriesPage({
  search,
  selectedMemoryId,
  updateSearch,
}: Readonly<{
  search: MemoriesSearch;
  selectedMemoryId?: string;
  updateSearch: UpdateMemoriesSearch;
}>) {
  const tenantState = useTenantLoadState();
  const sessionState = useSessionLoadState();
  const statsQuery = useGraphStatsQuery();
  const oauthQuery = useOAuthConnectionsQuery();
  const readinessQuery = useReadinessQuery();
  const graphStats = statsQuery.data ?? null;
  const oauthConnections = oauthQuery.data ?? EMPTY_OAUTH_CONNECTIONS;
  const readiness = readinessQuery.data ?? null;
  const statsState = tenantState(statsQuery);
  const queryError = useMemoriesQueryError();
  const metrics = useMemo(
    () => getDashboardMetrics(graphStats, oauthConnections),
    [graphStats, oauthConnections],
  );
  const submitRecall = useCallback(
    (query: string, asOf?: string) =>
      updateSearch(
        {
          recallAsOf: asOf?.trim() || undefined,
          recallQuery: query.trim() || undefined,
        },
        { replace: false },
      ),
    [updateSearch],
  );
  const toggleAnalyticsType = useCallback(
    (type: string) =>
      updateSearch({
        memoryType: toggleAnalyticsTypeFilter(search.memoryType, type),
      }),
    [search.memoryType, updateSearch],
  );
  const toggleAnalyticsLifecycle = useCallback(
    (status: string) =>
      updateSearch({
        memoryStatus: toggleAnalyticsLifecycleFilter(
          search.memoryStatus,
          status,
        ),
      }),
    [search.memoryStatus, updateSearch],
  );
  const navigate = useNavigate();
  // Citation chips open the memory inspector without jumping the page.
  const inspectSource = useCallback(
    (memoryId: string) => {
      void navigate({
        params: { memoryId },
        resetScroll: false,
        search: carryMemoriesSearch,
        to: "/memories/$memoryId",
      });
    },
    [navigate],
  );

  return (
    <div className="flex min-w-0 flex-col gap-4">
      {queryError ? <ErrorBanner message={queryError} /> : null}
      <MemoryMetricCards
        metrics={metrics}
        oauthState={sessionState(oauthQuery)}
        statsState={statsState}
      />
      <AnalyticsPanel
        activeLifecycleFilter={search.memoryStatus}
        activeTypeFilter={search.memoryType}
        graphStats={graphStats}
        metrics={metrics}
        onSelectLifecycle={toggleAnalyticsLifecycle}
        onSelectType={toggleAnalyticsType}
        readiness={readiness}
        readinessState={tenantState(readinessQuery)}
        statsState={statsState}
      />
      <RecallForm
        initialAsOf={search.recallAsOf}
        initialQuery={search.recallQuery}
        key={`${search.recallQuery ?? ""}:${search.recallAsOf ?? ""}`}
        onSubmit={submitRecall}
      />
      <div className="grid min-w-0 grid-cols-1 items-start gap-4 xl:grid-cols-[minmax(0,1fr)_320px]">
        <MemoriesTableCard search={search} updateSearch={updateSearch} />
        <div className="flex min-w-0 flex-col gap-4">
          {selectedMemoryId ? (
            <MemoryInspector memoryId={selectedMemoryId} search={search} />
          ) : null}
          <ContextAndProfile
            onInspect={inspectSource}
            recallAsOf={search.recallAsOf}
            recallQuery={search.recallQuery}
            selectedMemoryId={selectedMemoryId}
          />
        </div>
      </div>
    </div>
  );
}
