import type {
  GraphEdge,
  GraphRelationshipDefinition,
  Memory,
} from "@openmemory/client";
import {
  type BrainColorBy,
  type BrainNodeSizing,
  type BrainRenderer,
  classifyBrainRegion,
  DEFAULT_MEMORY_LAB_CONFIG,
  type MemoryLabConfig,
} from "@openmemory/core";
import { Badge, Button, Input, Select, Slider, Switch } from "@openmemory/ui";
import { Box, Clock, Layers, Maximize2, SlidersHorizontal } from "lucide-react";
import {
  Component,
  type ComponentType,
  type ErrorInfo,
  type ReactNode,
  type Ref,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type {
  Brain3DLink,
  Brain3DNode,
  BrainGraph3DProps,
} from "./brain-graph-3d";
import {
  getKnowledgeMap,
  getRelationshipDistribution,
  getSelectedNodeRelationships,
  type KnowledgeNode,
} from "./dashboard-model";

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

  return TYPE_COLORS[memory.type] ?? "#2563eb";
}

export function getBrainColorLegend(colorBy: BrainColorBy): Array<{
  color: string;
  label: string;
}> {
  if (colorBy === "region") {
    return [
      { color: REGION_COLORS.episodic, label: "Episodic" },
      { color: REGION_COLORS.semantic, label: "Semantic" },
      { color: REGION_COLORS.procedural, label: "Procedural" },
    ];
  }

  if (colorBy === "lifecycle") {
    return [
      { color: LIFECYCLE_COLORS.active, label: "Active" },
      { color: LIFECYCLE_COLORS.superseded, label: "Historical / Superseded" },
      { color: LIFECYCLE_COLORS.archived, label: "Archived" },
    ];
  }

  return [
    { color: TYPE_COLORS.fact, label: "Fact" },
    { color: TYPE_COLORS.decision, label: "Decision" },
    { color: TYPE_COLORS.insight, label: "Insight" },
    { color: TYPE_COLORS.preference, label: "Preference" },
    { color: TYPE_COLORS.episode, label: "Episode" },
    { color: TYPE_COLORS.profile, label: "Profile" },
    { color: TYPE_COLORS.procedure, label: "Procedure" },
  ];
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

class WebGLErrorBoundary extends Component<
  {
    children: ReactNode;
    onError: (reason: string) => void;
  },
  { hasError: boolean }
> {
  state = { hasError: false };

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidCatch(error: Error, _info: ErrorInfo) {
    this.props.onError(
      error.message || "3D WebGL renderer failed to initialize.",
    );
  }

  render() {
    if (this.state.hasError) {
      return null;
    }
    return this.props.children;
  }
}

export function BrainKnowledgeMap({
  graphRelationship,
  graphSearch,
  graphType,
  memories,
  memoryLabConfig = DEFAULT_MEMORY_LAB_CONFIG,
  neighbors,
  onGraphRelationshipChange,
  onGraphSearchChange,
  onGraphTypeChange,
  onInspect,
  onUpdateMemoryLabConfig,
  relationshipCatalog,
  selectedMemoryId,
}: Readonly<{
  graphRelationship: string;
  graphSearch: string;
  graphType: string;
  memories: Memory[];
  memoryLabConfig?: MemoryLabConfig;
  neighbors: GraphEdge[];
  onGraphRelationshipChange: (value: string) => void;
  onGraphSearchChange: (value: string) => void;
  onGraphTypeChange: (value: string) => void;
  onInspect: (id: string) => Promise<void>;
  onUpdateMemoryLabConfig?: (
    updater: (previous: MemoryLabConfig) => MemoryLabConfig,
  ) => void;
  relationshipCatalog: GraphRelationshipDefinition[];
  selectedMemoryId: string | null;
}>) {
  const [ForceGraph2D, setForceGraph2D] =
    useState<ForceGraph2DComponent | null>(null);
  const [graph2DError, setGraph2DError] = useState<string | null>(null);
  const [ForceGraph3DView, setForceGraph3DView] =
    useState<ComponentType<BrainGraph3DProps> | null>(null);
  const [webglFallbackReason, setWebglFallbackReason] = useState<string | null>(
    null,
  );
  const [renderer, setRenderer] = useState<BrainRenderer>(
    memoryLabConfig.visualization.defaultRenderer,
  );
  const [colorBy, setColorBy] = useState<BrainColorBy>(
    memoryLabConfig.visualization.colorBy,
  );
  const [nodeSizing, setNodeSizing] = useState<BrainNodeSizing>(
    memoryLabConfig.visualization.nodeSizing,
  );
  const [showEdgeLabels, setShowEdgeLabels] = useState(
    memoryLabConfig.visualization.showEdgeLabels,
  );
  const [showOrphans, setShowOrphans] = useState(
    memoryLabConfig.visualization.showOrphans,
  );
  const [linkParticles, setLinkParticles] = useState(
    memoryLabConfig.visualization.linkParticles,
  );
  const [repulsionStrength, setRepulsionStrength] = useState(
    memoryLabConfig.visualization.repulsionStrength,
  );
  const [linkDistance, setLinkDistance] = useState(
    memoryLabConfig.visualization.linkDistance,
  );
  const [controlsOpen, setControlsOpen] = useState(false);
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const [fitSignal, setFitSignal] = useState(0);
  const [timelineStep, setTimelineStep] = useState<number | null>(null);

  const graph2DRef = useRef<ForceGraph2DMethods | null>(null);
  const frameRef = useRef<HTMLDivElement | null>(null);
  const [graphWidth, setGraphWidth] = useState(680);

  // Sync local graph controls individually when Memory Lab config fields change
  // so toggling renderer/color does not clobber local Display drawer tweaks.
  useEffect(() => {
    setRenderer(memoryLabConfig.visualization.defaultRenderer);
  }, [memoryLabConfig.visualization.defaultRenderer]);
  useEffect(() => {
    setColorBy(memoryLabConfig.visualization.colorBy);
  }, [memoryLabConfig.visualization.colorBy]);
  useEffect(() => {
    setNodeSizing(memoryLabConfig.visualization.nodeSizing);
  }, [memoryLabConfig.visualization.nodeSizing]);
  useEffect(() => {
    setShowEdgeLabels(memoryLabConfig.visualization.showEdgeLabels);
  }, [memoryLabConfig.visualization.showEdgeLabels]);
  useEffect(() => {
    setShowOrphans(memoryLabConfig.visualization.showOrphans);
  }, [memoryLabConfig.visualization.showOrphans]);
  useEffect(() => {
    setLinkParticles(memoryLabConfig.visualization.linkParticles);
  }, [memoryLabConfig.visualization.linkParticles]);
  useEffect(() => {
    setRepulsionStrength(memoryLabConfig.visualization.repulsionStrength);
  }, [memoryLabConfig.visualization.repulsionStrength]);
  useEffect(() => {
    setLinkDistance(memoryLabConfig.visualization.linkDistance);
  }, [memoryLabConfig.visualization.linkDistance]);

  const activeTimelineMemories = useMemo(() => {
    const eligible = memories.filter((memory) => {
      if (memory.status === "forgotten") {
        return false;
      }
      if (
        !memoryLabConfig.evolution.showSuperseded &&
        (memory.status !== "active" || !memory.isLatest)
      ) {
        return false;
      }
      return true;
    });

    const parseTimestamp = (value: string) => {
      const parsed = Date.parse(value);
      return Number.isFinite(parsed) ? parsed : 0;
    };

    return eligible
      .slice()
      .sort(
        (left, right) =>
          parseTimestamp(left.createdAt) - parseTimestamp(right.createdAt) ||
          left.id.localeCompare(right.id),
      );
  }, [memories, memoryLabConfig.evolution.showSuperseded]);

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

  const timeFilteredMemories = useMemo(() => {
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
  }, [activeTimelineMemories, effectiveTimelineStep, isTimeTravelActive]);

  const asOfTimestamp =
    activeTimelineMemories[effectiveTimelineStep - 1]?.createdAt ?? null;

  const memoryTypes = useMemo(
    () =>
      Array.from(new Set(memories.map((memory) => memory.type))).sort(
        (left, right) => left.localeCompare(right),
      ),
    [memories],
  );
  const baseGraph = useMemo(
    () =>
      getKnowledgeMap(timeFilteredMemories, neighbors, selectedMemoryId, {
        relationship: "all",
        search: graphSearch,
        type: graphType,
      }),
    [graphSearch, graphType, neighbors, selectedMemoryId, timeFilteredMemories],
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
      getKnowledgeMap(timeFilteredMemories, neighbors, selectedMemoryId, {
        relationship: graphRelationship,
        search: graphSearch,
        type: graphType,
      }),
    [
      graphRelationship,
      graphSearch,
      graphType,
      neighbors,
      selectedMemoryId,
      timeFilteredMemories,
    ],
  );

  // Compute degree map & orphan filter
  const degreeById = useMemo(() => {
    const counts = new Map<string, number>();
    for (const link of rawGraph.links) {
      counts.set(link.source.id, (counts.get(link.source.id) ?? 0) + 1);
      counts.set(link.target.id, (counts.get(link.target.id) ?? 0) + 1);
    }
    return counts;
  }, [rawGraph.links]);

  const graph = useMemo(() => {
    if (showOrphans || rawGraph.links.length === 0) {
      return rawGraph;
    }

    const connectedNodes = rawGraph.nodes.filter(
      (node) => node.isSelected || (degreeById.get(node.id) ?? 0) > 0,
    );
    const visibleIds = new Set(connectedNodes.map((node) => node.id));
    return {
      nodes: connectedNodes,
      links: rawGraph.links.filter(
        (link) =>
          visibleIds.has(link.source.id) && visibleIds.has(link.target.id),
      ),
    };
  }, [degreeById, rawGraph, showOrphans]);

  const focusNodeId = hoveredNodeId ?? selectedMemoryId;
  const { highlightedNodeIds, highlightedLinkKeys } = useMemo(() => {
    const nodeIds = new Set<string>();
    const linkKeys = new Set<string>();
    if (!focusNodeId) {
      return { highlightedNodeIds: nodeIds, highlightedLinkKeys: linkKeys };
    }

    nodeIds.add(focusNodeId);
    for (const link of graph.links) {
      if (link.source.id === focusNodeId || link.target.id === focusNodeId) {
        nodeIds.add(link.source.id);
        nodeIds.add(link.target.id);
        linkKeys.add(
          `${link.source.id}:${link.target.id}:${link.relationship}`,
        );
      }
    }
    return { highlightedNodeIds: nodeIds, highlightedLinkKeys: linkKeys };
  }, [focusNodeId, graph.links]);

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

  const recencyRange = useMemo(() => {
    const timestamps = graph.nodes
      .map((node) => Date.parse(node.memory.updatedAt))
      .filter((value) => !Number.isNaN(value));
    if (timestamps.length === 0) {
      return { min: 0, max: 1 };
    }
    return {
      min: Math.min(...timestamps),
      max: Math.max(...timestamps),
    };
  }, [graph.nodes]);

  const computeNodeRadius = useCallback(
    (node: KnowledgeNode) => {
      if (node.isSelected) {
        return 13;
      }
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

  const graph2DData = useMemo(
    () => ({
      nodes: graph.nodes.map((node) => ({
        ...node,
        color: getBrainNodeColor(node.memory, colorBy),
        radius: computeNodeRadius(node),
      })),
      links: graph.links.map((link) => ({
        source: link.source.id,
        target: link.target.id,
        relationship: link.relationship,
        weight:
          edgeWeightByKey.get(
            `${link.source.id}:${link.target.id}:${link.relationship}`,
          ) ?? 0.5,
      })),
    }),
    [colorBy, computeNodeRadius, edgeWeightByKey, graph],
  );

  const graph3DNodes = useMemo<Brain3DNode[]>(
    () =>
      graph.nodes.map((node) => ({
        color: getBrainNodeColor(node.memory, colorBy),
        degree: degreeById.get(node.id) ?? 0,
        id: node.id,
        isSelected: node.isSelected,
        label: node.label,
        radius: computeNodeRadius(node),
        region: classifyBrainRegion(node.memory.type),
        title: node.title,
        type: node.memory.type,
      })),
    [colorBy, computeNodeRadius, degreeById, graph.nodes],
  );

  const graph3DLinks = useMemo<Brain3DLink[]>(
    () =>
      graph.links.map((link) => {
        const key = `${link.source.id}:${link.target.id}:${link.relationship}`;
        return {
          key,
          relationship: link.relationship,
          source: link.source.id,
          target: link.target.id,
          weight: edgeWeightByKey.get(key) ?? 0.5,
        };
      }),
    [edgeWeightByKey, graph.links],
  );

  const visibleRelationshipCount = new Set(
    graph.links.map((link) => link.relationship),
  ).size;
  const relationshipDistribution = useMemo(
    () => getRelationshipDistribution(graph.links),
    [graph.links],
  );
  const selectedRelationships = useMemo(
    () => getSelectedNodeRelationships(graph),
    [graph],
  );
  const selectedNode = graph.nodes.find((node) => node.isSelected) ?? null;
  const selectedSignals = selectedNode
    ? Array.from(
        new Set([
          ...selectedNode.memory.tags,
          ...selectedNode.memory.entityIds,
        ]),
      ).slice(0, 6)
    : [];

  const legend = useMemo(() => getBrainColorLegend(colorBy), [colorBy]);

  const fitGraph = useCallback(() => {
    setFitSignal((count) => count + 1);
    if (graph.nodes.length <= 1) {
      graph2DRef.current?.centerAt(0, 0, 350);
      graph2DRef.current?.zoom(1.3, 350);
      return;
    }

    graph2DRef.current?.zoomToFit(350, 48);
  }, [graph.nodes.length]);

  // Lazy-load 2D force graph with error handling
  useEffect(() => {
    let mounted = true;
    void import("react-force-graph-2d")
      .then(({ default: ForceGraph }) => {
        if (mounted) {
          setForceGraph2D(() => ForceGraph as unknown as ForceGraph2DComponent);
          setGraph2DError(null);
        }
      })
      .catch(() => {
        if (mounted) {
          setGraph2DError(
            "Unable to load the 2D graph renderer. Try refreshing the page.",
          );
        }
      });

    return () => {
      mounted = false;
    };
  }, []);

  // Lazy-load 3D brain renderer ONLY when 3D mode is selected
  useEffect(() => {
    if (renderer !== "3d") {
      return;
    }

    if (!detectWebGLSupport()) {
      setWebglFallbackReason(
        "WebGL is unavailable in this browser — showing 2D Brain fallback.",
      );
      return;
    }

    setWebglFallbackReason(null);
    if (ForceGraph3DView) {
      return;
    }

    let mounted = true;
    void import("./brain-graph-3d")
      .then((module) => {
        if (mounted) {
          setForceGraph3DView(() => module.BrainGraph3D);
        }
      })
      .catch(() => {
        if (mounted) {
          setWebglFallbackReason(
            "3D Brain chunk could not initialize — showing 2D Brain fallback.",
          );
        }
      });

    return () => {
      mounted = false;
    };
  }, [ForceGraph3DView, renderer]);

  const shouldRender3D =
    renderer === "3d" && !webglFallbackReason && Boolean(ForceGraph3DView);
  const hasVisibleNodes = graph.nodes.length > 0;

  // Apply live physics forces to 2D graph (including after 3D -> 2D or 0 -> N remounts)
  useEffect(() => {
    if (shouldRender3D || !hasVisibleNodes) {
      return;
    }
    const graph2D = graph2DRef.current;
    if (!graph2D) {
      return;
    }

    const chargeForce = graph2D.d3Force?.("charge") as
      { strength?: (value: number) => void } | undefined;
    chargeForce?.strength?.(-repulsionStrength);

    const linkForce = graph2D.d3Force?.("link") as
      { distance?: (value: number) => void } | undefined;
    linkForce?.distance?.(linkDistance);

    graph2D.d3ReheatSimulation?.();
  }, [
    ForceGraph2D,
    hasVisibleNodes,
    linkDistance,
    repulsionStrength,
    shouldRender3D,
  ]);

  useEffect(() => {
    if (!hasVisibleNodes) {
      return;
    }
    const frame = frameRef.current;
    if (!frame) {
      return;
    }

    const resize = () => {
      setGraphWidth(
        Math.max(320, Math.floor(frame.getBoundingClientRect().width)),
      );
    };
    resize();

    const observer = new ResizeObserver(resize);
    observer.observe(frame);

    return () => observer.disconnect();
  }, [hasVisibleNodes]);

  useEffect(() => {
    const delay = graph.nodes.length > 12 || graphWidth < 480 ? 180 : 120;
    const timeout = window.setTimeout(fitGraph, delay);
    return () => window.clearTimeout(timeout);
  }, [fitGraph, graph.nodes.length, graphWidth]);

  const handleRendererChange = (nextRenderer: BrainRenderer) => {
    setRenderer(nextRenderer);
    if (nextRenderer === "2d") {
      setWebglFallbackReason(null);
    }
    onUpdateMemoryLabConfig?.((prev) => ({
      ...prev,
      visualization: {
        ...prev.visualization,
        defaultRenderer: nextRenderer,
      },
    }));
  };

  const handleColorByChange = (nextColorBy: BrainColorBy) => {
    setColorBy(nextColorBy);
    onUpdateMemoryLabConfig?.((prev) => ({
      ...prev,
      visualization: {
        ...prev.visualization,
        colorBy: nextColorBy,
      },
    }));
  };

  if (graph.nodes.length === 0) {
    return (
      <section className="knowledge-map" aria-label="Knowledge map">
        <GraphExplorerControls
          graphRelationship={graphRelationship}
          graphSearch={graphSearch}
          graphType={graphType}
          memoryTypes={memoryTypes}
          onFit={fitGraph}
          onRelationshipChange={onGraphRelationshipChange}
          onSearchChange={onGraphSearchChange}
          onTypeChange={onGraphTypeChange}
          relationshipLabelById={relationshipLabelById}
          relationshipTypes={relationshipTypes}
        />
        {isTimeTravelActive ? (
          <div
            className="brain-timeline-bar"
            role="region"
            aria-label="Time-travel scrubber"
          >
            <div className="brain-timeline-header">
              <span>
                Time-travel slice paused at {effectiveTimelineStep} of{" "}
                {activeTimelineMemories.length} memories
              </span>
              <Button
                onClick={() => setTimelineStep(null)}
                size="sm"
                type="button"
                variant="outline"
              >
                Live
              </Button>
            </div>
          </div>
        ) : null}
        <div className="empty-map">
          <p className="muted">
            No memories match this graph filter. Clear the filter or capture new
            memories.
          </p>
        </div>
      </section>
    );
  }

  return (
    <section className="knowledge-map" aria-label="Knowledge map">
      <div className="panel-heading">
        <span>Knowledge map</span>
        <strong>
          {graph.nodes.length} nodes · {visibleRelationshipCount} relationships
        </strong>
      </div>
      <GraphExplorerControls
        graphRelationship={graphRelationship}
        graphSearch={graphSearch}
        graphType={graphType}
        memoryTypes={memoryTypes}
        onFit={fitGraph}
        onRelationshipChange={onGraphRelationshipChange}
        onSearchChange={onGraphSearchChange}
        onTypeChange={onGraphTypeChange}
        relationshipLabelById={relationshipLabelById}
        relationshipTypes={relationshipTypes}
      />

      <div aria-label="Brain visualizer controls" className="brain-toolbar">
        <div
          aria-label="Brain renderer mode"
          className="brain-segmented"
          role="group"
        >
          <button
            aria-pressed={renderer === "2d"}
            className={renderer === "2d" ? "active" : undefined}
            onClick={() => handleRendererChange("2d")}
            type="button"
          >
            <Layers aria-hidden="true" />
            2D Canvas
          </button>
          <button
            aria-pressed={renderer === "3d"}
            className={renderer === "3d" ? "active" : undefined}
            onClick={() => handleRendererChange("3d")}
            type="button"
          >
            <Box aria-hidden="true" />
            3D Brain
          </button>
        </div>

        <div
          aria-label="Color brain nodes by"
          className="brain-segmented"
          role="group"
        >
          <button
            aria-pressed={colorBy === "type"}
            className={colorBy === "type" ? "active" : undefined}
            onClick={() => handleColorByChange("type")}
            type="button"
          >
            Type
          </button>
          <button
            aria-pressed={colorBy === "region"}
            className={colorBy === "region" ? "active" : undefined}
            onClick={() => handleColorByChange("region")}
            type="button"
          >
            Brain Region
          </button>
          <button
            aria-pressed={colorBy === "lifecycle"}
            className={colorBy === "lifecycle" ? "active" : undefined}
            onClick={() => handleColorByChange("lifecycle")}
            type="button"
          >
            Lifecycle
          </button>
        </div>

        <div className="brain-toolbar-actions">
          <Button
            aria-expanded={controlsOpen}
            onClick={() => setControlsOpen((open) => !open)}
            size="sm"
            type="button"
            variant="outline"
          >
            <SlidersHorizontal aria-hidden="true" />
            Display
          </Button>
          <Button onClick={fitGraph} size="sm" type="button" variant="outline">
            <Maximize2 aria-hidden="true" />
            Reset zoom
          </Button>
        </div>
      </div>

      <div aria-label="Brain color legend" className="brain-legend">
        {legend.map((entry) => (
          <span className="brain-legend-item" key={entry.label}>
            <i style={{ backgroundColor: entry.color }} />
            {entry.label}
          </span>
        ))}
      </div>

      {controlsOpen ? (
        <div
          aria-label="Brain physics and display controls"
          className="brain-controls-drawer"
        >
          <div className="brain-drawer-switches">
            <label className="brain-inline-toggle">
              <span>Show orphans</span>
              <Switch
                aria-label="Toggle orphan nodes"
                checked={showOrphans}
                onCheckedChange={setShowOrphans}
              />
            </label>
            <label className="brain-inline-toggle">
              <span>Edge labels</span>
              <Switch
                aria-label="Toggle edge labels"
                checked={showEdgeLabels}
                onCheckedChange={setShowEdgeLabels}
              />
            </label>
            <label className="brain-inline-toggle">
              <span>Particle flow</span>
              <Switch
                aria-label="Toggle link particle flow"
                checked={linkParticles}
                onCheckedChange={setLinkParticles}
              />
            </label>
          </div>
          <div className="brain-drawer-sliders">
            <Slider
              id="brainRepulsionSlider"
              label="Repulsion"
              max={400}
              min={30}
              onValueChange={setRepulsionStrength}
              step={10}
              value={repulsionStrength}
              valueLabel={String(repulsionStrength)}
            />
            <Slider
              id="brainLinkDistanceSlider"
              label="Link distance"
              max={200}
              min={30}
              onValueChange={setLinkDistance}
              step={5}
              value={linkDistance}
              valueLabel={`${linkDistance}px`}
            />
            <div className="field">
              <label htmlFor="brainNodeSizing">Node sizing</label>
              <Select
                id="brainNodeSizing"
                onChange={(event) =>
                  setNodeSizing(event.target.value as BrainNodeSizing)
                }
                value={nodeSizing}
              >
                <option value="degree">Degree</option>
                <option value="recency">Recency</option>
              </Select>
            </div>
          </div>
        </div>
      ) : null}

      {memoryLabConfig.evolution.timeTravelEnabled &&
      activeTimelineMemories.length > 1 ? (
        <div aria-label="Time-travel scrubber" className="brain-timeline">
          <div className="brain-timeline-header">
            <span className="brain-timeline-title">
              <Clock aria-hidden="true" />
              Time-Travel
            </span>
            <div className="brain-timeline-meta">
              <Badge variant={isTimeTravelActive ? "default" : "secondary"}>
                {isTimeTravelActive && asOfTimestamp
                  ? `As of ${formatTimelineStamp(asOfTimestamp)}`
                  : "Live (latest)"}
              </Badge>
              <span className="muted">
                {timeFilteredMemories.length} of {activeTimelineMemories.length}{" "}
                memories
              </span>
              {isTimeTravelActive ? (
                <Button
                  onClick={() => setTimelineStep(null)}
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
            className="h-2 w-full cursor-pointer appearance-none rounded-full bg-zinc-200 accent-zinc-950"
            max={activeTimelineMemories.length}
            min={1}
            onChange={(event) => {
              const nextValue = Number(event.target.value);
              setTimelineStep(
                nextValue >= activeTimelineMemories.length ? null : nextValue,
              );
            }}
            step={1}
            type="range"
            value={effectiveTimelineStep}
          />
        </div>
      ) : null}

      {renderer === "3d" && webglFallbackReason ? (
        <div aria-live="polite" className="brain-webgl-fallback" role="status">
          <span>{webglFallbackReason}</span>
        </div>
      ) : null}

      <div className="graph-explorer-grid">
        <div
          className={
            shouldRender3D
              ? "force-graph-frame brain-frame-3d"
              : "force-graph-frame"
          }
          ref={frameRef}
        >
          {shouldRender3D && ForceGraph3DView ? (
            <WebGLErrorBoundary
              onError={(reason) =>
                setWebglFallbackReason(
                  reason && !reason.toLowerCase().includes("webgl")
                    ? `3D Brain renderer error (${reason}) — showing 2D Brain fallback.`
                    : "WebGL context failed in this browser — showing 2D Brain fallback.",
                )
              }
            >
              <ForceGraph3DView
                fitSignal={fitSignal}
                hasHighlightFocus={Boolean(focusNodeId)}
                height={420}
                highlightedLinkKeys={highlightedLinkKeys}
                highlightedNodeIds={highlightedNodeIds}
                linkDistance={linkDistance}
                linkParticles={linkParticles}
                links={graph3DLinks}
                nodes={graph3DNodes}
                onHoverNode={setHoveredNodeId}
                onInspect={onInspect}
                repulsionStrength={repulsionStrength}
                showEdgeLabels={showEdgeLabels}
                width={graphWidth}
              />
            </WebGLErrorBoundary>
          ) : renderer === "3d" && !webglFallbackReason ? (
            <div className="brain-loading">
              <p className="muted">Loading 3D Brain WebGL renderer...</p>
            </div>
          ) : graph2DError ? (
            <div className="brain-loading">
              <p className="muted">{graph2DError}</p>
            </div>
          ) : ForceGraph2D ? (
            <ForceGraph2D
              cooldownTicks={80}
              graphData={graph2DData}
              height={420}
              linkCanvasObject={
                showEdgeLabels
                  ? (rawLink, ctx, globalScale) => {
                      const link = rawLink as {
                        relationship: string;
                        source: { x?: number; y?: number };
                        target: { x?: number; y?: number };
                      };
                      const sx = link.source?.x;
                      const sy = link.source?.y;
                      const tx = link.target?.x;
                      const ty = link.target?.y;
                      if (
                        typeof sx !== "number" ||
                        typeof sy !== "number" ||
                        typeof tx !== "number" ||
                        typeof ty !== "number"
                      ) {
                        return;
                      }
                      const midX = (sx + tx) / 2;
                      const midY = (sy + ty) / 2;
                      const fontSize = Math.max(8, 9.5 / globalScale);
                      ctx.font = `600 ${fontSize}px ui-sans-serif, system-ui`;
                      ctx.textAlign = "center";
                      ctx.textBaseline = "middle";
                      ctx.fillStyle = "rgba(82, 82, 91, 0.82)";
                      ctx.fillText(link.relationship, midX, midY);
                    }
                  : undefined
              }
              linkCanvasObjectMode={showEdgeLabels ? () => "after" : undefined}
              linkColor={(rawLink) => {
                const link = rawLink as {
                  relationship: string;
                  source: { id?: string } | string;
                  target: { id?: string } | string;
                };
                const sourceId =
                  typeof link.source === "string"
                    ? link.source
                    : (link.source?.id ?? "");
                const targetId =
                  typeof link.target === "string"
                    ? link.target
                    : (link.target?.id ?? "");
                const key = `${sourceId}:${targetId}:${link.relationship}`;
                if (focusNodeId) {
                  return highlightedLinkKeys.has(key)
                    ? "rgba(37, 99, 235, 0.72)"
                    : "rgba(113, 113, 122, 0.12)";
                }
                return "rgba(63, 63, 70, 0.28)";
              }}
              linkDirectionalParticleSpeed={0.004}
              linkDirectionalParticles={(rawLink) => {
                if (!linkParticles) {
                  return 0;
                }
                if (!focusNodeId) {
                  return 1;
                }
                const link = rawLink as {
                  relationship: string;
                  source: { id?: string } | string;
                  target: { id?: string } | string;
                };
                const sourceId =
                  typeof link.source === "string"
                    ? link.source
                    : (link.source?.id ?? "");
                const targetId =
                  typeof link.target === "string"
                    ? link.target
                    : (link.target?.id ?? "");
                return highlightedLinkKeys.has(
                  `${sourceId}:${targetId}:${link.relationship}`,
                )
                  ? 2
                  : 0;
              }}
              nodeCanvasObject={(rawNode, ctx, globalScale) => {
                const graphNode = rawNode as KnowledgeNode & {
                  color: string;
                  radius: number;
                };
                const label = truncateGraphLabel(graphNode.label);
                const radius = graphNode.radius ?? graphNode.size;
                const x = graphNode.x ?? 0;
                const y = graphNode.y ?? 0;
                const isHighlighted =
                  !focusNodeId || highlightedNodeIds.has(graphNode.id);

                ctx.save();
                ctx.globalAlpha = isHighlighted ? 1 : 0.22;

                if (graphNode.isSelected) {
                  ctx.beginPath();
                  ctx.arc(x, y, radius + 4, 0, 2 * Math.PI);
                  ctx.fillStyle = "rgba(37, 99, 235, 0.18)";
                  ctx.fill();
                }

                ctx.beginPath();
                ctx.arc(x, y, radius, 0, 2 * Math.PI);
                ctx.fillStyle = graphNode.isSelected
                  ? graphNode.color
                  : "#ffffff";
                ctx.fill();
                ctx.lineWidth = graphNode.isSelected ? 3 : 2.2;
                ctx.strokeStyle = graphNode.color;
                ctx.stroke();

                const fontSize = Math.max(9, 11 / globalScale);
                ctx.font = `700 ${fontSize}px ui-sans-serif, system-ui`;
                ctx.textAlign = "center";
                ctx.textBaseline = "top";
                ctx.fillStyle = "#27272a";
                ctx.fillText(label, x, y + radius + 5 / globalScale);
                ctx.restore();
              }}
              nodeColor={(rawNode) =>
                (rawNode as KnowledgeNode & { color?: string }).color ??
                "#2563eb"
              }
              nodeId="id"
              nodeLabel={(rawNode) => (rawNode as KnowledgeNode).title}
              nodeVal={(rawNode) =>
                (rawNode as KnowledgeNode & { radius?: number }).radius ??
                (rawNode as KnowledgeNode).size
              }
              onEngineStop={fitGraph}
              onNodeClick={(rawNode) =>
                void onInspect((rawNode as KnowledgeNode).id)
              }
              onNodeHover={(rawNode) =>
                setHoveredNodeId((rawNode as KnowledgeNode | null)?.id ?? null)
              }
              ref={graph2DRef}
              width={graphWidth}
            />
          ) : (
            <div className="brain-loading">
              <p className="muted">Loading graph explorer...</p>
            </div>
          )}
        </div>
        <aside
          className="graph-inspector"
          aria-label="Graph relationship summary"
        >
          <div>
            <span>Visible graph</span>
            <strong>{graph.nodes.length}</strong>
            <small>
              {graph.links.length} links · {visibleRelationshipCount} types
            </small>
          </div>
          <div>
            <span>Selected node</span>
            <strong>{selectedNode?.memory.type ?? "None"}</strong>
            <small>{selectedNode?.label ?? "Choose a memory to inspect"}</small>
          </div>
          {selectedNode ? (
            <article
              className="selected-node-detail"
              aria-label="Selected memory graph detail"
            >
              <div>
                <Badge>{selectedNode.memory.type}</Badge>
                <Badge variant="outline">
                  {classifyBrainRegion(selectedNode.memory.type)}
                </Badge>
                <time dateTime={selectedNode.memory.updatedAt}>
                  {formatShortDate(selectedNode.memory.updatedAt)}
                </time>
              </div>
              <p>{selectedNode.memory.content}</p>
              <ul aria-label="Selected memory signals">
                {selectedSignals.map((signal) => (
                  <li key={signal}>{signal}</li>
                ))}
              </ul>
            </article>
          ) : null}
          <ul
            aria-label="Visible relationship types"
            className="relationship-list"
          >
            {relationshipDistribution.length === 0 ? (
              <li className="relationship-row empty">No visible links</li>
            ) : (
              relationshipDistribution.slice(0, 5).map((relationship) => (
                <li className="relationship-row" key={relationship.label}>
                  <span>{relationship.label}</span>
                  <div aria-hidden="true">
                    <i
                      style={{
                        inlineSize: `${Math.max(8, relationship.percent)}%`,
                      }}
                    />
                  </div>
                  <strong>{relationship.count}</strong>
                </li>
              ))
            )}
          </ul>
          <ul
            aria-label="Selected memory relationships"
            className="selected-relationship-list"
          >
            {selectedRelationships.length === 0 ? (
              <li className="selected-relationship-empty">
                Select a memory to inspect direct graph relationships.
              </li>
            ) : (
              selectedRelationships.slice(0, 4).map((relationship) => (
                <li
                  className="selected-relationship-row"
                  key={`${relationship.direction}:${relationship.relationship}:${relationship.memory.id}`}
                >
                  <span>
                    {relationshipLabelById.get(relationship.relationship) ??
                      relationship.relationship}
                  </span>
                  <strong>{relationship.memory.type}</strong>
                  <small>
                    {relationship.direction === "incoming" ? "From" : "To"} ·{" "}
                    {getCompactMemoryText(relationship.memory.content)}
                  </small>
                </li>
              ))
            )}
          </ul>
        </aside>
      </div>
      <div className="graph-node-list">
        {graph.nodes.map((node) => (
          <button
            className={
              node.isSelected ? "graph-node-card selected" : "graph-node-card"
            }
            key={node.id}
            onClick={() => void onInspect(node.id)}
            type="button"
          >
            <span>
              <strong>{node.memory.type}</strong>
              <small>
                {node.memory.tags.slice(0, 3).join(", ") || "untagged"}
              </small>
            </span>
            <span>{node.label}</span>
          </button>
        ))}
      </div>
      <p className="muted">
        Drag nodes to explore memory neighborhoods. Switch between 2D Canvas and
        3D Brain, color by cognitive region, or scrub time-travel to inspect
        evolution.
      </p>
    </section>
  );
}

function GraphExplorerControls({
  graphRelationship,
  graphSearch,
  graphType,
  memoryTypes,
  onFit,
  onRelationshipChange,
  onSearchChange,
  onTypeChange,
  relationshipLabelById,
  relationshipTypes,
}: Readonly<{
  graphRelationship: string;
  graphSearch: string;
  graphType: string;
  memoryTypes: string[];
  onFit: () => void;
  onRelationshipChange: (value: string) => void;
  onSearchChange: (value: string) => void;
  onTypeChange: (value: string) => void;
  relationshipLabelById: Map<string, string>;
  relationshipTypes: string[];
}>) {
  return (
    <div className="graph-controls">
      <Input
        aria-label="Filter graph memories"
        onChange={(event) => onSearchChange(event.target.value)}
        placeholder="Filter memories, tags, or entities"
        value={graphSearch}
      />
      <Select
        aria-label="Filter graph by memory type"
        onChange={(event) => onTypeChange(event.target.value)}
        value={graphType}
      >
        <option value="all">All types</option>
        {memoryTypes.map((type) => (
          <option key={type} value={type}>
            {type}
          </option>
        ))}
      </Select>
      <Select
        aria-label="Filter graph by relationship"
        onChange={(event) => onRelationshipChange(event.target.value)}
        value={graphRelationship}
      >
        <option value="all">All relationships</option>
        {relationshipTypes.map((relationship) => (
          <option key={relationship} value={relationship}>
            {relationshipLabelById.get(relationship) ?? relationship}
          </option>
        ))}
      </Select>
      <Button onClick={onFit} type="button" variant="outline">
        Fit graph
      </Button>
    </div>
  );
}

function formatShortDate(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return "Unknown";
  }

  return date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
}

function formatTimelineStamp(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return "Unknown";
  }

  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function truncateGraphLabel(label: string) {
  return label.length > 16 ? `${label.slice(0, 15)}...` : label;
}

function getCompactMemoryText(content: string) {
  const clean = content.replace(/\s+/g, " ").trim();
  return clean.length > 74 ? `${clean.slice(0, 73)}...` : clean;
}

type ForceGraph2DComponent = ComponentType<{
  cooldownTicks?: number;
  graphData: {
    nodes: Array<KnowledgeNode & { color: string; radius: number }>;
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

type ForceGraph2DMethods = {
  centerAt: (x?: number, y?: number, ms?: number) => void;
  d3Force?: (name: string) => unknown;
  d3ReheatSimulation?: () => void;
  zoom: (scale?: number, ms?: number) => void;
  zoomToFit: (ms?: number, padding?: number) => void;
};
