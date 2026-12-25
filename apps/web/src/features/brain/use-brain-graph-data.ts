import type { GraphEdge, Memory } from "@openmemory/client";
import { useCallback, useEffect, useMemo } from "react";
import { formatError } from "../../lib/format";
import { EMPTY_GRAPH_EDGES } from "../workspace/query-keys";
import {
  type MemoryPageParams,
  useGraphEdgePagesQuery,
  useAwaitingData,
  useMemoryPages,
} from "../workspace/queries";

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
  memories: Memory[];
  memoriesTotal: number;
  /** No page ever loaded (error or signed out), so counts are unknown. */
  memoriesUnavailable: boolean;
  memoriesTotalIsLowerBound: boolean;
  retry: () => void;
};

/**
 * Loads the knowledge map progressively: the first page renders right away,
 * further memory pages stream in until `nodeCap` memories are loaded (all of
 * them for `Infinity`), and edge pages stream in until the last one.
 */
export function useBrainGraphData(nodeCap: number): BrainGraphData {
  const memoryPages = useMemoryPages(BRAIN_MEMORY_PAGE_QUERY);
  const edgePages = useGraphEdgePagesQuery();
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
      hasMoreMemories &&
      !isFetchingMemories &&
      !memoriesFailed &&
      loadedCount < nodeCap
    ) {
      void fetchNextMemories();
    }
  }, [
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
    if (hasMoreEdges && !isFetchingEdges && !edgesFailed) {
      void fetchNextEdges();
    }
  }, [edgesFailed, fetchNextEdges, hasMoreEdges, isFetchingEdges]);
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
    memories: memoryPages.memories,
    memoriesTotal: memoryPages.total,
    memoriesUnavailable: memoryPages.query.data === undefined,
    memoriesTotalIsLowerBound: memoryPages.totalIsLowerBound,
    retry,
  };
}
