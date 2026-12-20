import type { GraphEdge, Memory } from "@openmemory/client";
import { useEffect, useMemo } from "react";
import { formatError } from "../../lib/format";
import { EMPTY_GRAPH_EDGES } from "../workspace/query-keys";
import {
  type MemoryPageParams,
  useGraphEdgePagesQuery,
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
  hasMoreMemories: boolean;
  isLoadingMemories: boolean;
  memories: Memory[];
  memoriesTotal: number;
  memoriesTotalIsLowerBound: boolean;
};

/**
 * Loads the knowledge map progressively: the first page renders right away,
 * further memory pages stream in until `nodeCap` memories are loaded (all of
 * them for `Infinity`), and edge pages stream in until the last one.
 */
export function useBrainGraphData(nodeCap: number): BrainGraphData {
  const memoryPages = useMemoryPages(BRAIN_MEMORY_PAGE_QUERY);
  const edgePages = useGraphEdgePagesQuery();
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
  const firstError = memoryPages.query.error ?? edgePages.error;
  return {
    edges,
    edgesLoading: isFetchingEdges || Boolean(hasMoreEdges),
    edgesTotal: edgeData?.pages[0]?.totalEstimate ?? null,
    error: firstError ? formatError(firstError) : null,
    hasMoreMemories,
    isLoadingMemories: isFetchingMemories,
    memories: memoryPages.memories,
    memoriesTotal: memoryPages.total,
    memoriesTotalIsLowerBound: memoryPages.totalIsLowerBound,
  };
}
