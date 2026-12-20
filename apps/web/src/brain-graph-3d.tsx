import { useCallback, useEffect, useMemo, useRef } from "react";
import ForceGraph3D, { type ForceGraphMethods } from "react-force-graph-3d";
import { Group, Mesh, MeshStandardMaterial, SphereGeometry } from "three";

export type Brain3DNode = {
  color: string;
  degree: number;
  id: string;
  isHighlighted: boolean;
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
  isHighlighted: boolean;
  relationship: string;
  source: string;
  target: string;
  weight: number;
};

export type BrainGraph3DProps = {
  fitSignal: number;
  hasHighlightFocus: boolean;
  height: number;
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
  const coreGeometry = useMemo(() => new SphereGeometry(1, 20, 20), []);
  const haloGeometry = useMemo(() => new SphereGeometry(1.55, 16, 16), []);
  const materialCache = useMemo(
    () => new Map<string, MeshStandardMaterial>(),
    [],
  );

  useEffect(() => {
    return () => {
      coreGeometry.dispose();
      haloGeometry.dispose();
      for (const material of materialCache.values()) {
        material.dispose();
      }
      materialCache.clear();
    };
  }, [coreGeometry, haloGeometry, materialCache]);

  const getMaterial = useCallback(
    (color: string, emissiveIntensity: number, opacity: number) => {
      const key = `${color}:${emissiveIntensity}:${opacity}`;
      const cached = materialCache.get(key);
      if (cached) {
        return cached;
      }

      const material = new MeshStandardMaterial({
        color,
        emissive: color,
        emissiveIntensity,
        metalness: 0.12,
        opacity,
        roughness: 0.28,
        transparent: opacity < 1,
      });
      materialCache.set(key, material);
      return material;
    },
    [materialCache],
  );

  const graphData = useMemo(
    () => ({
      nodes: nodes.map((node) => ({ ...node })),
      links: links.map((link) => ({ ...link })),
    }),
    [links, nodes],
  );

  useEffect(() => {
    const graph = fgRef.current;
    if (!graph) {
      return;
    }

    const chargeForce = graph.d3Force("charge") as
      { strength?: (value: number) => void } | undefined;
    chargeForce?.strength?.(-repulsionStrength * 1.1);

    const linkForce = graph.d3Force("link") as
      { distance?: (value: number) => void } | undefined;
    linkForce?.distance?.(linkDistance);

    graph.d3ReheatSimulation?.();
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

  return (
    <ForceGraph3D
      backgroundColor="#09090b"
      cooldownTicks={90}
      enableNodeDrag
      graphData={graphData}
      height={height}
      linkColor={(rawLink) => {
        const link = rawLink as Brain3DLink;
        if (hasHighlightFocus && !link.isHighlighted) {
          return "rgba(148, 163, 184, 0.14)";
        }

        return link.isHighlighted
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
        if (hasHighlightFocus && !link.isHighlighted) {
          return 0;
        }
        return link.isHighlighted ? 3 : 1;
      }}
      linkLabel={(rawLink) =>
        showEdgeLabels ? (rawLink as Brain3DLink).relationship : ""
      }
      linkOpacity={0.75}
      linkWidth={(rawLink) => {
        const link = rawLink as Brain3DLink;
        const base = Math.max(0.7, (link.weight || 0.5) * 1.8);
        return link.isHighlighted ? base + 1 : base;
      }}
      nodeId="id"
      nodeLabel={(rawNode) => {
        const node = rawNode as Brain3DNode;
        return `${node.type.toUpperCase()} (${node.region}) — ${node.title}`;
      }}
      nodeThreeObject={(rawNode) => {
        const node = rawNode as Brain3DNode;
        const dimmed = hasHighlightFocus && !node.isHighlighted;
        const scale = Math.max(3.6, node.radius * 0.72);
        const group = new Group();

        const core = new Mesh(
          coreGeometry,
          getMaterial(
            node.color,
            node.isSelected ? 0.95 : dimmed ? 0.12 : 0.48,
            dimmed ? 0.35 : 0.96,
          ),
        );
        core.scale.setScalar(scale);
        group.add(core);

        if (node.isSelected || (node.isHighlighted && hasHighlightFocus)) {
          const halo = new Mesh(
            haloGeometry,
            getMaterial(
              node.isSelected ? "#38bdf8" : node.color,
              0.8,
              node.isSelected ? 0.28 : 0.16,
            ),
          );
          halo.scale.setScalar(scale);
          group.add(halo);
        }

        return group;
      }}
      onEngineStop={() => {
        fgRef.current?.zoomToFit(350, 48);
      }}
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
