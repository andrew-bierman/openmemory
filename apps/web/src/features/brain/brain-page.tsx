import type { Memory } from "@openmemory/client";
import {
  Button,
  Card,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  Skeleton,
} from "@openmemory/ui";
import { BarChart3, ChevronDown } from "lucide-react";
import { useNavigate } from "@tanstack/react-router";
import { lazy, Suspense, useCallback, useMemo } from "react";
import { KnowledgeMap } from "../../dashboard-components";
import { getDashboardMetrics } from "../../dashboard-model";
import { useMemoryLabConfig } from "../../memory-lab-store";
import { AllMemoriesNote, MissingLensNotice } from "../lenses/lens-controls";
import { useActiveLens } from "../lenses/lens-queries";
import {
  useForgetMemory,
  useReinforceMemory,
} from "../memories/memory-actions";
import { MemoryDetail } from "../memories/memory-detail";
import {
  EMPTY_GRAPH_EDGES,
  EMPTY_OAUTH_CONNECTIONS,
  EMPTY_RELATIONSHIPS,
} from "../workspace/query-keys";
import { useTenantLoadState } from "../workspace/use-load-state";
import { useWorkspace } from "../workspace/workspace-context";
import {
  useAwaitingData,
  useGraphRelationshipsQuery,
  useGraphStatsQuery,
  useMemoryQuery,
  useMergedGraphEdges,
  useNeighborMemories,
  useNeighborsQuery,
  useOAuthConnectionsQuery,
  usePrefetchMemory,
} from "../workspace/queries";
import {
  type BrainSearch,
  DEFAULT_GRAPH_NODE_CAP,
  type GraphNodeCapParam,
  resolveGraphNodeCap,
} from "./brain-search";
import { DreamJournalPanel } from "./dream-journal-panel";
import { GraphImportSection } from "./graph-import-panel";
import { GraphLoadStatus } from "./graph-load-status";
import { GraphMaintenanceActions } from "./graph-maintenance";
import { GraphOperationsPanel, GraphStatsPanel } from "./graph-stats-panel";
import { useCommittedGraph } from "./graph-stream";
import { useBrainGraphData } from "./use-brain-graph-data";

/** Keeps `/brain` vs `/brain/$memoryId` while patching graph filters. */
function useBrainNavigation(memoryId: string | undefined) {
  const navigate = useNavigate();
  const updateFilters = useCallback(
    (patch: BrainSearch) => {
      const search = (previous: BrainSearch) => ({ ...previous, ...patch });
      if (memoryId) {
        void navigate({
          params: { memoryId },
          replace: true,
          resetScroll: false,
          search,
          to: "/brain/$memoryId",
        });
        return;
      }
      void navigate({
        replace: true,
        resetScroll: false,
        search,
        to: "/brain",
      });
    },
    [memoryId, navigate],
  );
  // Picking nodes inside Brain keeps the current scroll position.
  const selectMemory = useCallback(
    (nextMemoryId: string) => {
      void navigate({
        params: { memoryId: nextMemoryId },
        resetScroll: false,
        search: (previous: BrainSearch) => previous,
        to: "/brain/$memoryId",
      });
    },
    [navigate],
  );
  return { selectMemory, updateFilters };
}

function SelectedMemoryPanel({
  loaded,
  memoryId,
  onInspect,
}: Readonly<{
  loaded: Memory[];
  memoryId: string | undefined;
  onInspect: (id: string) => void;
}>) {
  const memory = useMemoryQuery(memoryId).data ?? null;
  const loadState = useTenantLoadState();
  const neighborsQuery = useNeighborsQuery(memoryId);
  const neighbors = neighborsQuery.data ?? EMPTY_GRAPH_EDGES;
  const neighborMemories = useNeighborMemories(memoryId, neighbors, loaded);
  const forget = useForgetMemory();
  const reinforce = useReinforceMemory();
  return (
    <MemoryDetail
      memories={neighborMemories}
      memory={memoryId ? memory : null}
      neighbors={neighbors}
      neighborsState={loadState(neighborsQuery)}
      onForget={forget}
      onInspect={onInspect}
      onReinforce={reinforce}
    />
  );
}

const ComparePanel = lazy(() =>
  import("../lenses/compare-panel").then((module) => ({
    default: module.ComparePanel,
  })),
);

function KnowledgeMapSkeleton() {
  return (
    <div
      aria-busy="true"
      className="grid min-w-0 gap-3"
      data-testid="knowledge-map-skeleton"
    >
      <span className="sr-only">Loading knowledge map</span>
      <Skeleton className="h-9 w-full" />
      <Skeleton className="h-[300px] w-full sm:h-[420px]" />
    </div>
  );
}

function useGraphFilterHandlers(updateFilters: (patch: BrainSearch) => void) {
  const onSearchChange = useCallback(
    (value: string) =>
      updateFilters({ graphSearch: value.trim() ? value : undefined }),
    [updateFilters],
  );
  const onTypeChange = useCallback(
    (value: string) =>
      updateFilters({ graphType: value === "all" ? undefined : value }),
    [updateFilters],
  );
  const onCapChange = useCallback(
    (cap: GraphNodeCapParam) =>
      updateFilters({
        graphLimit: cap === DEFAULT_GRAPH_NODE_CAP ? undefined : cap,
      }),
    [updateFilters],
  );
  const onRelationshipChange = useCallback(
    (value: string) =>
      updateFilters({
        graphRelationship: value === "all" ? undefined : value,
      }),
    [updateFilters],
  );
  return { onCapChange, onRelationshipChange, onSearchChange, onTypeChange };
}

/** The nodes and edges on the canvas, which redraws less than pages land. */
function useDrawnGraph(
  graphData: ReturnType<typeof useBrainGraphData>,
  memoryId: string | undefined,
) {
  const { lensId, readScope } = useWorkspace();
  // The status bar counts every page as it lands; the canvas redraws less.
  const committed = useCommittedGraph(
    graphData.memories,
    graphData.edges,
    graphData.isStreaming,
    readScope,
  );
  // Neighbors come from the whole graph, so a lens draws only its own edges.
  const mergedEdges = useMergedGraphEdges(committed.edges, memoryId);
  const edges = lensId === null ? mergedEdges : committed.edges;
  const selectedMemory = useMemoryQuery(memoryId).data ?? null;
  // A selected memory outside the loaded pages still gets a node, but one
  // outside the lens does not.
  const memories = useMemo(
    () =>
      lensId === null &&
      selectedMemory &&
      !committed.memories.some((memory) => memory.id === selectedMemory.id)
        ? [...committed.memories, selectedMemory]
        : committed.memories,
    [committed.memories, lensId, selectedMemory],
  );
  return { edges, memories, selectedMemory };
}

function GraphStatsSection() {
  const isAwaiting = useAwaitingData();
  const graphStatsQuery = useGraphStatsQuery();
  const graphStats = graphStatsQuery.data ?? null;
  const statsLoading = isAwaiting(graphStatsQuery);
  const oauthConnections =
    useOAuthConnectionsQuery().data ?? EMPTY_OAUTH_CONNECTIONS;
  const metrics = useMemo(
    () => getDashboardMetrics(graphStats, oauthConnections),
    [graphStats, oauthConnections],
  );
  return (
    <Collapsible className="min-w-0 rounded-lg border border-border">
      <CollapsibleTrigger asChild>
        <Button
          className="group h-11 w-full justify-between px-4"
          type="button"
          variant="ghost"
        >
          <span className="inline-flex items-center gap-2">
            <BarChart3 aria-hidden="true" className="size-4" />
            Graph stats
            <AllMemoriesNote />
          </span>
          <ChevronDown
            aria-hidden="true"
            className="size-4 text-muted-foreground transition-transform group-data-[state=open]:rotate-180"
          />
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent className="grid min-w-0 gap-4 border-t border-border p-4">
        <GraphStatsPanel isLoading={statsLoading} stats={graphStats} />
        {graphStats ? <GraphOperationsPanel metrics={metrics} /> : null}
      </CollapsibleContent>
    </Collapsible>
  );
}

/**
 * Brain: the 2D/3D knowledge map above the fold, Dreaming / Graph-Weaver,
 * then graph stats, export /
 * index repair, graph import/restore, and the selected memory's neighbors.
 */
export function BrainPage({
  memoryId,
  search,
}: Readonly<{ memoryId: string | undefined; search: BrainSearch }>) {
  const memoryLab = useMemoryLabConfig();
  const nodeCap = resolveGraphNodeCap(search.graphLimit);
  const graphData = useBrainGraphData(nodeCap);
  const relationships =
    useGraphRelationshipsQuery().data ?? EMPTY_RELATIONSHIPS;
  const { readScope } = useWorkspace();
  const { lens, missing: lensMissing } = useActiveLens();
  const { edges, memories, selectedMemory } = useDrawnGraph(
    graphData,
    memoryId,
  );
  const { selectMemory, updateFilters } = useBrainNavigation(memoryId);
  const inspect = useCallback(
    async (id: string) => selectMemory(id),
    [selectMemory],
  );
  const prefetchMemory = usePrefetchMemory();
  const filters = useGraphFilterHandlers(updateFilters);

  if (lensMissing) {
    return <MissingLensNotice />;
  }

  return (
    <Card className="panel flex min-w-0 flex-col gap-4 overflow-hidden p-4 sm:p-5">
      <h2 className="sr-only">Knowledge Map</h2>
      <GraphLoadStatus
        cap={search.graphLimit ?? DEFAULT_GRAPH_NODE_CAP}
        data={graphData}
        onCapChange={filters.onCapChange}
      />
      {graphData.isAwaitingMemories ? (
        <KnowledgeMapSkeleton />
      ) : graphData.memoriesUnavailable && graphData.error ? (
        <p className="m-0 grid min-h-[180px] place-items-center text-center text-sm text-muted-foreground">
          The knowledge map could not load. Retry above.
        </p>
      ) : (
        <KnowledgeMap
          graphRelationship={search.graphRelationship ?? "all"}
          graphSearch={search.graphSearch ?? ""}
          graphType={search.graphType ?? "all"}
          maxNodes={nodeCap}
          memories={memories}
          memoryLabConfig={memoryLab.config}
          neighbors={edges}
          onGraphRelationshipChange={filters.onRelationshipChange}
          onGraphSearchChange={filters.onSearchChange}
          onGraphTypeChange={filters.onTypeChange}
          onInspect={inspect}
          onPrefetch={prefetchMemory}
          onUpdateMemoryLabConfig={memoryLab.updateConfig}
          relationshipCatalog={relationships}
          selectedMemoryId={selectedMemory?.id ?? memoryId ?? null}
        />
      )}
      <DreamJournalPanel />
      {lens ? (
        <Suspense fallback={null}>
          <ComparePanel key={JSON.stringify(readScope)} lens={lens} />
        </Suspense>
      ) : null}
      <GraphStatsSection />
      <GraphMaintenanceActions />
      <GraphImportSection />
      <SelectedMemoryPanel
        loaded={memories}
        memoryId={memoryId}
        onInspect={selectMemory}
      />
    </Card>
  );
}
