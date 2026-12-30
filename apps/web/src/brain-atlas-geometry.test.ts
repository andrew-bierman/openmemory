import * as THREE from "three";
import { describe, expect, test } from "vitest";
import {
  BRAIN_LOBE_META,
  BRAIN_LOBES,
  type BrainLobe,
  CORTEX_GROUP_NAME,
  classifyMemoryLobe,
  computeAtlasTargetPosition,
  computeAtlasTargets,
  computeFreshness,
  computeNodeActivation,
  computeNodeVitality,
  countObjectVertices,
  createAtlasForce,
  createBrainCortexGroup,
  DEFAULT_ATLAS_RADIUS,
  disposeObject3D,
  FISSURE_GAP,
  getAtlasCameraPosition,
  getAtlasRadius,
  getLobeAnchor,
  getLobeCameraPosition,
  getSynapticParticleCount,
  haveSameEntries,
  mixHexColor,
  type Vec3,
} from "./brain-atlas-geometry";

function placeLobe(lobe: BrainLobe, total: number, radius?: number): Vec3[] {
  return Array.from({ length: total }, (_, index) =>
    computeAtlasTargetPosition({ lobe }, index, total, { radius }),
  );
}

function mean(points: Vec3[], axis: keyof Vec3): number {
  return points.reduce((sum, point) => sum + point[axis], 0) / points.length;
}

describe("classifyMemoryLobe", () => {
  test.each([
    ["preference", "frontal"],
    ["decision", "frontal"],
    ["goal", "frontal"],
    ["profile", "frontal"],
    ["episode", "temporal"],
    ["conversation", "temporal"],
    ["meeting", "temporal"],
    ["insight", "temporal"],
    ["fact", "parietal"],
    ["concept", "parietal"],
    ["project", "parietal"],
    ["procedure", "cerebellum"],
    ["workflow", "cerebellum"],
    ["runbook", "cerebellum"],
    ["source", "occipital"],
    ["bookmark", "occipital"],
    ["transcript", "occipital"],
    ["document", "occipital"],
  ] as const)("maps type %s to %s", (type, lobe) => {
    expect(classifyMemoryLobe({ type })).toBe(lobe);
  });

  test("is case and whitespace insensitive", () => {
    expect(classifyMemoryLobe({ type: "  Procedure " })).toBe("cerebellum");
  });

  test("falls back to category, then the first matching tag", () => {
    expect(classifyMemoryLobe({ type: "note", category: "meeting" })).toBe(
      "temporal",
    );
    expect(
      classifyMemoryLobe({ type: "note", tags: ["misc", "runbook", "goal"] }),
    ).toBe("cerebellum");
    expect(classifyMemoryLobe({ type: "note", tags: ["topic:bookmark"] })).toBe(
      "occipital",
    );
  });

  test("type wins over conflicting tags", () => {
    expect(classifyMemoryLobe({ type: "decision", tags: ["meeting"] })).toBe(
      "frontal",
    );
  });

  test("unknown memories land in parietal, superseded ones in temporal", () => {
    expect(classifyMemoryLobe({ type: "mystery", tags: [] })).toBe("parietal");
    expect(classifyMemoryLobe({ type: "mystery", isLatest: false })).toBe(
      "temporal",
    );
  });

  test("every lobe has display metadata", () => {
    for (const lobe of BRAIN_LOBES) {
      expect(BRAIN_LOBE_META[lobe].label.length).toBeGreaterThan(0);
      expect(BRAIN_LOBE_META[lobe].color).toMatch(/^#[0-9a-f]{6}$/);
    }
  });
});

describe("computeAtlasTargetPosition", () => {
  test("returns finite, deterministic coordinates for bad input", () => {
    const weird = [
      computeAtlasTargetPosition({ lobe: "frontal" }, Number.NaN, Number.NaN),
      computeAtlasTargetPosition({ lobe: "temporal" }, -4, 0),
      computeAtlasTargetPosition({ lobe: "occipital" }, 3, 1, {
        radius: Number.POSITIVE_INFINITY,
      }),
    ];
    for (const point of weird) {
      expect(Number.isFinite(point.x)).toBe(true);
      expect(Number.isFinite(point.y)).toBe(true);
      expect(Number.isFinite(point.z)).toBe(true);
    }
    expect(computeAtlasTargetPosition({ lobe: "parietal" }, 7, 40)).toEqual(
      computeAtlasTargetPosition({ lobe: "parietal" }, 7, 40),
    );
  });

  test("respects the longitudinal fissure and alternates hemispheres", () => {
    for (const lobe of BRAIN_LOBES) {
      const points = placeLobe(lobe, 300);
      points.forEach((point, index) => {
        expect(Math.abs(point.x)).toBeGreaterThanOrEqual(
          FISSURE_GAP * DEFAULT_ATLAS_RADIUS - 1e-9,
        );
        expect(Math.sign(point.x)).toBe(index % 2 === 0 ? 1 : -1);
      });
    }
  });

  test("places lobes in anatomical order", () => {
    const frontal = placeLobe("frontal", 200);
    const occipital = placeLobe("occipital", 200);
    const temporal = placeLobe("temporal", 200);
    const parietal = placeLobe("parietal", 200);
    const cerebellum = placeLobe("cerebellum", 200);

    expect(mean(frontal, "z")).toBeGreaterThan(0);
    expect(mean(occipital, "z")).toBeLessThan(0);
    expect(mean(frontal, "z")).toBeGreaterThan(mean(occipital, "z"));
    expect(mean(temporal, "y")).toBeLessThan(0);
    expect(mean(parietal, "y")).toBeGreaterThan(0);
    const lateral = (points: Vec3[]) =>
      points.reduce((sum, point) => sum + Math.abs(point.x), 0) / points.length;
    expect(lateral(temporal)).toBeGreaterThan(lateral(parietal));
    for (const point of cerebellum) {
      expect(point.y).toBeLessThan(0);
      expect(point.z).toBeLessThan(0);
    }
  });

  test("keeps dense lobes well spaced instead of collapsing", () => {
    const total = 2000;
    const radius = getAtlasRadius(total);
    for (const lobe of BRAIN_LOBES) {
      const points = placeLobe(lobe, total, radius);
      let minDistance = Number.POSITIVE_INFINITY;
      for (let a = 0; a < points.length; a += 1) {
        for (let b = a + 1; b < points.length; b += 1) {
          const distance = Math.hypot(
            points[a].x - points[b].x,
            points[a].y - points[b].y,
            points[a].z - points[b].z,
          );
          minDistance = Math.min(minDistance, distance);
        }
      }
      // Node spheres render at roughly 4-7 world units across.
      expect(minDistance).toBeGreaterThan(5);

      const xs = points.map((point) => point.x);
      expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(radius * 0.8);
    }
  });
});

describe("computeAtlasTargets", () => {
  test("is independent of input order and assigns every node", () => {
    const nodes = [
      { id: "c", lobe: "frontal" as const },
      { id: "a", lobe: "frontal" as const },
      { id: "b", lobe: "temporal" as const },
    ];
    const forward = computeAtlasTargets(nodes);
    const reversed = computeAtlasTargets([...nodes].reverse());
    expect(forward.size).toBe(3);
    for (const node of nodes) {
      expect(forward.get(node.id)).toEqual(reversed.get(node.id));
    }
  });

  test("handles 2,000 mixed nodes with zero NaN", () => {
    const nodes = Array.from({ length: 2000 }, (_, index) => ({
      id: `m-${index}`,
      lobe: BRAIN_LOBES[index % BRAIN_LOBES.length],
    }));
    const targets = computeAtlasTargets(nodes, getAtlasRadius(nodes.length));
    expect(targets.size).toBe(2000);
    for (const target of targets.values()) {
      expect([target.x, target.y, target.z].every(Number.isFinite)).toBe(true);
    }
  });
});

describe("haveSameEntries", () => {
  const lobes = () =>
    new Map<string, BrainLobe>(
      Array.from({ length: 5000 }, (_, index) => [
        `mem-${index}`,
        BRAIN_LOBES[index % BRAIN_LOBES.length],
      ]),
    );

  test("a rebuilt but equal lobe map counts as unchanged", () => {
    expect(haveSameEntries(lobes(), lobes())).toBe(true);
    expect(
      haveSameEntries(lobes(), new Map([...lobes().entries()].reverse())),
    ).toBe(true);
  });

  test("one moved, added or replaced node counts as a change", () => {
    const moved = lobes().set("mem-4999", "frontal");
    expect(haveSameEntries(lobes(), moved)).toBe(false);
    const added = lobes().set("mem-5000", "frontal");
    expect(haveSameEntries(lobes(), added)).toBe(false);
    expect(haveSameEntries(added, lobes())).toBe(false);
    const replaced = lobes();
    replaced.delete("mem-0");
    replaced.set("mem-new", "frontal");
    expect(haveSameEntries(lobes(), replaced)).toBe(false);
  });
});

describe("getAtlasRadius and getLobeAnchor", () => {
  test("grows with node count, bounded and quantized", () => {
    expect(getAtlasRadius(0)).toBe(DEFAULT_ATLAS_RADIUS);
    expect(getAtlasRadius(Number.NaN)).toBe(DEFAULT_ATLAS_RADIUS);
    expect(getAtlasRadius(2000)).toBeGreaterThan(getAtlasRadius(200));
    expect(getAtlasRadius(1e9)).toBe(DEFAULT_ATLAS_RADIUS * 3.5);
  });

  test("anchors sit on the midline above their lobe", () => {
    const frontal = getLobeAnchor("frontal");
    expect(frontal.x).toBe(0);
    expect(frontal.z).toBeGreaterThan(getLobeAnchor("occipital").z);
  });
});

describe("getAtlasCameraPosition", () => {
  test("frames the shell from an anterolateral three-quarter view", () => {
    const { lookAt, position } = getAtlasCameraPosition(100);
    expect(lookAt).toEqual({ x: 0, y: 0, z: 0 });
    expect(Math.hypot(position.x, position.y, position.z)).toBeCloseTo(320);
    expect(position.x).toBeGreaterThan(0);
    expect(position.z).toBeGreaterThan(0);
    const fallback = getAtlasCameraPosition(Number.NaN).position;
    expect([fallback.x, fallback.y, fallback.z].every(Number.isFinite)).toBe(
      true,
    );
  });
});

describe("createAtlasForce", () => {
  test("applies a harmonic pull scaled by alpha", () => {
    const force = createAtlasForce(
      new Map([["a", { x: 10, y: -10, z: 5 }]]),
      0.1,
    );
    const node = { id: "a", x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0 };
    const stranger = { id: "b", x: 0, y: 0, z: 0 };
    force.initialize([node, stranger]);
    force(1);
    expect(node.vx).toBeCloseTo(1);
    expect(node.vy).toBeCloseTo(-1);
    expect(node.vz).toBeCloseTo(0.5);
    expect(stranger).toEqual({ id: "b", x: 0, y: 0, z: 0 });
    force(0);
    expect(node.vx).toBeCloseTo(1);
  });
});

describe("memory science channels", () => {
  test("activation grows with degree and access, clamped to [1.2, 6]", () => {
    const low = computeNodeActivation({ degree: 0, utilityQ: 0 });
    const mid = computeNodeActivation({ degree: 4, accessCount: 3 });
    expect(low).toBe(1.2);
    expect(mid).toBeGreaterThan(low);
    expect(
      computeNodeActivation({ degree: 1e6, accessCount: 1e6, utilityQ: 9 }),
    ).toBe(6);
    expect(computeNodeActivation({ degree: Number.NaN })).toBeGreaterThan(0);
  });

  test("freshness halves every half-life and tolerates bad dates", () => {
    const now = Date.parse("2026-02-01T00:00:00.000Z");
    expect(computeFreshness("2026-02-01T00:00:00.000Z", now)).toBe(1);
    expect(computeFreshness("2026-01-02T00:00:00.000Z", now)).toBeCloseTo(0.5);
    expect(computeFreshness("not a date", now)).toBe(0.5);
    expect(computeFreshness(undefined, now)).toBe(0.5);
  });

  test("vitality stays within [0.35, 1] and rewards utility", () => {
    expect(computeNodeVitality({ freshness: 1, utilityQ: 1 })).toBe(1);
    expect(computeNodeVitality({ freshness: 0, utilityQ: 0 })).toBe(0.35);
    expect(
      computeNodeVitality({ freshness: 0.5, utilityQ: 0.9 }),
    ).toBeGreaterThan(computeNodeVitality({ freshness: 0.5, utilityQ: 0.1 }));
  });

  test("mixHexColor blends toward the background", () => {
    expect(mixHexColor("#ffffff", "#000000", 1)).toBe("#ffffff");
    expect(mixHexColor("#ffffff", "#000000", 0)).toBe("#000000");
    expect(mixHexColor("#ff0000", "#000000", 0.5)).toBe("#800000");
    expect(mixHexColor("tomato", "#000000", 0.5)).toBe("tomato");
  });

  test("synaptic particles favor focus and high weight, honor reduced motion", () => {
    const base = {
      enabled: true,
      hasFocus: false,
      highlighted: false,
      reducedMotion: false,
      weight: 0.5,
    };
    expect(getSynapticParticleCount(base)).toBe(0);
    expect(getSynapticParticleCount({ ...base, weight: 0.9 })).toBe(1);
    expect(getSynapticParticleCount({ ...base, highlighted: true })).toBe(3);
    expect(
      getSynapticParticleCount({ ...base, hasFocus: true, weight: 0.9 }),
    ).toBe(0);
    expect(
      getSynapticParticleCount({
        ...base,
        highlighted: true,
        reducedMotion: true,
      }),
    ).toBe(0);
    expect(
      getSynapticParticleCount({ ...base, enabled: false, highlighted: true }),
    ).toBe(0);
  });
});

describe("createBrainCortexGroup and disposeObject3D", () => {
  test("builds a light, translucent shell for both themes", () => {
    for (const isDark of [true, false]) {
      const group = createBrainCortexGroup(THREE, isDark, 200);
      expect(group.name).toBe(CORTEX_GROUP_NAME);
      expect(group.children.length).toBe(8);
      expect(countObjectVertices(group)).toBeLessThan(2000);

      const materials = new Set<THREE.MeshBasicMaterial>();
      group.traverse((child) => {
        if (child instanceof THREE.Mesh) {
          materials.add(child.material as THREE.MeshBasicMaterial);
          const attribute = child.geometry.getAttribute("position");
          for (let index = 0; index < attribute.count; index += 1) {
            expect(Number.isFinite(attribute.getX(index))).toBe(true);
          }
        }
      });
      for (const material of materials) {
        expect(material.transparent).toBe(true);
        expect(material.opacity).toBeLessThan(0.2);
        expect(material.depthWrite).toBe(false);
      }
      disposeObject3D(group);
    }
  });

  test("hemispheres stay on their side of the fissure", () => {
    const group = createBrainCortexGroup(THREE, true, 100);
    const right = group.getObjectByName("hemisphere-right-fill");
    const left = group.getObjectByName("hemisphere-left-fill");
    expect(right?.position.x).toBeGreaterThan(0);
    expect(left?.position.x).toBeLessThan(0);
    disposeObject3D(group);
  });

  test("detaches and disposes every unique geometry and material once", () => {
    const scene = new THREE.Scene();
    const group = createBrainCortexGroup(THREE, false);
    scene.add(group);

    const disposed = { geometry: 0, material: 0 };
    const geometries = new Set<THREE.BufferGeometry>();
    const materials = new Set<THREE.Material>();
    group.traverse((child) => {
      if (child instanceof THREE.Mesh) {
        geometries.add(child.geometry);
        materials.add(child.material as THREE.Material);
      }
    });
    for (const geometry of geometries) {
      geometry.addEventListener("dispose", () => {
        disposed.geometry += 1;
      });
    }
    for (const material of materials) {
      material.addEventListener("dispose", () => {
        disposed.material += 1;
      });
    }

    disposeObject3D(group);
    expect(scene.children).not.toContain(group);
    expect(disposed.geometry).toBe(4);
    expect(disposed.material).toBe(2);
    expect(() => disposeObject3D(null)).not.toThrow();
  });

  test("never disposes the shared sprite geometry", () => {
    const group = new THREE.Group();
    const texture = new THREE.Texture();
    let textureDisposed = false;
    texture.addEventListener("dispose", () => {
      textureDisposed = true;
    });
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture }));
    let geometryDisposed = false;
    sprite.geometry.addEventListener("dispose", () => {
      geometryDisposed = true;
    });
    group.add(sprite);
    disposeObject3D(group);
    expect(textureDisposed).toBe(true);
    expect(geometryDisposed).toBe(false);
  });
});

describe("getLobeCameraPosition", () => {
  test("frames every lobe from a closer distinct vantage outside the cortex", () => {
    const overview = getAtlasCameraPosition(DEFAULT_ATLAS_RADIUS);
    const overviewDist = Math.hypot(
      overview.position.x,
      overview.position.y,
      overview.position.z,
    );
    for (const lobe of BRAIN_LOBES) {
      const view = getLobeCameraPosition(lobe, DEFAULT_ATLAS_RADIUS);
      const offsetDist = Math.hypot(
        view.position.x - view.lookAt.x,
        view.position.y - view.lookAt.y,
        view.position.z - view.lookAt.z,
      );
      expect(offsetDist).toBeCloseTo(2.15 * DEFAULT_ATLAS_RADIUS, 4);
      expect(offsetDist).toBeLessThan(overviewDist);
      expect(view.lookAt.x).toBe(0);
    }
    const frontal = getLobeCameraPosition("frontal", DEFAULT_ATLAS_RADIUS);
    const occipital = getLobeCameraPosition("occipital", DEFAULT_ATLAS_RADIUS);
    expect(frontal.position.z).toBeGreaterThan(0);
    expect(occipital.position.z).toBeLessThan(0);
  });
});
