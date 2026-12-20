import { useCallback, useEffect, useMemo, useRef } from "react";
import ForceGraph3D, { type ForceGraphMethods } from "react-force-graph-3d";
import { escapeTooltipHtml } from "./brain-tooltip";

export type Brain3DNode = {
  color: string;
  degree: number;
  id: string;
  isSelected: boolean;
  label: string;
  radius: number;
  region: string;
  title: string;
  type: string;
  x?: number;
  y?: number;
  z?: number;
};

export type Brain3DLink = {
  key: string;
  relationship: string;
  source: string;
  target: string;
  weight: number;
};

export type BrainGraph3DProps = {
  fitSignal: number;
  hasHighlightFocus: boolean;
  height: number;
  highlightedLinkKeys: ReadonlySet<string>;
  highlightedNodeIds: ReadonlySet<string>;
  linkDistance: number;
  linkParticles: boolean;
  links: Brain3DLink[];
  nodes: Brain3DNode[];
  onHoverNode: (id: string | null) => void;
  onInspect: (id: string) => Promise<void>;
  repulsionStrength: number;
  showEdgeLabels: boolean;
  width: number;
};

export function BrainGraph3D({
  fitSignal,
  hasHighlightFocus,
  height,
  highlightedLinkKeys,
  highlightedNodeIds,
  linkDistance,
  linkParticles,
  links,
  nodes,
  onHoverNode,
  onInspect,
  repulsionStrength,
  showEdgeLabels,
  width,
}: Readonly<BrainGraph3DProps>) {
  const fgRef = useRef<ForceGraphMethods | undefined>(undefined);
  const hasFittedRef = useRef(false);
  const hasInitializedPhysicsRef = useRef(false);

  // Memoize topology independently of hover state so hovering never restarts
  // the 3D force simulation or resets node coordinates.
  const graphData = useMemo(
    () => ({
      nodes: nodes.map((node) => ({ ...node })),
      links: links.map((link) => ({ ...link })),
    }),
    [links, nodes],
  );

  // Reset initial auto-fit flag when the node count changes (e.g. filter/time-travel).
  const nodeCount = nodes.length;
  useEffect(() => {
    if (nodeCount >= 0) {
      hasFittedRef.current = false;
    }
  }, [nodeCount]);

  useEffect(() => {
    let cancelled = false;
    const shouldReheat = hasInitializedPhysicsRef.current;
    hasInitializedPhysicsRef.current = true;

    const frameId = requestAnimationFrame(() => {
      if (cancelled) {
        return;
      }
      const graph = fgRef.current;
      if (!graph) {
        return;
      }

      try {
        const chargeForce = graph.d3Force("charge") as
          { strength?: (value: number) => void } | undefined;
        chargeForce?.strength?.(-repulsionStrength * 1.1);

        const linkForce = graph.d3Force("link") as
          { distance?: (value: number) => void } | undefined;
        linkForce?.distance?.(linkDistance);

        // Only reheat after initial mount; three-forcegraph initializes its
        // countdown engine lazily on its first animation tick and already starts hot.
        if (shouldReheat) {
          graph.d3ReheatSimulation?.();
        }
      } catch {
        // Ignore transient physics updates before the force engine is ready.
      }
    });

    return () => {
      cancelled = true;
      cancelAnimationFrame(frameId);
    };
  }, [linkDistance, repulsionStrength]);

  useEffect(() => {
    if (fitSignal === 0) {
      return;
    }

    fgRef.current?.zoomToFit(450, 48);
  }, [fitSignal]);

  const handleNodeClick = useCallback(
    (rawNode: object) => {
      const node = rawNode as Brain3DNode;
      const graph = fgRef.current;
      if (
        graph &&
        typeof node.x === "number" &&
        typeof node.y === "number" &&
        typeof node.z === "number"
      ) {
        const distance = 120;
        const hypot = Math.hypot(node.x, node.y, node.z) || 1;
        const distRatio = 1 + distance / hypot;
        graph.cameraPosition(
          {
            x: node.x * distRatio,
            y: node.y * distRatio,
            z: node.z * distRatio,
          },
          { x: node.x, y: node.y, z: node.z },
          750,
        );
      }

      void onInspect(node.id);
    },
    [onInspect],
  );

  const handleEngineStop = useCallback(() => {
    if (hasFittedRef.current) {
      return;
    }
    hasFittedRef.current = true;
    fgRef.current?.zoomToFit(350, 48);
  }, []);

  return (
    <ForceGraph3D
      backgroundColor="#09090b"
      cooldownTicks={90}
      enableNodeDrag
      graphData={graphData}
      height={height}
      linkColor={(rawLink) => {
        const link = rawLink as Brain3DLink;
        const highlighted = highlightedLinkKeys.has(link.key);
        if (hasHighlightFocus && !highlighted) {
          return "rgba(148, 163, 184, 0.14)";
        }

        return highlighted
          ? "rgba(56, 189, 248, 0.85)"
          : "rgba(148, 163, 184, 0.42)";
      }}
      linkDirectionalParticleColor={() => "#38bdf8"}
      linkDirectionalParticleSpeed={(rawLink) =>
        0.003 +
        Math.min(0.006, ((rawLink as Brain3DLink).weight || 0.5) * 0.005)
      }
      linkDirectionalParticleWidth={2.2}
      linkDirectionalParticles={(rawLink) => {
        if (!linkParticles) {
          return 0;
        }
        const link = rawLink as Brain3DLink;
        const highlighted = highlightedLinkKeys.has(link.key);
        if (hasHighlightFocus && !highlighted) {
          return 0;
        }
        return highlighted ? 3 : 1;
      }}
      linkLabel={(rawLink) =>
        showEdgeLabels
          ? escapeTooltipHtml((rawLink as Brain3DLink).relationship)
          : ""
      }
      linkOpacity={0.75}
      linkWidth={(rawLink) => {
        const link = rawLink as Brain3DLink;
        const base = Math.max(0.7, (link.weight || 0.5) * 1.8);
        return highlightedLinkKeys.has(link.key) ? base + 1 : base;
      }}
      nodeColor={(rawNode) => {
        const node = rawNode as Brain3DNode;
        if (node.isSelected) {
          return "#38bdf8";
        }
        if (hasHighlightFocus && !highlightedNodeIds.has(node.id)) {
          return "#3f3f46";
        }
        return node.color;
      }}
      nodeId="id"
      nodeLabel={(rawNode) => {
        const node = rawNode as Brain3DNode;
        return escapeTooltipHtml(
          `${node.type.toUpperCase()} (${node.region}) — ${node.title}`,
        );
      }}
      nodeOpacity={0.94}
      nodeResolution={18}
      nodeVal={(rawNode) => {
        const node = rawNode as Brain3DNode;
        const scale = Math.max(1.2, node.radius * 0.45);
        return node.isSelected ? scale * 1.35 : scale;
      }}
      onEngineStop={handleEngineStop}
      onNodeClick={handleNodeClick}
      onNodeHover={(rawNode) => {
        const node = rawNode as Brain3DNode | null;
        onHoverNode(node?.id ?? null);
      }}
      ref={fgRef}
      showNavInfo={false}
      width={width}
    />
  );
}

export default BrainGraph3D;
