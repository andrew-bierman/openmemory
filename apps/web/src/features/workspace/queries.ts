import type {
  DreamRun,
  Account,
  GraphEdge,
  GraphEdgePage,
  GraphStats,
  Memory,
  MemoryListStatus,
  MemoryPage,
  MemoryPageQuery,
} from "@openmemory/client";
import { MEMORY_TYPES } from "@openmemory/core";
import {
  useInfiniteQuery,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { useMemoryLabConfig } from "../../memory-lab-store";
import {
  LIVE_QUERY,
  LIVE_PAGED_QUERY,
  shouldRefreshPagesAfterStats,
} from "./live-queries";
import { mergeGraphEdges } from "./graph-edges";
import { summarizeMemoryPages } from "./memory-pages";
import {
  ACCOUNT_PREFIXES,
  EMPTY_GRAPH_EDGES,
  HISTORY_PREFIXES,
  isKeyInScope,
  LENS_PREFIXES,
  MEMORY_GRAPH_PREFIXES,
  OAUTH_PREFIXES,
  type QueryScope,
  type ReadScope,
  workspaceKeys,
} from "./query-keys";
import { useActiveLens } from "../lenses/lens-queries";
import { recallTuningFromConfig } from "../memories/recall-model";
import { useWorkspace } from "./workspace-context";

// Every `queryFn` forwards TanStack Query's `signal`, so leaving a route or
// changing a key aborts the in-flight request instead of letting it finish.

export type MemoryPageParams = Omit<MemoryPageQuery, "cursor">;

type MemoryPagesOptions = {
  enabled?: boolean;
  /** Read all memories, whichever lens is active. */
  ignoreLens?: boolean;
};

/**
 * Cursor-paged `GET /v1/memories` for one filter/sort combination. Pages
 * load on demand (`fetchNextPage`); nothing here walks the whole graph.
 */
export function useMemoryPagesQuery(
  query: MemoryPageParams,
  options?: MemoryPagesOptions,
) {
  const { api, canQueryTenant, lensId, readScope } = useWorkspace();
  const lens = options?.ignoreLens ? null : lensId;
  const scope: ReadScope = [{ ...readScope[0], lens }];
  return useInfiniteQuery({
    ...LIVE_PAGED_QUERY,
    enabled: canQueryTenant && (options?.enabled ?? true),
    getNextPageParam: (lastPage: MemoryPage) =>
      lastPage.nextCursor ?? undefined,
    initialPageParam: undefined as string | undefined,
    // Keep the previous rows on screen while a new filter's first page
    // loads, but never another identity's, sandbox's or lens's rows.
    placeholderData: (previous, previousQuery) =>
      previousQuery && isKeyInScope(previousQuery.queryKey, scope)
        ? previous
        : undefined,
    queryKey: workspaceKeys.memoryPages(scope, query),
    queryFn: ({ pageParam, signal }) =>
      api.listMemoriesPage(
        { ...query, cursor: pageParam, lens: lens ?? undefined },
        { signal },
      ),
  });
}

/** {@link useMemoryPagesQuery} plus its flattened, memoized rows. */
export function useMemoryPages(
  query: MemoryPageParams,
  options?: MemoryPagesOptions,
) {
  const pages = useMemoryPagesQuery(query, options);
  const summary = useMemo(() => summarizeMemoryPages(pages.data), [pages.data]);
  return { ...summary, query: pages };
}

/** Graph edges per page; the API clamps `limit` at 5000. */
export const GRAPH_EDGE_PAGE_SIZE = 5000;

/** Cursor pages of every visible edge; callers stream them in. */
export function useGraphEdgePagesQuery(options?: { enabled?: boolean }) {
  const { api, canQueryTenant, queryScope } = useWorkspace();
  return useInfiniteQuery({
    ...LIVE_PAGED_QUERY,
    enabled: canQueryTenant && (options?.enabled ?? true),
    getNextPageParam: (lastPage: GraphEdgePage) =>
      lastPage.nextCursor ?? undefined,
    initialPageParam: undefined as string | undefined,
    queryKey: workspaceKeys.graphEdgePages(queryScope),
    queryFn: ({ pageParam, signal }) =>
      api.listGraphEdgesPage(
        {
          cursor: pageParam,
          includeHistorical: true,
          limit: GRAPH_EDGE_PAGE_SIZE,
        },
        { signal },
      ),
  });
}

/** Memories created on or after `sinceDay` (UTC `YYYY-MM-DD`). */
export function useRecentMemoriesQuery(sinceDay: string) {
  const { api, canQueryTenant, queryScope } = useWorkspace();
  return useQuery({
    enabled: canQueryTenant,
    queryKey: workspaceKeys.recentMemories(queryScope, sinceDay),
    queryFn: async ({ signal }) => {
      const since = Date.parse(`${sinceDay}T00:00:00.000Z`);
      const recent: Memory[] = [];
      // Newest first, so stop at the first page that reaches past `since`.
      for await (const page of api.iterateMemoryPages(
        { limit: 200, order: "desc", sort: "created", status: "historical" },
        { signal },
      )) {
        for (const memory of page.items) {
          if (Date.parse(memory.createdAt) >= since) {
            recent.push(memory);
          }
        }
        const oldest = page.items.at(-1);
        if (!oldest || Date.parse(oldest.createdAt) < since) {
          break;
        }
      }
      return recent;
    },
  });
}

export type MemoryTypeCount = {
  count: number;
  isLowerBound: boolean;
  type: string;
};

/** Per-type counts from `totalEstimate` on `limit=1` pages, not full loads. */
export function useMemoryTypeCountsQuery(
  status: MemoryListStatus,
  options?: { enabled?: boolean },
) {
  const { api, canQueryTenant, queryScope } = useWorkspace();
  return useQuery({
    enabled: canQueryTenant && (options?.enabled ?? true),
    queryKey: workspaceKeys.memoryTypeCounts(queryScope, status),
    queryFn: ({ signal }) =>
      Promise.all(
        MEMORY_TYPES.map(async (type): Promise<MemoryTypeCount> => {
          const page = await api.listMemoriesPage(
            { limit: 1, status, type },
            { signal },
          );
          return {
            count: page.totalEstimate ?? page.items.length,
            isLowerBound: page.totalIsLowerBound ?? false,
            type,
          };
        }),
      ),
  });
}

/** Ids of every forgotten memory in the active graph. */
export function useForgottenMemoryIdsQuery(options?: { enabled?: boolean }) {
  const { api, canQueryTenant, queryScope } = useWorkspace();
  return useQuery({
    enabled: canQueryTenant && (options?.enabled ?? true),
    queryKey: workspaceKeys.forgottenMemoryIds(queryScope),
    queryFn: async ({ signal }) => {
      const ids: string[] = [];
      for await (const memory of api.iterateMemories(
        { limit: 200, status: "forgotten" },
        { signal },
      )) {
        ids.push(memory.id);
      }
      return ids;
    },
  });
}

/**
 * Resolves the memories on the far side of `neighbors`: ids found in `known`
 * are reused, the rest load one by one (sharing the `memory` query cache).
 */
export function useNeighborMemories(
  memoryId: string | undefined,
  neighbors: readonly GraphEdge[],
  known: readonly Memory[],
) {
  const { api, canQueryTenant, queryScope } = useWorkspace();
  const knownById = useMemo(
    () => new Map(known.map((memory) => [memory.id, memory])),
    [known],
  );
  const missingIds = useMemo(() => {
    const ids = new Set<string>();
    for (const edge of neighbors) {
      const relatedId =
        edge.sourceId === memoryId ? edge.targetId : edge.sourceId;
      if (relatedId !== memoryId && !knownById.has(relatedId)) {
        ids.add(relatedId);
      }
    }
    return [...ids];
  }, [knownById, memoryId, neighbors]);
  const fetched = useQueries({
    queries: missingIds.map((id) => ({
      enabled: canQueryTenant,
      queryKey: workspaceKeys.memory(queryScope, id),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        api.getMemory(id, { signal }),
      retry: false,
    })),
    combine: (results) =>
      results.flatMap((result) => (result.data ? [result.data] : [])),
  });
  return useMemo(() => {
    const related = neighbors.flatMap((edge) => {
      const relatedId =
        edge.sourceId === memoryId ? edge.targetId : edge.sourceId;
      const memory = knownById.get(relatedId);
      return memory ? [memory] : [];
    });
    return [...related, ...fetched];
  }, [fetched, knownById, memoryId, neighbors]);
}

export function useProfileQuery() {
  const { api, canQueryTenant, lensId, readScope } = useWorkspace();
  return useQuery({
    ...LIVE_QUERY,
    enabled: canQueryTenant,
    queryKey: workspaceKeys.profile(readScope),
    queryFn: ({ signal }) =>
      api.getProfile({ lens: lensId ?? undefined, signal }),
  });
}

export function useGraphStatsQuery() {
  const { api, canQueryTenant, queryScope } = useWorkspace();
  return useQuery({
    ...LIVE_QUERY,
    enabled: canQueryTenant,
    queryKey: workspaceKeys.graphStats(queryScope),
    queryFn: ({ signal }) => api.getGraphStats({ signal }),
  });
}

export function useGraphRelationshipsQuery() {
  const { api, canQueryTenant, queryScope } = useWorkspace();
  return useQuery({
    ...LIVE_QUERY,
    enabled: canQueryTenant,
    queryKey: workspaceKeys.graphRelationships(queryScope),
    queryFn: ({ signal }) => api.getGraphRelationships({ signal }),
  });
}

export function useMemoryQuery(memoryId: string | undefined) {
  const { api, canQueryTenant, queryScope } = useWorkspace();
  return useQuery({
    ...LIVE_QUERY,
    enabled: canQueryTenant && Boolean(memoryId),
    queryKey: workspaceKeys.memory(queryScope, memoryId),
    queryFn: ({ signal }) => api.getMemory(memoryId ?? "", { signal }),
  });
}

export function useNeighborsQuery(memoryId: string | undefined) {
  const { api, canQueryTenant, queryScope } = useWorkspace();
  return useQuery({
    ...LIVE_QUERY,
    enabled: canQueryTenant && Boolean(memoryId),
    queryKey: workspaceKeys.neighbors(queryScope, memoryId),
    queryFn: ({ signal }) => api.getNeighbors(memoryId ?? "", { signal }),
  });
}

/** Prefetches both memory detail and neighbor edges on hover/focus. */
export function usePrefetchMemory() {
  const { api, canQueryTenant, queryScope } = useWorkspace();
  const queryClient = useQueryClient();
  return useCallback(
    (memoryId: string | undefined) => {
      if (!canQueryTenant || !memoryId) {
        return;
      }
      void Promise.all([
        queryClient.prefetchQuery({
          ...LIVE_QUERY,
          queryKey: workspaceKeys.memory(queryScope, memoryId),
          queryFn: ({ signal }) => api.getMemory(memoryId, { signal }),
        }),
        queryClient.prefetchQuery({
          ...LIVE_QUERY,
          queryKey: workspaceKeys.neighbors(queryScope, memoryId),
          queryFn: ({ signal }) => api.getNeighbors(memoryId, { signal }),
        }),
      ]);
    },
    [api, canQueryTenant, queryClient, queryScope],
  );
}

export function useOAuthConnectionsQuery() {
  const { api, hasLoadedConnection, queryScope, sessionUser } = useWorkspace();
  return useQuery({
    ...LIVE_QUERY,
    enabled: hasLoadedConnection && Boolean(sessionUser),
    queryKey: workspaceKeys.oauthConnections(queryScope),
    queryFn: ({ signal }) => api.listOAuthConnections({ signal }),
  });
}

export function useOAuthClientsQuery() {
  const { api, hasLoadedConnection, queryScope, sessionUser } = useWorkspace();
  return useQuery({
    ...LIVE_QUERY,
    enabled: hasLoadedConnection && Boolean(sessionUser),
    queryKey: workspaceKeys.oauthClients(queryScope),
    queryFn: ({ signal }) => api.listOAuthClients({ signal }),
  });
}

export function useReadinessQuery() {
  const { api, canQueryTenant, queryScope } = useWorkspace();
  return useQuery({
    ...LIVE_QUERY,
    enabled: canQueryTenant,
    queryKey: workspaceKeys.readiness(queryScope),
    queryFn: ({ signal }) => api.getReadiness({ signal }),
  });
}

/** Dream runs per "Show more" step; the API only accepts a `limit`. */
export const DREAM_JOURNAL_PAGE_SIZE = 10;

export function useDreamRunsQuery(
  lens: string | null = null,
  limit: number = DREAM_JOURNAL_PAGE_SIZE,
) {
  const { api, canQueryTenant, queryScope } = useWorkspace();
  return useQuery({
    ...LIVE_QUERY,
    enabled: canQueryTenant,
    // A longer page may show the shorter one meanwhile, never another lens's.
    placeholderData: (previousData: DreamRun[] | undefined, previousQuery) =>
      previousQuery &&
      previousQuery.queryKey[2] === lens &&
      isKeyInScope(previousQuery.queryKey, queryScope)
        ? previousData
        : undefined,
    queryKey: workspaceKeys.dreamRuns(queryScope, lens, limit),
    queryFn: ({ signal }) =>
      api.listDreamRuns(limit, { lens: lens ?? undefined, signal }),
  });
}

export function useAccountQuery() {
  const { api, hasLoadedConnection, queryScope, sessionUser } = useWorkspace();
  return useQuery<Account | null>({
    ...LIVE_QUERY,
    enabled: hasLoadedConnection && Boolean(sessionUser),
    queryKey: workspaceKeys.account(queryScope),
    queryFn: ({ signal }) => api.getAccount({ signal }),
    // Quota usage changes with every write and recall; refetch on mount.
    staleTime: 0,
  });
}

export function useContextQuery(
  recallQuery: string | undefined,
  asOf?: string,
) {
  const { api, canQueryTenant, lensId, readScope } = useWorkspace();
  const { config } = useMemoryLabConfig();
  const limit = config.retrieval.resultLimit;
  const tuning = recallTuningFromConfig(config);
  const { isPending: isLensPending, lens, missing } = useActiveLens();
  // History brings back what a consolidated lens hides, so leave it out there.
  const includeHistorical =
    config.evolution.showSuperseded &&
    (lensId === null || (lens !== null && !lens.consolidated));
  return useQuery({
    // Recall is metered: wait for the lens rather than ask twice.
    enabled:
      canQueryTenant && Boolean(recallQuery) && !isLensPending && !missing,
    queryKey: workspaceKeys.context(
      readScope,
      recallQuery,
      limit,
      includeHistorical,
      tuning,
      asOf,
    ),
    queryFn: async ({ signal }) => {
      const result = await api.getContext(recallQuery ?? "", {
        ...(asOf ? { asOf } : {}),
        explain: true,
        includeHistorical,
        includeProfile: true,
        lens: lensId ?? undefined,
        limit,
        signal,
        tuning,
      });
      // Kept with the answer, so the trace never shows a setting changed since.
      return {
        ...result,
        asked: { asOf, includeHistorical, lensId, limit, tuning },
      };
    },
  });
}

/**
 * True while a query has never resolved but still can: covers the first
 * request and the hydration/session check before it starts. Signed-out
 * visitors (disabled forever) and failed queries are not "awaiting", so UI
 * never shows an endless skeleton. A real `0` only renders once this is false.
 */
export function useAwaitingData() {
  const { requiresHostedSignIn } = useWorkspace();
  const canStillLoad = !requiresHostedSignIn;
  return useCallback(
    (query: { data: unknown; isError: boolean }) =>
      canStillLoad && query.data === undefined && !query.isError,
    [canStillLoad],
  );
}

/** Graph edges merged with the selected memory's neighbors, de-duplicated. */
export function useMergedGraphEdges(
  graphEdges: GraphEdge[],
  memoryId: string | undefined,
) {
  const neighbors = useNeighborsQuery(memoryId).data ?? EMPTY_GRAPH_EDGES;
  return useMemo(
    () => mergeGraphEdges(graphEdges, neighbors),
    [graphEdges, neighbors],
  );
}

/**
 * Replaces the old manual "Refresh": graph stats refetch when the window
 * regains focus, and when a count moved (another tab, an MCP client) the
 * lists too expensive to refetch on every focus are invalidated once.
 */
export function useGraphFreshness() {
  const { api, queryScope } = useWorkspace();
  const queryClient = useQueryClient();
  // Observes the cache only; the routes that show stats do the fetching.
  const { data: stats, dataUpdatedAt } = useQuery({
    enabled: false,
    queryKey: workspaceKeys.graphStats(queryScope),
    queryFn: ({ signal }) => api.getGraphStats({ signal }),
  });
  const previous = useRef<{ scope: QueryScope; stats: GraphStats } | null>(
    null,
  );
  useEffect(() => {
    if (!stats) {
      return;
    }
    const last = previous.current;
    previous.current = { scope: queryScope, stats };
    // Structural sharing keeps `stats` identical when nothing changed.
    if (!last || last.scope !== queryScope || last.stats === stats) {
      return;
    }
    void queryClient.invalidateQueries({
      predicate: (query) =>
        isKeyInScope(query.queryKey, queryScope) &&
        shouldRefreshPagesAfterStats(query, dataUpdatedAt),
    });
  }, [dataUpdatedAt, queryClient, queryScope, stats]);
}

function prefixInvalidator(
  queryClient: ReturnType<typeof useQueryClient>,
  prefixes: readonly string[],
) {
  return Promise.all(
    prefixes.map((prefix) =>
      queryClient.invalidateQueries({ queryKey: ["openmemory", prefix] }),
    ),
  ).then(() => undefined);
}

/** Domain-scoped invalidators so mutations only refetch what they changed. */
export function useWorkspaceInvalidation() {
  const queryClient = useQueryClient();
  const { queryScope } = useWorkspace();
  // A lens changes no memory, so only reads through that lens are out of date.
  // Recall is metered: the one on screen must not run again for another lens.
  const invalidateLens = useCallback(
    async (lensId: string) => {
      const [scope] = queryScope;
      await Promise.all([
        prefixInvalidator(queryClient, LENS_PREFIXES),
        queryClient.invalidateQueries({
          predicate: ({ queryKey }) =>
            isKeyInScope(queryKey, [{ ...scope, lens: lensId }]),
        }),
      ]);
    },
    [queryClient, queryScope],
  );
  const invalidateMemoryGraph = useCallback(
    () => prefixInvalidator(queryClient, MEMORY_GRAPH_PREFIXES),
    [queryClient],
  );
  const invalidateOAuth = useCallback(
    () => prefixInvalidator(queryClient, OAUTH_PREFIXES),
    [queryClient],
  );
  const invalidateAccount = useCallback(
    () => prefixInvalidator(queryClient, ACCOUNT_PREFIXES),
    [queryClient],
  );
  const invalidateIndexHealth = useCallback(
    () => prefixInvalidator(queryClient, ["readiness", "graph-stats"]),
    [queryClient],
  );
  const invalidateHistory = useCallback(
    () => prefixInvalidator(queryClient, HISTORY_PREFIXES),
    [queryClient],
  );
  return useMemo(
    () => ({
      invalidateAccount,
      invalidateHistory,
      invalidateIndexHealth,
      invalidateLens,
      invalidateMemoryGraph,
      invalidateOAuth,
    }),
    [
      invalidateAccount,
      invalidateHistory,
      invalidateIndexHealth,
      invalidateLens,
      invalidateMemoryGraph,
      invalidateOAuth,
    ],
  );
}
