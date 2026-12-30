import {
  type BrainColorBy,
  type BrainRenderer,
  classifyBrainRegion,
} from "@openmemory/core";
import {
  Badge,
  Button,
  InfoTooltip,
  Input,
  Label,
  NativeSelect,
  Slider,
  Switch,
} from "@openmemory/ui";
import {
  Box,
  Brain,
  Clock,
  Compass,
  Focus,
  Crosshair,
  Layers,
  Maximize2,
  Network,
  Pause,
  Play,
  SlidersHorizontal,
} from "lucide-react";
import { memo, useState } from "react";
import type { BrainLayoutMode } from "./brain-graph-3d";
import type { BrainGraphCluster } from "./brain-graph-clusters";
import {
  type BrainLegendEntry,
  formatShortDate,
  formatTimelineStamp,
  getCompactMemoryText,
  type VisualizationSettings,
} from "./brain-graph-model";
import type {
  DistributionPoint,
  KnowledgeNode,
  NeighborhoodHops,
  SelectedNodeRelationship,
} from "./dashboard-model";

const SEGMENT_BASE =
  "inline-flex cursor-pointer items-center pointer-coarse:min-h-10 rounded-md px-2.5 py-1 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const SEGMENT_ACTIVE = `${SEGMENT_BASE} bg-background font-semibold text-foreground shadow-xs`;
const SEGMENT_IDLE = `${SEGMENT_BASE} font-medium text-muted-foreground hover:text-foreground`;

export const BrainMapHeader = memo(function BrainMapHeader({
  hiddenByCap,
  matchingNodes,
  nodeCount,
  visibleRelationshipCount,
}: Readonly<{
  hiddenByCap: number;
  matchingNodes: number;
  nodeCount: number;
  visibleRelationshipCount: number;
}>) {
  return (
    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
      <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
        <span>Knowledge map</span>
        <InfoTooltip
          content="Drag nodes to inspect neighborhoods, toggle 2D/3D, color by cognitive region, or scrub time-travel."
          label="Knowledge map help"
        />
      </span>
      <strong
        className="text-xs font-semibold text-foreground tabular-nums"
        data-testid="graph-node-count"
      >
        {nodeCount.toLocaleString("en-US")} nodes · {visibleRelationshipCount}{" "}
        relationships
        {hiddenByCap > 0 ? (
          <span className="font-normal text-muted-foreground">
            {" "}
            · cap hides {hiddenByCap.toLocaleString("en-US")} of{" "}
            {matchingNodes.toLocaleString("en-US")}
          </span>
        ) : null}
      </strong>
    </div>
  );
});

export const GraphExplorerControls = memo(function GraphExplorerControls({
  graphRelationship,
  graphSearch,
  graphType,
  hasActiveCluster = false,
  hasSelectedNode,
  memoryTypes,
  neighborhoodHops,
  onClearFilters,
  onFit,
  onNeighborhoodChange,
  onRelationshipChange,
  onSearchChange,
  onTypeChange,
  relationshipLabelById,
  relationshipTypes,
}: Readonly<{
  graphRelationship: string;
  graphSearch: string;
  graphType: string;
  hasActiveCluster?: boolean;
  hasSelectedNode: boolean;
  memoryTypes: string[];
  neighborhoodHops: NeighborhoodHops;
  onClearFilters: () => void;
  onFit: () => void;
  onNeighborhoodChange: (hops: NeighborhoodHops) => void;
  onRelationshipChange: (value: string) => void;
  onSearchChange: (value: string) => void;
  onTypeChange: (value: string) => void;
  relationshipLabelById: Map<string, string>;
  relationshipTypes: string[];
}>) {
  const hasActiveFilter = Boolean(
    hasActiveCluster ||
    graphSearch.trim() ||
    graphType !== "all" ||
    graphRelationship !== "all" ||
    neighborhoodHops !== 0,
  );

  return (
    <div className="graph-controls mb-3 flex min-w-0 flex-wrap items-center gap-2">
      <Input
        aria-label="Filter graph memories"
        className="min-w-[180px] flex-1"
        onChange={(event) => onSearchChange(event.target.value)}
        placeholder="Filter memories, tags, or entities"
        value={graphSearch}
      />
      <NativeSelect
        aria-label="Filter graph by memory type"
        className="w-full sm:w-[140px]"
        onChange={(event) => onTypeChange(event.target.value)}
        value={graphType}
      >
        <option value="all">All types</option>
        {memoryTypes.map((type) => (
          <option key={type} value={type}>
            {type}
          </option>
        ))}
      </NativeSelect>
      <NativeSelect
        aria-label="Filter graph by relationship"
        className="w-full sm:w-[165px]"
        onChange={(event) => onRelationshipChange(event.target.value)}
        value={graphRelationship}
      >
        <option value="all">All relationships</option>
        {relationshipTypes.map((relationship) => (
          <option key={relationship} value={relationship}>
            {relationshipLabelById.get(relationship) ?? relationship}
          </option>
        ))}
      </NativeSelect>
      <NativeSelect
        aria-label="Filter graph neighborhood"
        className="w-full sm:w-[160px]"
        disabled={!hasSelectedNode}
        onChange={(event) =>
          onNeighborhoodChange(Number(event.target.value) as NeighborhoodHops)
        }
        value={String(neighborhoodHops)}
      >
        <option value="0">All nodes</option>
        <option value="1">1-hop neighborhood</option>
        <option value="2">2-hop neighborhood</option>
      </NativeSelect>
      {hasActiveFilter ? (
        <Button onClick={onClearFilters} type="button" variant="ghost">
          Clear filters
        </Button>
      ) : null}
      <Button onClick={onFit} type="button" variant="outline">
        Fit graph
      </Button>
    </div>
  );
});

export const BrainVisualizerControls = memo(function BrainVisualizerControls({
  activeTypeFilter = "all",
  colorBy,
  controlsOpen,
  hasSelectedNode = false,
  layoutMode,
  legend,
  onColorByChange,
  onFit,
  onFocusSelected,
  onLayoutModeChange,
  onRendererChange,
  onSelectTypeFilter,
  onToggleControls,
  renderer,
}: Readonly<{
  activeTypeFilter?: string;
  colorBy: BrainColorBy;
  controlsOpen: boolean;
  hasSelectedNode?: boolean;
  layoutMode: BrainLayoutMode;
  legend: BrainLegendEntry[];
  onColorByChange: (next: BrainColorBy) => void;
  onFit: () => void;
  onFocusSelected?: () => void;
  onLayoutModeChange: (next: BrainLayoutMode) => void;
  onRendererChange: (next: BrainRenderer) => void;
  onSelectTypeFilter?: (type: string) => void;
  onToggleControls: () => void;
  renderer: BrainRenderer;
}>) {
  return (
    <>
      <div
        aria-label="Brain visualizer controls"
        className="mb-2.5 flex min-w-0 flex-wrap items-center justify-between gap-2"
      >
        <div
          aria-label="Brain renderer mode"
          className="inline-flex max-w-full flex-wrap items-center gap-0.5 rounded-lg border border-border bg-muted p-0.5"
          role="group"
        >
          <button
            aria-pressed={renderer === "2d"}
            className={`${renderer === "2d" ? SEGMENT_ACTIVE : SEGMENT_IDLE} gap-1.5`}
            onClick={() => onRendererChange("2d")}
            type="button"
          >
            <Layers aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
            2D Canvas
          </button>
          <button
            aria-pressed={renderer === "3d"}
            className={`${renderer === "3d" ? SEGMENT_ACTIVE : SEGMENT_IDLE} gap-1.5`}
            onClick={() => onRendererChange("3d")}
            type="button"
          >
            <Box aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
            3D Brain
          </button>
        </div>

        {renderer === "3d" ? (
          <div
            aria-label="Brain layout mode"
            className="inline-flex max-w-full flex-wrap items-center gap-0.5 rounded-lg border border-border bg-muted p-0.5"
            role="group"
          >
            <button
              aria-pressed={layoutMode === "atlas"}
              className={`${layoutMode === "atlas" ? SEGMENT_ACTIVE : SEGMENT_IDLE} gap-1.5`}
              onClick={() => onLayoutModeChange("atlas")}
              type="button"
            >
              <Brain aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
              Brain Atlas
            </button>
            <button
              aria-pressed={layoutMode === "force"}
              className={`${layoutMode === "force" ? SEGMENT_ACTIVE : SEGMENT_IDLE} gap-1.5`}
              onClick={() => onLayoutModeChange("force")}
              type="button"
            >
              <Network aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
              Force
            </button>
          </div>
        ) : null}

        <div
          aria-label="Color brain nodes by"
          className="inline-flex max-w-full flex-wrap items-center gap-0.5 rounded-lg border border-border bg-muted p-0.5"
          role="group"
        >
          <button
            aria-pressed={colorBy === "type"}
            className={colorBy === "type" ? SEGMENT_ACTIVE : SEGMENT_IDLE}
            onClick={() => onColorByChange("type")}
            type="button"
          >
            Type
          </button>
          <button
            aria-pressed={colorBy === "region"}
            className={colorBy === "region" ? SEGMENT_ACTIVE : SEGMENT_IDLE}
            onClick={() => onColorByChange("region")}
            type="button"
          >
            Brain Region
          </button>
          <button
            aria-pressed={colorBy === "lifecycle"}
            className={colorBy === "lifecycle" ? SEGMENT_ACTIVE : SEGMENT_IDLE}
            onClick={() => onColorByChange("lifecycle")}
            type="button"
          >
            Lifecycle
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            aria-expanded={controlsOpen}
            onClick={onToggleControls}
            size="sm"
            type="button"
            variant="outline"
          >
            <SlidersHorizontal
              aria-hidden="true"
              className="h-3.5 w-3.5 shrink-0"
            />
            Display
          </Button>
          {hasSelectedNode && onFocusSelected ? (
            <Button
              onClick={onFocusSelected}
              size="sm"
              type="button"
              variant="outline"
            >
              <Crosshair aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
              Focus
            </Button>
          ) : null}
          <Button onClick={onFit} size="sm" type="button" variant="outline">
            <Maximize2 aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
            Reset zoom
          </Button>
        </div>
      </div>

      <div
        aria-label="Brain color legend"
        className="mb-2.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground"
      >
        {legend.map((entry) => {
          const filterValue = entry.filterValue;
          if (filterValue && onSelectTypeFilter) {
            const isActive = activeTypeFilter === filterValue;
            return (
              <button
                aria-pressed={isActive}
                className={
                  isActive
                    ? "inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-primary bg-muted px-2 py-0.5 font-semibold text-foreground transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    : "inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-transparent px-1.5 py-0.5 font-medium text-muted-foreground transition-colors hover:border-border hover:bg-muted/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                }
                key={entry.label}
                onClick={() =>
                  onSelectTypeFilter(isActive ? "all" : filterValue)
                }
                title={
                  isActive
                    ? `Clear ${entry.label} filter`
                    : `Filter graph to ${entry.label} memories`
                }
                type="button"
              >
                <i
                  aria-hidden="true"
                  className="inline-block h-2.5 w-2.5 shrink-0 rounded-full"
                  style={{ backgroundColor: entry.color }}
                />
                {entry.label}
              </button>
            );
          }
          return (
            <span
              className="inline-flex items-center gap-1.5 font-medium"
              key={entry.label}
            >
              <i
                aria-hidden="true"
                className="inline-block h-2.5 w-2.5 shrink-0 rounded-full"
                style={{ backgroundColor: entry.color }}
              />
              {entry.label}
            </span>
          );
        })}
      </div>
    </>
  );
});

export const BrainClusterStrip = memo(function BrainClusterStrip({
  activeClusterId,
  clusters,
  onSelectCluster,
  orphanCount,
  totalNodes,
}: Readonly<{
  activeClusterId: string | null;
  clusters: readonly BrainGraphCluster[];
  onSelectCluster: (cluster: BrainGraphCluster | null) => void;
  orphanCount: number;
  totalNodes: number;
}>) {
  if (clusters.length === 0) return null;

  return (
    <div
      aria-label="Graph community clusters"
      className="mb-2.5 flex min-w-0 flex-wrap items-center gap-1.5"
      role="group"
    >
      <span className="inline-flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
        <Compass aria-hidden="true" className="h-3.5 w-3.5" />
        Clusters
      </span>
      <button
        aria-pressed={activeClusterId === null}
        className={
          activeClusterId === null
            ? "inline-flex cursor-pointer items-center gap-1 rounded-full border border-primary bg-muted px-2.5 py-0.5 text-xs font-semibold text-foreground transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            : "inline-flex cursor-pointer items-center gap-1 rounded-full border border-border bg-card px-2.5 py-0.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        }
        onClick={() => onSelectCluster(null)}
        type="button"
      >
        All ({totalNodes})
      </button>
      {clusters.slice(0, 8).map((cluster) => {
        const isActive = activeClusterId === cluster.id;
        return (
          <button
            aria-pressed={isActive}
            className={
              isActive
                ? "inline-flex max-w-[220px] cursor-pointer items-center gap-1.5 rounded-full border border-primary bg-muted px-2.5 py-0.5 text-xs font-semibold text-foreground transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                : "inline-flex max-w-[220px] cursor-pointer items-center gap-1.5 rounded-full border border-border bg-card px-2.5 py-0.5 text-xs font-medium text-muted-foreground transition-colors hover:border-foreground/30 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            }
            key={cluster.id}
            onClick={() => onSelectCluster(isActive ? null : cluster)}
            title={`${cluster.label} · ${cluster.size} memories · ${cluster.linkCount} links · hub: ${cluster.hubLabel}`}
            type="button"
          >
            <span className="truncate">{cluster.label}</span>
            <span className="shrink-0 text-[11px] tabular-nums opacity-75">
              {cluster.size}
            </span>
          </button>
        );
      })}
      {orphanCount > 0 ? (
        <span className="text-[11px] text-muted-foreground tabular-nums">
          +{orphanCount} unlinked
        </span>
      ) : null}
    </div>
  );
});

export const BrainDisplayControlsPanel = memo(
  function BrainDisplayControlsPanel({
    linkDistance,
    linkParticles,
    nodeSizing,
    onOverride,
    repulsionStrength,
    showEdgeLabels,
    showOrphans,
  }: Readonly<{
    linkDistance: number;
    linkParticles: boolean;
    nodeSizing: VisualizationSettings["nodeSizing"];
    onOverride: <Key extends keyof VisualizationSettings>(
      key: Key,
      value: VisualizationSettings[Key],
    ) => void;
    repulsionStrength: number;
    showEdgeLabels: boolean;
    showOrphans: boolean;
  }>) {
    return (
      <div
        aria-label="Brain physics and display controls"
        className="mb-2.5 grid gap-3 rounded-lg border border-border bg-muted/50 p-3"
      >
        <div className="flex flex-wrap gap-4">
          <div className="inline-flex items-center gap-2">
            <Label className="text-xs" htmlFor="brainShowOrphans">
              Show orphans
            </Label>
            <Switch
              aria-label="Toggle orphan nodes"
              checked={showOrphans}
              id="brainShowOrphans"
              onCheckedChange={(checked) => onOverride("showOrphans", checked)}
            />
          </div>
          <div className="inline-flex items-center gap-2">
            <Label className="text-xs" htmlFor="brainEdgeLabels">
              Edge labels
            </Label>
            <Switch
              aria-label="Toggle edge labels"
              checked={showEdgeLabels}
              id="brainEdgeLabels"
              onCheckedChange={(checked) =>
                onOverride("showEdgeLabels", checked)
              }
            />
          </div>
          <div className="inline-flex items-center gap-2">
            <Label className="text-xs" htmlFor="brainParticleFlow">
              Particle flow
            </Label>
            <Switch
              aria-label="Toggle link particle flow"
              checked={linkParticles}
              id="brainParticleFlow"
              onCheckedChange={(checked) =>
                onOverride("linkParticles", checked)
              }
            />
          </div>
        </div>
        <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-3">
          <Slider
            id="brainRepulsionSlider"
            label="Repulsion"
            max={400}
            min={30}
            onValueChange={(value) => onOverride("repulsionStrength", value)}
            step={10}
            value={repulsionStrength}
            valueLabel={String(repulsionStrength)}
          />
          <Slider
            id="brainLinkDistanceSlider"
            label="Link distance"
            max={200}
            min={30}
            onValueChange={(value) => onOverride("linkDistance", value)}
            step={5}
            value={linkDistance}
            valueLabel={`${linkDistance}px`}
          />
          <div className="grid min-w-0 gap-1.5">
            <Label htmlFor="brainNodeSizing">Node sizing</Label>
            <NativeSelect
              id="brainNodeSizing"
              onChange={(event) =>
                onOverride(
                  "nodeSizing",
                  event.target.value as VisualizationSettings["nodeSizing"],
                )
              }
              value={nodeSizing}
            >
              <option value="degree">Degree</option>
              <option value="recency">Recency</option>
            </NativeSelect>
          </div>
        </div>
      </div>
    );
  },
);

export const BrainTimeTravelScrubber = memo(function BrainTimeTravelScrubber({
  asOfTimestamp,
  effectiveTimelineStep,
  filteredCount,
  isPlaying = false,
  isTimeTravelActive,
  onResetLive,
  onStepChange,
  onTogglePlay,
  totalCount,
}: Readonly<{
  asOfTimestamp: string | null;
  effectiveTimelineStep: number;
  filteredCount: number;
  isPlaying?: boolean;
  isTimeTravelActive: boolean;
  onResetLive: () => void;
  onStepChange: (nextStep: number | null) => void;
  onTogglePlay?: () => void;
  totalCount: number;
}>) {
  return (
    <div
      aria-label="Time-travel scrubber"
      className="mb-2.5 grid gap-2 rounded-lg border border-border bg-muted/50 px-3 py-2.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-foreground">
          <Clock
            aria-hidden="true"
            className="h-3.5 w-3.5 shrink-0 text-muted-foreground"
          />
          Time-Travel
        </span>
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant={isTimeTravelActive ? "default" : "secondary"}>
            {isTimeTravelActive && asOfTimestamp
              ? `As of ${formatTimelineStamp(asOfTimestamp)}`
              : "Live (latest)"}
          </Badge>
          <span className="text-xs text-muted-foreground tabular-nums">
            {filteredCount} of {totalCount} memories
          </span>
          {onTogglePlay ? (
            <Button
              aria-label={
                isPlaying
                  ? "Pause time-travel playback"
                  : "Play time-travel playback"
              }
              aria-pressed={isPlaying}
              onClick={onTogglePlay}
              size="sm"
              type="button"
              variant={isPlaying ? "default" : "outline"}
            >
              {isPlaying ? (
                <Pause aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
              ) : (
                <Play aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
              )}
              {isPlaying ? "Pause" : "Play"}
            </Button>
          ) : null}
          {isTimeTravelActive ? (
            <Button
              onClick={onResetLive}
              size="sm"
              type="button"
              variant="outline"
            >
              Live
            </Button>
          ) : null}
        </div>
      </div>
      <input
        aria-label="Time-travel timeline"
        className="h-2 w-full cursor-pointer appearance-none rounded-full bg-muted accent-primary"
        max={totalCount}
        min={1}
        onChange={(event) => {
          const nextValue = Number(event.target.value);
          onStepChange(nextValue >= totalCount ? null : nextValue);
        }}
        step={1}
        type="range"
        value={effectiveTimelineStep}
      />
    </div>
  );
});

export const BrainEmptyTimeTravelBanner = memo(
  function BrainEmptyTimeTravelBanner({
    effectiveTimelineStep,
    onResetLive,
    totalCount,
  }: Readonly<{
    effectiveTimelineStep: number;
    onResetLive: () => void;
    totalCount: number;
  }>) {
    return (
      <div
        aria-label="Time-travel scrubber"
        className="mb-2.5 grid gap-2 rounded-lg border border-border bg-muted/60 px-3 py-2.5"
        role="region"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
          <span>
            Time-travel paused at {effectiveTimelineStep} of {totalCount}{" "}
            memories
          </span>
          <Button
            onClick={onResetLive}
            size="sm"
            type="button"
            variant="outline"
          >
            Live
          </Button>
        </div>
      </div>
    );
  },
);

const SIDEBAR_RELATIONSHIP_PREVIEW = 4;

function SelectedNodeSummary({
  neighborhoodHops,
  onNeighborhoodChange,
  selectedNode,
}: Readonly<{
  neighborhoodHops: NeighborhoodHops;
  onNeighborhoodChange: (hops: NeighborhoodHops) => void;
  selectedNode: KnowledgeNode | null;
}>) {
  return (
    <div className="grid gap-0.5 border-b border-border pb-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
          Selected node
        </span>
        {selectedNode ? (
          <Button
            aria-pressed={neighborhoodHops === 1}
            className="h-6 px-2 text-[11px]"
            onClick={() => onNeighborhoodChange(neighborhoodHops === 1 ? 0 : 1)}
            size="sm"
            type="button"
            variant={neighborhoodHops === 1 ? "default" : "outline"}
          >
            <Focus aria-hidden="true" className="h-3 w-3" />
            {neighborhoodHops === 1 ? "1-hop on" : "1-hop"}
          </Button>
        ) : null}
      </div>
      <strong className="text-base font-bold text-foreground">
        {selectedNode?.memory.type ?? "None"}
      </strong>
      <small className="truncate text-xs text-muted-foreground">
        {selectedNode?.label ?? "Select a node to inspect"}
      </small>
    </div>
  );
}

export const BrainGraphSidebar = memo(function BrainGraphSidebar({
  activeRelationshipFilter = "all",
  linkCount,
  neighborhoodHops,
  nodeCount,
  onInspect,
  onNeighborhoodChange,
  onPrefetch,
  onToggleRelationshipFilter,
  relationshipDistribution,
  relationshipLabelById,
  selectedNode,
  selectedRelationships,
  selectedSignals,
  visibleRelationshipCount,
}: Readonly<{
  activeRelationshipFilter?: string;
  linkCount: number;
  neighborhoodHops: NeighborhoodHops;
  nodeCount: number;
  onInspect?: (id: string) => Promise<void>;
  onNeighborhoodChange: (hops: NeighborhoodHops) => void;
  onPrefetch?: (id: string) => void;
  onToggleRelationshipFilter?: (relationship: string) => void;
  relationshipDistribution: DistributionPoint[];
  relationshipLabelById: Map<string, string>;
  selectedNode: KnowledgeNode | null;
  selectedRelationships: SelectedNodeRelationship[];
  selectedSignals: string[];
  visibleRelationshipCount: number;
}>) {
  const [expandedNodeId, setExpandedNodeId] = useState<string | null>(null);
  const showAllLinks = Boolean(
    selectedNode && expandedNodeId === selectedNode.id,
  );
  const visibleSelectedRelationships = showAllLinks
    ? selectedRelationships
    : selectedRelationships.slice(0, SIDEBAR_RELATIONSHIP_PREVIEW);

  return (
    <aside
      aria-label="Graph relationship summary"
      className="grid min-w-0 content-start gap-2.5 rounded-lg border border-border bg-muted/50 p-3"
    >
      <div className="grid gap-0.5 border-b border-border pb-2.5">
        <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
          Visible graph
        </span>
        <strong className="text-xl font-bold text-foreground tabular-nums">
          {nodeCount}
        </strong>
        <small className="truncate text-xs text-muted-foreground tabular-nums">
          {linkCount} links · {visibleRelationshipCount} types
        </small>
      </div>
      <SelectedNodeSummary
        neighborhoodHops={neighborhoodHops}
        onNeighborhoodChange={onNeighborhoodChange}
        selectedNode={selectedNode}
      />
      {selectedNode ? (
        <article
          aria-label="Selected memory graph detail"
          className="grid gap-2 rounded-lg border border-border bg-card p-2.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <div className="flex flex-wrap items-center gap-1">
              <Badge>{selectedNode.memory.type}</Badge>
              <Badge variant="outline">
                {classifyBrainRegion(selectedNode.memory.type)}
              </Badge>
            </div>
            <time
              className="text-xs font-medium text-muted-foreground tabular-nums"
              dateTime={selectedNode.memory.updatedAt}
            >
              {formatShortDate(selectedNode.memory.updatedAt)}
            </time>
          </div>
          <p className="m-0 line-clamp-2 wrap-anywhere text-xs font-medium leading-snug text-foreground">
            {selectedNode.memory.content}
          </p>
          <ul
            aria-label="Selected memory signals"
            className="m-0 flex list-none flex-wrap gap-1.5 p-0"
          >
            {selectedSignals.map((signal) => (
              <li
                className="rounded-full border border-border bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground"
                key={signal}
              >
                {signal}
              </li>
            ))}
          </ul>
        </article>
      ) : null}
      <ul
        aria-label="Visible relationship types"
        className="m-0 grid list-none gap-1.5 p-0"
      >
        {relationshipDistribution.length === 0 ? (
          <li className="text-xs text-muted-foreground">No visible links</li>
        ) : (
          relationshipDistribution.slice(0, 5).map((relationship) => {
            const isActive = activeRelationshipFilter === relationship.label;
            const row = (
              <>
                <span className="min-w-0 truncate font-medium text-foreground">
                  {relationship.label}
                </span>
                <div
                  aria-hidden="true"
                  className="h-1.5 overflow-hidden rounded-full bg-border"
                >
                  <i
                    className="block h-full rounded-full bg-primary"
                    style={{
                      inlineSize: `${Math.max(8, relationship.percent)}%`,
                    }}
                  />
                </div>
                <strong className="text-xs font-semibold text-muted-foreground tabular-nums">
                  {relationship.count}
                </strong>
              </>
            );
            return (
              <li key={relationship.label}>
                {onToggleRelationshipFilter ? (
                  <button
                    aria-pressed={isActive}
                    className={
                      isActive
                        ? "grid w-full cursor-pointer grid-cols-[minmax(70px,1fr)_minmax(44px,0.8fr)_auto] items-center gap-2 rounded-md border border-primary bg-background px-1.5 py-1 text-left text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        : "grid w-full cursor-pointer grid-cols-[minmax(70px,1fr)_minmax(44px,0.8fr)_auto] items-center gap-2 rounded-md border border-transparent px-1.5 py-1 text-left text-xs transition-colors hover:bg-background/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    }
                    onClick={() =>
                      onToggleRelationshipFilter(
                        isActive ? "all" : relationship.label,
                      )
                    }
                    title={
                      isActive
                        ? `Clear ${relationship.label} filter`
                        : `Filter graph by ${relationship.label}`
                    }
                    type="button"
                  >
                    {row}
                  </button>
                ) : (
                  <div className="grid grid-cols-[minmax(70px,1fr)_minmax(44px,0.8fr)_auto] items-center gap-2 text-xs">
                    {row}
                  </div>
                )}
              </li>
            );
          })
        )}
      </ul>
      <ul
        aria-label="Selected memory relationships"
        className="m-0 grid list-none gap-2 p-0"
      >
        {selectedRelationships.length === 0 ? (
          <li className="rounded-lg border border-border bg-card p-2.5 text-xs text-muted-foreground">
            Select a memory to inspect links.
          </li>
        ) : (
          visibleSelectedRelationships.map((relationship) => {
            const cardBody = (
              <>
                <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                  {relationshipLabelById.get(relationship.relationship) ??
                    relationship.relationship}
                </span>
                <strong className="text-xs font-semibold text-foreground">
                  {relationship.memory.type}
                </strong>
                <small className="line-clamp-2 wrap-anywhere text-xs text-muted-foreground">
                  {relationship.direction === "incoming" ? "From" : "To"} ·{" "}
                  {getCompactMemoryText(relationship.memory.content)}
                </small>
              </>
            );
            return (
              <li
                key={`${relationship.direction}:${relationship.relationship}:${relationship.memory.id}`}
              >
                {onInspect ? (
                  <button
                    className="grid w-full cursor-pointer gap-0.5 rounded-lg border border-border bg-card p-2.5 text-left transition-colors hover:border-foreground/30 hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    onClick={() => void onInspect(relationship.memory.id)}
                    onFocus={() => onPrefetch?.(relationship.memory.id)}
                    onMouseEnter={() => onPrefetch?.(relationship.memory.id)}
                    type="button"
                  >
                    {cardBody}
                  </button>
                ) : (
                  <div className="grid gap-0.5 rounded-lg border border-border bg-card p-2.5">
                    {cardBody}
                  </div>
                )}
              </li>
            );
          })
        )}
      </ul>
      {selectedNode &&
      selectedRelationships.length > SIDEBAR_RELATIONSHIP_PREVIEW ? (
        <Button
          className="h-7 justify-center text-xs"
          onClick={() =>
            setExpandedNodeId(showAllLinks ? null : selectedNode.id)
          }
          size="sm"
          type="button"
          variant="ghost"
        >
          {showAllLinks
            ? "Show fewer links"
            : `Show all ${selectedRelationships.length} links`}
        </Button>
      ) : null}
    </aside>
  );
});

export const BrainNodeCardGrid = memo(function BrainNodeCardGrid({
  cardLimit,
  nodes,
  onInspect,
  onPrefetch,
  onShowMore,
  selectedMemoryId,
}: Readonly<{
  cardLimit: number;
  nodes: KnowledgeNode[];
  onInspect: (id: string) => Promise<void>;
  onPrefetch?: (id: string) => void;
  onShowMore: () => void;
  selectedMemoryId: string | null;
}>) {
  return (
    <>
      <div className="mt-3 grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
        {nodes.slice(0, cardLimit).map((node) => (
          <button
            aria-pressed={node.id === selectedMemoryId}
            className={
              node.id === selectedMemoryId
                ? "graph-node-card flex min-h-[70px] min-w-0 cursor-pointer flex-col items-stretch justify-between gap-1.5 rounded-lg border border-primary bg-muted/70 p-2.5 text-left ring-1 ring-primary transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                : "graph-node-card flex min-h-[70px] min-w-0 cursor-pointer flex-col items-stretch justify-between gap-1.5 rounded-lg border border-border bg-card p-2.5 text-left transition-colors hover:border-foreground/30 hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            }
            key={node.id}
            onClick={() => void onInspect(node.id)}
            onFocus={() => onPrefetch?.(node.id)}
            onMouseEnter={() => onPrefetch?.(node.id)}
            type="button"
          >
            <span className="grid min-w-0 gap-0.5">
              <strong className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                {node.memory.type}
              </strong>
              <small className="truncate text-xs text-muted-foreground">
                {node.memory.tags.slice(0, 3).join(", ") || "untagged"}
              </small>
            </span>
            <span className="truncate text-xs font-semibold text-foreground">
              {node.label}
            </span>
          </button>
        ))}
      </div>
      {nodes.length > cardLimit ? (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <span
            className="text-xs text-muted-foreground tabular-nums"
            data-testid="node-card-count"
          >
            Listing {cardLimit.toLocaleString("en-US")} of{" "}
            {nodes.length.toLocaleString("en-US")} nodes
          </span>
          <Button
            onClick={onShowMore}
            size="sm"
            type="button"
            variant="outline"
          >
            Show more
          </Button>
        </div>
      ) : null}
    </>
  );
});

export const BrainEmptyGraphBody = memo(function BrainEmptyGraphBody({
  effectiveTimelineStep,
  isTimeTravelActive,
  onResetLive,
  totalCount,
}: Readonly<{
  effectiveTimelineStep: number;
  isTimeTravelActive: boolean;
  onResetLive: () => void;
  totalCount: number;
}>) {
  return (
    <>
      {isTimeTravelActive ? (
        <BrainEmptyTimeTravelBanner
          effectiveTimelineStep={effectiveTimelineStep}
          onResetLive={onResetLive}
          totalCount={totalCount}
        />
      ) : null}
      <div className="grid min-h-[180px] place-items-center text-center">
        <p className="m-0 text-sm text-muted-foreground">
          No memories match this filter.
        </p>
      </div>
    </>
  );
});
