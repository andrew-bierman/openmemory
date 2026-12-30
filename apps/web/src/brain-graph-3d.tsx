import {
  memo,
  type RefObject,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import ForceGraph3D, { type ForceGraphMethods } from "react-force-graph-3d";
import {
  CanvasTexture,
  Group,
  Mesh,
  MeshBasicMaterial,
  SphereGeometry,
  Sprite,
  SpriteMaterial,
} from "three";
import {
  type AtlasThree,
  BRAIN_LOBE_META,
  BRAIN_LOBES,
  type BrainLobe,
  classifyMemoryLobe,
  computeAtlasTargets,
  computeFreshness,
  computeNodeActivation,
  computeNodeVitality,
  createAtlasForce,
  createBrainCortexGroup,
  disposeObject3D,
  getAtlasCameraPosition,
  getAtlasRadius,
  getLobeAnchor,
  getLobeCameraPosition,
  getSynapticParticleCount,
  haveSameEntries,
  mixHexColor,
} from "./brain-atlas-geometry";
import { escapeTooltipHtml } from "./brain-tooltip";

export type BrainLayoutMode = "atlas" | "force";

/** Visual attributes of a memory node. Never carries selection/hover state. */
export type Brain3DNode = {
  accessCount?: number;
  color: string;
  degree: number;
  id: string;
  isLatest: boolean;
  label: string;
  radius: number;
  region: string;
  status: string;
  tags: readonly string[];
  title: string;
  type: string;
  updatedAt: string;
  utilityQ?: number;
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
  focusSelectedSignal?: number;
  hasHighlightFocus: boolean;
  height: number;
  highlightedLinkKeys: ReadonlySet<string>;
  highlightedNodeIds: ReadonlySet<string>;
  isDark: boolean;
  layoutMode: BrainLayoutMode;
  linkDistance: number;
  linkParticles: boolean;
  links: Brain3DLink[];
  nodes: Brain3DNode[];
  onHoverNode: (id: string | null) => void;
  onInspect: (id: string) => Promise<void>;
  repulsionStrength: number;
  selectedMemoryId: string | null;
  showEdgeLabels: boolean;
  width: number;
};

/** Simulation-owned objects; only identity lives here, never visuals. */
type SimNode = { id: string; x?: number; y?: number; z?: number };
type SimLink = {
  key: string;
  source: string | SimNode;
  target: string | SimNode;
  weight: number;
};

function focusCameraOnSimNode(
  graph: ForceGraphMethods,
  node: SimNode,
  durationMs: number,
): void {
  if (
    typeof node.x !== "number" ||
    typeof node.y !== "number" ||
    typeof node.z !== "number"
  ) {
    return;
  }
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
    durationMs,
  );
}

/** Above this many links the renderer drops tubes and ambient particles. */
const DENSE_LINKS = 1500;

/**
 * Pure module-level linkWidth accessor so its identity never changes across
 * hover/selection renders (three-forcegraph clears and rebuilds link meshes at
 * the origin whenever linkWidth's callback identity changes).
 */
function computeLinkWidth(rawLink: object): number {
  return Math.max(0.7, ((rawLink as SimLink).weight || 0.5) * 1.8);
}

/**
 * three-forcegraph@1.44.2's d3ReheatSimulation() sets alpha(1) then throws
 * `state.resetCountdown is not a function` because the method lives on the
 * ThreeForceGraph scene child (`this.resetCountdown()`). Invoking it directly
 * resets cooldownTicks and resumes the force engine after layout/slider edits.
 */
function reheat3DSimulation(graph: ForceGraphMethods): void {
  try {
    graph.d3ReheatSimulation?.();
  } catch {
    // Expected in three-forcegraph@1.44.2 after alpha(1) is applied.
  }
  const forceGraph = graph
    .scene?.()
    ?.children.find(
      (child): child is typeof child & { resetCountdown: () => void } =>
        typeof (child as { resetCountdown?: unknown }).resetCountdown ===
        "function",
    );
  forceGraph?.resetCountdown();
}
type SimGraph = { links: SimLink[]; nodes: SimNode[] };

const ATLAS_THREE: AtlasThree = {
  Group,
  Mesh,
  MeshBasicMaterial,
  SphereGeometry,
};

const SELECTED_COLOR = "#38bdf8";
const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";
const getParticleColor = () => SELECTED_COLOR;

function subscribeReducedMotion(onChange: () => void) {
  if (typeof window === "undefined" || !window.matchMedia) {
    return () => {};
  }
  const query = window.matchMedia(REDUCED_MOTION_QUERY);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

function getReducedMotion() {
  return (
    typeof window !== "undefined" &&
    Boolean(window.matchMedia?.(REDUCED_MOTION_QUERY).matches)
  );
}

function getServerReducedMotion() {
  return false;
}

function getTopologyKey(nodes: Brain3DNode[], links: Brain3DLink[]): string {
  let nodePart = "";
  for (let i = 0; i < nodes.length; i += 1) {
    if (i > 0) {
      nodePart += "|";
    }
    nodePart += nodes[i].id;
  }
  let linkPart = "";
  for (let i = 0; i < links.length; i += 1) {
    if (i > 0) {
      linkPart += "|";
    }
    linkPart += links[i].key;
  }
  return `${nodePart}#${linkPart}`;
}

function buildSimGraph(
  nodes: Brain3DNode[],
  links: Brain3DLink[],
  previous: SimGraph | null,
): SimGraph {
  // Reuse simulation objects by id so surviving nodes keep their coordinates.
  const previousById = new Map(
    (previous?.nodes ?? []).map((node) => [node.id, node]),
  );
  return {
    nodes: nodes.map((node) => previousById.get(node.id) ?? { id: node.id }),
    links: links.map((link) => ({
      key: link.key,
      source: link.source,
      target: link.target,
      weight: link.weight,
    })),
  };
}

/**
 * Returns graph data whose identity only changes with topology (node ids and
 * link keys). Colors, sizes, selection and hover flow through accessors, so
 * they never re-feed graphData or reheat the force simulation.
 */
function useStableSimGraph(nodes: Brain3DNode[], links: Brain3DLink[]) {
  const key = useMemo(() => getTopologyKey(nodes, links), [nodes, links]);
  const [state, setState] = useState(() => ({
    data: buildSimGraph(nodes, links, null),
    key,
  }));
  if (state.key !== key) {
    const next = { data: buildSimGraph(nodes, links, state.data), key };
    setState(next);
    return next.data;
  }
  return state.data;
}

function createLobeLabels(
  lobes: readonly BrainLobe[],
  radius: number,
  isDark: boolean,
): Group {
  const group = new Group();
  group.name = "openmemory-brain-lobe-labels";
  if (typeof document === "undefined") {
    return group;
  }
  for (const lobe of lobes) {
    const canvas = document.createElement("canvas");
    canvas.width = 256;
    canvas.height = 64;
    const context = canvas.getContext("2d");
    if (!context) {
      continue;
    }
    context.font = "600 30px ui-sans-serif, system-ui, sans-serif";
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.fillStyle = isDark ? "#d4d4d8" : "#3f3f46";
    context.fillText(BRAIN_LOBE_META[lobe].label, 128, 32);
    const sprite = new Sprite(
      new SpriteMaterial({
        depthWrite: false,
        map: new CanvasTexture(canvas),
        opacity: 0.62,
        transparent: true,
      }),
    );
    const anchor = getLobeAnchor(lobe, radius);
    sprite.position.set(anchor.x, anchor.y, anchor.z);
    sprite.scale.set(radius * 0.36, radius * 0.09, 1);
    group.add(sprite);
  }
  return group;
}

type GraphRef = RefObject<ForceGraphMethods | undefined>;

/** Keeps the previous map until an entry really changes. */
function useStableMap<Key, Value>(next: ReadonlyMap<Key, Value>) {
  const [stable, setStable] = useState(next);
  if (stable !== next && !haveSameEntries(stable, next)) {
    setStable(next);
    return next;
  }
  return stable;
}

/** Lobe assignment, atlas targets and lookup tables derived from topology. */
function useAtlasModel(nodes: Brain3DNode[], links: Brain3DLink[]) {
  const nodeById = useMemo(
    () => new Map(nodes.map((node) => [node.id, node])),
    [nodes],
  );
  const linkByKey = useMemo(
    () => new Map(links.map((link) => [link.key, link])),
    [links],
  );
  const nextLobeById = useMemo(
    () => new Map(nodes.map((node) => [node.id, classifyMemoryLobe(node)])),
    [nodes],
  );
  // Recoloring or resizing nodes must not move targets and reheat the layout.
  const lobeById = useStableMap(nextLobeById);
  const lobeCounts = useMemo(() => {
    const counts = new Map<BrainLobe, number>();
    for (const lobe of lobeById.values()) {
      counts.set(lobe, (counts.get(lobe) ?? 0) + 1);
    }
    return counts;
  }, [lobeById]);
  const atlasRadius = getAtlasRadius(nodes.length);
  const atlasTargets = useMemo(
    () =>
      computeAtlasTargets(
        Array.from(lobeById, ([id, lobe]) => ({ id, lobe })),
        atlasRadius,
      ),
    [atlasRadius, lobeById],
  );
  const referenceMs = useMemo(() => {
    let newest = Number.NEGATIVE_INFINITY;
    for (const node of nodes) {
      const updated = Date.parse(node.updatedAt);
      if (Number.isFinite(updated) && updated > newest) {
        newest = updated;
      }
    }
    return newest;
  }, [nodes]);

  const vitalityById = useMemo(() => {
    const map = new Map<string, number>();
    for (const node of nodes) {
      map.set(
        node.id,
        computeNodeVitality({
          freshness: computeFreshness(node.updatedAt, referenceMs),
          utilityQ: node.utilityQ,
        }),
      );
    }
    return map;
  }, [nodes, referenceMs]);

  return {
    activeLobesKey: BRAIN_LOBES.filter((lobe) => lobeCounts.has(lobe)).join(
      ",",
    ),
    atlasRadius,
    atlasTargets,
    linkByKey,
    lobeById,
    lobeCounts,
    nodeById,
    vitalityById,
  };
}

/** Applies charge/link/atlas forces and auto-fit bookkeeping. */
function useForcePhysics(
  fgRef: GraphRef,
  {
    atlasRadius,
    atlasTargets,
    fitSignal,
    isAtlas,
    linkDistance,
    nodeCount,
    repulsionStrength,
  }: {
    atlasRadius: number;
    atlasTargets: ReadonlyMap<string, { x: number; y: number; z: number }>;
    fitSignal: number;
    isAtlas: boolean;
    linkDistance: number;
    nodeCount: number;
    repulsionStrength: number;
  },
) {
  const hasFittedRef = useRef(false);
  const hasInitializedPhysicsRef = useRef(false);
  const lastFitSignalRef = useRef(0);

  // Refit after filters/time-travel change the node count or the layout flips.
  useEffect(() => {
    if (nodeCount >= 0 || isAtlas) {
      hasFittedRef.current = false;
    }
  }, [isAtlas, nodeCount]);

  useEffect(() => {
    let cancelled = false;

    const frameId = requestAnimationFrame(() => {
      const graph = fgRef.current;
      if (cancelled || !graph) {
        return;
      }

      const shouldReheat = hasInitializedPhysicsRef.current;
      hasInitializedPhysicsRef.current = true;

      try {
        const chargeForce = graph.d3Force("charge") as
          { strength?: (value: number) => void } | undefined;
        // Atlas anchors do the spreading, so soften repulsion there.
        chargeForce?.strength?.(-repulsionStrength * (isAtlas ? 0.45 : 1.1));

        const linkForce = graph.d3Force("link") as
          { distance?: (value: number) => void } | undefined;
        linkForce?.distance?.(linkDistance);

        graph.d3Force("atlas", isAtlas ? createAtlasForce(atlasTargets) : null);

        // Only reheat after initial mount; three-forcegraph starts hot on
        // first mount and needs explicit forceGraph.resetCountdown() after cooldown.
        if (shouldReheat) {
          reheat3DSimulation(graph);
        }
      } catch {
        // Ignore transient physics updates before the force engine is ready.
      }
    });

    return () => {
      cancelled = true;
      cancelAnimationFrame(frameId);
    };
  }, [atlasTargets, fgRef, isAtlas, linkDistance, repulsionStrength]);

  // Atlas mode frames the whole brain; force mode fits the node cloud.
  const fit = useCallback(
    (durationMs: number) => {
      const graph = fgRef.current;
      if (!graph) {
        return;
      }
      if (isAtlas) {
        const { lookAt, position } = getAtlasCameraPosition(atlasRadius);
        graph.cameraPosition(position, lookAt, durationMs);
        return;
      }
      graph.zoomToFit(durationMs, 48);
    },
    [atlasRadius, fgRef, isAtlas],
  );

  useEffect(() => {
    if (fitSignal === 0 || fitSignal === lastFitSignalRef.current) {
      return;
    }
    lastFitSignalRef.current = fitSignal;
    fit(450);
  }, [fit, fitSignal]);

  return useCallback(() => {
    if (hasFittedRef.current) {
      return;
    }
    hasFittedRef.current = true;
    fit(350);
  }, [fit]);
}

/** Attaches the translucent cortex shell + lobe labels in atlas mode only. */
function useCortexShell(
  fgRef: GraphRef,
  {
    activeLobesKey,
    atlasRadius,
    isAtlas,
    isDark,
  }: {
    activeLobesKey: string;
    atlasRadius: number;
    isAtlas: boolean;
    isDark: boolean;
  },
) {
  useEffect(() => {
    if (!isAtlas) {
      return;
    }
    const lobes = activeLobesKey
      ? (activeLobesKey.split(",") as BrainLobe[])
      : [];
    const cortex = createBrainCortexGroup(ATLAS_THREE, isDark, atlasRadius);
    cortex.add(createLobeLabels(lobes, atlasRadius, isDark));
    let cancelled = false;
    let frameId = 0;
    const attach = () => {
      if (cancelled) {
        return;
      }
      const scene = fgRef.current?.scene?.();
      if (scene) {
        scene.add(cortex);
      } else {
        frameId = requestAnimationFrame(attach);
      }
    };
    attach();

    return () => {
      cancelled = true;
      cancelAnimationFrame(frameId);
      disposeObject3D(cortex);
    };
  }, [activeLobesKey, atlasRadius, fgRef, isAtlas, isDark]);
}

type NodeAccessorInput = {
  activeFocusedLobe: BrainLobe | null;
  background: string;
  dimColor: string;
  hasHighlightFocus: boolean;
  highlightedNodeIds: ReadonlySet<string>;
  isAtlas: boolean;
  lobeById: ReadonlyMap<string, BrainLobe>;
  nodeById: ReadonlyMap<string, Brain3DNode>;
  selectedMemoryId: string | null;
  vitalityById: ReadonlyMap<string, number>;
};

/**
 * Selection, hover and lobe focus only change accessor identity, which
 * three-forcegraph re-applies to existing meshes without reheating.
 * Color blending, activation scales, and escaped labels are precomputed
 * once per topology/theme change so pointer hover performs pure O(1) lookups.
 */
function useNodeAccessors({
  activeFocusedLobe,
  background,
  dimColor,
  hasHighlightFocus,
  highlightedNodeIds,
  isAtlas,
  lobeById,
  nodeById,
  selectedMemoryId,
  vitalityById,
}: NodeAccessorInput) {
  const { colorById, labelById, valById } = useMemo(() => {
    const colors = new Map<string, string>();
    const labels = new Map<string, string>();
    const vals = new Map<string, number>();
    for (const [id, node] of nodeById) {
      colors.set(
        id,
        isAtlas
          ? mixHexColor(node.color, background, vitalityById.get(id) ?? 0.5)
          : node.color,
      );
      vals.set(
        id,
        isAtlas
          ? computeNodeActivation({
              accessCount: node.accessCount,
              degree: node.degree,
              utilityQ: node.utilityQ,
            })
          : Math.max(1.2, node.radius * 0.45),
      );
      const lobe = lobeById.get(id);
      const place = isAtlas && lobe ? BRAIN_LOBE_META[lobe].label : node.region;
      labels.set(
        id,
        escapeTooltipHtml(
          `${node.type.toUpperCase()} (${place}) — ${node.title}`,
        ),
      );
    }
    return { colorById: colors, labelById: labels, valById: vals };
  }, [background, isAtlas, lobeById, nodeById, vitalityById]);

  const nodeColor = useCallback(
    (rawNode: object) => {
      const id = (rawNode as SimNode).id;
      if (id === selectedMemoryId) {
        return SELECTED_COLOR;
      }
      const baseColor = colorById.get(id);
      if (
        !baseColor ||
        (activeFocusedLobe && lobeById.get(id) !== activeFocusedLobe) ||
        (hasHighlightFocus && !highlightedNodeIds.has(id))
      ) {
        return dimColor;
      }
      return baseColor;
    },
    [
      activeFocusedLobe,
      colorById,
      dimColor,
      hasHighlightFocus,
      highlightedNodeIds,
      lobeById,
      selectedMemoryId,
    ],
  );

  const nodeVal = useCallback(
    (rawNode: object) => {
      const id = (rawNode as SimNode).id;
      const scale = valById.get(id);
      if (scale === undefined) {
        return 1.2;
      }
      return id === selectedMemoryId ? scale * 1.35 : scale;
    },
    [selectedMemoryId, valById],
  );

  const nodeLabel = useCallback(
    (rawNode: object) => labelById.get((rawNode as SimNode).id) ?? "",
    [labelById],
  );

  return { nodeColor, nodeLabel, nodeVal };
}

function useLinkAccessors({
  activeFocusedLobe,
  hasHighlightFocus,
  highlightedLinkKeys,
  isDark,
  linkByKey,
  linkParticles,
  lobeById,
  reducedMotion,
  showEdgeLabels,
}: {
  activeFocusedLobe: BrainLobe | null;
  hasHighlightFocus: boolean;
  highlightedLinkKeys: ReadonlySet<string>;
  isDark: boolean;
  linkByKey: ReadonlyMap<string, Brain3DLink>;
  linkParticles: boolean;
  lobeById: ReadonlyMap<string, BrainLobe>;
  reducedMotion: boolean;
  showEdgeLabels: boolean;
}) {
  // Width 0 draws plain lines; a cylinder mesh per link stalls dense graphs.
  const isDense = linkByKey.size > DENSE_LINKS;

  const { labelByKey, speedByKey } = useMemo(() => {
    const labels = new Map<string, string>();
    const speeds = new Map<string, number>();
    for (const [key, link] of linkByKey) {
      if (showEdgeLabels) {
        labels.set(key, escapeTooltipHtml(link.relationship));
      }
      speeds.set(key, 0.003 + Math.min(0.006, (link.weight || 0.5) * 0.005));
    }
    return { labelByKey: labels, speedByKey: speeds };
  }, [linkByKey, showEdgeLabels]);

  const linkMatchesLobe = useCallback(
    (key: string) => {
      if (!activeFocusedLobe) {
        return true;
      }
      const link = linkByKey.get(key);
      if (!link) {
        return false;
      }
      return (
        lobeById.get(link.source) === activeFocusedLobe ||
        lobeById.get(link.target) === activeFocusedLobe
      );
    },
    [activeFocusedLobe, linkByKey, lobeById],
  );

  const linkColor = useCallback(
    (rawLink: object) => {
      const key = (rawLink as SimLink).key;
      const matchesLobe = linkMatchesLobe(key);
      const highlighted = highlightedLinkKeys.has(key);
      if (
        (activeFocusedLobe && !matchesLobe) ||
        (hasHighlightFocus && !highlighted)
      ) {
        return isDark ? "rgba(148, 163, 184, 0.14)" : "rgba(82, 82, 91, 0.12)";
      }
      if (highlighted) {
        return "rgba(56, 189, 248, 0.85)";
      }
      return isDark ? "rgba(148, 163, 184, 0.42)" : "rgba(82, 82, 91, 0.36)";
    },
    [
      activeFocusedLobe,
      hasHighlightFocus,
      highlightedLinkKeys,
      isDark,
      linkMatchesLobe,
    ],
  );

  const linkLabel = useCallback(
    (rawLink: object) =>
      showEdgeLabels ? (labelByKey.get((rawLink as SimLink).key) ?? "") : "",
    [labelByKey, showEdgeLabels],
  );

  const linkDirectionalParticles = useCallback(
    (rawLink: object) => {
      const key = (rawLink as SimLink).key;
      if (activeFocusedLobe && !linkMatchesLobe(key)) {
        return 0;
      }
      return getSynapticParticleCount({
        enabled: linkParticles && (!isDense || highlightedLinkKeys.has(key)),
        hasFocus: hasHighlightFocus,
        highlighted: highlightedLinkKeys.has(key),
        reducedMotion,
        weight: linkByKey.get(key)?.weight ?? 0.5,
      });
    },
    [
      activeFocusedLobe,
      hasHighlightFocus,
      highlightedLinkKeys,
      isDense,
      linkByKey,
      linkMatchesLobe,
      linkParticles,
      reducedMotion,
    ],
  );

  const linkDirectionalParticleSpeed = useCallback(
    (rawLink: object) => speedByKey.get((rawLink as SimLink).key) ?? 0.0055,
    [speedByKey],
  );

  return {
    linkColor,
    linkDirectionalParticleSpeed,
    linkDirectionalParticles,
    linkLabel,
    linkWidth: isDense ? 0 : computeLinkWidth,
  };
}

const AtlasRegionPills = memo(function AtlasRegionPills({
  activeLobe,
  counts,
  onToggle,
}: Readonly<{
  activeLobe: BrainLobe | null;
  counts: ReadonlyMap<BrainLobe, number>;
  onToggle: (lobe: BrainLobe) => void;
}>) {
  return (
    <div
      aria-label="Brain atlas regions"
      className="pointer-events-none absolute top-2 left-2 flex max-w-[calc(100%-1rem)] flex-wrap gap-1"
      role="group"
    >
      {BRAIN_LOBES.map((lobe) => {
        const count = counts.get(lobe) ?? 0;
        const pressed = activeLobe === lobe;
        return (
          <button
            aria-pressed={pressed}
            className={
              pressed
                ? "pointer-events-auto inline-flex cursor-pointer items-center pointer-coarse:min-h-10 gap-1.5 rounded-full border border-primary bg-background px-2 py-0.5 text-[11px] font-semibold text-foreground shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                : "pointer-events-auto inline-flex cursor-pointer items-center pointer-coarse:min-h-10 gap-1.5 rounded-full border border-border bg-background/80 px-2 py-0.5 text-[11px] font-medium text-muted-foreground backdrop-blur-sm transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:opacity-50"
            }
            disabled={count === 0}
            key={lobe}
            onClick={() => onToggle(lobe)}
            title={BRAIN_LOBE_META[lobe].anatomy}
            type="button"
          >
            <i
              aria-hidden="true"
              className="inline-block size-2 rounded-full"
              style={{ backgroundColor: BRAIN_LOBE_META[lobe].color }}
            />
            {BRAIN_LOBE_META[lobe].label}
            <span className="tabular-nums">{count}</span>
          </button>
        );
      })}
    </div>
  );
});

export const BrainGraph3D = memo(function BrainGraph3D({
  fitSignal,
  focusSelectedSignal = 0,
  hasHighlightFocus,
  height,
  highlightedLinkKeys,
  highlightedNodeIds,
  isDark,
  layoutMode,
  linkDistance,
  linkParticles,
  links,
  nodes,
  onHoverNode,
  onInspect,
  repulsionStrength,
  selectedMemoryId,
  showEdgeLabels,
  width,
}: Readonly<BrainGraph3DProps>) {
  const fgRef = useRef<ForceGraphMethods | undefined>(undefined);
  const lastFocusSignalRef = useRef(0);
  const [focusedLobe, setFocusedLobe] = useState<BrainLobe | null>(null);
  const isAtlas = layoutMode === "atlas";
  const background = isDark ? "#09090b" : "#fafafa";
  const reducedMotion = useSyncExternalStore(
    subscribeReducedMotion,
    getReducedMotion,
    getServerReducedMotion,
  );

  const graphData = useStableSimGraph(nodes, links);
  const simNodeById = useMemo(
    () => new Map(graphData.nodes.map((node) => [node.id, node])),
    [graphData.nodes],
  );
  const model = useAtlasModel(nodes, links);
  const activeFocusedLobe =
    isAtlas && focusedLobe && model.lobeCounts.has(focusedLobe)
      ? focusedLobe
      : null;

  const handleEngineStop = useForcePhysics(fgRef, {
    atlasRadius: model.atlasRadius,
    atlasTargets: model.atlasTargets,
    fitSignal,
    isAtlas,
    linkDistance,
    nodeCount: nodes.length,
    repulsionStrength,
  });
  useCortexShell(fgRef, {
    activeLobesKey: model.activeLobesKey,
    atlasRadius: model.atlasRadius,
    isAtlas,
    isDark,
  });
  useEffect(() => {
    if (
      focusSelectedSignal === 0 ||
      focusSelectedSignal === lastFocusSignalRef.current ||
      !selectedMemoryId
    ) {
      return;
    }
    lastFocusSignalRef.current = focusSelectedSignal;
    const graph = fgRef.current;
    if (!graph) {
      return;
    }
    const target = simNodeById.get(selectedMemoryId);
    if (target) {
      focusCameraOnSimNode(graph, target, reducedMotion ? 0 : 600);
    }
  }, [focusSelectedSignal, reducedMotion, selectedMemoryId, simNodeById]);
  const nodeAccessors = useNodeAccessors({
    activeFocusedLobe,
    background,
    dimColor: isDark ? "#3f3f46" : "#d4d4d8",
    hasHighlightFocus,
    highlightedNodeIds,
    isAtlas,
    lobeById: model.lobeById,
    nodeById: model.nodeById,
    selectedMemoryId,
    vitalityById: model.vitalityById,
  });
  const linkAccessors = useLinkAccessors({
    activeFocusedLobe,
    hasHighlightFocus,
    highlightedLinkKeys,
    isDark,
    linkByKey: model.linkByKey,
    linkParticles,
    lobeById: model.lobeById,
    reducedMotion,
    showEdgeLabels,
  });

  const handleNodeClick = useCallback(
    (rawNode: object) => {
      const node = rawNode as SimNode;
      const graph = fgRef.current;
      if (graph) {
        focusCameraOnSimNode(graph, node, reducedMotion ? 0 : 750);
      }

      void onInspect(node.id);
    },
    [onInspect, reducedMotion],
  );

  const handleNodeHover = useCallback(
    (rawNode: object | null) => {
      onHoverNode((rawNode as SimNode | null)?.id ?? null);
    },
    [onHoverNode],
  );

  const handleToggleLobe = useCallback(
    (lobe: BrainLobe) => {
      const nextLobe = activeFocusedLobe === lobe ? null : lobe;
      setFocusedLobe(nextLobe);
      const graph = fgRef.current;
      if (!graph || !isAtlas) {
        return;
      }
      const view = nextLobe
        ? getLobeCameraPosition(nextLobe, model.atlasRadius)
        : getAtlasCameraPosition(model.atlasRadius);
      graph.cameraPosition(view.position, view.lookAt, reducedMotion ? 0 : 550);
    },
    [activeFocusedLobe, isAtlas, model.atlasRadius, reducedMotion],
  );

  return (
    <div className="relative">
      <ForceGraph3D
        backgroundColor={background}
        cooldownTicks={isAtlas ? 140 : 90}
        enableNodeDrag
        graphData={graphData}
        height={height}
        linkColor={linkAccessors.linkColor}
        linkDirectionalParticleColor={getParticleColor}
        linkDirectionalParticleSpeed={
          linkAccessors.linkDirectionalParticleSpeed
        }
        linkDirectionalParticleWidth={2.2}
        linkDirectionalParticles={linkAccessors.linkDirectionalParticles}
        linkLabel={linkAccessors.linkLabel}
        linkOpacity={0.75}
        linkWidth={linkAccessors.linkWidth}
        nodeColor={nodeAccessors.nodeColor}
        nodeId="id"
        nodeLabel={nodeAccessors.nodeLabel}
        nodeOpacity={0.94}
        nodeResolution={
          nodes.length > 2000 ? 6 : isAtlas && nodes.length > 600 ? 10 : 16
        }
        nodeVal={nodeAccessors.nodeVal}
        onEngineStop={handleEngineStop}
        onNodeClick={handleNodeClick}
        onNodeHover={handleNodeHover}
        ref={fgRef}
        showNavInfo={false}
        width={width}
      />
      {isAtlas ? (
        <AtlasRegionPills
          activeLobe={activeFocusedLobe}
          counts={model.lobeCounts}
          onToggle={handleToggleLobe}
        />
      ) : null}
    </div>
  );
});

export default BrainGraph3D;
