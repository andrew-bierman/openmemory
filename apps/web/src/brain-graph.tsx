import type {
  GraphEdge,
  GraphRelationshipDefinition,
  Memory,
} from "@openmemory/client";
import {
  type BrainColorBy,
  type BrainRenderer,
  classifyBrainRegion,
  DEFAULT_MEMORY_LAB_CONFIG,
  type MemoryLabConfig,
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
  Layers,
  Maximize2,
  Network,
  SlidersHorizontal,
} from "lucide-react";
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
  useSyncExternalStore,
} from "react";
import type {
  Brain3DLink,
  Brain3DNode,
  BrainGraph3DProps,
  BrainLayoutMode,
} from "./brain-graph-3d";
import { shouldDrawBrainLabel } from "./brain-label";
import { escapeTooltipHtml } from "./brain-tooltip";
import {
  getKnowledgeMap,
  getRelationshipDistribution,
  getSelectedNodeRelationships,
  type KnowledgeNode,
} from "./dashboard-model";
import { useTheme } from "./lib/theme";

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

let cachedWebGLSupport: boolean | null = null;

function getWebGLSupportSnapshot(): boolean {
  cachedWebGLSupport ??= detectWebGLSupport();
  return cachedWebGLSupport;
}

function getAssumedWebGLSupport(): boolean {
  return true;
}

function subscribeNever(): () => void {
  return () => {};
}

type VisualizationSettings = MemoryLabConfig["visualization"];
type VisualizationOverride<Key extends keyof VisualizationSettings> = {
  base: VisualizationSettings[Key];
  value: VisualizationSettings[Key];
};
type VisualizationOverrides = {
  [Key in keyof VisualizationSettings]?: VisualizationOverride<Key>;
};

/**
 * Local display tweaks win only while the Memory Lab field they were made
 * against is unchanged, so a new preset still resets them without effects.
 */
function resolveVisualization(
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
    console.error("[brain] 3D renderer crashed", error);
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

/** Above this many links, ambient effects are dropped to stay responsive. */
export const DENSE_GRAPH_LINKS = 1500;
/** Node cards added to the page at a time; the canvas shows every node. */
export const NODE_CARD_PAGE_SIZE = 100;

export function BrainKnowledgeMap({
  graphRelationship,
  graphSearch,
  graphType,
  maxNodes,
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
  /** Render cap; the header reports how many matching nodes it hides. */
  maxNodes?: number;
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
  const { resolvedTheme } = useTheme();
  const isDark = resolvedTheme === "dark";
  const [ForceGraph2D, setForceGraph2D] =
    useState<ForceGraph2DComponent | null>(null);
  const [graph2DError, setGraph2DError] = useState<string | null>(null);
  const [ForceGraph3DView, setForceGraph3DView] =
    useState<ComponentType<BrainGraph3DProps> | null>(null);
  const [runtimeFallbackReason, setRuntimeFallbackReason] = useState<
    string | null
  >(null);
  const [visualizationOverrides, setVisualizationOverrides] =
    useState<VisualizationOverrides>({});
  const [layoutMode, setLayoutMode] = useState<BrainLayoutMode>("atlas");
  const {
    colorBy,
    defaultRenderer: renderer,
    linkDistance,
    linkParticles,
    nodeSizing,
    repulsionStrength,
    showEdgeLabels,
    showOrphans,
  } = resolveVisualization(
    memoryLabConfig.visualization,
    visualizationOverrides,
  );
  const configVisualization = memoryLabConfig.visualization;
  const overrideVisualization = useCallback(
    <Key extends keyof VisualizationSettings>(
      key: Key,
      value: VisualizationSettings[Key],
    ) => {
      setVisualizationOverrides((previous) => ({
        ...previous,
        [key]: { base: configVisualization[key], value },
      }));
    },
    [configVisualization],
  );
  const webglSupported = useSyncExternalStore(
    subscribeNever,
    renderer === "3d" ? getWebGLSupportSnapshot : getAssumedWebGLSupport,
    getAssumedWebGLSupport,
  );
  const webglFallbackReason =
    renderer !== "3d"
      ? null
      : webglSupported
        ? runtimeFallbackReason
        : "WebGL is unavailable in this browser — showing 2D Brain fallback.";
  const [controlsOpen, setControlsOpen] = useState(false);
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const [fitSignal, setFitSignal] = useState(0);
  const [cardLimit, setCardLimit] = useState(NODE_CARD_PAGE_SIZE);
  const [timelineStep, setTimelineStep] = useState<number | null>(null);

  const graph2DRef = useRef<ForceGraph2DMethods | null>(null);
  const frameRef = useRef<HTMLDivElement | null>(null);
  const [graphWidth, setGraphWidth] = useState(680);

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
      (node) => (degreeById.get(node.id) ?? 0) > 0,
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

  // Ambient particles force a full redraw every frame; dense graphs only
  // animate the links around the focused node.
  const isDenseGraph = graph.links.length > DENSE_GRAPH_LINKS;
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
    // A loop, not `Math.min(...timestamps)`: spreading a very large graph
    // into call arguments overflows the stack.
    let min = Number.POSITIVE_INFINITY;
    let max = Number.NEGATIVE_INFINITY;
    for (const timestamp of timestamps) {
      min = Math.min(min, timestamp);
      max = Math.max(max, timestamp);
    }
    return { min, max };
  }, [graph.nodes]);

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
        accessCount: node.memory.accessCount,
        color: getBrainNodeColor(node.memory, colorBy),
        degree: degreeById.get(node.id) ?? 0,
        id: node.id,
        isLatest: node.memory.isLatest,
        label: node.label,
        radius: computeNodeRadius(node),
        region: classifyBrainRegion(node.memory.type),
        status: node.memory.status,
        tags: node.memory.tags,
        title: node.title,
        type: node.memory.type,
        updatedAt: node.memory.updatedAt,
        utilityQ: node.memory.utilityQ,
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
  const selectedNode = useMemo(
    () => graph.nodes.find((node) => node.id === selectedMemoryId) ?? null,
    [graph.nodes, selectedMemoryId],
  );
  const selectedRelationships = useMemo(
    () =>
      selectedNode
        ? getSelectedNodeRelationships({
            links: graph.links,
            nodes: [{ ...selectedNode, isSelected: true }],
          })
        : [],
    [graph.links, selectedNode],
  );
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
      .catch((error: unknown) => {
        // Never swallow renderer failures silently: tests and monitoring
        // watch console errors.
        console.error("[brain] 2D renderer failed to load", error);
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
    if (renderer !== "3d" || !webglSupported || ForceGraph3DView) {
      return;
    }

    let mounted = true;
    void import("./brain-graph-3d")
      .then((module) => {
        if (mounted) {
          setForceGraph3DView(() => module.BrainGraph3D);
        }
      })
      .catch((error: unknown) => {
        console.error("[brain] 3D renderer failed to load", error);
        if (mounted) {
          setRuntimeFallbackReason(
            "3D Brain chunk could not initialize — showing 2D Brain fallback.",
          );
        }
      });

    return () => {
      mounted = false;
    };
  }, [ForceGraph3DView, renderer, webglSupported]);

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

  // Re-runs when the lazy 2D renderer arrives; an earlier fit had no canvas.
  useEffect(() => {
    if (!shouldRender3D && !ForceGraph2D) {
      return;
    }
    const delay = graph.nodes.length > 12 || graphWidth < 480 ? 180 : 120;
    const timeout = window.setTimeout(fitGraph, delay);
    return () => window.clearTimeout(timeout);
  }, [ForceGraph2D, fitGraph, graph.nodes.length, graphWidth, shouldRender3D]);

  const handleRendererChange = (nextRenderer: BrainRenderer) => {
    overrideVisualization("defaultRenderer", nextRenderer);
    // Switching renderers retries 3D after a transient runtime failure.
    setRuntimeFallbackReason(null);
    onUpdateMemoryLabConfig?.((prev) => ({
      ...prev,
      visualization: {
        ...prev.visualization,
        defaultRenderer: nextRenderer,
      },
    }));
  };

  const handleColorByChange = (nextColorBy: BrainColorBy) => {
    overrideVisualization("colorBy", nextColorBy);
    onUpdateMemoryLabConfig?.((prev) => ({
      ...prev,
      visualization: {
        ...prev.visualization,
        colorBy: nextColorBy,
      },
    }));
  };

  const handleWebGLError = useCallback((reason: string) => {
    setRuntimeFallbackReason(
      reason && !reason.toLowerCase().includes("webgl")
        ? `3D Brain renderer error (${reason}) — showing 2D Brain fallback.`
        : "WebGL context failed in this browser — showing 2D Brain fallback.",
    );
  }, []);

  const handle2DLinkCanvasObject = useCallback(
    (rawLink: object, ctx: CanvasRenderingContext2D, globalScale: number) => {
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
      const fontSize = Math.max(8, 9.5 / globalScale);
      ctx.font = `600 ${fontSize}px ui-sans-serif, system-ui`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = isDark
        ? "rgba(212, 212, 216, 0.85)"
        : "rgba(82, 82, 91, 0.82)";
      ctx.fillText(link.relationship, (sx + tx) / 2, (sy + ty) / 2);
    },
    [isDark],
  );

  const handle2DLinkColor = useCallback(
    (rawLink: object) => {
      if (focusNodeId) {
        return highlightedLinkKeys.has(get2DLinkKey(rawLink))
          ? isDark
            ? "rgba(250, 250, 250, 0.78)"
            : "rgba(24, 24, 27, 0.75)"
          : isDark
            ? "rgba(161, 161, 170, 0.14)"
            : "rgba(113, 113, 122, 0.14)";
      }
      return isDark ? "rgba(161, 161, 170, 0.36)" : "rgba(63, 63, 70, 0.28)";
    },
    [focusNodeId, highlightedLinkKeys, isDark],
  );

  const handle2DLinkParticles = useCallback(
    (rawLink: object) => {
      if (!linkParticles) {
        return 0;
      }
      if (!focusNodeId) {
        return isDenseGraph ? 0 : 1;
      }
      return highlightedLinkKeys.has(get2DLinkKey(rawLink)) ? 2 : 0;
    },
    [focusNodeId, highlightedLinkKeys, isDenseGraph, linkParticles],
  );

  // Label priority: the best-connected nodes are named first, so a dense graph
  // reads as a few landmarks that fill in as you zoom, not a wall of text.
  const labelRankById = useMemo(() => {
    const ranked = [...graph.nodes].sort(
      (a, b) => (degreeById.get(b.id) ?? 0) - (degreeById.get(a.id) ?? 0),
    );
    return new Map(ranked.map((node, index) => [node.id, index]));
  }, [degreeById, graph.nodes]);

  const handle2DNodeCanvasObject = useCallback(
    (rawNode: object, ctx: CanvasRenderingContext2D, globalScale: number) => {
      const graphNode = rawNode as KnowledgeNode & {
        color: string;
        radius: number;
      };
      const isSelected = graphNode.id === selectedMemoryId;
      const label = truncateGraphLabel(graphNode.label);
      const radius = isSelected ? 13 : (graphNode.radius ?? graphNode.size);
      const x = graphNode.x ?? 0;
      const y = graphNode.y ?? 0;
      const isHighlighted =
        !focusNodeId || highlightedNodeIds.has(graphNode.id);

      ctx.save();
      ctx.globalAlpha = isHighlighted ? 1 : 0.22;

      if (isSelected) {
        ctx.beginPath();
        ctx.arc(x, y, radius + 4, 0, 2 * Math.PI);
        ctx.fillStyle = isDark
          ? "rgba(250, 250, 250, 0.16)"
          : "rgba(24, 24, 27, 0.12)";
        ctx.fill();
      }

      ctx.beginPath();
      ctx.arc(x, y, radius, 0, 2 * Math.PI);
      ctx.fillStyle = isSelected
        ? graphNode.color
        : isDark
          ? "#18181b"
          : "#ffffff";
      ctx.fill();
      ctx.lineWidth = isSelected ? 3 : 2.2;
      ctx.strokeStyle = graphNode.color;
      ctx.stroke();

      if (
        shouldDrawBrainLabel({
          globalScale,
          isEmphasized:
            isSelected ||
            graphNode.id === hoveredNodeId ||
            Boolean(focusNodeId && isHighlighted),
          nodeCount: labelRankById.size,
          rank: labelRankById.get(graphNode.id) ?? Number.MAX_SAFE_INTEGER,
        })
      ) {
        const fontSize = Math.max(9, 11 / globalScale);
        ctx.font = `700 ${fontSize}px ui-sans-serif, system-ui`;
        ctx.textAlign = "center";
        ctx.textBaseline = "top";
        ctx.fillStyle = isDark ? "#e4e4e7" : "#27272a";
        ctx.fillText(label, x, y + radius + 5 / globalScale);
      }
      ctx.restore();
    },
    [
      focusNodeId,
      highlightedNodeIds,
      hoveredNodeId,
      isDark,
      labelRankById,
      selectedMemoryId,
    ],
  );

  const handle2DNodeVal = useCallback(
    (rawNode: object) => {
      const node = rawNode as KnowledgeNode & { radius?: number };
      return node.id === selectedMemoryId ? 13 : (node.radius ?? node.size);
    },
    [selectedMemoryId],
  );

  const handle2DNodeClick = useCallback(
    (rawNode: object) => void onInspect((rawNode as KnowledgeNode).id),
    [onInspect],
  );

  const handle2DNodeHover = useCallback((rawNode: object | null) => {
    setHoveredNodeId((rawNode as KnowledgeNode | null)?.id ?? null);
  }, []);

  if (graph.nodes.length === 0) {
    return (
      <section
        aria-label="Knowledge map"
        className="relative min-w-0 max-w-full overflow-hidden rounded-lg border border-border bg-card p-3.5 shadow-xs sm:p-4"
      >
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
            aria-label="Time-travel scrubber"
            className="mb-2.5 grid gap-2 rounded-lg border border-border bg-muted/60 px-3 py-2.5"
            role="region"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
              <span>
                Time-travel paused at {effectiveTimelineStep} of{" "}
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
        <div className="grid min-h-[180px] place-items-center text-center">
          <p className="m-0 text-sm text-muted-foreground">
            No memories match this filter.
          </p>
        </div>
      </section>
    );
  }

  return (
    <section
      aria-label="Knowledge map"
      className="relative min-w-0 max-w-full overflow-hidden rounded-lg border border-border bg-card p-3.5 shadow-xs sm:p-4"
    >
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
          {graph.nodes.length.toLocaleString("en-US")} nodes ·{" "}
          {visibleRelationshipCount} relationships
          {hiddenByCap > 0 ? (
            <span className="font-normal text-muted-foreground">
              {" "}
              · cap hides {hiddenByCap.toLocaleString("en-US")} of{" "}
              {matchingNodes.toLocaleString("en-US")}
            </span>
          ) : null}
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
            className={
              renderer === "2d"
                ? "inline-flex cursor-pointer items-center pointer-coarse:min-h-10 gap-1.5 rounded-md bg-background px-2.5 py-1 text-xs font-semibold text-foreground shadow-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                : "inline-flex cursor-pointer items-center pointer-coarse:min-h-10 gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            }
            onClick={() => handleRendererChange("2d")}
            type="button"
          >
            <Layers aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
            2D Canvas
          </button>
          <button
            aria-pressed={renderer === "3d"}
            className={
              renderer === "3d"
                ? "inline-flex cursor-pointer items-center pointer-coarse:min-h-10 gap-1.5 rounded-md bg-background px-2.5 py-1 text-xs font-semibold text-foreground shadow-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                : "inline-flex cursor-pointer items-center pointer-coarse:min-h-10 gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            }
            onClick={() => handleRendererChange("3d")}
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
              className={
                layoutMode === "atlas"
                  ? "inline-flex cursor-pointer items-center pointer-coarse:min-h-10 gap-1.5 rounded-md bg-background px-2.5 py-1 text-xs font-semibold text-foreground shadow-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  : "inline-flex cursor-pointer items-center pointer-coarse:min-h-10 gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              }
              onClick={() => setLayoutMode("atlas")}
              type="button"
            >
              <Brain aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
              Brain Atlas
            </button>
            <button
              aria-pressed={layoutMode === "force"}
              className={
                layoutMode === "force"
                  ? "inline-flex cursor-pointer items-center pointer-coarse:min-h-10 gap-1.5 rounded-md bg-background px-2.5 py-1 text-xs font-semibold text-foreground shadow-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  : "inline-flex cursor-pointer items-center pointer-coarse:min-h-10 gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              }
              onClick={() => setLayoutMode("force")}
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
            className={
              colorBy === "type"
                ? "inline-flex cursor-pointer items-center pointer-coarse:min-h-10 rounded-md bg-background px-2.5 py-1 text-xs font-semibold text-foreground shadow-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                : "inline-flex cursor-pointer items-center pointer-coarse:min-h-10 rounded-md px-2.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            }
            onClick={() => handleColorByChange("type")}
            type="button"
          >
            Type
          </button>
          <button
            aria-pressed={colorBy === "region"}
            className={
              colorBy === "region"
                ? "inline-flex cursor-pointer items-center pointer-coarse:min-h-10 rounded-md bg-background px-2.5 py-1 text-xs font-semibold text-foreground shadow-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                : "inline-flex cursor-pointer items-center pointer-coarse:min-h-10 rounded-md px-2.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            }
            onClick={() => handleColorByChange("region")}
            type="button"
          >
            Brain Region
          </button>
          <button
            aria-pressed={colorBy === "lifecycle"}
            className={
              colorBy === "lifecycle"
                ? "inline-flex cursor-pointer items-center pointer-coarse:min-h-10 rounded-md bg-background px-2.5 py-1 text-xs font-semibold text-foreground shadow-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                : "inline-flex cursor-pointer items-center pointer-coarse:min-h-10 rounded-md px-2.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            }
            onClick={() => handleColorByChange("lifecycle")}
            type="button"
          >
            Lifecycle
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            aria-expanded={controlsOpen}
            onClick={() => setControlsOpen((open) => !open)}
            size="sm"
            type="button"
            variant="outline"
          >
            <SlidersHorizontal aria-hidden="true" className="h-3.5 w-3.5" />
            Display
          </Button>
          <Button onClick={fitGraph} size="sm" type="button" variant="outline">
            <Maximize2 aria-hidden="true" className="h-3.5 w-3.5" />
            Reset zoom
          </Button>
        </div>
      </div>

      <div
        aria-label="Brain color legend"
        className="mb-2.5 flex flex-wrap items-center gap-3 text-xs text-muted-foreground"
      >
        {legend.map((entry) => (
          <span
            className="inline-flex items-center gap-1.5 font-medium"
            key={entry.label}
          >
            <i
              className="inline-block h-2.5 w-2.5 rounded-full"
              style={{ backgroundColor: entry.color }}
            />
            {entry.label}
          </span>
        ))}
      </div>

      {controlsOpen ? (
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
                onCheckedChange={(checked) =>
                  overrideVisualization("showOrphans", checked)
                }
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
                  overrideVisualization("showEdgeLabels", checked)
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
                  overrideVisualization("linkParticles", checked)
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
              onValueChange={(value) =>
                overrideVisualization("repulsionStrength", value)
              }
              step={10}
              value={repulsionStrength}
              valueLabel={String(repulsionStrength)}
            />
            <Slider
              id="brainLinkDistanceSlider"
              label="Link distance"
              max={200}
              min={30}
              onValueChange={(value) =>
                overrideVisualization("linkDistance", value)
              }
              step={5}
              value={linkDistance}
              valueLabel={`${linkDistance}px`}
            />
            <div className="grid min-w-0 gap-1.5">
              <Label htmlFor="brainNodeSizing">Node sizing</Label>
              <NativeSelect
                id="brainNodeSizing"
                onChange={(event) =>
                  overrideVisualization(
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
      ) : null}

      {memoryLabConfig.evolution.timeTravelEnabled &&
      activeTimelineMemories.length > 1 ? (
        <div
          aria-label="Time-travel scrubber"
          className="mb-2.5 grid gap-2 rounded-lg border border-border bg-muted/50 px-3 py-2.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-foreground">
              <Clock
                aria-hidden="true"
                className="h-3.5 w-3.5 text-muted-foreground"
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
            className="h-2 w-full cursor-pointer appearance-none rounded-full bg-muted accent-primary"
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
        <div
          aria-live="polite"
          className="brain-webgl-fallback mb-2.5 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200"
          role="status"
        >
          <span>{webglFallbackReason}</span>
        </div>
      ) : null}

      <div className="grid min-w-0 grid-cols-1 items-stretch gap-3 xl:grid-cols-[minmax(0,1fr)_300px]">
        <div
          className={
            shouldRender3D
              ? isDark
                ? "force-graph-frame brain-frame-3d min-h-[300px] w-full max-w-full min-w-0 overflow-hidden rounded-lg border border-zinc-800 bg-zinc-950 sm:min-h-[420px] [&_canvas]:block"
                : "force-graph-frame brain-frame-3d min-h-[300px] w-full max-w-full min-w-0 overflow-hidden rounded-lg border border-border bg-zinc-50 sm:min-h-[420px] [&_canvas]:block"
              : "force-graph-frame min-h-[300px] w-full max-w-full min-w-0 overflow-hidden rounded-lg border border-border bg-sidebar sm:min-h-[420px] [&_canvas]:block"
          }
          ref={frameRef}
        >
          {shouldRender3D && ForceGraph3DView ? (
            <WebGLErrorBoundary onError={handleWebGLError}>
              <ForceGraph3DView
                fitSignal={fitSignal}
                hasHighlightFocus={Boolean(focusNodeId)}
                height={420}
                highlightedLinkKeys={highlightedLinkKeys}
                highlightedNodeIds={highlightedNodeIds}
                isDark={isDark}
                layoutMode={layoutMode}
                linkDistance={linkDistance}
                linkParticles={linkParticles}
                links={graph3DLinks}
                nodes={graph3DNodes}
                onHoverNode={setHoveredNodeId}
                onInspect={onInspect}
                repulsionStrength={repulsionStrength}
                selectedMemoryId={selectedMemoryId}
                showEdgeLabels={showEdgeLabels}
                width={graphWidth}
              />
            </WebGLErrorBoundary>
          ) : renderer === "3d" && !webglFallbackReason ? (
            <div className="grid min-h-[300px] place-items-center sm:min-h-[420px]">
              <p className="text-xs text-muted-foreground">
                Loading 3D Brain WebGL renderer...
              </p>
            </div>
          ) : graph2DError ? (
            <div className="grid min-h-[300px] place-items-center sm:min-h-[420px]">
              <p className="text-xs text-muted-foreground">{graph2DError}</p>
            </div>
          ) : ForceGraph2D ? (
            <ForceGraph2D
              backgroundColor={isDark ? "#0c0c0e" : "#fafafa"}
              cooldownTicks={80}
              graphData={graph2DData}
              height={420}
              linkCanvasObject={
                showEdgeLabels ? handle2DLinkCanvasObject : undefined
              }
              linkCanvasObjectMode={showEdgeLabels ? () => "after" : undefined}
              linkLabel={() => ""}
              linkColor={handle2DLinkColor}
              linkDirectionalParticleSpeed={0.004}
              linkDirectionalParticles={handle2DLinkParticles}
              nodeCanvasObject={handle2DNodeCanvasObject}
              nodeColor={(rawNode) =>
                (rawNode as KnowledgeNode & { color?: string }).color ??
                "#2563eb"
              }
              nodeId="id"
              nodeLabel={(rawNode) =>
                escapeTooltipHtml((rawNode as KnowledgeNode).title)
              }
              nodeVal={handle2DNodeVal}
              onEngineStop={fitGraph}
              onNodeClick={handle2DNodeClick}
              onNodeHover={handle2DNodeHover}
              ref={graph2DRef}
              width={graphWidth}
            />
          ) : (
            <div className="grid min-h-[300px] place-items-center sm:min-h-[420px]">
              <p className="text-xs text-muted-foreground">
                Loading graph explorer...
              </p>
            </div>
          )}
        </div>

        <aside
          aria-label="Graph relationship summary"
          className="grid min-w-0 content-start gap-2.5 rounded-lg border border-border bg-muted/50 p-3"
        >
          <div className="grid gap-0.5 border-b border-border pb-2.5">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
              Visible graph
            </span>
            <strong className="text-xl font-bold text-foreground tabular-nums">
              {graph.nodes.length}
            </strong>
            <small className="truncate text-xs text-muted-foreground tabular-nums">
              {graph.links.length} links · {visibleRelationshipCount} types
            </small>
          </div>
          <div className="grid gap-0.5 border-b border-border pb-2.5">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
              Selected node
            </span>
            <strong className="text-base font-bold text-foreground">
              {selectedNode?.memory.type ?? "None"}
            </strong>
            <small className="truncate text-xs text-muted-foreground">
              {selectedNode?.label ?? "Select a node to inspect"}
            </small>
          </div>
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
            className="m-0 grid list-none gap-2 p-0"
          >
            {relationshipDistribution.length === 0 ? (
              <li className="text-xs text-muted-foreground">
                No visible links
              </li>
            ) : (
              relationshipDistribution.slice(0, 5).map((relationship) => (
                <li
                  className="grid grid-cols-[minmax(70px,1fr)_minmax(44px,0.8fr)_auto] items-center gap-2 text-xs"
                  key={relationship.label}
                >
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
                </li>
              ))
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
              selectedRelationships.slice(0, 4).map((relationship) => (
                <li
                  className="grid gap-0.5 rounded-lg border border-border bg-card p-2.5"
                  key={`${relationship.direction}:${relationship.relationship}:${relationship.memory.id}`}
                >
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
                </li>
              ))
            )}
          </ul>
        </aside>
      </div>

      <div className="mt-3 grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
        {graph.nodes.slice(0, cardLimit).map((node) => (
          <button
            className={
              node.id === selectedMemoryId
                ? "graph-node-card flex min-h-[70px] min-w-0 cursor-pointer flex-col items-stretch justify-between gap-1.5 rounded-lg border border-primary bg-muted/70 p-2.5 text-left ring-1 ring-primary transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                : "graph-node-card flex min-h-[70px] min-w-0 cursor-pointer flex-col items-stretch justify-between gap-1.5 rounded-lg border border-border bg-card p-2.5 text-left transition-colors hover:border-foreground/30 hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            }
            key={node.id}
            onClick={() => void onInspect(node.id)}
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
      {graph.nodes.length > cardLimit ? (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <span
            className="text-xs text-muted-foreground tabular-nums"
            data-testid="node-card-count"
          >
            Listing {cardLimit.toLocaleString("en-US")} of{" "}
            {graph.nodes.length.toLocaleString("en-US")} nodes
          </span>
          <Button
            onClick={() => setCardLimit((limit) => limit + NODE_CARD_PAGE_SIZE)}
            size="sm"
            type="button"
            variant="outline"
          >
            Show more
          </Button>
        </div>
      ) : null}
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
    <div className="graph-controls mb-3 grid min-w-0 grid-cols-1 gap-2 md:grid-cols-[minmax(0,1fr)_140px_170px_auto]">
      <Input
        aria-label="Filter graph memories"
        onChange={(event) => onSearchChange(event.target.value)}
        placeholder="Filter memories, tags, or entities"
        value={graphSearch}
      />
      <NativeSelect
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
      </NativeSelect>
      <NativeSelect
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
      </NativeSelect>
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

  // Explicit locale + time zone keep SSR and hydration output identical.
  return date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

function formatTimelineStamp(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return "Unknown";
  }

  return date.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC",
    timeZoneName: "short",
  });
}

function get2DLinkKey(rawLink: object): string {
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

function truncateGraphLabel(label: string) {
  return label.length > 16 ? `${label.slice(0, 15)}...` : label;
}

function getCompactMemoryText(content: string) {
  const clean = content.replace(/\s+/g, " ").trim();
  return clean.length > 74 ? `${clean.slice(0, 73)}...` : clean;
}

type ForceGraph2DComponent = ComponentType<{
  backgroundColor?: string;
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

type ForceGraph2DMethods = {
  centerAt: (x?: number, y?: number, ms?: number) => void;
  d3Force?: (name: string) => unknown;
  d3ReheatSimulation?: () => void;
  zoom: (scale?: number, ms?: number) => void;
  zoomToFit: (ms?: number, padding?: number) => void;
};
