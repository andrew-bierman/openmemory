import { classifyBrainRegion } from "@openmemory/core";
import { Badge, Button, Input } from "@openmemory/ui";
import { ArrowLeftRight, Compass, Crosshair, Focus, Route, Sparkles, X } from "lucide-react";
import { memo, useMemo, useState } from "react";
import type { BrainGraphCluster, BrainGraphHub } from "./brain-graph-clusters";
import { formatShortDate, getCompactMemoryText } from "./brain-graph-model";
import {
  filterPathTargetCandidates,
  type GraphShortestPath,
} from "./brain-graph-path";
import type {
  DistributionPoint,
  KnowledgeNode,
  NeighborhoodHops,
  SelectedNodeRelationship,
} from "./dashboard-model";

const SIDEBAR_RELATIONSHIP_PREVIEW = 4;

function SelectedNodeSummary({
  neighborhoodHops,
  onNeighborhoodChange,
  onTogglePathPanel,
  pathPanelOpen,
  selectedNode,
}: Readonly<{
  neighborhoodHops: NeighborhoodHops;
  onNeighborhoodChange: (hops: NeighborhoodHops) => void;
  onTogglePathPanel?: () => void;
  pathPanelOpen: boolean;
  selectedNode: KnowledgeNode | null;
}>) {
  return (
    <div className="grid gap-0.5 border-b border-border pb-2.5">
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
          Selected node
        </span>
        {selectedNode ? (
          <div className="flex flex-wrap items-center gap-1">
            {onTogglePathPanel ? (
              <Button
                aria-pressed={pathPanelOpen}
                className="h-6 gap-1 px-2 text-[11px]"
                onClick={onTogglePathPanel}
                size="sm"
                type="button"
                variant={pathPanelOpen ? "default" : "outline"}
              >
                <Route aria-hidden="true" className="h-3 w-3 shrink-0" />
                Path
              </Button>
            ) : null}
            <Button
              aria-pressed={neighborhoodHops === 1}
              className="h-6 gap-1 px-2 text-[11px]"
              onClick={() =>
                onNeighborhoodChange(neighborhoodHops === 1 ? 0 : 1)
              }
              size="sm"
              type="button"
              variant={neighborhoodHops === 1 ? "default" : "outline"}
            >
              <Focus aria-hidden="true" className="h-3 w-3 shrink-0" />
              {neighborhoodHops === 1 ? "1-hop on" : "1-hop"}
            </Button>
          </div>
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

function SelectedNodeDetailCard({
  selectedNode,
  selectedSignals,
}: Readonly<{
  selectedNode: KnowledgeNode;
  selectedSignals: string[];
}>) {
  return (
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
  );
}

function RelationshipDistributionList({
  activeRelationshipFilter,
  onToggleRelationshipFilter,
  relationshipDistribution,
}: Readonly<{
  activeRelationshipFilter: string;
  onToggleRelationshipFilter?: (relationship: string) => void;
  relationshipDistribution: DistributionPoint[];
}>) {
  return (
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
  );
}

function SelectedRelationshipsList({
  onInspect,
  onPrefetch,
  relationshipLabelById,
  selectedNodeId,
  selectedRelationships,
}: Readonly<{
  onInspect?: (id: string) => Promise<void>;
  onPrefetch?: (id: string) => void;
  relationshipLabelById: ReadonlyMap<string, string>;
  selectedNodeId: string | null;
  selectedRelationships: SelectedNodeRelationship[];
}>) {
  const [expandedNodeId, setExpandedNodeId] = useState<string | null>(null);
  const showAllLinks = Boolean(
    selectedNodeId && expandedNodeId === selectedNodeId,
  );
  const visible = showAllLinks
    ? selectedRelationships
    : selectedRelationships.slice(0, SIDEBAR_RELATIONSHIP_PREVIEW);

  return (
    <>
      <ul
        aria-label="Selected memory relationships"
        className="m-0 grid list-none gap-2 p-0"
      >
        {selectedRelationships.length === 0 ? (
          <li className="rounded-lg border border-border bg-card p-2.5 text-xs text-muted-foreground">
            Select a memory to inspect links.
          </li>
        ) : (
          visible.map((relationship) => {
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
      {selectedNodeId &&
      selectedRelationships.length > SIDEBAR_RELATIONSHIP_PREVIEW ? (
        <Button
          className="h-7 justify-center text-xs"
          onClick={() =>
            setExpandedNodeId(showAllLinks ? null : selectedNodeId)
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
    </>
  );
}

function PathStepsChain({
  activePath,
  nodeById,
  onInspect,
  onPrefetch,
  relationshipLabelById,
}: Readonly<{
  activePath: GraphShortestPath;
  nodeById: ReadonlyMap<string, KnowledgeNode>;
  onInspect?: (id: string) => Promise<void>;
  onPrefetch?: (id: string) => void;
  relationshipLabelById: ReadonlyMap<string, string>;
}>) {
  return (
    <ol
      aria-label="Shortest path steps"
      className="m-0 grid list-none gap-1.5 p-0"
    >
      {activePath.nodeIds.map((nodeId, index) => {
        const node = nodeById.get(nodeId);
        const incomingStep = index > 0 ? activePath.steps[index - 1] : null;
        const label = node?.label ?? nodeId;
        const typeLabel = node?.memory.type ?? "memory";
        return (
          <li className="grid gap-1" key={nodeId}>
            {incomingStep ? (
              <span className="pl-2 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                {incomingStep.direction === "outgoing" ? "→" : "←"}{" "}
                {relationshipLabelById.get(incomingStep.relationship) ??
                  incomingStep.relationship}
              </span>
            ) : null}
            <button
              className="flex min-w-0 cursor-pointer items-center justify-between gap-2 rounded-md border border-border bg-muted/40 px-2 py-1 text-left text-xs transition-colors hover:border-foreground/30 hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              onClick={() => void onInspect?.(nodeId)}
              onFocus={() => onPrefetch?.(nodeId)}
              onMouseEnter={() => onPrefetch?.(nodeId)}
              title={node?.memory.content ?? nodeId}
              type="button"
            >
              <span className="min-w-0 truncate font-medium text-foreground">
                {label}
              </span>
              <span className="shrink-0 text-[10px] uppercase text-muted-foreground">
                {typeLabel}
              </span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}

function PathTargetSearch({
  nodes,
  onPrefetch,
  onSelectPathTarget,
  selectedNodeId,
}: Readonly<{
  nodes: readonly KnowledgeNode[];
  onPrefetch?: (id: string) => void;
  onSelectPathTarget: (targetId: string) => void;
  selectedNodeId: string;
}>) {
  const [targetQuery, setTargetQuery] = useState("");
  const candidates = useMemo(
    () => filterPathTargetCandidates(nodes, selectedNodeId, targetQuery, 5),
    [nodes, selectedNodeId, targetQuery],
  );

  return (
    <div className="grid gap-1.5">
      <Input
        aria-label="Search target memory for path"
        className="h-7 text-xs"
        onChange={(event) => setTargetQuery(event.target.value)}
        placeholder="Search target memory…"
        value={targetQuery}
      />
      {candidates.length === 0 ? (
        <p className="m-0 text-xs text-muted-foreground">
          No matching target nodes.
        </p>
      ) : (
        <ul
          aria-label="Path target suggestions"
          className="m-0 grid list-none gap-1 p-0"
        >
          {candidates.map((candidate) => (
            <li key={candidate.id}>
              <button
                className="flex w-full min-w-0 cursor-pointer items-center justify-between gap-2 rounded-md border border-transparent px-2 py-1 text-left text-xs transition-colors hover:border-border hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                onClick={() => {
                  setTargetQuery("");
                  onSelectPathTarget(candidate.id);
                }}
                onFocus={() => onPrefetch?.(candidate.id)}
                onMouseEnter={() => onPrefetch?.(candidate.id)}
                title={candidate.memory.content}
                type="button"
              >
                <span className="min-w-0 truncate text-foreground">
                  {candidate.label}
                </span>
                <span className="shrink-0 text-[10px] uppercase text-muted-foreground">
                  {candidate.memory.type}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function BrainPathFinderPanel({
  activePath,
  isPickingPathTarget,
  nodeById,
  nodes,
  onClearPath,
  onInspect,
  onPrefetch,
  onSelectPathTarget,
  onSwapPathEnds,
  onTogglePickPathTarget,
  relationshipLabelById,
  selectedNode,
}: Readonly<{
  activePath: GraphShortestPath | null;
  isPickingPathTarget: boolean;
  nodeById: ReadonlyMap<string, KnowledgeNode>;
  nodes: readonly KnowledgeNode[];
  onClearPath: () => void;
  onInspect?: (id: string) => Promise<void>;
  onPrefetch?: (id: string) => void;
  onSelectPathTarget: (targetId: string) => void;
  onSwapPathEnds: () => void;
  onTogglePickPathTarget: () => void;
  relationshipLabelById: ReadonlyMap<string, string>;
  selectedNode: KnowledgeNode;
}>) {
  const targetNode = activePath
    ? (nodeById.get(activePath.targetId) ?? null)
    : null;

  return (
    <section
      aria-label="Shortest path finder"
      className="grid gap-2 rounded-lg border border-border bg-card p-2.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <span className="inline-flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
          <Route aria-hidden="true" className="h-3 w-3 shrink-0" />
          Path finder
        </span>
        <div className="flex items-center gap-1">
          <Button
            aria-pressed={isPickingPathTarget}
            className="h-6 gap-1 px-2 text-[11px]"
            onClick={onTogglePickPathTarget}
            size="sm"
            type="button"
            variant={isPickingPathTarget ? "default" : "outline"}
          >
            <Crosshair aria-hidden="true" className="h-3 w-3 shrink-0" />
            {isPickingPathTarget ? "Picking…" : "Pick node"}
          </Button>
          {activePath ? (
            <Button
              aria-label="Clear shortest path"
              className="h-6 w-6 p-0"
              onClick={onClearPath}
              size="sm"
              type="button"
              variant="ghost"
            >
              <X aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
            </Button>
          ) : null}
        </div>
      </div>

      {!activePath ? (
        <PathTargetSearch
          nodes={nodes}
          onPrefetch={onPrefetch}
          onSelectPathTarget={onSelectPathTarget}
          selectedNodeId={selectedNode.id}
        />
      ) : activePath.found ? (
        <div className="grid gap-2">
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <Badge variant="secondary">
              {activePath.hops} {activePath.hops === 1 ? "hop" : "hops"}
            </Badge>
            <Button
              className="h-6 gap-1 px-2 text-[11px]"
              onClick={onSwapPathEnds}
              size="sm"
              type="button"
              variant="ghost"
            >
              <ArrowLeftRight aria-hidden="true" className="h-3 w-3 shrink-0" />
              Swap
            </Button>
          </div>
          <PathStepsChain
            activePath={activePath}
            nodeById={nodeById}
            onInspect={onInspect}
            onPrefetch={onPrefetch}
            relationshipLabelById={relationshipLabelById}
          />
        </div>
      ) : (
        <p className="m-0 text-xs text-muted-foreground">
          No visible path to{" "}
          <strong className="font-medium text-foreground">
            {targetNode?.label ?? activePath.targetId}
          </strong>
          .
        </p>
      )}
    </section>
  );
}

type SidebarPathInputs = Readonly<{
  activePath: GraphShortestPath | null;
  isPickingPathTarget: boolean;
  nodeById: ReadonlyMap<string, KnowledgeNode> | undefined;
  nodes: readonly KnowledgeNode[] | undefined;
  onClearPath: (() => void) | undefined;
  onInspect: ((id: string) => Promise<void>) | undefined;
  onPrefetch: ((id: string) => void) | undefined;
  onSelectPathTarget: ((targetId: string) => void) | undefined;
  onSwapPathEnds: (() => void) | undefined;
  onTogglePickPathTarget: (() => void) | undefined;
  pathPanelNodeId: string | null;
  relationshipLabelById: ReadonlyMap<string, string>;
  selectedNode: KnowledgeNode | null;
}>;

function resolvePathFinderConfig(inputs: SidebarPathInputs) {
  const {
    nodeById,
    nodes,
    onClearPath,
    onSelectPathTarget,
    onSwapPathEnds,
    onTogglePickPathTarget,
    selectedNode,
  } = inputs;
  if (
    !selectedNode ||
    !nodeById ||
    !nodes ||
    nodes.length <= 1 ||
    !onClearPath ||
    !onSelectPathTarget ||
    !onSwapPathEnds ||
    !onTogglePickPathTarget
  ) {
    return null;
  }
  const open = Boolean(
    inputs.activePath ||
    inputs.isPickingPathTarget ||
    inputs.pathPanelNodeId === selectedNode.id,
  );
  return {
    activePath: inputs.activePath,
    isPickingPathTarget: inputs.isPickingPathTarget,
    nodeById,
    nodes,
    onClearPath,
    onInspect: inputs.onInspect,
    onPrefetch: inputs.onPrefetch,
    onSelectPathTarget,
    onSwapPathEnds,
    onTogglePickPathTarget,
    open,
    relationshipLabelById: inputs.relationshipLabelById,
    selectedNode,
  };
}

function ActiveClusterCard({
  cluster,
  onClearCluster,
  onInspect,
  onPrefetch,
}: Readonly<{
  cluster: BrainGraphCluster;
  onClearCluster?: () => void;
  onInspect?: (id: string) => Promise<void>;
  onPrefetch?: (id: string) => void;
}>) {
  return (
    <section
      aria-label="Active cluster summary"
      className="grid gap-1.5 rounded-lg border border-primary/30 bg-card p-2.5 text-xs"
    >
      <div className="flex items-center justify-between gap-1.5">
        <span className="inline-flex min-w-0 items-center gap-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
          <Compass aria-hidden="true" className="h-3 w-3 shrink-0" />
          <span className="truncate">{cluster.label}</span>
        </span>
        {onClearCluster ? (
          <Button
            aria-label="Clear cluster filter"
            className="h-5 w-5 p-0"
            onClick={onClearCluster}
            size="sm"
            type="button"
            variant="ghost"
          >
            <X aria-hidden="true" className="h-3 w-3 shrink-0" />
          </Button>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground tabular-nums">
        <span>{cluster.size} memories</span>
        <span aria-hidden="true">·</span>
        <span>{cluster.linkCount} links</span>
        <span aria-hidden="true">·</span>
        <span>{Math.round(cluster.density * 100)}% dense</span>
      </div>
      {cluster.topTags.length > 0 ? (
        <div className="flex flex-wrap gap-1">
          {cluster.topTags.map((tag) => (
            <Badge className="text-[10px]" key={tag} variant="outline">
              {tag}
            </Badge>
          ))}
        </div>
      ) : null}
      {onInspect ? (
        <Button
          className="h-6 justify-start px-1.5 text-[11px]"
          onClick={() => void onInspect(cluster.hubId)}
          onFocus={() => onPrefetch?.(cluster.hubId)}
          onMouseEnter={() => onPrefetch?.(cluster.hubId)}
          size="sm"
          type="button"
          variant="ghost"
        >
          Hub: <span className="ml-1 truncate font-semibold">{cluster.hubLabel}</span>
        </Button>
      ) : null}
    </section>
  );
}

function TopHubsList({
  onInspect,
  onPrefetch,
  selectedNodeId,
  topHubs,
}: Readonly<{
  onInspect?: (id: string) => Promise<void>;
  onPrefetch?: (id: string) => void;
  selectedNodeId: string | null;
  topHubs: readonly BrainGraphHub[];
}>) {
  if (topHubs.length === 0) return null;

  return (
    <section aria-label="Top graph hubs" className="grid gap-1.5">
      <span className="inline-flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
        <Sparkles aria-hidden="true" className="h-3 w-3 shrink-0" />
        Top hubs
      </span>
      <ul className="m-0 grid list-none gap-1 p-0">
        {topHubs.slice(0, 4).map((hub) => {
          const isSelected = hub.id === selectedNodeId;
          return (
            <li key={hub.id}>
              {onInspect ? (
                <button
                  aria-pressed={isSelected}
                  className={
                    isSelected
                      ? "flex w-full min-w-0 cursor-pointer items-center justify-between gap-2 rounded-md border border-primary bg-background px-2 py-1 text-left text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      : "flex w-full min-w-0 cursor-pointer items-center justify-between gap-2 rounded-md border border-transparent px-2 py-1 text-left text-xs transition-colors hover:border-border hover:bg-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  }
                  onClick={() => void onInspect(hub.id)}
                  onFocus={() => onPrefetch?.(hub.id)}
                  onMouseEnter={() => onPrefetch?.(hub.id)}
                  title={`${hub.label} (${hub.type}) · ${hub.degree} links`}
                  type="button"
                >
                  <span className="min-w-0 truncate font-medium text-foreground">
                    {hub.label}
                  </span>
                  <span className="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-semibold text-muted-foreground tabular-nums">
                    {hub.degree}
                  </span>
                </button>
              ) : (
                <div className="flex items-center justify-between gap-2 px-2 py-1 text-xs">
                  <span className="min-w-0 truncate text-foreground">
                    {hub.label}
                  </span>
                  <span className="shrink-0 text-[10px] text-muted-foreground tabular-nums">
                    {hub.degree}
                  </span>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export const BrainGraphSidebar = memo(function BrainGraphSidebar({
  activeCluster = null,
  activePath = null,
  activeRelationshipFilter = "all",
  isPickingPathTarget = false,
  linkCount,
  neighborhoodHops,
  nodeById,
  nodeCount,
  nodes,
  onClearCluster,
  onClearPath,
  onInspect,
  onNeighborhoodChange,
  onPrefetch,
  onSelectPathTarget,
  onSwapPathEnds,
  onTogglePickPathTarget,
  onToggleRelationshipFilter,
  relationshipDistribution,
  relationshipLabelById,
  selectedNode,
  selectedRelationships,
  selectedSignals,
  topHubs = [],
  visibleRelationshipCount,
}: Readonly<{
  activeCluster?: BrainGraphCluster | null;
  activePath?: GraphShortestPath | null;
  activeRelationshipFilter?: string;
  isPickingPathTarget?: boolean;
  linkCount: number;
  neighborhoodHops: NeighborhoodHops;
  nodeById?: ReadonlyMap<string, KnowledgeNode>;
  nodeCount: number;
  nodes?: readonly KnowledgeNode[];
  onClearCluster?: () => void;
  onClearPath?: () => void;
  onInspect?: (id: string) => Promise<void>;
  onNeighborhoodChange: (hops: NeighborhoodHops) => void;
  onPrefetch?: (id: string) => void;
  onSelectPathTarget?: (targetId: string) => void;
  onSwapPathEnds?: () => void;
  onTogglePickPathTarget?: () => void;
  onToggleRelationshipFilter?: (relationship: string) => void;
  relationshipDistribution: DistributionPoint[];
  relationshipLabelById: Map<string, string>;
  selectedNode: KnowledgeNode | null;
  selectedRelationships: SelectedNodeRelationship[];
  selectedSignals: string[];
  topHubs?: readonly BrainGraphHub[];
  visibleRelationshipCount: number;
}>) {
  const [pathPanelNodeId, setPathPanelNodeId] = useState<string | null>(null);
  const pathConfig = resolvePathFinderConfig({
    activePath,
    isPickingPathTarget,
    nodeById,
    nodes,
    onClearPath,
    onInspect,
    onPrefetch,
    onSelectPathTarget,
    onSwapPathEnds,
    onTogglePickPathTarget,
    pathPanelNodeId,
    relationshipLabelById,
    selectedNode,
  });

  const handleTogglePathPanel = pathConfig
    ? () => {
        if (pathConfig.open) {
          pathConfig.onClearPath();
          setPathPanelNodeId(null);
          return;
        }
        setPathPanelNodeId(pathConfig.selectedNode.id);
      }
    : undefined;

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
      {activeCluster ? (
        <ActiveClusterCard
          cluster={activeCluster}
          onClearCluster={onClearCluster}
          onInspect={onInspect}
          onPrefetch={onPrefetch}
        />
      ) : null}
      <SelectedNodeSummary
        neighborhoodHops={neighborhoodHops}
        onNeighborhoodChange={onNeighborhoodChange}
        onTogglePathPanel={handleTogglePathPanel}
        pathPanelOpen={Boolean(pathConfig?.open)}
        selectedNode={selectedNode}
      />
      {pathConfig?.open ? (
        <BrainPathFinderPanel
          activePath={pathConfig.activePath}
          isPickingPathTarget={pathConfig.isPickingPathTarget}
          nodeById={pathConfig.nodeById}
          nodes={pathConfig.nodes}
          onClearPath={() => {
            pathConfig.onClearPath();
            setPathPanelNodeId(null);
          }}
          onInspect={pathConfig.onInspect}
          onPrefetch={pathConfig.onPrefetch}
          onSelectPathTarget={pathConfig.onSelectPathTarget}
          onSwapPathEnds={pathConfig.onSwapPathEnds}
          onTogglePickPathTarget={pathConfig.onTogglePickPathTarget}
          relationshipLabelById={pathConfig.relationshipLabelById}
          selectedNode={pathConfig.selectedNode}
        />
      ) : null}
      {selectedNode ? (
        <SelectedNodeDetailCard
          selectedNode={selectedNode}
          selectedSignals={selectedSignals}
        />
      ) : null}
      <RelationshipDistributionList
        activeRelationshipFilter={activeRelationshipFilter}
        onToggleRelationshipFilter={onToggleRelationshipFilter}
        relationshipDistribution={relationshipDistribution}
      />
      <TopHubsList
        onInspect={onInspect}
        onPrefetch={onPrefetch}
        selectedNodeId={selectedNode?.id ?? null}
        topHubs={topHubs}
      />
      <SelectedRelationshipsList
        onInspect={onInspect}
        onPrefetch={onPrefetch}
        relationshipLabelById={relationshipLabelById}
        selectedNodeId={selectedNode?.id ?? null}
        selectedRelationships={selectedRelationships}
      />
    </aside>
  );
});
