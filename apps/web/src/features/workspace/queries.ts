import type { Account, GraphEdge } from "@openmemory/client";
import {
  keepPreviousData,
  useIsFetching,
  useIsMutating,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import { useMemoryLabConfig } from "../../memory-lab-store";
import {
  ACCOUNT_PREFIXES,
  EMPTY_GRAPH_EDGES,
  HISTORY_PREFIXES,
  MEMORY_GRAPH_PREFIXES,
  OAUTH_PREFIXES,
  workspaceKeys,
} from "./query-keys";
import { useWorkspace } from "./workspace-context";

// Every `queryFn` forwards TanStack Query's `signal`, so leaving a route or
// changing a key aborts the in-flight request instead of letting it finish.

export function useMemoriesQuery() {
  const { api, canQueryTenant, queryScope } = useWorkspace();
  return useQuery({
    enabled: canQueryTenant,
    queryKey: workspaceKeys.memories(queryScope),
    queryFn: ({ signal }) => api.listAllMemories({ signal }),
  });
}

export function useProfileQuery() {
  const { api, canQueryTenant, queryScope } = useWorkspace();
  return useQuery({
    enabled: canQueryTenant,
    queryKey: workspaceKeys.profile(queryScope),
    queryFn: ({ signal }) => api.getProfile({ signal }),
  });
}

export function useGraphStatsQuery() {
  const { api, canQueryTenant, queryScope } = useWorkspace();
  return useQuery({
    enabled: canQueryTenant,
    queryKey: workspaceKeys.graphStats(queryScope),
    queryFn: ({ signal }) => api.getGraphStats({ signal }),
  });
}

export function useGraphRelationshipsQuery() {
  const { api, canQueryTenant, queryScope } = useWorkspace();
  return useQuery({
    enabled: canQueryTenant,
    queryKey: workspaceKeys.graphRelationships(queryScope),
    queryFn: ({ signal }) => api.getGraphRelationships({ signal }),
  });
}

export function useGraphEdgesQuery() {
  const { api, canQueryTenant, queryScope } = useWorkspace();
  return useQuery({
    enabled: canQueryTenant,
    queryKey: workspaceKeys.graphEdges(queryScope),
    queryFn: ({ signal }) => api.listAllGraphEdges({ signal }),
  });
}

export function useMemoryQuery(memoryId: string | undefined) {
  const { api, canQueryTenant, queryScope } = useWorkspace();
  return useQuery({
    enabled: canQueryTenant && Boolean(memoryId),
    queryKey: workspaceKeys.memory(queryScope, memoryId),
    queryFn: ({ signal }) => api.getMemory(memoryId ?? "", { signal }),
  });
}

export function useNeighborsQuery(memoryId: string | undefined) {
  const { api, canQueryTenant, queryScope } = useWorkspace();
  return useQuery({
    enabled: canQueryTenant && Boolean(memoryId),
    queryKey: workspaceKeys.neighbors(queryScope, memoryId),
    queryFn: ({ signal }) => api.getNeighbors(memoryId ?? "", { signal }),
  });
}

export function useOAuthConnectionsQuery() {
  const { api, hasLoadedConnection, queryScope, sessionUser } = useWorkspace();
  return useQuery({
    enabled: hasLoadedConnection && Boolean(sessionUser),
    queryKey: workspaceKeys.oauthConnections(queryScope),
    queryFn: ({ signal }) =>
      api.listOAuthConnections({ signal }).catch(() => []),
  });
}

export function useOAuthClientsQuery() {
  const { api, hasLoadedConnection, queryScope, sessionUser } = useWorkspace();
  return useQuery({
    enabled: hasLoadedConnection && Boolean(sessionUser),
    queryKey: workspaceKeys.oauthClients(queryScope),
    queryFn: ({ signal }) => api.listOAuthClients({ signal }).catch(() => []),
  });
}

export function useReadinessQuery() {
  const { api, canQueryTenant, queryScope } = useWorkspace();
  return useQuery({
    enabled: canQueryTenant,
    queryKey: workspaceKeys.readiness(queryScope),
    queryFn: ({ signal }) => api.getReadiness({ signal }).catch(() => null),
  });
}

/** Dream runs per "Show more" step; the API only accepts a `limit`. */
export const DREAM_JOURNAL_PAGE_SIZE = 10;

export function useDreamRunsQuery(limit: number = DREAM_JOURNAL_PAGE_SIZE) {
  const { api, canQueryTenant, queryScope } = useWorkspace();
  return useQuery({
    enabled: canQueryTenant,
    placeholderData: keepPreviousData,
    // The limit sits after the scope, so `["openmemory", "dream-runs"]`
    // prefix invalidation still covers every page size.
    queryKey: [...workspaceKeys.dreamRuns(queryScope), limit] as const,
    queryFn: ({ signal }) => api.listDreamRuns(limit, { signal }),
  });
}

export function useAccountQuery() {
  const { api, hasLoadedConnection, queryScope, sessionUser } = useWorkspace();
  return useQuery<Account | null>({
    enabled: hasLoadedConnection && Boolean(sessionUser),
    queryKey: workspaceKeys.account(queryScope),
    queryFn: ({ signal }) => api.getAccount({ signal }),
    // Quota usage changes with every write and recall; refetch on mount.
    staleTime: 0,
  });
}

export function useContextQuery(recallQuery: string | undefined) {
  const { api, canQueryTenant, queryScope } = useWorkspace();
  const { config } = useMemoryLabConfig();
  const limit = config.retrieval.resultLimit;
  const includeHistorical = config.evolution.showSuperseded;
  return useQuery({
    enabled: canQueryTenant && Boolean(recallQuery),
    queryKey: workspaceKeys.context(
      queryScope,
      recallQuery,
      limit,
      includeHistorical,
    ),
    queryFn: ({ signal }) =>
      api.getContext(recallQuery ?? "", {
        includeHistorical,
        includeProfile: true,
        limit,
        signal,
      }),
  });
}

/** Graph edges merged with the selected memory's neighbors, de-duplicated. */
export function useMergedGraphEdges(memoryId: string | undefined) {
  const graphEdges = useGraphEdgesQuery().data ?? EMPTY_GRAPH_EDGES;
  const neighbors = useNeighborsQuery(memoryId).data ?? EMPTY_GRAPH_EDGES;
  return useMemo(() => {
    if (graphEdges.length === 0) {
      return neighbors;
    }
    if (neighbors.length === 0) {
      return graphEdges;
    }
    const merged: GraphEdge[] = [];
    const seen = new Set<string>();
    for (const edge of [...graphEdges, ...neighbors]) {
      const key = `${edge.sourceId}:${edge.relationship}:${edge.targetId}`;
      if (!seen.has(key)) {
        seen.add(key);
        merged.push(edge);
      }
    }
    return merged;
  }, [graphEdges, neighbors]);
}

/** True while any workspace query refetches or any mutation is in flight. */
export function useWorkspaceBusy() {
  const fetching = useIsFetching({ queryKey: ["openmemory"] });
  const mutating = useIsMutating();
  return fetching + mutating > 0;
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
  const invalidateAll = useCallback(
    () => queryClient.invalidateQueries({ queryKey: ["openmemory"] }),
    [queryClient],
  );
  return useMemo(
    () => ({
      invalidateAccount,
      invalidateAll,
      invalidateHistory,
      invalidateIndexHealth,
      invalidateMemoryGraph,
      invalidateOAuth,
    }),
    [
      invalidateAccount,
      invalidateAll,
      invalidateHistory,
      invalidateIndexHealth,
      invalidateMemoryGraph,
      invalidateOAuth,
    ],
  );
}
