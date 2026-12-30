/**
 * Pure geometry for the anatomical 3D Brain Atlas layout.
 *
 * Inspired by colorpulse6/brain-atlas (MIT). Everything here is deterministic
 * and DOM-free so it can be unit tested; Three.js constructors are injected by
 * the caller, which keeps this module inside the lazily loaded 3D chunk.
 */
import type {
  BufferGeometry,
  Group,
  Material,
  Mesh,
  MeshBasicMaterial,
  Object3D,
  SphereGeometry,
} from "three";

export type BrainLobe =
  "frontal" | "temporal" | "parietal" | "cerebellum" | "occipital";

export type Vec3 = { x: number; y: number; z: number };

export type BrainLobeMeta = {
  anatomy: string;
  color: string;
  label: string;
};

export const BRAIN_LOBES: readonly BrainLobe[] = [
  "frontal",
  "temporal",
  "parietal",
  "cerebellum",
  "occipital",
];

export const BRAIN_LOBE_META: Readonly<Record<BrainLobe, BrainLobeMeta>> = {
  frontal: {
    anatomy: "Prefrontal cortex",
    color: "#f59e0b",
    label: "Frontal",
  },
  temporal: {
    anatomy: "Temporal lobe & hippocampus",
    color: "#06b6d4",
    label: "Temporal",
  },
  parietal: {
    anatomy: "Parietal association cortex",
    color: "#6366f1",
    label: "Parietal",
  },
  cerebellum: {
    anatomy: "Cerebellum",
    color: "#10b981",
    label: "Cerebellum",
  },
  occipital: {
    anatomy: "Occipital / sensory cortex",
    color: "#ec4899",
    label: "Occipital",
  },
};

/** Minimal memory shape the classifier needs. */
export type AtlasMemoryLike = {
  category?: string | null;
  isLatest?: boolean;
  status?: string;
  tags?: readonly string[];
  type: string;
};

const LOBE_KEYWORDS: ReadonlyArray<readonly [BrainLobe, readonly string[]]> = [
  [
    "cerebellum",
    [
      "procedure",
      "procedural",
      "skill",
      "workflow",
      "runbook",
      "habit",
      "playbook",
      "checklist",
      "howto",
      "how-to",
      "recipe",
    ],
  ],
  [
    "occipital",
    [
      "source",
      "bookmark",
      "transcript",
      "document",
      "doc",
      "docs",
      "reference",
      "file",
      "image",
      "screenshot",
      "visual",
      "url",
      "link",
      "pdf",
      "video",
    ],
  ],
  [
    "temporal",
    [
      "episode",
      "episodic",
      "conversation",
      "meeting",
      "event",
      "observation",
      "session",
      "chat",
      "call",
      "standup",
      "insight",
      "journal",
      "timeline",
    ],
  ],
  [
    "frontal",
    [
      "goal",
      "preference",
      "plan",
      "planning",
      "decision",
      "intention",
      "priority",
      "profile",
      "user",
      "todo",
      "objective",
    ],
  ],
  [
    "parietal",
    [
      "fact",
      "semantic",
      "concept",
      "entity",
      "project",
      "architecture",
      "knowledge",
      "definition",
    ],
  ],
];

const KEYWORD_TO_LOBE: ReadonlyMap<string, BrainLobe> = new Map(
  LOBE_KEYWORDS.flatMap(([lobe, keywords]) =>
    keywords.map((keyword) => [keyword, lobe] as const),
  ),
);

function matchLobe(value: string | null | undefined): BrainLobe | null {
  if (!value) {
    return null;
  }
  const normalized = value.trim().toLowerCase();
  const direct = KEYWORD_TO_LOBE.get(normalized);
  if (direct) {
    return direct;
  }
  // Allow namespaced tags such as "topic:meeting" or "kind/runbook".
  const parts = normalized.split(/[:/#\s_]+/).filter(Boolean);
  for (const part of parts) {
    const lobe = KEYWORD_TO_LOBE.get(part);
    if (lobe) {
      return lobe;
    }
  }
  return null;
}

/**
 * Maps a memory to one anatomical lobe. Priority: type, then category, then
 * the first matching tag. Unmatched superseded memories drift to the
 * temporal (episodic) lobe; everything else lands in parietal semantics.
 */
export function classifyMemoryLobe(memory: AtlasMemoryLike): BrainLobe {
  const byType = matchLobe(memory.type);
  if (byType) {
    return byType;
  }
  const byCategory = matchLobe(memory.category);
  if (byCategory) {
    return byCategory;
  }
  for (const tag of memory.tags ?? []) {
    const byTag = matchLobe(tag);
    if (byTag) {
      return byTag;
    }
  }
  if (memory.isLatest === false || memory.status === "historical") {
    return "temporal";
  }
  return "parietal";
}

type LobeRegion = { center: Vec3; radii: Vec3 };

/**
 * Lobe ellipsoids in unit brain space (right hemisphere; mirrored for left).
 * +x lateral, +y dorsal, +z anterior.
 */
const LOBE_REGIONS: Readonly<Record<BrainLobe, LobeRegion>> = {
  frontal: {
    center: { x: 0.48, y: 0.18, z: 0.62 },
    radii: { x: 0.34, y: 0.34, z: 0.3 },
  },
  parietal: {
    center: { x: 0.42, y: 0.48, z: -0.15 },
    radii: { x: 0.32, y: 0.2, z: 0.36 },
  },
  temporal: {
    center: { x: 0.72, y: -0.28, z: 0.15 },
    radii: { x: 0.2, y: 0.18, z: 0.38 },
  },
  occipital: {
    center: { x: 0.4, y: 0.12, z: -0.78 },
    radii: { x: 0.28, y: 0.28, z: 0.18 },
  },
  cerebellum: {
    center: { x: 0.3, y: -0.6, z: -0.78 },
    radii: { x: 0.24, y: 0.14, z: 0.18 },
  },
};

/** Half-width of the longitudinal fissure in unit brain space. */
export const FISSURE_GAP = 0.06;
export const DEFAULT_ATLAS_RADIUS = 130;

const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
// Plastic-number low-discrepancy step, decorrelated from the golden angle.
const RADIAL_STEP = 0.754_877_666_246_692_7;

export type AtlasPlacementOptions = {
  /** World units for one unit of brain space. */
  radius?: number;
};

/** Scales the atlas with graph size so dense graphs do not collapse. */
export function getAtlasRadius(nodeCount: number): number {
  const count = Number.isFinite(nodeCount) ? Math.max(0, nodeCount) : 0;
  const growth = Math.min(3.5, Math.max(1, Math.cbrt(count / 120)));
  // Quantize so small count changes do not rebuild the cortex shell.
  return DEFAULT_ATLAS_RADIUS * (Math.round(growth * 4) / 4);
}

function finiteOr(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

/**
 * Deterministic target for the `index`-th node of a lobe holding
 * `totalInLobe` nodes. Even indices go to the right hemisphere, odd to the
 * left; each hemisphere fills its lobe ellipsoid with a golden-spiral lattice.
 */
export function computeAtlasTargetPosition(
  node: { lobe: BrainLobe },
  index: number,
  totalInLobe: number,
  options: AtlasPlacementOptions = {},
): Vec3 {
  const radius = finiteOr(options.radius ?? DEFAULT_ATLAS_RADIUS, 130);
  const region = LOBE_REGIONS[node.lobe] ?? LOBE_REGIONS.parietal;
  const safeIndex = Math.max(0, Math.trunc(finiteOr(index, 0)));
  const safeTotal = Math.max(
    safeIndex + 1,
    Math.trunc(finiteOr(totalInLobe, 1)),
  );

  const side = safeIndex % 2 === 0 ? 1 : -1;
  const i = Math.floor(safeIndex / 2);
  const n = Math.max(1, Math.ceil(safeTotal / 2));

  // Grow the lobe envelope with its population (bounded) to keep spacing.
  const spread = Math.min(2.2, Math.max(1, Math.cbrt(n / 60)));

  // Fibonacci sphere direction.
  const dy = n === 1 ? 0 : 1 - (2 * (i + 0.5)) / n;
  const ring = Math.sqrt(Math.max(0, 1 - dy * dy));
  const theta = i * GOLDEN_ANGLE;
  const dx = Math.cos(theta) * ring;
  const dz = Math.sin(theta) * ring;
  // Volumetric radius from an independent low-discrepancy sequence.
  const radial =
    n === 1 ? 0 : Math.cbrt(0.12 + 0.88 * (((i + 0.5) * RADIAL_STEP) % 1));

  // Squash (rather than clamp) the medial half so it never crosses the
  // fissure; an affine squash keeps distinct points distinct.
  const lateralRadius = region.radii.x * spread;
  const medialRoom = region.center.x - FISSURE_GAP;
  const offset = dx * lateralRadius * radial;
  const lateral = Math.max(
    FISSURE_GAP,
    region.center.x +
      (offset < 0 && lateralRadius > medialRoom
        ? offset * (medialRoom / lateralRadius)
        : offset),
  );
  const x = side * lateral * radius;
  const y = (region.center.y + dy * region.radii.y * spread * radial) * radius;
  const z = (region.center.z + dz * region.radii.z * spread * radial) * radius;

  return { x: finiteOr(x, 0), y: finiteOr(y, 0), z: finiteOr(z, 0) };
}

const LOBE_CAMERA_DIRECTIONS: Readonly<Record<BrainLobe, Vec3>> = {
  cerebellum: { x: 0.5, y: -0.42, z: -0.76 },
  frontal: { x: 0.55, y: 0.25, z: 0.8 },
  occipital: { x: 0.55, y: 0.22, z: -0.8 },
  parietal: { x: 0.55, y: 0.72, z: 0.42 },
  temporal: { x: 0.92, y: -0.15, z: 0.36 },
};

/**
 * Three-quarter anterolateral camera that frames the whole cortex shell
 * (perspective FOV ~40deg) instead of only the node bounding box.
 */
export function getAtlasCameraPosition(radius: number = DEFAULT_ATLAS_RADIUS): {
  lookAt: Vec3;
  position: Vec3;
} {
  const safeRadius = finiteOr(radius, DEFAULT_ATLAS_RADIUS);
  const distance = 3.2 * safeRadius;
  const direction = { x: 0.62, y: 0.32, z: 0.72 };
  const length = Math.hypot(direction.x, direction.y, direction.z);
  return {
    lookAt: { x: 0, y: 0, z: 0 },
    position: {
      x: (direction.x / length) * distance,
      y: (direction.y / length) * distance,
      z: (direction.z / length) * distance,
    },
  };
}

/** Focused camera vantage framing both hemispheres of a single brain lobe. */
export function getLobeCameraPosition(
  lobe: BrainLobe,
  radius: number = DEFAULT_ATLAS_RADIUS,
): {
  lookAt: Vec3;
  position: Vec3;
} {
  const safeRadius = finiteOr(radius, DEFAULT_ATLAS_RADIUS);
  const region = LOBE_REGIONS[lobe];
  const direction = LOBE_CAMERA_DIRECTIONS[lobe];
  const length = Math.hypot(direction.x, direction.y, direction.z) || 1;
  const distance = 2.15 * safeRadius;
  const lookAt: Vec3 = {
    x: 0,
    y: region.center.y * safeRadius,
    z: region.center.z * safeRadius,
  };
  return {
    lookAt,
    position: {
      x: lookAt.x + (direction.x / length) * distance,
      y: lookAt.y + (direction.y / length) * distance,
      z: lookAt.z + (direction.z / length) * distance,
    },
  };
}

/** Lobe anchor (midline-adjacent label position) in world units. */
export function getLobeAnchor(
  lobe: BrainLobe,
  radius: number = DEFAULT_ATLAS_RADIUS,
): Vec3 {
  const region = LOBE_REGIONS[lobe];
  return {
    x: 0,
    y: (region.center.y + region.radii.y + 0.12) * radius,
    z: region.center.z * radius,
  };
}

/** Whether two maps hold the same entries, in any order. */
export function haveSameEntries<Key, Value>(
  left: ReadonlyMap<Key, Value>,
  right: ReadonlyMap<Key, Value>,
): boolean {
  if (left.size !== right.size) {
    return false;
  }
  for (const [key, value] of left) {
    if (!right.has(key) || right.get(key) !== value) {
      return false;
    }
  }
  return true;
}

/**
 * Assigns every node a deterministic atlas target. Nodes are grouped by lobe
 * and ordered by id so targets do not depend on input order.
 */
export function computeAtlasTargets(
  nodes: ReadonlyArray<{ id: string; lobe: BrainLobe }>,
  radius: number = DEFAULT_ATLAS_RADIUS,
): Map<string, Vec3> {
  const byLobe = new Map<BrainLobe, string[]>();
  for (const node of nodes) {
    const ids = byLobe.get(node.lobe) ?? [];
    ids.push(node.id);
    byLobe.set(node.lobe, ids);
  }

  const targets = new Map<string, Vec3>();
  for (const [lobe, ids] of byLobe) {
    const sorted = [...new Set(ids)].sort();
    sorted.forEach((id, index) => {
      targets.set(
        id,
        computeAtlasTargetPosition({ lobe }, index, sorted.length, {
          radius,
        }),
      );
    });
  }
  return targets;
}

export type AtlasSimNode = {
  id?: string | number;
  vx?: number;
  vy?: number;
  vz?: number;
  x?: number;
  y?: number;
  z?: number;
};

export type AtlasForce = ((alpha: number) => void) & {
  initialize: (nodes: AtlasSimNode[]) => void;
};

/**
 * Soft harmonic d3-force pulling each node toward its lobe target while
 * leaving link/charge forces free to keep connected memories clustered.
 */
export function createAtlasForce(
  targets: ReadonlyMap<string, Vec3>,
  strength = 0.22,
): AtlasForce {
  let simNodes: AtlasSimNode[] = [];
  const force = ((alpha: number) => {
    const k = strength * alpha;
    for (const node of simNodes) {
      const target = targets.get(String(node.id));
      if (!target) {
        continue;
      }
      node.vx = (node.vx ?? 0) + (target.x - (node.x ?? 0)) * k;
      node.vy = (node.vy ?? 0) + (target.y - (node.y ?? 0)) * k;
      node.vz = (node.vz ?? 0) + (target.z - (node.z ?? 0)) * k;
    }
  }) as AtlasForce;
  force.initialize = (nodes) => {
    simNodes = nodes;
  };
  return force;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) {
    return min;
  }
  return Math.min(max, Math.max(min, value));
}

/**
 * ACT-R style activation: base-level learning from retrieval count plus
 * spreading activation from graph degree. Returns a clamped nodeVal.
 */
export function computeNodeActivation(input: {
  accessCount?: number;
  degree: number;
  utilityQ?: number;
}): number {
  const degree = Math.max(0, finiteOr(input.degree, 0));
  const access = Math.max(0, finiteOr(input.accessCount ?? 0, 0));
  const utility = clamp(input.utilityQ ?? 0.5, 0, 1);
  const activation =
    1.2 + 0.9 * Math.log1p(degree) + 0.45 * Math.log1p(access) + utility * 0.8;
  return clamp(activation, 1.2, 6);
}

const DAY_MS = 86_400_000;
export const FRESHNESS_HALF_LIFE_DAYS = 30;

/** FadeMem-style exponential decay relative to the newest memory. */
export function computeFreshness(
  updatedAt: string | undefined,
  referenceMs: number,
  halfLifeDays: number = FRESHNESS_HALF_LIFE_DAYS,
): number {
  const updated = updatedAt ? Date.parse(updatedAt) : Number.NaN;
  if (!Number.isFinite(updated) || !Number.isFinite(referenceMs)) {
    return 0.5;
  }
  const ageDays = Math.max(0, (referenceMs - updated) / DAY_MS);
  return clamp(Math.exp((-Math.LN2 * ageDays) / halfLifeDays), 0, 1);
}

/**
 * Combines freshness and MemRL utility into a 0.35–1 vitality used to fade
 * stale, low-utility memories toward the background.
 */
export function computeNodeVitality(input: {
  freshness: number;
  utilityQ?: number;
}): number {
  const freshness = clamp(input.freshness, 0, 1);
  const utility = clamp(input.utilityQ ?? 0.5, 0, 1);
  return clamp(0.35 + 0.65 * (0.6 * freshness + 0.4 * utility), 0.35, 1);
}

function parseHex(hex: string): [number, number, number] | null {
  const match = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!match) {
    return null;
  }
  const value = Number.parseInt(match[1], 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

/** Linear blend of `color` toward `background`; `amount` is the color weight. */
export function mixHexColor(
  color: string,
  background: string,
  amount: number,
): string {
  const fg = parseHex(color);
  const bg = parseHex(background);
  if (!fg || !bg) {
    return color;
  }
  const t = clamp(amount, 0, 1);
  const channel = (index: number) =>
    Math.round(fg[index] * t + bg[index] * (1 - t))
      .toString(16)
      .padStart(2, "0");
  return `#${channel(0)}${channel(1)}${channel(2)}`;
}

/** Synaptic particle count for a link; zero under reduced motion. */
export function getSynapticParticleCount(input: {
  enabled: boolean;
  hasFocus: boolean;
  highlighted: boolean;
  reducedMotion: boolean;
  weight: number;
}): number {
  if (!input.enabled || input.reducedMotion) {
    return 0;
  }
  if (input.highlighted) {
    return 3;
  }
  if (input.hasFocus) {
    return 0;
  }
  return finiteOr(input.weight, 0) >= 0.75 ? 1 : 0;
}

/** Three.js constructors injected by the 3D chunk (or tests). */
export type AtlasThree = {
  Group: new () => Group;
  Mesh: new (
    geometry?: BufferGeometry,
    material?: Material | Material[],
  ) => Mesh;
  MeshBasicMaterial: new (parameters?: {
    color?: string;
    depthWrite?: boolean;
    opacity?: number;
    transparent?: boolean;
    wireframe?: boolean;
  }) => MeshBasicMaterial;
  SphereGeometry: new (
    radius?: number,
    widthSegments?: number,
    heightSegments?: number,
  ) => SphereGeometry;
};

function sculptEllipsoid(
  geometry: BufferGeometry,
  radii: Vec3,
  options: { medialFlatten?: number; side?: number; sulci?: number },
): void {
  const position = geometry.getAttribute("position");
  const sulci = options.sulci ?? 0;
  for (let index = 0; index < position.count; index += 1) {
    const ux = position.getX(index);
    const uy = position.getY(index);
    const uz = position.getZ(index);
    const theta = Math.atan2(uz, ux);
    const phi = Math.acos(clamp(uy, -1, 1));
    const ripple =
      1 + sulci * Math.sin(7 * theta + 3 * phi) * Math.sin(5 * phi + theta);
    let x = ux * radii.x * ripple;
    // Flatten the medial wall that faces the longitudinal fissure.
    if (
      options.side &&
      options.medialFlatten &&
      Math.sign(ux) === -options.side
    ) {
      x *= options.medialFlatten;
    }
    position.setXYZ(
      index,
      x,
      uy * radii.y * ripple * (uy < 0 ? 0.86 : 1),
      uz * radii.z * ripple,
    );
  }
  position.needsUpdate = true;
  geometry.computeBoundingSphere();
}

export const CORTEX_GROUP_NAME = "openmemory-brain-cortex";

/**
 * Lightweight translucent cortex: two sculpted hemispheres plus two
 * cerebellar lobes, each a faint fill and a wireframe sharing one geometry
 * (under 1,000 vertices total).
 */
export function createBrainCortexGroup(
  three: AtlasThree,
  isDark: boolean,
  radius: number = DEFAULT_ATLAS_RADIUS,
): Group {
  const group = new three.Group();
  group.name = CORTEX_GROUP_NAME;

  const fill = new three.MeshBasicMaterial({
    color: isDark ? "#71717a" : "#a1a1aa",
    depthWrite: false,
    opacity: isDark ? 0.035 : 0.045,
    transparent: true,
  });
  const wire = new three.MeshBasicMaterial({
    color: isDark ? "#a1a1aa" : "#52525b",
    depthWrite: false,
    opacity: isDark ? 0.055 : 0.07,
    transparent: true,
    wireframe: true,
  });

  const addPart = (
    geometry: BufferGeometry,
    center: Vec3,
    name: string,
  ): void => {
    for (const material of [fill, wire]) {
      const mesh = new three.Mesh(geometry, material);
      mesh.name = `${name}-${material === fill ? "fill" : "wire"}`;
      mesh.position.set(
        center.x * radius,
        center.y * radius,
        center.z * radius,
      );
      mesh.renderOrder = -1;
      group.add(mesh);
    }
  };

  for (const side of [1, -1]) {
    const hemisphere = new three.SphereGeometry(1, 20, 14);
    sculptEllipsoid(
      hemisphere,
      { x: 0.48 * radius, y: 0.66 * radius, z: 1.02 * radius },
      { medialFlatten: 0.55, side, sulci: 0.035 },
    );
    addPart(
      hemisphere,
      { x: side * (FISSURE_GAP + 0.46), y: 0.12, z: 0 },
      side > 0 ? "hemisphere-right" : "hemisphere-left",
    );

    const cerebellum = new three.SphereGeometry(1, 14, 10);
    sculptEllipsoid(
      cerebellum,
      { x: 0.3 * radius, y: 0.2 * radius, z: 0.24 * radius },
      { sulci: 0.05 },
    );
    addPart(
      cerebellum,
      { x: side * 0.3, y: -0.6, z: -0.78 },
      side > 0 ? "cerebellum-right" : "cerebellum-left",
    );
  }

  return group;
}

/** Counts unique vertices across every mesh geometry under `root`. */
export function countObjectVertices(root: Object3D): number {
  const seen = new Set<BufferGeometry>();
  let total = 0;
  root.traverse((child) => {
    const geometry = (child as Partial<Mesh>).geometry;
    if (geometry && !seen.has(geometry)) {
      seen.add(geometry);
      total += geometry.getAttribute("position")?.count ?? 0;
    }
  });
  return total;
}

type DisposableMaterial = Material & { map?: { dispose: () => void } | null };

/**
 * Detaches `root` and disposes every unique geometry, material and texture
 * map beneath it. Safe to call more than once.
 */
export function disposeObject3D(root: Object3D | null | undefined): void {
  if (!root) {
    return;
  }
  const geometries = new Set<BufferGeometry>();
  const materials = new Set<DisposableMaterial>();
  root.traverse((child) => {
    const candidate = child as Partial<Mesh> & { isSprite?: boolean };
    // Sprites share one module-level geometry inside three.js; never free it.
    if (candidate.geometry && !candidate.isSprite) {
      geometries.add(candidate.geometry);
    }
    const material = candidate.material;
    if (Array.isArray(material)) {
      for (const entry of material) {
        materials.add(entry as DisposableMaterial);
      }
    } else if (material) {
      materials.add(material as DisposableMaterial);
    }
  });
  root.parent?.remove(root);
  for (const geometry of geometries) {
    geometry.dispose();
  }
  for (const material of materials) {
    material.map?.dispose();
    material.dispose();
  }
}
