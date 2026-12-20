import {
  Button,
  Card,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@openmemory/ui";
import { BarChart3, ChevronDown } from "lucide-react";
import { useNavigate } from "@tanstack/react-router";
import { useCallback, useMemo } from "react";
import { KnowledgeMap } from "../../dashboard-components";
import { getDashboardMetrics } from "../../dashboard-model";
import { useMemoryLabConfig } from "../../memory-lab-store";
import { useForgetMemory } from "../memories/memory-actions";
import { MemoryDetail } from "../memories/memory-detail";
import {
  EMPTY_GRAPH_EDGES,
  EMPTY_MEMORIES,
  EMPTY_OAUTH_CONNECTIONS,
  EMPTY_RELATIONSHIPS,
} from "../workspace/query-keys";
import {
  useGraphRelationshipsQuery,
  useGraphStatsQuery,
  useMemoriesQuery,
  useMemoryQuery,
  useMergedGraphEdges,
  useNeighborsQuery,
  useOAuthConnectionsQuery,
} from "../workspace/queries";
import type { BrainSearch } from "./brain-search";
import { DreamJournalPanel } from "./dream-journal-panel";
import { GraphImportSection } from "./graph-import-panel";
import { GraphMaintenanceActions } from "./graph-maintenance";
import { GraphOperationsPanel, GraphStatsPanel } from "./graph-stats-panel";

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
  memoryId,
  onInspect,
}: Readonly<{
  memoryId: string | undefined;
  onInspect: (id: string) => void;
}>) {
  const memories = useMemoriesQuery().data ?? EMPTY_MEMORIES;
  const memory = useMemoryQuery(memoryId).data ?? null;
  const neighbors = useNeighborsQuery(memoryId).data ?? EMPTY_GRAPH_EDGES;
  const forget = useForgetMemory();
  return (
    <MemoryDetail
      memories={memories}
      memory={memoryId ? memory : null}
      neighbors={neighbors}
      onForget={forget}
      onInspect={onInspect}
    />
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
  const memories = useMemoriesQuery().data ?? EMPTY_MEMORIES;
  const relationships =
    useGraphRelationshipsQuery().data ?? EMPTY_RELATIONSHIPS;
  const graphStats = useGraphStatsQuery().data ?? null;
  const oauthConnections =
    useOAuthConnectionsQuery().data ?? EMPTY_OAUTH_CONNECTIONS;
  const edges = useMergedGraphEdges(memoryId);
  const selectedMemory = useMemoryQuery(memoryId).data ?? null;
  const metrics = useMemo(
    () => getDashboardMetrics(memories, graphStats, oauthConnections),
    [graphStats, memories, oauthConnections],
  );
  const { selectMemory, updateFilters } = useBrainNavigation(memoryId);
  const inspect = useCallback(
    async (id: string) => selectMemory(id),
    [selectMemory],
  );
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
  const onRelationshipChange = useCallback(
    (value: string) =>
      updateFilters({
        graphRelationship: value === "all" ? undefined : value,
      }),
    [updateFilters],
  );

  return (
    <Card className="panel flex min-w-0 flex-col gap-4 overflow-hidden p-4 sm:p-5">
      <h2 className="sr-only">Knowledge Map</h2>
      <KnowledgeMap
        graphRelationship={search.graphRelationship ?? "all"}
        graphSearch={search.graphSearch ?? ""}
        graphType={search.graphType ?? "all"}
        memories={memories}
        memoryLabConfig={memoryLab.config}
        neighbors={edges}
        onGraphRelationshipChange={onRelationshipChange}
        onGraphSearchChange={onSearchChange}
        onGraphTypeChange={onTypeChange}
        onInspect={inspect}
        onUpdateMemoryLabConfig={memoryLab.updateConfig}
        relationshipCatalog={relationships}
        selectedMemoryId={selectedMemory?.id ?? memoryId ?? null}
      />
      <DreamJournalPanel />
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
            </span>
            <ChevronDown
              aria-hidden="true"
              className="size-4 text-muted-foreground transition-transform group-data-[state=open]:rotate-180"
            />
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent className="grid min-w-0 gap-4 border-t border-border p-4">
          <GraphStatsPanel stats={graphStats} />
          <GraphOperationsPanel metrics={metrics} />
        </CollapsibleContent>
      </Collapsible>
      <GraphMaintenanceActions />
      <GraphImportSection />
      <SelectedMemoryPanel memoryId={memoryId} onInspect={selectMemory} />
    </Card>
  );
}
