import { describe, expect, test } from "vitest";
import {
  applyMemoryLabConfigPatch,
  CapturableMemoryTypeSchema,
  classifyBrainRegion,
  DEFAULT_MEMORY_LAB_CONFIG,
  diffMemoryLabConfigs,
  getMemoryLabPreset,
  importMemoryLabConfigJson,
  isMemoryLabConfigPatch,
  MEMORY_LAB_PRESET_LIST,
  MEMORY_LAB_PRESETS,
  MemoryLabConfigSchema,
  memoryLabConfigToSearchTuning,
  parseMemoryLabConfig,
  serializeMemoryLabConfig,
  validateMemoryLabConfigPatch,
} from "./memory-config";

describe("memory lab configuration", () => {
  test("provides all four named presets with valid schema contracts", () => {
    expect(MEMORY_LAB_PRESET_LIST.map((preset) => preset.id)).toEqual([
      "balanced",
      "coding",
      "research",
      "minimal",
    ]);

    for (const preset of MEMORY_LAB_PRESET_LIST) {
      expect(() => MemoryLabConfigSchema.parse(preset.config)).not.toThrow();
      expect(getMemoryLabPreset(preset.id)).toEqual(preset.config);
    }

    expect(DEFAULT_MEMORY_LAB_CONFIG).toEqual(
      MEMORY_LAB_PRESETS.balanced.config,
    );
  });

  test("differentiates preset retrieval and visualization behavior", () => {
    const coding = getMemoryLabPreset("coding");
    const research = getMemoryLabPreset("research");
    const minimal = getMemoryLabPreset("minimal");

    expect(coding.capture.defaultType).toBe("decision");
    expect(coding.capture.enabledTypes).toContain("procedure");
    expect(CapturableMemoryTypeSchema.parse("procedure")).toBe("procedure");
    expect(coding.retrieval.hopDepth).toBe(1);

    expect(research.retrieval.hopDepth).toBe(3);
    expect(research.retrieval.graphWeight).toBeGreaterThan(
      research.retrieval.keywordWeight,
    );
    expect(research.evolution.timeTravelEnabled).toBe(true);
    expect(research.visualization.defaultRenderer).toBe("3d");

    expect(minimal.retrieval.aiRerank).toBe(false);
    expect(minimal.consolidation.cadence).toBe("off");
    expect(minimal.evolution.decayModel).toBe("none");
  });

  test("classifies memory types into cognitive brain regions", () => {
    expect(classifyBrainRegion("episode")).toBe("episodic");
    expect(classifyBrainRegion("insight")).toBe("episodic");
    expect(classifyBrainRegion("fact")).toBe("semantic");
    expect(classifyBrainRegion("profile")).toBe("semantic");
    expect(classifyBrainRegion("decision")).toBe("procedural");
    expect(classifyBrainRegion("preference")).toBe("procedural");
    expect(classifyBrainRegion("procedure")).toBe("procedural");
    expect(classifyBrainRegion("unknown")).toBe("semantic");
  });

  test("round-trips Memory Lab configs through JSON export and import", () => {
    const research = getMemoryLabPreset("research");
    const exported = serializeMemoryLabConfig(research);
    const reimported = importMemoryLabConfigJson(exported);

    expect(reimported).toEqual(research);
  });

  test("rejects invalid JSON and out-of-bounds slider values", () => {
    expect(() => importMemoryLabConfigJson("{not-json")).toThrow(/valid JSON/i);

    expect(() =>
      parseMemoryLabConfig({
        ...DEFAULT_MEMORY_LAB_CONFIG,
        retrieval: {
          ...DEFAULT_MEMORY_LAB_CONFIG.retrieval,
          hopDepth: 5,
        },
      }),
    ).toThrow();

    expect(() =>
      parseMemoryLabConfig({
        ...DEFAULT_MEMORY_LAB_CONFIG,
        visualization: {
          ...DEFAULT_MEMORY_LAB_CONFIG.visualization,
          repulsionStrength: 1000,
        },
      }),
    ).toThrow();
  });

  test("extracts SearchTuning fields via memoryLabConfigToSearchTuning", () => {
    const research = getMemoryLabPreset("research");
    expect(memoryLabConfigToSearchTuning(research)).toEqual({
      semanticWeight: research.retrieval.semanticWeight,
      keywordWeight: research.retrieval.keywordWeight,
      graphWeight: research.retrieval.graphWeight,
      hopDepth: 3,
      decayModel: research.evolution.decayModel,
      decayHalfLifeDays: research.evolution.decayHalfLifeDays,
    });
  });
});

describe("memory lab config patches", () => {
  test("validates partial patches and rejects non-finite or out-of-range values", () => {
    expect(validateMemoryLabConfigPatch({})).toEqual({});
    expect(
      validateMemoryLabConfigPatch({ retrieval: { hopDepth: 3 } }),
    ).toEqual({ retrieval: { hopDepth: 3 } });
    expect(isMemoryLabConfigPatch({ preset: "coding" })).toBe(true);
    expect(isMemoryLabConfigPatch({ retrieval: { hopDepth: 99 } })).toBe(false);

    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, -Infinity]) {
      expect(() =>
        validateMemoryLabConfigPatch({ retrieval: { semanticWeight: bad } }),
      ).toThrow();
      expect(() =>
        validateMemoryLabConfigPatch({
          evolution: { decayHalfLifeDays: bad },
        }),
      ).toThrow();
    }
    expect(() =>
      validateMemoryLabConfigPatch({ retrieval: { hopDepth: 0 } }),
    ).toThrow();
    expect(() =>
      validateMemoryLabConfigPatch({ capture: { enabledTypes: [] } }),
    ).toThrow();
    expect(() => validateMemoryLabConfigPatch({ version: 2 })).toThrow();
  });

  test("rejects unknown top-level and nested patch keys", () => {
    expect(() =>
      validateMemoryLabConfigPatch({ retrival: { hopDepth: 1 } }),
    ).toThrow();
    expect(() =>
      validateMemoryLabConfigPatch({ retrieval: { hopdepth: 1 } }),
    ).toThrow();
  });

  test("diffs only changed leaves and replaces arrays wholesale", () => {
    const base = getMemoryLabPreset("balanced");
    expect(diffMemoryLabConfigs(base, getMemoryLabPreset("balanced"))).toEqual(
      {},
    );

    const changed = {
      ...base,
      preset: "custom" as const,
      retrieval: { ...base.retrieval, hopDepth: 3, semanticWeight: 0.9 },
      capture: { ...base.capture, defaultTags: ["tuned"] },
    };
    expect(diffMemoryLabConfigs(base, changed)).toEqual({
      preset: "custom",
      retrieval: { hopDepth: 3, semanticWeight: 0.9 },
      capture: { defaultTags: ["tuned"] },
    });
    // Inputs are untouched by the diff.
    expect(base.retrieval.hopDepth).toBe(2);
    expect(base.capture.defaultTags).toEqual([]);
  });

  test("applying a diff reproduces the target config", () => {
    for (const from of ["balanced", "coding", "research", "minimal"] as const) {
      for (const to of ["balanced", "coding", "research", "minimal"] as const) {
        const base = getMemoryLabPreset(from);
        const target = getMemoryLabPreset(to);
        expect(
          applyMemoryLabConfigPatch(base, diffMemoryLabConfigs(base, target)),
        ).toEqual(target);
      }
    }
  });

  test("applies a patch without mutating the base and re-validates the result", () => {
    const base = getMemoryLabPreset("balanced");
    const patched = applyMemoryLabConfigPatch(base, {
      retrieval: { hopDepth: 1, semanticWeight: 0.6 },
      capture: { defaultTags: ["from-colab"] },
    });
    expect(patched.retrieval.hopDepth).toBe(1);
    expect(patched.retrieval.semanticWeight).toBe(0.6);
    expect(patched.retrieval.keywordWeight).toBe(base.retrieval.keywordWeight);
    expect(patched.capture.defaultTags).toEqual(["from-colab"]);
    expect(base.retrieval.hopDepth).toBe(2);
    expect(base.capture.defaultTags).toEqual([]);
    expect(patched).not.toBe(base);

    expect(() =>
      applyMemoryLabConfigPatch(base, { retrieval: { hopDepth: 99 } }),
    ).toThrow();
    expect(() =>
      applyMemoryLabConfigPatch(base, {
        retrieval: { semanticWeight: Number.NaN },
      }),
    ).toThrow();
    expect(() =>
      applyMemoryLabConfigPatch(base, { visualization: { linkDistance: 1 } }),
    ).toThrow();
    expect(applyMemoryLabConfigPatch(base, {})).toEqual(base);
  });
});
