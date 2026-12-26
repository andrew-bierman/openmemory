import type { GraphEdge, Memory } from "@openmemory/client";
import { useCallback, useEffect, useMemo } from "react";
import { formatError } from "../../lib/format";
import { useLensGraphQuery } from "../lenses/lens-queries";
import { EMPTY_GRAPH_EDGES, EMPTY_MEMORIES } from "../workspace/query-keys";
import {
  type MemoryPageParams,
  useGraphEdgePagesQuery,
  useAwaitingData,
  useMemoryPages,
} from "../workspace/queries";
import { useWorkspace } from "../workspace/workspace-context";

/**
 * Newest-updated first, every status except forgotten (the Brain's
 * time-travel and "show superseded" toggles filter the rest client-side).
 * 200 is the API's page maximum.
 */
export const BRAIN_MEMORY_PAGE_QUERY: MemoryPageParams = {
  limit: 200,
  order: "desc",
  sort: "updated",
  status: "historical",
};

export type BrainGraphData = {
  edges: GraphEdge[];
  edgesLoading: boolean;
  edgesTotal: number | null;
  error: string | null;
  /** Memories pages remain on the server (whatever the cap). */
  hasMoreMemories: boolean;
  /** The first memory page has not resolved: show placeholders, not `0`. */
  isAwaitingMemories: boolean;
  isAwaitingEdges: boolean;
  isLoadingMemories: boolean;
  /** More pages will arrive without user action. */
  isStreaming: boolean;
  /** The lens holds more than its graph shows, which nothing can load. */
  lensTruncated: boolean;
  memories: Memory[];
  memoriesTotal: number;
  /** No page ever loaded (error or signed out), so counts are unknown. */
  memoriesUnavailable: boolean;
  /** The server counted without reading every row; a lens counts them all. */
  memoriesTotalIsEstimate: boolean;
  memoriesTotalIsLowerBound: boolean;
  retry: () => void;
};

/**
 * Loads the knowledge map progressively: the first page renders right away,
 * further memory pages stream in until `nodeCap` memories are loaded (all of
 * them for `Infinity`), and edge pages stream in until the last one. A lens
 * has its own graph, which comes in one read.
 */
export function useBrainGraphData(nodeCap: number): BrainGraphData {
  const all = useAllMemoriesGraph(nodeCap);
  const lens = useLensGraph();
  return useWorkspace().lensId === null ? all : lens;
}

function useLensGraph(): BrainGraphData {
  const query = useLensGraphQuery();
  const { data, refetch } = query;
  const isAwaiting = useAwaitingData()(query);
  const retry = useCallback(() => {
    void refetch();
  }, [refetch]);
  const memories = data?.memories ?? EMPTY_MEMORIES;
  const edges = data?.edges ?? EMPTY_GRAPH_EDGES;
  return {
    edges,
    edgesLoading: query.isFetching,
    edgesTotal: data ? edges.length : null,
    error: query.error ? formatError(query.error) : null,
    hasMoreMemories: false,
    isAwaitingEdges: isAwaiting,
    isAwaitingMemories: isAwaiting,
    isLoadingMemories: query.isFetching,
    isStreaming: false,
    lensTruncated: data?.truncated ?? false,
    memories,
    memoriesTotal: memories.length,
    memoriesTotalIsEstimate: false,
    memoriesTotalIsLowerBound: data?.truncated ?? false,
    memoriesUnavailable: !data,
    retry,
  };
}

function useAllMemoriesGraph(nodeCap: number): BrainGraphData {
  const enabled = useWorkspace().lensId === null;
  const memoryPages = useMemoryPages(BRAIN_MEMORY_PAGE_QUERY, { enabled });
  const edgePages = useGraphEdgePagesQuery({ enabled });
  const isAwaiting = useAwaitingData();
  const loadedCount = memoryPages.memories.length;
  const {
    fetchNextPage: fetchNextMemories,
    hasNextPage: hasMoreMemories,
    isError: memoriesFailed,
    isFetching: isFetchingMemories,
  } = memoryPages.query;
  useEffect(() => {
    if (
      enabled &&
      hasMoreMemories &&
      !isFetchingMemories &&
      !memoriesFailed &&
      loadedCount < nodeCap
    ) {
      void fetchNextMemories();
    }
  }, [
    enabled,
    fetchNextMemories,
    hasMoreMemories,
    isFetchingMemories,
    loadedCount,
    memoriesFailed,
    nodeCap,
  ]);
  const {
    data: edgeData,
    fetchNextPage: fetchNextEdges,
    hasNextPage: hasMoreEdges,
    isError: edgesFailed,
    isFetching: isFetchingEdges,
  } = edgePages;
  useEffect(() => {
    if (enabled && hasMoreEdges && !isFetchingEdges && !edgesFailed) {
      void fetchNextEdges();
    }
  }, [edgesFailed, enabled, fetchNextEdges, hasMoreEdges, isFetchingEdges]);
  const edges = useMemo(
    () => edgeData?.pages.flatMap((page) => page.items) ?? EMPTY_GRAPH_EDGES,
    [edgeData],
  );
  const { refetch: refetchMemories } = memoryPages.query;
  const { refetch: refetchEdges } = edgePages;
  // Resume where the stream stopped; only restart when nothing loaded.
  const retry = useCallback(() => {
    if (memoriesFailed) {
      void (hasMoreMemories ? fetchNextMemories() : refetchMemories());
    }
    if (edgesFailed) {
      void (hasMoreEdges ? fetchNextEdges() : refetchEdges());
    }
  }, [
    edgesFailed,
    fetchNextEdges,
    fetchNextMemories,
    hasMoreEdges,
    hasMoreMemories,
    memoriesFailed,
    refetchEdges,
    refetchMemories,
  ]);
  const edgesLoading = !edgesFailed && (isFetchingEdges || hasMoreEdges);
  const firstError = memoryPages.query.error ?? edgePages.error;
  return {
    edges,
    edgesLoading,
    edgesTotal:
      edgeData?.pages[0]?.totalEstimate ?? (edgeData ? edges.length : null),
    error: firstError ? formatError(firstError) : null,
    hasMoreMemories,
    isAwaitingEdges: isAwaiting(edgePages),
    isAwaitingMemories: isAwaiting(memoryPages.query),
    isLoadingMemories: isFetchingMemories,
    isStreaming:
      edgesLoading ||
      isFetchingMemories ||
      (hasMoreMemories && !memoriesFailed && loadedCount < nodeCap),
    lensTruncated: false,
    memories: memoryPages.memories,
    memoriesTotal: memoryPages.total,
    memoriesTotalIsEstimate: true,
    memoriesUnavailable: memoryPages.query.data === undefined,
    memoriesTotalIsLowerBound: memoryPages.totalIsLowerBound,
    retry,
  };
}
