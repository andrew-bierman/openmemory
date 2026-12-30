import type {
  GraphEdge,
  GraphRelationshipDefinition,
  Memory,
} from "@openmemory/client";
import {
  type BrainColorBy,
  type BrainRenderer,
  DEFAULT_MEMORY_LAB_CONFIG,
  type MemoryLabConfig,
} from "@openmemory/core";
import {
  Component,
  type ComponentType,
  type Dispatch,
  type ErrorInfo,
  memo,
  type ReactNode,
  type RefObject,
  type SetStateAction,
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
import {
  type BrainGraphCluster,
  ORPHAN_CLUSTER_ID,
} from "./brain-graph-clusters";
import {
  advanceTimelineStep,
  type ForceGraph2DComponent,
  type ForceGraph2DMethods,
  get2DLinkKey,
  getAssumedWebGLSupport,
  getWebGLSupportSnapshot,
  NODE_CARD_PAGE_SIZE,
  resolveVisualization,
  subscribeNever,
  truncateGraphLabel,
  useBrainGraphModel,
  type VisualizationOverrides,
  type VisualizationSettings,
} from "./brain-graph-model";
import {
  BrainClusterStrip,
  BrainDisplayControlsPanel,
  BrainEmptyGraphBody,
  BrainGraphSidebar,
  BrainMapHeader,
  BrainNodeCardGrid,
  BrainTimeTravelScrubber,
  BrainVisualizerControls,
  GraphExplorerControls,
} from "./brain-graph-sections";
import { shouldDrawBrainLabel } from "./brain-label";
import { escapeTooltipHtml } from "./brain-tooltip";
import type { KnowledgeNode, NeighborhoodHops } from "./dashboard-model";
import { useTheme } from "./lib/theme";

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

const LINK_CANVAS_OBJECT_MODE_AFTER = () => "after" as const;
const EMPTY_LINK_LABEL = () => "";
const TIMELINE_PLAYBACK_INTERVAL_MS = 650;

function get2DNodeLabel(rawNode: object): string {
  return escapeTooltipHtml((rawNode as KnowledgeNode).title);
}

function useBrainRenderers({
  hasVisibleNodes,
  linkDistance,
  nodeCount,
  renderer,
  repulsionStrength,
  runtimeFallbackReason,
  setRuntimeFallbackReason,
  webglSupported,
}: Readonly<{
  hasVisibleNodes: boolean;
  linkDistance: number;
  nodeCount: number;
  renderer: BrainRenderer;
  repulsionStrength: number;
  runtimeFallbackReason: string | null;
  setRuntimeFallbackReason: (reason: string | null) => void;
  webglSupported: boolean;
}>) {
  const [ForceGraph2D, setForceGraph2D] =
    useState<ForceGraph2DComponent | null>(null);
  const [graph2DError, setGraph2DError] = useState<string | null>(null);
  const [ForceGraph3DView, setForceGraph3DView] =
    useState<ComponentType<BrainGraph3DProps> | null>(null);
  const [fitSignal, setFitSignal] = useState(0);
  const [focusSelectedSignal, setFocusSelectedSignal] = useState(0);
  const [graphWidth, setGraphWidth] = useState(680);
  const graph2DRef = useRef<ForceGraph2DMethods | null>(null);
  const frameRef = useRef<HTMLDivElement | null>(null);

  const webglFallbackReason =
    renderer !== "3d"
      ? null
      : webglSupported
        ? runtimeFallbackReason
        : "WebGL is unavailable in this browser — showing 2D Brain fallback.";

  const shouldRender3D =
    renderer === "3d" && !webglFallbackReason && Boolean(ForceGraph3DView);

  const fitGraph = useCallback(() => {
    setFitSignal((count) => count + 1);
    if (nodeCount <= 1) {
      graph2DRef.current?.centerAt(0, 0, 350);
      graph2DRef.current?.zoom(1.3, 350);
      return;
    }
    graph2DRef.current?.zoomToFit(350, 48);
  }, [nodeCount]);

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
  }, [ForceGraph3DView, renderer, setRuntimeFallbackReason, webglSupported]);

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
    const delay = nodeCount > 12 || graphWidth < 480 ? 180 : 120;
    const timeout = window.setTimeout(fitGraph, delay);
    return () => window.clearTimeout(timeout);
  }, [ForceGraph2D, fitGraph, graphWidth, nodeCount, shouldRender3D]);

  const handleWebGLError = useCallback(
    (reason: string) => {
      setRuntimeFallbackReason(
        reason && !reason.toLowerCase().includes("webgl")
          ? `3D Brain renderer error (${reason}) — showing 2D Brain fallback.`
          : "WebGL context failed in this browser — showing 2D Brain fallback.",
      );
    },
    [setRuntimeFallbackReason],
  );

  const clearRuntimeFallback = useCallback(() => {
    setRuntimeFallbackReason(null);
  }, [setRuntimeFallbackReason]);

  const triggerFocusSelected = useCallback(() => {
    setFocusSelectedSignal((count) => count + 1);
  }, []);

  return {
    ForceGraph2D,
    ForceGraph3DView,
    clearRuntimeFallback,
    fitGraph,
    fitSignal,
    focusSelectedSignal,
    frameRef,
    graph2DError,
    graph2DRef,
    graphWidth,
    handleWebGLError,
    shouldRender3D,
    triggerFocusSelected,
    webglFallbackReason,
  };
}

function draw2DLinkLabel(
  rawLink: object,
  ctx: CanvasRenderingContext2D,
  globalScale: number,
  isDark: boolean,
) {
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
}

type NodeStyleEntry = {
  color: string;
  radius: number;
  truncatedLabel: string;
};

function draw2DNode(
  rawNode: object,
  ctx: CanvasRenderingContext2D,
  globalScale: number,
  options: Readonly<{
    focusNodeId: string | null;
    highlightedNodeIds: ReadonlySet<string>;
    hoveredNodeId: string | null;
    isDark: boolean;
    labelRankById: Map<string, number>;
    nodeStyleById: Map<string, NodeStyleEntry>;
    selectedMemoryId: string | null;
  }>,
) {
  const graphNode = rawNode as KnowledgeNode;
  const style = options.nodeStyleById.get(graphNode.id);
  const color = style?.color ?? "#2563eb";
  const isSelected = graphNode.id === options.selectedMemoryId;
  const label = style?.truncatedLabel ?? truncateGraphLabel(graphNode.label);
  const radius = isSelected ? 13 : (style?.radius ?? graphNode.size);
  const x = graphNode.x ?? 0;
  const y = graphNode.y ?? 0;
  const isHighlighted =
    !options.focusNodeId || options.highlightedNodeIds.has(graphNode.id);

  ctx.save();
  ctx.globalAlpha = isHighlighted ? 1 : 0.22;

  if (isSelected) {
    ctx.beginPath();
    ctx.arc(x, y, radius + 4, 0, 2 * Math.PI);
    ctx.fillStyle = options.isDark
      ? "rgba(250, 250, 250, 0.16)"
      : "rgba(24, 24, 27, 0.12)";
    ctx.fill();
  }

  ctx.beginPath();
  ctx.arc(x, y, radius, 0, 2 * Math.PI);
  ctx.fillStyle = isSelected ? color : options.isDark ? "#18181b" : "#ffffff";
  ctx.fill();
  ctx.lineWidth = isSelected ? 3 : 2.2;
  ctx.strokeStyle = color;
  ctx.stroke();

  if (
    shouldDrawBrainLabel({
      globalScale,
      isEmphasized:
        isSelected ||
        graphNode.id === options.hoveredNodeId ||
        Boolean(options.focusNodeId && isHighlighted),
      nodeCount: options.labelRankById.size,
      rank: options.labelRankById.get(graphNode.id) ?? Number.MAX_SAFE_INTEGER,
    })
  ) {
    const fontSize = Math.max(9, 11 / globalScale);
    ctx.font = `700 ${fontSize}px ui-sans-serif, system-ui`;
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    ctx.fillStyle = options.isDark ? "#e4e4e7" : "#27272a";
    ctx.fillText(label, x, y + radius + 5 / globalScale);
  }
  ctx.restore();
}

function get2DLinkColor(
  rawLink: object,
  focusNodeId: string | null,
  highlightedLinkKeys: ReadonlySet<string>,
  isDark: boolean,
): string {
  if (!focusNodeId) {
    return isDark ? "rgba(161, 161, 170, 0.36)" : "rgba(63, 63, 70, 0.28)";
  }
  if (highlightedLinkKeys.has(get2DLinkKey(rawLink))) {
    return isDark ? "rgba(250, 250, 250, 0.78)" : "rgba(24, 24, 27, 0.75)";
  }
  return isDark ? "rgba(161, 161, 170, 0.14)" : "rgba(113, 113, 122, 0.14)";
}

function get2DLinkParticles(
  rawLink: object,
  linkParticles: boolean,
  focusNodeId: string | null,
  isDenseGraph: boolean,
  highlightedLinkKeys: ReadonlySet<string>,
): number {
  if (!linkParticles) {
    return 0;
  }
  if (!focusNodeId) {
    return isDenseGraph ? 0 : 1;
  }
  return highlightedLinkKeys.has(get2DLinkKey(rawLink)) ? 2 : 0;
}

function getCanvasFrameClass(shouldRender3D: boolean, isDark: boolean): string {
  if (!shouldRender3D) {
    return "force-graph-frame min-h-[300px] w-full max-w-full min-w-0 overflow-hidden rounded-lg border border-border bg-sidebar sm:min-h-[420px] [&_canvas]:block";
  }
  if (isDark) {
    return "force-graph-frame brain-frame-3d min-h-[300px] w-full max-w-full min-w-0 overflow-hidden rounded-lg border border-zinc-800 bg-zinc-950 sm:min-h-[420px] [&_canvas]:block";
  }
  return "force-graph-frame brain-frame-3d min-h-[300px] w-full max-w-full min-w-0 overflow-hidden rounded-lg border border-border bg-zinc-50 sm:min-h-[420px] [&_canvas]:block";
}

function CanvasStatusMessage({ message }: Readonly<{ message: string }>) {
  return (
    <div className="grid min-h-[300px] place-items-center sm:min-h-[420px]">
      <p className="text-xs text-muted-foreground">{message}</p>
    </div>
  );
}

const BrainGraphCanvas = memo(function BrainGraphCanvas({
  ForceGraph2D,
  ForceGraph3DView,
  fitGraph,
  fitSignal,
  focusNodeId,
  focusSelectedSignal,
  frameRef,
  graph2DData,
  graph2DError,
  graph2DRef,
  graph3DLinks,
  graph3DNodes,
  graphWidth,
  highlightedLinkKeys,
  highlightedNodeIds,
  hoveredNodeId,
  isDark,
  isDenseGraph,
  labelRankById,
  layoutMode,
  linkDistance,
  linkParticles,
  nodeStyleById,
  onHoverNode,
  onInspect,
  onWebGLError,
  renderer,
  repulsionStrength,
  selectedMemoryId,
  shouldRender3D,
  showEdgeLabels,
  webglFallbackReason,
}: Readonly<{
  ForceGraph2D: ForceGraph2DComponent | null;
  ForceGraph3DView: ComponentType<BrainGraph3DProps> | null;
  fitGraph: () => void;
  fitSignal: number;
  focusNodeId: string | null;
  focusSelectedSignal: number;
  frameRef: RefObject<HTMLDivElement | null>;
  graph2DData: {
    nodes: KnowledgeNode[];
    links: Array<{
      relationship: string;
      source: string;
      target: string;
      weight: number;
    }>;
  };
  graph2DError: string | null;
  graph2DRef: RefObject<ForceGraph2DMethods | null>;
  graph3DLinks: Brain3DLink[];
  graph3DNodes: Brain3DNode[];
  graphWidth: number;
  highlightedLinkKeys: ReadonlySet<string>;
  highlightedNodeIds: ReadonlySet<string>;
  hoveredNodeId: string | null;
  isDark: boolean;
  isDenseGraph: boolean;
  labelRankById: Map<string, number>;
  layoutMode: BrainLayoutMode;
  linkDistance: number;
  linkParticles: boolean;
  nodeStyleById: Map<string, NodeStyleEntry>;
  onHoverNode: (nodeId: string | null) => void;
  onInspect: (id: string) => Promise<void>;
  onWebGLError: (reason: string) => void;
  renderer: BrainRenderer;
  repulsionStrength: number;
  selectedMemoryId: string | null;
  shouldRender3D: boolean;
  showEdgeLabels: boolean;
  webglFallbackReason: string | null;
}>) {
  const handle2DLinkCanvasObject = useCallback(
    (rawLink: object, ctx: CanvasRenderingContext2D, globalScale: number) =>
      draw2DLinkLabel(rawLink, ctx, globalScale, isDark),
    [isDark],
  );

  const handle2DLinkColor = useCallback(
    (rawLink: object) =>
      get2DLinkColor(rawLink, focusNodeId, highlightedLinkKeys, isDark),
    [focusNodeId, highlightedLinkKeys, isDark],
  );

  const handle2DLinkParticles = useCallback(
    (rawLink: object) =>
      get2DLinkParticles(
        rawLink,
        linkParticles,
        focusNodeId,
        isDenseGraph,
        highlightedLinkKeys,
      ),
    [focusNodeId, highlightedLinkKeys, isDenseGraph, linkParticles],
  );

  const draw2DNodeOptions = useMemo(
    () => ({
      focusNodeId,
      highlightedNodeIds,
      hoveredNodeId,
      isDark,
      labelRankById,
      nodeStyleById,
      selectedMemoryId,
    }),
    [
      focusNodeId,
      highlightedNodeIds,
      hoveredNodeId,
      isDark,
      labelRankById,
      nodeStyleById,
      selectedMemoryId,
    ],
  );

  const handle2DNodeCanvasObject = useCallback(
    (rawNode: object, ctx: CanvasRenderingContext2D, globalScale: number) =>
      draw2DNode(rawNode, ctx, globalScale, draw2DNodeOptions),
    [draw2DNodeOptions],
  );

  const handle2DNodeColor = useCallback(
    (rawNode: object) =>
      nodeStyleById.get((rawNode as KnowledgeNode).id)?.color ?? "#2563eb",
    [nodeStyleById],
  );

  const handle2DNodeVal = useCallback(
    (rawNode: object) => {
      const node = rawNode as KnowledgeNode;
      return node.id === selectedMemoryId
        ? 13
        : (nodeStyleById.get(node.id)?.radius ?? node.size);
    },
    [nodeStyleById, selectedMemoryId],
  );

  const handle2DNodeClick = useCallback(
    (rawNode: object) => void onInspect((rawNode as KnowledgeNode).id),
    [onInspect],
  );

  const handle2DNodeHover = useCallback(
    (rawNode: object | null) => {
      onHoverNode((rawNode as KnowledgeNode | null)?.id ?? null);
    },
    [onHoverNode],
  );

  const frameClass = getCanvasFrameClass(shouldRender3D, isDark);

  let content: ReactNode;
  if (shouldRender3D && ForceGraph3DView) {
    content = (
      <WebGLErrorBoundary onError={onWebGLError}>
        <ForceGraph3DView
          fitSignal={fitSignal}
          focusSelectedSignal={focusSelectedSignal}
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
          onHoverNode={onHoverNode}
          onInspect={onInspect}
          repulsionStrength={repulsionStrength}
          selectedMemoryId={selectedMemoryId}
          showEdgeLabels={showEdgeLabels}
          width={graphWidth}
        />
      </WebGLErrorBoundary>
    );
  } else if (renderer === "3d" && !webglFallbackReason) {
    content = (
      <CanvasStatusMessage message="Loading 3D Brain WebGL renderer..." />
    );
  } else if (graph2DError) {
    content = <CanvasStatusMessage message={graph2DError} />;
  } else if (!ForceGraph2D) {
    content = <CanvasStatusMessage message="Loading graph explorer..." />;
  } else {
    content = (
      <ForceGraph2D
        backgroundColor={isDark ? "#0c0c0e" : "#fafafa"}
        cooldownTicks={80}
        graphData={graph2DData}
        height={420}
        linkCanvasObject={showEdgeLabels ? handle2DLinkCanvasObject : undefined}
        linkCanvasObjectMode={
          showEdgeLabels ? LINK_CANVAS_OBJECT_MODE_AFTER : undefined
        }
        linkColor={handle2DLinkColor}
        linkDirectionalParticleSpeed={0.004}
        linkDirectionalParticles={handle2DLinkParticles}
        linkLabel={EMPTY_LINK_LABEL}
        nodeCanvasObject={handle2DNodeCanvasObject}
        nodeColor={handle2DNodeColor}
        nodeId="id"
        nodeLabel={get2DNodeLabel}
        nodeVal={handle2DNodeVal}
        onEngineStop={fitGraph}
        onNodeClick={handle2DNodeClick}
        onNodeHover={handle2DNodeHover}
        ref={graph2DRef}
        width={graphWidth}
      />
    );
  }

  return (
    <div className={frameClass} ref={frameRef}>
      {content}
    </div>
  );
});

/** Lab visualization settings plus this view's temporary overrides. */
function useBrainVisualization(
  configVisualization: MemoryLabConfig["visualization"],
) {
  const [visualizationOverrides, setVisualizationOverrides] =
    useState<VisualizationOverrides>({});
  const visualization = resolveVisualization(
    configVisualization,
    visualizationOverrides,
  );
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
  return { overrideVisualization, visualization };
}

/** Renderer, color and focus actions of the visualizer toolbar. */
function useVisualizerHandlers({
  nodes,
  onUpdateMemoryLabConfig,
  overrideVisualization,
  renderers,
  selectedMemoryId,
}: Readonly<{
  nodes: ReturnType<typeof useBrainGraphModel>["graph2DData"]["nodes"];
  onUpdateMemoryLabConfig?: (
    updater: (previous: MemoryLabConfig) => MemoryLabConfig,
  ) => void;
  overrideVisualization: ReturnType<
    typeof useBrainVisualization
  >["overrideVisualization"];
  renderers: ReturnType<typeof useBrainRenderers>;
  selectedMemoryId: string | null;
}>) {
  const {
    clearRuntimeFallback,
    graph2DRef,
    shouldRender3D,
    triggerFocusSelected,
  } = renderers;
  const handleRendererChange = useCallback(
    (nextRenderer: BrainRenderer) => {
      overrideVisualization("defaultRenderer", nextRenderer);
      // Switching renderers retries 3D after a transient runtime failure.
      clearRuntimeFallback();
      onUpdateMemoryLabConfig?.((prev) => ({
        ...prev,
        visualization: { ...prev.visualization, defaultRenderer: nextRenderer },
      }));
    },
    [clearRuntimeFallback, onUpdateMemoryLabConfig, overrideVisualization],
  );

  const handleColorByChange = useCallback(
    (nextColorBy: BrainColorBy) => {
      overrideVisualization("colorBy", nextColorBy);
      onUpdateMemoryLabConfig?.((prev) => ({
        ...prev,
        visualization: { ...prev.visualization, colorBy: nextColorBy },
      }));
    },
    [onUpdateMemoryLabConfig, overrideVisualization],
  );

  const node2DById = useMemo(
    () => new Map(nodes.map((node) => [node.id, node])),
    [nodes],
  );

  const handleFocusSelected = useCallback(() => {
    if (!selectedMemoryId) {
      return;
    }
    if (shouldRender3D) {
      triggerFocusSelected();
      return;
    }
    const target = node2DById.get(selectedMemoryId);
    if (
      target &&
      typeof target.x === "number" &&
      typeof target.y === "number"
    ) {
      graph2DRef.current?.centerAt(target.x, target.y, 400);
      graph2DRef.current?.zoom(2.2, 400);
    }
  }, [
    graph2DRef,
    node2DById,
    selectedMemoryId,
    shouldRender3D,
    triggerFocusSelected,
  ]);

  return { handleColorByChange, handleFocusSelected, handleRendererChange };
}

function WebGLFallbackNotice({ reason }: Readonly<{ reason: string }>) {
  return (
    <div
      aria-live="polite"
      className="brain-webgl-fallback mb-2.5 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200"
      role="status"
    >
      <span>{reason}</span>
    </div>
  );
}

/** Tracks the hovered node and warms its detail query. */
function useHoverWithPrefetch(
  setHoveredNodeId: (nodeId: string | null) => void,
  onPrefetch: ((id: string) => void) | undefined,
) {
  return useCallback(
    (nodeId: string | null) => {
      setHoveredNodeId(nodeId);
      if (nodeId) {
        onPrefetch?.(nodeId);
      }
    },
    [onPrefetch, setHoveredNodeId],
  );
}

/** Which community cluster the map is narrowed to. */
function useClusterSelection(
  selectedMemoryId: string | null,
  onInspect: (id: string) => Promise<void>,
) {
  const [selectedClusterId, setSelectedClusterId] = useState<string | null>(
    null,
  );
  const selectCluster = useCallback(
    (cluster: BrainGraphCluster | null) => {
      setSelectedClusterId(cluster?.id ?? null);
      // Move the selection into the cluster so its detail matches the map.
      if (
        cluster &&
        (!selectedMemoryId || !cluster.memberIds.has(selectedMemoryId))
      ) {
        void onInspect(cluster.hubId);
      }
    },
    [onInspect, selectedMemoryId],
  );
  const selectOrphans = useCallback(() => {
    setSelectedClusterId(ORPHAN_CLUSTER_ID);
  }, []);
  return { selectCluster, selectOrphans, selectedClusterId };
}

/** Resets every way the map can be narrowed. */
function useClearFilters({
  onClearPath,
  onGraphRelationshipChange,
  onGraphSearchChange,
  onGraphTypeChange,
  selectCluster,
  setNeighborhoodHops,
}: Readonly<{
  onClearPath: () => void;
  onGraphRelationshipChange: (value: string) => void;
  onGraphSearchChange: (value: string) => void;
  onGraphTypeChange: (value: string) => void;
  selectCluster: (cluster: BrainGraphCluster | null) => void;
  setNeighborhoodHops: (hops: NeighborhoodHops) => void;
}>) {
  return useCallback(() => {
    onGraphSearchChange("");
    onGraphTypeChange("all");
    onGraphRelationshipChange("all");
    setNeighborhoodHops(0);
    selectCluster(null);
    onClearPath();
  }, [
    onClearPath,
    onGraphRelationshipChange,
    onGraphSearchChange,
    onGraphTypeChange,
    selectCluster,
    setNeighborhoodHops,
  ]);
}

/** Manages shortest-path target selection and pick-on-graph mode cleanly. */
function useGraphPathFinder(
  selectedMemoryId: string | null,
  onInspect: (id: string) => Promise<void>,
) {
  const [pathState, setPathState] = useState<{
    picking: boolean;
    targetId: string | null;
  }>({ picking: false, targetId: null });

  const pathTargetId =
    selectedMemoryId && pathState.targetId !== selectedMemoryId
      ? pathState.targetId
      : null;
  const isPickingPathTarget = Boolean(selectedMemoryId && pathState.picking);

  const clearPath = useCallback(() => {
    setPathState({ picking: false, targetId: null });
  }, []);

  const selectPathTarget = useCallback((targetId: string) => {
    setPathState({ picking: false, targetId });
  }, []);

  const togglePickPathTarget = useCallback(() => {
    setPathState((current) => ({
      ...current,
      picking: !current.picking,
    }));
  }, []);

  const swapPathEnds = useCallback(() => {
    if (!selectedMemoryId || !pathTargetId) {
      return;
    }
    const nextOrigin = pathTargetId;
    setPathState({ picking: false, targetId: selectedMemoryId });
    void onInspect(nextOrigin);
  }, [onInspect, pathTargetId, selectedMemoryId]);

  const handleNodeAction = useCallback(
    async (nodeId: string) => {
      if (
        isPickingPathTarget &&
        selectedMemoryId &&
        nodeId !== selectedMemoryId
      ) {
        setPathState({ picking: false, targetId: nodeId });
        return;
      }
      await onInspect(nodeId);
    },
    [isPickingPathTarget, onInspect, selectedMemoryId],
  );

  return {
    clearPath,
    handleNodeAction,
    isPickingPathTarget,
    pathTargetId,
    selectPathTarget,
    swapPathEnds,
    togglePickPathTarget,
  };
}

function PathPickModeNotice({
  onCancel,
  originLabel,
}: Readonly<{ onCancel: () => void; originLabel: string }>) {
  return (
    <div
      aria-live="polite"
      className="mb-2.5 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-primary/40 bg-primary/5 px-3 py-2 text-xs text-foreground"
      role="status"
    >
      <span>
        Pick any node on the graph to trace the shortest path from{" "}
        <strong className="font-semibold">{originLabel}</strong>.
      </span>
      <button
        className="cursor-pointer rounded-md border border-border bg-background px-2 py-0.5 text-xs font-medium text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        onClick={onCancel}
        type="button"
      >
        Cancel pick
      </button>
    </div>
  );
}

function useControlsDisclosure() {
  const [controlsOpen, setControlsOpen] = useState(false);
  const handleToggleControls = useCallback(() => {
    setControlsOpen((open) => !open);
  }, []);
  return { controlsOpen, handleToggleControls };
}

function useCardPaging() {
  const [cardLimit, setCardLimit] = useState(NODE_CARD_PAGE_SIZE);
  const handleShowMoreCards = useCallback(() => {
    setCardLimit((limit) => limit + NODE_CARD_PAGE_SIZE);
  }, []);
  return { cardLimit, handleShowMoreCards };
}

const MAP_SECTION_CLASS =
  "relative min-w-0 max-w-full overflow-hidden rounded-lg border border-border bg-card p-3.5 shadow-xs sm:p-4";

function EmptyKnowledgeMap({
  children,
  controls,
}: Readonly<{ children: ReactNode; controls: ReactNode }>) {
  return (
    <section aria-label="Knowledge map" className={MAP_SECTION_CLASS}>
      {controls}
      {children}
    </section>
  );
}

type TimelineState = { playing: boolean; step: number | null };

/** Playback timer and scrubber handlers for the time-travel timeline. */
function useTimelinePlayback({
  canPlayTimeline,
  isPlayingTimeline,
  setTimelineState,
  totalTimelineCount,
}: Readonly<{
  canPlayTimeline: boolean;
  isPlayingTimeline: boolean;
  setTimelineState: Dispatch<SetStateAction<TimelineState>>;
  totalTimelineCount: number;
}>) {
  useEffect(() => {
    if (!isPlayingTimeline) {
      return;
    }
    const timer = window.setInterval(() => {
      setTimelineState((current) =>
        current.playing
          ? advanceTimelineStep(current.step, totalTimelineCount)
          : current,
      );
    }, TIMELINE_PLAYBACK_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [isPlayingTimeline, setTimelineState, totalTimelineCount]);

  const handleResetTimeline = useCallback(() => {
    setTimelineState({ playing: false, step: null });
  }, [setTimelineState]);

  const handleTimelineStepChange = useCallback(
    (nextStep: number | null) => {
      setTimelineState({ playing: false, step: nextStep });
    },
    [setTimelineState],
  );

  const handleToggleTimelinePlay = useCallback(() => {
    if (!canPlayTimeline) {
      return;
    }
    setTimelineState((current) => {
      if (current.playing) {
        return { ...current, playing: false };
      }
      const startStep =
        current.step === null || current.step >= totalTimelineCount
          ? 1
          : current.step;
      return { playing: true, step: startStep };
    });
  }, [canPlayTimeline, setTimelineState, totalTimelineCount]);

  return {
    handleResetTimeline,
    handleTimelineStepChange,
    handleToggleTimelinePlay,
  };
}

function BrainKnowledgeMapCanvasRow({
  focusNodeId,
  graphRelationship,
  handleHoverNode,
  hoveredNodeId,
  isDark,
  layoutMode,
  linkDistance,
  linkParticles,
  model,
  neighborhoodHops,
  onClearCluster,
  onGraphRelationshipChange,
  onInspect,
  onPrefetch,
  pathFinder,
  renderer,
  renderers,
  repulsionStrength,
  selectedMemoryId,
  setNeighborhoodHops,
  showEdgeLabels,
}: Readonly<{
  focusNodeId: string | null;
  graphRelationship: string;
  handleHoverNode: (nodeId: string | null) => void;
  hoveredNodeId: string | null;
  isDark: boolean;
  layoutMode: BrainLayoutMode;
  linkDistance: number;
  linkParticles: boolean;
  model: ReturnType<typeof useBrainGraphModel>;
  neighborhoodHops: NeighborhoodHops;
  onClearCluster: () => void;
  onGraphRelationshipChange: (value: string) => void;
  onInspect: (id: string) => Promise<void>;
  onPrefetch?: (id: string) => void;
  pathFinder: ReturnType<typeof useGraphPathFinder>;
  renderer: BrainRenderer;
  renderers: ReturnType<typeof useBrainRenderers>;
  repulsionStrength: number;
  selectedMemoryId: string | null;
  setNeighborhoodHops: (hops: NeighborhoodHops) => void;
  showEdgeLabels: boolean;
}>) {
  return (
    <div className="grid min-w-0 grid-cols-1 items-stretch gap-3 xl:grid-cols-[minmax(0,1fr)_300px]">
      <BrainGraphCanvas
        ForceGraph2D={renderers.ForceGraph2D}
        ForceGraph3DView={renderers.ForceGraph3DView}
        fitGraph={renderers.fitGraph}
        fitSignal={renderers.fitSignal}
        focusNodeId={focusNodeId}
        focusSelectedSignal={renderers.focusSelectedSignal}
        frameRef={renderers.frameRef}
        graph2DData={model.graph2DData}
        graph2DError={renderers.graph2DError}
        graph2DRef={renderers.graph2DRef}
        graph3DLinks={model.graph3DLinks}
        graph3DNodes={model.graph3DNodes}
        graphWidth={renderers.graphWidth}
        highlightedLinkKeys={model.highlightedLinkKeys}
        highlightedNodeIds={model.highlightedNodeIds}
        hoveredNodeId={hoveredNodeId}
        isDark={isDark}
        isDenseGraph={model.isDenseGraph}
        labelRankById={model.labelRankById}
        layoutMode={layoutMode}
        linkDistance={linkDistance}
        linkParticles={linkParticles}
        nodeStyleById={model.nodeStyleById}
        onHoverNode={handleHoverNode}
        onInspect={pathFinder.handleNodeAction}
        onWebGLError={renderers.handleWebGLError}
        renderer={renderer}
        repulsionStrength={repulsionStrength}
        selectedMemoryId={selectedMemoryId}
        shouldRender3D={renderers.shouldRender3D}
        showEdgeLabels={showEdgeLabels}
        webglFallbackReason={renderers.webglFallbackReason}
      />
      <BrainGraphSidebar
        activeCluster={model.activeCluster}
        activePath={model.activePath}
        activeRelationshipFilter={graphRelationship}
        isPickingPathTarget={pathFinder.isPickingPathTarget}
        linkCount={model.graph.links.length}
        neighborhoodHops={neighborhoodHops}
        nodeById={model.nodeById}
        nodeCount={model.graph.nodes.length}
        nodes={model.graph.nodes}
        onClearCluster={onClearCluster}
        onClearPath={pathFinder.clearPath}
        onInspect={onInspect}
        onNeighborhoodChange={setNeighborhoodHops}
        onPrefetch={onPrefetch}
        onSelectPathTarget={pathFinder.selectPathTarget}
        onSwapPathEnds={pathFinder.swapPathEnds}
        onTogglePickPathTarget={pathFinder.togglePickPathTarget}
        onToggleRelationshipFilter={onGraphRelationshipChange}
        relationshipDistribution={model.relationshipDistribution}
        relationshipLabelById={model.relationshipLabelById}
        selectedNode={model.selectedNode}
        selectedRelationships={model.selectedRelationships}
        selectedSignals={model.selectedSignals}
        topHubs={model.topHubs}
        visibleRelationshipCount={model.visibleRelationshipCount}
      />
    </div>
  );
}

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
  onPrefetch,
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
  onPrefetch?: (id: string) => void;
  onUpdateMemoryLabConfig?: (
    updater: (previous: MemoryLabConfig) => MemoryLabConfig,
  ) => void;
  relationshipCatalog: GraphRelationshipDefinition[];
  selectedMemoryId: string | null;
}>) {
  const isDark = useTheme().resolvedTheme === "dark";
  const [layoutMode, setLayoutMode] = useState<BrainLayoutMode>("atlas");
  const { controlsOpen, handleToggleControls } = useControlsDisclosure();
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const { cardLimit, handleShowMoreCards } = useCardPaging();
  const [timelineState, setTimelineState] = useState<TimelineState>({
    playing: false,
    step: null,
  });
  const [neighborhoodHops, setNeighborhoodHops] = useState<NeighborhoodHops>(0);
  const [runtimeFallbackReason, setRuntimeFallbackReason] = useState<
    string | null
  >(null);

  const {
    overrideVisualization,
    visualization: {
      colorBy,
      defaultRenderer: renderer,
      linkDistance,
      linkParticles,
      nodeSizing,
      repulsionStrength,
      showEdgeLabels,
      showOrphans,
    },
  } = useBrainVisualization(memoryLabConfig.visualization);

  const webglSupported = useSyncExternalStore(
    subscribeNever,
    renderer === "3d" ? getWebGLSupportSnapshot : getAssumedWebGLSupport,
    getAssumedWebGLSupport,
  );

  const want3D = renderer === "3d" && webglSupported && !runtimeFallbackReason;
  const want2D = !want3D;

  const focusNodeId = hoveredNodeId ?? selectedMemoryId;
  const { selectCluster, selectOrphans, selectedClusterId } =
    useClusterSelection(selectedMemoryId, onInspect);
  const handleClearCluster = useCallback(
    () => selectCluster(null),
    [selectCluster],
  );
  const pathFinder = useGraphPathFinder(selectedMemoryId, onInspect);
  const model = useBrainGraphModel({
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
    pathTargetId: pathFinder.pathTargetId,
    relationshipCatalog,
    selectedClusterId,
    selectedMemoryId,
    showOrphans,
    timelineStep: timelineState.step,
    want2D,
    want3D,
  });

  const renderers = useBrainRenderers({
    hasVisibleNodes: model.graph.nodes.length > 0,
    linkDistance,
    nodeCount: model.graph.nodes.length,
    renderer,
    repulsionStrength,
    runtimeFallbackReason,
    setRuntimeFallbackReason,
    webglSupported,
  });

  const totalTimelineCount = model.activeTimelineMemories.length;
  const canPlayTimeline =
    memoryLabConfig.evolution.timeTravelEnabled && totalTimelineCount > 1;
  const isPlayingTimeline = timelineState.playing && canPlayTimeline;

  const {
    handleResetTimeline,
    handleTimelineStepChange,
    handleToggleTimelinePlay,
  } = useTimelinePlayback({
    canPlayTimeline,
    isPlayingTimeline,
    setTimelineState,
    totalTimelineCount,
  });

  const { handleColorByChange, handleFocusSelected, handleRendererChange } =
    useVisualizerHandlers({
      nodes: model.graph2DData.nodes,
      onUpdateMemoryLabConfig,
      overrideVisualization,
      renderers,
      selectedMemoryId,
    });
  const handleHoverNode = useHoverWithPrefetch(setHoveredNodeId, onPrefetch);

  const handleClearFilters = useClearFilters({
    onClearPath: pathFinder.clearPath,
    onGraphRelationshipChange,
    onGraphSearchChange,
    onGraphTypeChange,
    selectCluster,
    setNeighborhoodHops,
  });

  const explorerControls = (
    <GraphExplorerControls
      graphRelationship={graphRelationship}
      graphSearch={graphSearch}
      graphType={graphType}
      hasActiveCluster={Boolean(model.activeClusterId)}
      hasSelectedNode={Boolean(selectedMemoryId)}
      memoryTypes={model.memoryTypes}
      neighborhoodHops={neighborhoodHops}
      onClearFilters={handleClearFilters}
      onFit={renderers.fitGraph}
      onNeighborhoodChange={setNeighborhoodHops}
      onRelationshipChange={onGraphRelationshipChange}
      onSearchChange={onGraphSearchChange}
      onTypeChange={onGraphTypeChange}
      relationshipLabelById={model.relationshipLabelById}
      relationshipTypes={model.relationshipTypes}
    />
  );

  if (model.graph.nodes.length === 0) {
    return (
      <EmptyKnowledgeMap controls={explorerControls}>
        <BrainEmptyGraphBody
          effectiveTimelineStep={model.effectiveTimelineStep}
          isTimeTravelActive={model.isTimeTravelActive}
          onResetLive={handleResetTimeline}
          totalCount={model.activeTimelineMemories.length}
        />
      </EmptyKnowledgeMap>
    );
  }

  return (
    <section aria-label="Knowledge map" className={MAP_SECTION_CLASS}>
      <BrainMapHeader
        hiddenByCap={model.hiddenByCap}
        matchingNodes={model.matchingNodes}
        nodeCount={model.graph.nodes.length}
        visibleRelationshipCount={model.visibleRelationshipCount}
      />
      {explorerControls}
      <BrainVisualizerControls
        activeTypeFilter={graphType}
        colorBy={colorBy}
        controlsOpen={controlsOpen}
        hasSelectedNode={Boolean(model.selectedNode)}
        layoutMode={layoutMode}
        legend={model.legend}
        onColorByChange={handleColorByChange}
        onFit={renderers.fitGraph}
        onFocusSelected={handleFocusSelected}
        onLayoutModeChange={setLayoutMode}
        onRendererChange={handleRendererChange}
        onSelectTypeFilter={onGraphTypeChange}
        onToggleControls={handleToggleControls}
        renderer={renderer}
      />
      <BrainClusterStrip
        activeClusterId={model.activeClusterId}
        clusters={model.clusters}
        onSelectCluster={selectCluster}
        onSelectOrphans={selectOrphans}
        orphanCount={model.orphanCount}
        totalNodes={model.matchingNodes}
      />
      {controlsOpen ? (
        <BrainDisplayControlsPanel
          linkDistance={linkDistance}
          linkParticles={linkParticles}
          nodeSizing={nodeSizing}
          onOverride={overrideVisualization}
          repulsionStrength={repulsionStrength}
          showEdgeLabels={showEdgeLabels}
          showOrphans={showOrphans}
        />
      ) : null}
      {canPlayTimeline ? (
        <BrainTimeTravelScrubber
          asOfTimestamp={model.asOfTimestamp}
          effectiveTimelineStep={model.effectiveTimelineStep}
          filteredCount={model.timeFilteredMemories.length}
          isPlaying={isPlayingTimeline}
          isTimeTravelActive={model.isTimeTravelActive}
          onResetLive={handleResetTimeline}
          onStepChange={handleTimelineStepChange}
          onTogglePlay={handleToggleTimelinePlay}
          totalCount={totalTimelineCount}
        />
      ) : null}
      {renderer === "3d" && renderers.webglFallbackReason ? (
        <WebGLFallbackNotice reason={renderers.webglFallbackReason} />
      ) : null}
      {pathFinder.isPickingPathTarget && model.selectedNode ? (
        <PathPickModeNotice
          onCancel={pathFinder.togglePickPathTarget}
          originLabel={model.selectedNode.label}
        />
      ) : null}
      <BrainKnowledgeMapCanvasRow
        focusNodeId={focusNodeId}
        graphRelationship={graphRelationship}
        handleHoverNode={handleHoverNode}
        hoveredNodeId={hoveredNodeId}
        isDark={isDark}
        layoutMode={layoutMode}
        linkDistance={linkDistance}
        linkParticles={linkParticles}
        model={model}
        neighborhoodHops={neighborhoodHops}
        onClearCluster={handleClearCluster}
        onGraphRelationshipChange={onGraphRelationshipChange}
        onInspect={onInspect}
        onPrefetch={onPrefetch}
        pathFinder={pathFinder}
        renderer={renderer}
        renderers={renderers}
        repulsionStrength={repulsionStrength}
        selectedMemoryId={selectedMemoryId}
        setNeighborhoodHops={setNeighborhoodHops}
        showEdgeLabels={showEdgeLabels}
      />
      <BrainNodeCardGrid
        cardLimit={cardLimit}
        degreeById={model.degreeById}
        nodes={model.graph.nodes}
        onInspect={pathFinder.handleNodeAction}
        onPrefetch={onPrefetch}
        onShowMore={handleShowMoreCards}
        selectedMemoryId={selectedMemoryId}
      />
    </section>
  );
}
