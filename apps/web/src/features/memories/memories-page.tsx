import { Card } from "@openmemory/ui";
import { Link, useNavigate } from "@tanstack/react-router";
import type { Updater } from "@tanstack/react-table";
import { Network, X } from "lucide-react";
import { useCallback, useMemo } from "react";
import {
  MemoryDataTable,
  type MemoryTableSorting,
} from "../../dashboard-components";
import { getDashboardMetrics } from "../../dashboard-model";
import { formatError } from "../../lib/format";
import { ErrorBanner } from "../workspace/error-banner";
import {
  EMPTY_GRAPH_EDGES,
  EMPTY_MEMORIES,
  EMPTY_OAUTH_CONNECTIONS,
} from "../workspace/query-keys";
import {
  useAccountQuery,
  useGraphStatsQuery,
  useMemoriesQuery,
  useMemoryQuery,
  useNeighborsQuery,
  useOAuthConnectionsQuery,
  useProfileQuery,
  useReadinessQuery,
} from "../workspace/queries";
import { AnalyticsPanel } from "./analytics-panel";
import { useForgetMemory } from "./memory-actions";
import { MemoryDetail } from "./memory-detail";
import { MemoryMetricCards } from "./memory-metrics";
import {
  type MemoriesSearch,
  parseMemorySort,
  pickMemoriesSearch,
  serializeMemorySort,
  validateMemoriesSearch,
} from "./memories-search";
import { OnboardingEmptyState } from "./onboarding-empty-state";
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
    useMemoriesQuery().error,
    useProfileQuery().error,
    useGraphStatsQuery().error,
  ];
  const first = errors.find(Boolean);
  return first ? formatError(first) : null;
}

function MemoryInspector({
  memoryId,
  search,
}: Readonly<{ memoryId: string; search: MemoriesSearch }>) {
  const navigate = useNavigate();
  const memories = useMemoriesQuery().data ?? EMPTY_MEMORIES;
  const memoryQuery = useMemoryQuery(memoryId);
  const neighbors = useNeighborsQuery(memoryId).data ?? EMPTY_GRAPH_EDGES;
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
      {memoryQuery.isPending && memoryQuery.fetchStatus !== "idle" ? (
        <p className="m-0 text-xs text-muted-foreground">Loading memory…</p>
      ) : (
        <MemoryDetail
          memories={memories}
          memory={memoryQuery.data ?? null}
          neighbors={neighbors}
          onForget={forget}
          onInspect={inspect}
        />
      )}
    </Card>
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
  const memories = useMemoriesQuery().data ?? EMPTY_MEMORIES;
  const forget = useForgetMemory();
  const sorting = useMemo(
    () => parseMemorySort(search.memorySort),
    [search.memorySort],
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
      updateSearch({ memorySearch: value.trim() ? value : undefined }),
    [updateSearch],
  );
  const updateType = useCallback(
    (value: string) =>
      updateSearch({ memoryType: value === "all" ? undefined : value }),
    [updateSearch],
  );
  const updateSorting = useCallback(
    (updater: Updater<MemoryTableSorting>) => {
      const next = typeof updater === "function" ? updater(sorting) : updater;
      updateSearch({ memorySort: serializeMemorySort(next) });
    },
    [sorting, updateSearch],
  );

  return (
    <Card className="panel min-w-0 overflow-hidden p-4 sm:p-5">
      <div className="mb-3.5 flex items-center justify-between gap-2">
        <h2 className="text-base font-semibold tracking-tight text-foreground">
          Memories
        </h2>
      </div>
      {memories.length === 0 ? (
        <OnboardingEmptyState />
      ) : (
        <MemoryDataTable
          globalFilter={search.memorySearch ?? ""}
          memories={memories}
          onForget={forget}
          onGlobalFilterChange={updateFilter}
          onInspect={inspect}
          onSortingChange={updateSorting}
          onTypeFilterChange={updateType}
          sorting={sorting}
          typeFilter={search.memoryType ?? "all"}
        />
      )}
    </Card>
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
  const memories = useMemoriesQuery().data ?? EMPTY_MEMORIES;
  const graphStats = useGraphStatsQuery().data ?? null;
  const oauthConnections =
    useOAuthConnectionsQuery().data ?? EMPTY_OAUTH_CONNECTIONS;
  const readiness = useReadinessQuery().data ?? null;
  const queryError = useMemoriesQueryError();
  const metrics = useMemo(
    () => getDashboardMetrics(memories, graphStats, oauthConnections),
    [graphStats, memories, oauthConnections],
  );
  const submitRecall = useCallback(
    (query: string) =>
      updateSearch(
        { recallQuery: query.trim() || undefined },
        { replace: false },
      ),
    [updateSearch],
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
      <MemoryMetricCards metrics={metrics} />
      <AnalyticsPanel
        memories={memories}
        metrics={metrics}
        readiness={readiness}
      />
      <RecallForm
        initialQuery={search.recallQuery}
        key={search.recallQuery ?? ""}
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
            recallQuery={search.recallQuery}
            selectedMemoryId={selectedMemoryId}
          />
        </div>
      </div>
    </div>
  );
}
