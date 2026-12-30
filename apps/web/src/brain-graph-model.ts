import type {
  GraphEdge,
  GraphRelationshipDefinition,
  Memory,
} from "@openmemory/client";
import {
  type BrainColorBy,
  classifyBrainRegion,
  type MemoryLabConfig,
} from "@openmemory/core";
import { type ComponentType, type Ref, useCallback, useMemo } from "react";
import type { Brain3DLink, Brain3DNode } from "./brain-graph-3d";
import {
  computeBrainGraphClusters,
  filterGraphByCluster,
  ORPHAN_CLUSTER_ID,
} from "./brain-graph-clusters";
import { buildPathAdjacency, findShortestPath } from "./brain-graph-path";
import {
  filterNeighborhoodGraph,
  getKnowledgeMap,
  getRelationshipDistribution,
  getSelectedNodeRelationships,
  type KnowledgeNode,
  type NeighborhoodHops,
  sortMemoriesByDate,
} from "./dashboard-model";

/** Above this many links, ambient effects are dropped to stay responsive. */
export const DENSE_GRAPH_LINKS = 1500;
/** Node cards added to the page at a time; the canvas shows every node. */
export const NODE_CARD_PAGE_SIZE = 100;

const TYPE_COLORS: Record<string, string> = {
  decision: "#7c3aed",
  episode: "#059669",
  fact: "#2563eb",
  insight: "#0891b2",
  preference: "#d97706",
  procedure: "#4f46e5",
  profile: "#db2777",
};

const REGION_COLORS: Record<string, string> = {
  episodic: "#0891b2",
  procedural: "#f59e0b",
  semantic: "#6366f1",
};

const LIFECYCLE_COLORS: Record<string, string> = {
  active: "#10b981",
  archived: "#64748b",
  historical: "#f59e0b",
  superseded: "#f59e0b",
};

export function getBrainNodeColor(
  memory: Pick<Memory, "isLatest" | "status" | "type">,
  colorBy: BrainColorBy,
): string {
  if (colorBy === "region") {
    return REGION_COLORS[classifyBrainRegion(memory.type)] ?? "#6366f1";
  }

  if (colorBy === "lifecycle") {
    if (memory.status === "active" && memory.isLatest) {
      return LIFECYCLE_COLORS.active;
    }
    if (memory.status === "archived") {
      return LIFECYCLE_COLORS.archived;
    }
    return LIFECYCLE_COLORS.superseded;
  }

  // Own keys only: a type named like an Object.prototype member must take
  // the fallback color, not resolve to an inherited function.
  return Object.hasOwn(TYPE_COLORS, memory.type)
    ? TYPE_COLORS[memory.type]
    : "#2563eb";
}

export type BrainLegendEntry = {
  color: string;
  filterValue?: string;
  label: string;
};

const REGION_LEGEND: BrainLegendEntry[] = [
  { color: REGION_COLORS.episodic, label: "Episodic" },
  { color: REGION_COLORS.semantic, label: "Semantic" },
  { color: REGION_COLORS.procedural, label: "Procedural" },
];

const LIFECYCLE_LEGEND: BrainLegendEntry[] = [
  { color: LIFECYCLE_COLORS.active, label: "Active" },
  { color: LIFECYCLE_COLORS.superseded, label: "Historical / Superseded" },
  { color: LIFECYCLE_COLORS.archived, label: "Archived" },
];

const TYPE_LEGEND: BrainLegendEntry[] = [
  { color: TYPE_COLORS.fact, filterValue: "fact", label: "Fact" },
  { color: TYPE_COLORS.decision, filterValue: "decision", label: "Decision" },
  { color: TYPE_COLORS.insight, filterValue: "insight", label: "Insight" },
  {
    color: TYPE_COLORS.preference,
    filterValue: "preference",
    label: "Preference",
  },
  { color: TYPE_COLORS.episode, filterValue: "episode", label: "Episode" },
  { color: TYPE_COLORS.profile, filterValue: "profile", label: "Profile" },
  {
    color: TYPE_COLORS.procedure,
    filterValue: "procedure",
    label: "Procedure",
  },
];

export function getBrainColorLegend(colorBy: BrainColorBy): BrainLegendEntry[] {
  if (colorBy === "region") {
    return REGION_LEGEND;
  }

  if (colorBy === "lifecycle") {
    return LIFECYCLE_LEGEND;
  }

  return TYPE_LEGEND;
}

export function detectWebGLSupport(): boolean {
  if (typeof document === "undefined") {
    return false;
  }

  try {
    const canvas = document.createElement("canvas");
    const gl =
      canvas.getContext("webgl2", { failIfMajorPerformanceCaveat: false }) ??
      canvas.getContext("webgl", { failIfMajorPerformanceCaveat: false });
    if (!gl) {
      return false;
    }
    const loseContext = gl.getExtension("WEBGL_lose_context");
    loseContext?.loseContext();
    return true;
  } catch {
    return false;
  }
}

let cachedWebGLSupport: boolean | null = null;

export function getWebGLSupportSnapshot(): boolean {
  cachedWebGLSupport ??= detectWebGLSupport();
  return cachedWebGLSupport;
}

export function getAssumedWebGLSupport(): boolean {
  return true;
}

export function subscribeNever(): () => void {
  return () => {};
}

export type VisualizationSettings = MemoryLabConfig["visualization"];
type VisualizationOverride<Key extends keyof VisualizationSettings> = {
  base: VisualizationSettings[Key];
  value: VisualizationSettings[Key];
};
export type VisualizationOverrides = {
  [Key in keyof VisualizationSettings]?: VisualizationOverride<Key>;
};

/**
 * Local display tweaks win only while the Memory Lab field they were made
 * against is unchanged, so a new preset still resets them without effects.
 */
export function resolveVisualization(
  config: VisualizationSettings,
  overrides: VisualizationOverrides,
): VisualizationSettings {
  const resolved: Record<string, unknown> = { ...config };
  for (const [key, override] of Object.entries(overrides)) {
    if (
      override &&
      Object.is(override.base, config[key as keyof VisualizationSettings])
    ) {
      resolved[key] = override.value;
    }
  }
  return resolved as VisualizationSettings;
}

// Explicit locale + time zone keep SSR and hydration output identical while
// reusing ICU formatters instead of constructing one per date cell/tick.
const SHORT_DATE_FORMAT = new Intl.DateTimeFormat("en-US", {
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});

const TIMELINE_STAMP_FORMAT = new Intl.DateTimeFormat("en-US", {
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  month: "short",
  timeZone: "UTC",
  timeZoneName: "short",
});

const DEFAULT_RECENCY_RANGE = { max: 1, min: 0 } as const;
const EMPTY_PATH_ADJACENCY: ReturnType<typeof buildPathAdjacency> = new Map();

/**
 * In "All hops" (0) mode, clicking a node does not narrow the neighborhood,
 * so the root stays null and the graph/2D simulation keep referential identity.
 */
export function resolveNeighborhoodRootId(
  selectedMemoryId: string | null,
  neighborhoodHops: NeighborhoodHops,
): string | null {
  return neighborhoodHops === 0 ? null : selectedMemoryId;
}

export function formatShortDate(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return "Unknown";
  }

  return SHORT_DATE_FORMAT.format(date);
}

export function formatTimelineStamp(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return "Unknown";
  }

  return TIMELINE_STAMP_FORMAT.format(date);
}

export function get2DLinkKey(rawLink: object): string {
  const link = rawLink as {
    relationship: string;
    source: { id?: string } | string;
    target: { id?: string } | string;
  };
  const sourceId =
    typeof link.source === "string" ? link.source : (link.source?.id ?? "");
  const targetId =
    typeof link.target === "string" ? link.target : (link.target?.id ?? "");
  return `${sourceId}:${targetId}:${link.relationship}`;
}

export function truncateGraphLabel(label: string) {
  return label.length > 16 ? `${label.slice(0, 15)}...` : label;
}

export function getCompactMemoryText(content: string) {
  const clean = content.replace(/\s+/g, " ").trim();
  return clean.length > 74 ? `${clean.slice(0, 73)}...` : clean;
}

export type ForceGraph2DComponent = ComponentType<{
  backgroundColor?: string;
  cooldownTicks?: number;
  graphData: {
    nodes: KnowledgeNode[];
    links: Array<{
      relationship: string;
      source: string;
      target: string;
      weight: number;
    }>;
  };
  height?: number;
  linkCanvasObject?: (
    link: object,
    ctx: CanvasRenderingContext2D,
    globalScale: number,
  ) => void;
  linkCanvasObjectMode?: () => "after" | "before" | "replace";
  linkColor?: (link: object) => string;
  linkDirectionalParticleSpeed?: number;
  linkDirectionalParticles?: number | ((link: object) => number);
  linkLabel?: (link: object) => string;
  nodeCanvasObject?: (
    node: object,
    ctx: CanvasRenderingContext2D,
    globalScale: number,
  ) => void;
  nodeColor?: (node: object) => string;
  nodeId?: string;
  nodeLabel?: (node: object) => string;
  nodeVal?: (node: object) => number;
  onEngineStop?: () => void;
  onNodeClick?: (node: object) => void;
  onNodeHover?: (node: object | null) => void;
  ref?: Ref<ForceGraph2DMethods>;
  width?: number;
}>;

export type ForceGraph2DMethods = {
  centerAt: (x?: number, y?: number, ms?: number) => void;
  d3Force?: (name: string) => unknown;
  d3ReheatSimulation?: () => void;
  zoom: (scale?: number, ms?: number) => void;
  zoomToFit: (ms?: number, padding?: number) => void;
};

function filterActiveTimelineMemories(
  memories: Memory[],
  showSuperseded: boolean,
): Memory[] {
  const eligible = memories.filter((memory) => {
    if (memory.status === "forgotten") {
      return false;
    }
    if (!showSuperseded && (memory.status !== "active" || !memory.isLatest)) {
      return false;
    }
    return true;
  });

  return sortMemoriesByDate(eligible, "createdAt", "asc", (left, right) =>
    left.id.localeCompare(right.id),
  );
}

function sliceTimelineMemories(
  activeTimelineMemories: Memory[],
  effectiveTimelineStep: number,
  isTimeTravelActive: boolean,
): Memory[] {
  if (!isTimeTravelActive) {
    return activeTimelineMemories;
  }

  const cutoffMemory = activeTimelineMemories[effectiveTimelineStep - 1];
  if (!cutoffMemory) {
    return activeTimelineMemories;
  }
  const cutoffMs = Date.parse(cutoffMemory.createdAt);
  return activeTimelineMemories.filter((memory, index) => {
    const createdMs = Date.parse(memory.createdAt);
    if (Number.isNaN(createdMs) || Number.isNaN(cutoffMs)) {
      return index < effectiveTimelineStep;
    }
    return (
      createdMs < cutoffMs ||
      (createdMs === cutoffMs && index < effectiveTimelineStep)
    );
  });
}

function computeDegreeMap(
  links: Array<{ source: { id: string }; target: { id: string } }>,
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const link of links) {
    counts.set(link.source.id, (counts.get(link.source.id) ?? 0) + 1);
    counts.set(link.target.id, (counts.get(link.target.id) ?? 0) + 1);
  }
  return counts;
}

export type LinkAdjacencyEntry = {
  linkKeys: string[];
  neighborIds: string[];
};

const EMPTY_HIGHLIGHT_SETS = {
  highlightedLinkKeys: new Set<string>(),
  highlightedNodeIds: new Set<string>(),
};

const EMPTY_2D_DATA: {
  links: Array<{
    relationship: string;
    source: string;
    target: string;
    weight: number;
  }>;
  nodes: KnowledgeNode[];
} = { links: [], nodes: [] };
const EMPTY_3D_NODES: Brain3DNode[] = [];
const EMPTY_3D_LINKS: Brain3DLink[] = [];

/**
 * Indexes incident edges per node once per topology change so hover/focus
 * highlight lookups run in O(deg(v)) instead of scanning every edge in O(E).
 */
export function buildLinkAdjacencyIndex(
  links: ReadonlyArray<{
    relationship: string;
    source: { id: string };
    target: { id: string };
  }>,
): Map<string, LinkAdjacencyEntry> {
  const index = new Map<string, LinkAdjacencyEntry>();
  for (const link of links) {
    const sourceId = link.source.id;
    const targetId = link.target.id;
    const linkKey = `${sourceId}:${targetId}:${link.relationship}`;
    let sourceEntry = index.get(sourceId);
    if (!sourceEntry) {
      sourceEntry = { linkKeys: [], neighborIds: [] };
      index.set(sourceId, sourceEntry);
    }
    sourceEntry.neighborIds.push(targetId);
    sourceEntry.linkKeys.push(linkKey);

    if (targetId !== sourceId) {
      let targetEntry = index.get(targetId);
      if (!targetEntry) {
        targetEntry = { linkKeys: [], neighborIds: [] };
        index.set(targetId, targetEntry);
      }
      targetEntry.neighborIds.push(sourceId);
      targetEntry.linkKeys.push(linkKey);
    }
  }
  return index;
}

export function computeHighlightSetsFromIndex(
  focusNodeId: string | null,
  adjacency: ReadonlyMap<string, LinkAdjacencyEntry>,
): {
  highlightedLinkKeys: Set<string>;
  highlightedNodeIds: Set<string>;
} {
  if (!focusNodeId) {
    return EMPTY_HIGHLIGHT_SETS;
  }

  const nodeIds = new Set<string>([focusNodeId]);
  const linkKeys = new Set<string>();
  const entry = adjacency.get(focusNodeId);
  if (entry) {
    for (const neighborId of entry.neighborIds) {
      nodeIds.add(neighborId);
    }
    for (const linkKey of entry.linkKeys) {
      linkKeys.add(linkKey);
    }
  }
  return { highlightedLinkKeys: linkKeys, highlightedNodeIds: nodeIds };
}

/**
 * Advances time-travel playback by a graph-scaled stride (~36 steps across
 * any timeline size) and parks cleanly at Live (`step: null`) upon reaching
 * the latest memory.
 */
export function advanceTimelineStep(
  step: number | null,
  totalCount: number,
): { playing: boolean; step: number | null } {
  if (totalCount <= 1) {
    return { playing: false, step: null };
  }
  const stride = Math.max(1, Math.ceil(totalCount / 36));
  const next = (step ?? 0) + stride;
  if (next >= totalCount) {
    return { playing: false, step: null };
  }
  return { playing: true, step: next };
}

function computeRecencyRange(nodes: KnowledgeNode[]) {
  const timestamps = nodes
    .map((node) => Date.parse(node.memory.updatedAt))
    .filter((value) => !Number.isNaN(value));
  if (timestamps.length === 0) {
    return { min: 0, max: 1 };
  }
  // A loop, not `Math.min(...timestamps)`: spreading a very large graph
  // into call arguments overflows the stack.
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const timestamp of timestamps) {
    min = Math.min(min, timestamp);
    max = Math.max(max, timestamp);
  }
  return { min, max };
}

export function useBrainGraphModel({
  colorBy,
  focusNodeId,
  graphRelationship,
  graphSearch,
  graphType,
  maxNodes,
  memories,
  memoryLabConfig,
  neighborhoodHops,
  neighbors,
  nodeSizing,
  pathTargetId = null,
  relationshipCatalog,
  selectedClusterId = null,
  selectedMemoryId,
  showOrphans,
  timelineStep,
  want2D = true,
  want3D = true,
}: Readonly<{
  colorBy: BrainColorBy;
  focusNodeId: string | null;
  graphRelationship: string;
  graphSearch: string;
  graphType: string;
  maxNodes?: number;
  memories: Memory[];
  memoryLabConfig: MemoryLabConfig;
  neighborhoodHops: NeighborhoodHops;
  neighbors: GraphEdge[];
  nodeSizing: VisualizationSettings["nodeSizing"];
  pathTargetId?: string | null;
  relationshipCatalog: GraphRelationshipDefinition[];
  selectedClusterId?: string | null;
  selectedMemoryId: string | null;
  showOrphans: boolean;
  timelineStep: number | null;
  want2D?: boolean;
  want3D?: boolean;
}>) {
  const activeTimelineMemories = useMemo(
    () =>
      filterActiveTimelineMemories(
        memories,
        memoryLabConfig.evolution.showSuperseded,
      ),
    [memories, memoryLabConfig.evolution.showSuperseded],
  );

  const effectiveTimelineStep =
    timelineStep === null
      ? activeTimelineMemories.length
      : Math.min(
          Math.max(1, timelineStep),
          Math.max(1, activeTimelineMemories.length),
        );
  const isTimeTravelActive =
    memoryLabConfig.evolution.timeTravelEnabled &&
    activeTimelineMemories.length > 0 &&
    timelineStep !== null &&
    effectiveTimelineStep < activeTimelineMemories.length;

  const timeFilteredMemories = useMemo(
    () =>
      sliceTimelineMemories(
        activeTimelineMemories,
        effectiveTimelineStep,
        isTimeTravelActive,
      ),
    [activeTimelineMemories, effectiveTimelineStep, isTimeTravelActive],
  );

  const asOfTimestamp =
    activeTimelineMemories[effectiveTimelineStep - 1]?.createdAt ?? null;

  const memoryTypes = useMemo(
    () =>
      Array.from(new Set(memories.map((memory) => memory.type))).sort(
        (left, right) => left.localeCompare(right),
      ),
    [memories],
  );

  // Topology is independent of selection: selecting a node must never rebuild
  // graphData or reheat the 2D/3D force simulation.
  const baseGraph = useMemo(
    () =>
      getKnowledgeMap(timeFilteredMemories, neighbors, null, {
        maxNodes,
        relationship: "all",
        search: graphSearch,
        type: graphType,
      }),
    [graphSearch, graphType, maxNodes, neighbors, timeFilteredMemories],
  );

  const relationshipTypes = useMemo(
    () =>
      Array.from(
        new Set([
          ...relationshipCatalog.map(
            (relationship) => relationship.relationship,
          ),
          ...baseGraph.links.map((link) => link.relationship),
        ]),
      ).sort((left, right) => left.localeCompare(right)),
    [baseGraph.links, relationshipCatalog],
  );

  const relationshipLabelById = useMemo(
    () =>
      new Map(
        relationshipCatalog.map((relationship) => [
          relationship.relationship,
          relationship.label,
        ]),
      ),
    [relationshipCatalog],
  );

  const rawGraph = useMemo(
    () =>
      graphRelationship === "all"
        ? baseGraph
        : {
            nodes: baseGraph.nodes,
            links: baseGraph.links.filter(
              (link) => link.relationship === graphRelationship,
            ),
          },
    [baseGraph, graphRelationship],
  );

  const matchingNodes = baseGraph.matchingNodes ?? baseGraph.nodes.length;
  const hiddenByCap = Math.max(0, matchingNodes - baseGraph.nodes.length);

  const degreeById = useMemo(
    () => computeDegreeMap(rawGraph.links),
    [rawGraph.links],
  );

  const clusterSummary = useMemo(
    () => computeBrainGraphClusters(rawGraph.nodes, rawGraph.links),
    [rawGraph.links, rawGraph.nodes],
  );

  const activeCluster = useMemo(
    () =>
      selectedClusterId && selectedClusterId !== ORPHAN_CLUSTER_ID
        ? (clusterSummary.clusters.find(
            (cluster) => cluster.id === selectedClusterId,
          ) ?? null)
        : null,
    [clusterSummary.clusters, selectedClusterId],
  );

  const activeClusterId =
    selectedClusterId === ORPHAN_CLUSTER_ID
      ? clusterSummary.orphanCount > 0
        ? ORPHAN_CLUSTER_ID
        : null
      : (activeCluster?.id ?? null);

  const neighborhoodRootId = resolveNeighborhoodRootId(
    selectedMemoryId,
    neighborhoodHops,
  );

  const graph = useMemo(() => {
    let filtered = rawGraph;
    if (
      !showOrphans &&
      activeClusterId !== ORPHAN_CLUSTER_ID &&
      rawGraph.links.length > 0
    ) {
      const connectedNodes = rawGraph.nodes.filter(
        (node) => (degreeById.get(node.id) ?? 0) > 0,
      );
      const visibleIds = new Set(connectedNodes.map((node) => node.id));
      filtered = {
        nodes: connectedNodes,
        links: rawGraph.links.filter(
          (link) =>
            visibleIds.has(link.source.id) && visibleIds.has(link.target.id),
        ),
      };
    }

    filtered = filterGraphByCluster(
      filtered,
      activeClusterId,
      clusterSummary.clusters,
      clusterSummary.orphanIds,
    );

    return filterNeighborhoodGraph(
      filtered,
      neighborhoodRootId,
      neighborhoodHops,
    );
  }, [
    activeClusterId,
    clusterSummary.clusters,
    clusterSummary.orphanIds,
    degreeById,
    neighborhoodHops,
    neighborhoodRootId,
    rawGraph,
    showOrphans,
  ]);

  const adjacencyByNodeId = useMemo(
    () => buildLinkAdjacencyIndex(graph.links),
    [graph.links],
  );

  const hasPathQuery = Boolean(selectedMemoryId && pathTargetId);
  const pathAdjacency = useMemo(
    () =>
      hasPathQuery ? buildPathAdjacency(graph.links) : EMPTY_PATH_ADJACENCY,
    [graph.links, hasPathQuery],
  );

  const activePath = useMemo(
    () =>
      hasPathQuery
        ? findShortestPath(selectedMemoryId, pathTargetId, pathAdjacency)
        : null,
    [hasPathQuery, pathAdjacency, pathTargetId, selectedMemoryId],
  );

  const { highlightedNodeIds, highlightedLinkKeys } = useMemo(() => {
    const focusHighlights = computeHighlightSetsFromIndex(
      focusNodeId,
      adjacencyByNodeId,
    );
    if (!activePath?.found) {
      return focusHighlights;
    }
    // When tracing a path without active hover, spotlight the exact path.
    if (!focusNodeId || focusNodeId === selectedMemoryId) {
      return {
        highlightedLinkKeys: activePath.linkKeys,
        highlightedNodeIds: activePath.nodeIdSet,
      };
    }
    const mergedNodes = new Set(focusHighlights.highlightedNodeIds);
    for (const id of activePath.nodeIdSet) {
      mergedNodes.add(id);
    }
    const mergedLinks = new Set(focusHighlights.highlightedLinkKeys);
    for (const key of activePath.linkKeys) {
      mergedLinks.add(key);
    }
    return {
      highlightedLinkKeys: mergedLinks,
      highlightedNodeIds: mergedNodes,
    };
  }, [activePath, adjacencyByNodeId, focusNodeId, selectedMemoryId]);

  const edgeWeightByKey = useMemo(() => {
    const map = new Map<string, number>();
    for (const edge of neighbors) {
      map.set(
        `${edge.sourceId}:${edge.targetId}:${edge.relationship}`,
        edge.weight,
      );
    }
    return map;
  }, [neighbors]);

  const recencyRange = useMemo(
    () =>
      nodeSizing === "recency"
        ? computeRecencyRange(graph.nodes)
        : DEFAULT_RECENCY_RANGE,
    [graph.nodes, nodeSizing],
  );

  const computeNodeRadius = useCallback(
    (node: KnowledgeNode) => {
      if (nodeSizing === "recency") {
        const updated = Date.parse(node.memory.updatedAt);
        const span = Math.max(1, recencyRange.max - recencyRange.min);
        const ratio = Number.isNaN(updated)
          ? 0.5
          : (updated - recencyRange.min) / span;
        return Math.round(5.5 + ratio * 6);
      }
      const degree = degreeById.get(node.id) ?? 0;
      return Math.min(
        12,
        5.5 + degree * 1.4 + Math.min(3, node.memory.tags.length * 0.5),
      );
    },
    [degreeById, nodeSizing, recencyRange.max, recencyRange.min],
  );

  // Colors, sizes, and truncated canvas labels stay out of graphData: new data restarts the 2D layout.
  const nodeStyleById = useMemo(
    () =>
      new Map(
        graph.nodes.map((node) => [
          node.id,
          {
            color: getBrainNodeColor(node.memory, colorBy),
            radius: computeNodeRadius(node),
            truncatedLabel: truncateGraphLabel(node.label),
          },
        ]),
      ),
    [colorBy, computeNodeRadius, graph.nodes],
  );

  const graph2DData = useMemo(
    () =>
      want2D
        ? {
            nodes: graph.nodes.map((node) => ({ ...node })),
            links: graph.links.map((link) => ({
              source: link.source.id,
              target: link.target.id,
              relationship: link.relationship,
              weight:
                edgeWeightByKey.get(
                  `${link.source.id}:${link.target.id}:${link.relationship}`,
                ) ?? 0.5,
            })),
          }
        : EMPTY_2D_DATA,
    [edgeWeightByKey, graph, want2D],
  );

  const graph3DNodes = useMemo<Brain3DNode[]>(
    () =>
      want3D
        ? graph.nodes.map((node) => {
            const style = nodeStyleById.get(node.id);
            return {
              accessCount: node.memory.accessCount,
              color: style?.color ?? getBrainNodeColor(node.memory, colorBy),
              degree: degreeById.get(node.id) ?? 0,
              id: node.id,
              isLatest: node.memory.isLatest,
              label: node.label,
              radius: style?.radius ?? computeNodeRadius(node),
              region: classifyBrainRegion(node.memory.type),
              status: node.memory.status,
              tags: node.memory.tags,
              title: node.title,
              type: node.memory.type,
              updatedAt: node.memory.updatedAt,
              utilityQ: node.memory.utilityQ,
            };
          })
        : EMPTY_3D_NODES,
    [
      colorBy,
      computeNodeRadius,
      degreeById,
      graph.nodes,
      nodeStyleById,
      want3D,
    ],
  );

  const graph3DLinks = useMemo<Brain3DLink[]>(
    () =>
      want3D
        ? graph.links.map((link) => {
            const key = `${link.source.id}:${link.target.id}:${link.relationship}`;
            return {
              key,
              relationship: link.relationship,
              source: link.source.id,
              target: link.target.id,
              weight: edgeWeightByKey.get(key) ?? 0.5,
            };
          })
        : EMPTY_3D_LINKS,
    [edgeWeightByKey, graph.links, want3D],
  );

  // Label priority: the best-connected nodes are named first, so a dense graph
  // reads as a few landmarks that fill in as you zoom, not a wall of text.
  const labelRankById = useMemo(() => {
    const ranked = [...graph.nodes].sort(
      (a, b) => (degreeById.get(b.id) ?? 0) - (degreeById.get(a.id) ?? 0),
    );
    return new Map(ranked.map((node, index) => [node.id, index]));
  }, [degreeById, graph.nodes]);

  const nodeById = useMemo(
    () => new Map(graph.nodes.map((node) => [node.id, node])),
    [graph.nodes],
  );

  const relationshipDistribution = useMemo(
    () => getRelationshipDistribution(graph.links),
    [graph.links],
  );
  const selectedNode = useMemo(
    () => (selectedMemoryId ? (nodeById.get(selectedMemoryId) ?? null) : null),
    [nodeById, selectedMemoryId],
  );
  const selectedRelationships = useMemo(
    () => getSelectedNodeRelationships(graph, selectedMemoryId),
    [graph, selectedMemoryId],
  );
  const selectedSignals = useMemo(
    () =>
      selectedNode
        ? Array.from(
            new Set([
              ...selectedNode.memory.tags,
              ...selectedNode.memory.entityIds,
            ]),
          ).slice(0, 6)
        : [],
    [selectedNode],
  );

  const legend = useMemo(() => getBrainColorLegend(colorBy), [colorBy]);

  return {
    activeCluster,
    activeClusterId,
    activePath,
    activeTimelineMemories,
    asOfTimestamp,
    clusters: clusterSummary.clusters,
    degreeById,
    effectiveTimelineStep,
    graph,
    graph2DData,
    graph3DLinks,
    graph3DNodes,
    hiddenByCap,
    highlightedLinkKeys,
    highlightedNodeIds,
    isDenseGraph: graph.links.length > DENSE_GRAPH_LINKS,
    isTimeTravelActive,
    labelRankById,
    legend,
    matchingNodes,
    memoryTypes,
    nodeById,
    nodeStyleById,
    orphanCount: clusterSummary.orphanCount,
    relationshipDistribution,
    relationshipLabelById,
    relationshipTypes,
    selectedNode,
    selectedRelationships,
    selectedSignals,
    timeFilteredMemories,
    topHubs: clusterSummary.topHubs,
    visibleRelationshipCount: relationshipDistribution.length,
  };
}
