import { describe, expect, test } from "vitest";
import {
  CapturableMemoryTypeSchema,
  classifyBrainRegion,
  DEFAULT_MEMORY_LAB_CONFIG,
  getMemoryLabPreset,
  importMemoryLabConfigJson,
  MEMORY_LAB_PRESET_LIST,
  MEMORY_LAB_PRESETS,
  MemoryLabConfigSchema,
  normalizeRetrievalWeights,
  parseMemoryLabConfig,
  serializeMemoryLabConfig,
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

  test("normalizes retrieval weights into percentages summing to 100", () => {
    // Weights that do not sum to 1, so the result must be a real ratio.
    const percents = (semantic: number, keyword: number, graph: number) =>
      normalizeRetrievalWeights({
        semanticWeight: semantic,
        keywordWeight: keyword,
        graphWeight: graph,
      });
    expect(percents(2, 1, 1)).toEqual({
      semanticPercent: 50,
      keywordPercent: 25,
      graphPercent: 25,
    });
    // Rounding remainder goes to graph so the total stays 100.
    expect(percents(1, 1, 1)).toEqual({
      semanticPercent: 33,
      keywordPercent: 33,
      graphPercent: 34,
    });
    // Both halves round up; keyword is capped so graph never goes negative.
    expect(percents(1, 7, 0)).toEqual({
      semanticPercent: 13,
      keywordPercent: 87,
      graphPercent: 0,
    });
    expect(percents(0, 0, 0)).toEqual({
      semanticPercent: 34,
      keywordPercent: 33,
      graphPercent: 33,
    });
  });
});
