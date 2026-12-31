import { z } from "zod";

export const MEMORY_LAB_STORAGE_KEY = "openmemory:memoryLabConfig";

export const MemoryLabPresetIdSchema = z.enum([
  "balanced",
  "coding",
  "research",
  "minimal",
  "custom",
]);
export type MemoryLabPresetId = z.infer<typeof MemoryLabPresetIdSchema>;
export type NamedMemoryLabPresetId = Exclude<MemoryLabPresetId, "custom">;

export const CapturableMemoryTypeSchema = z.enum([
  "fact",
  "preference",
  "decision",
  "episode",
  "insight",
  "profile",
  "procedure",
]);
export type CapturableMemoryType = z.infer<typeof CapturableMemoryTypeSchema>;

export const LabMemoryTypeSchema = z.enum([
  "fact",
  "preference",
  "decision",
  "episode",
  "insight",
  "profile",
  "procedure",
]);
export type LabMemoryType = z.infer<typeof LabMemoryTypeSchema>;

export const BrainRegionSchema = z.enum(["episodic", "semantic", "procedural"]);
export type BrainRegion = z.infer<typeof BrainRegionSchema>;

export const DecayModelSchema = z.enum(["fademem", "act_r", "none"]);
export type DecayModel = z.infer<typeof DecayModelSchema>;

export const BrainRendererSchema = z.enum(["2d", "3d"]);
export type BrainRenderer = z.infer<typeof BrainRendererSchema>;

export const BrainColorBySchema = z.enum(["type", "region", "lifecycle"]);
export type BrainColorBy = z.infer<typeof BrainColorBySchema>;

export const BrainNodeSizingSchema = z.enum(["degree", "recency"]);
export type BrainNodeSizing = z.infer<typeof BrainNodeSizingSchema>;

export const ConsolidationCadenceSchema = z.enum(["off", "daily", "weekly"]);
export type ConsolidationCadence = z.infer<typeof ConsolidationCadenceSchema>;

export const ContradictionPolicySchema = z.enum([
  "supersede",
  "flag",
  "keep_both",
]);
export type ContradictionPolicy = z.infer<typeof ContradictionPolicySchema>;

export const MemoryLabConfigSchema = z.object({
  version: z.literal(1).default(1),
  preset: MemoryLabPresetIdSchema.default("balanced"),
  capture: z.object({
    enabledTypes: z
      .array(LabMemoryTypeSchema)
      .min(1)
      .default([
        "fact",
        "preference",
        "decision",
        "episode",
        "insight",
        "profile",
      ]),
    defaultType: CapturableMemoryTypeSchema.default("fact"),
    defaultTags: z.array(z.string().min(1).max(60)).max(20).default([]),
  }),
  evolution: z.object({
    timeTravelEnabled: z.boolean().default(true),
    showSuperseded: z.boolean().default(true),
    decayModel: DecayModelSchema.default("fademem"),
    decayHalfLifeDays: z.number().int().min(7).max(365).default(45),
  }),
  retrieval: z.object({
    semanticWeight: z.number().min(0).max(1).default(0.45),
    keywordWeight: z.number().min(0).max(1).default(0.25),
    graphWeight: z.number().min(0).max(1).default(0.3),
    hopDepth: z.number().int().min(1).max(3).default(2),
    resultLimit: z.number().int().min(5).max(30).default(8),
    aiRerank: z.boolean().default(true),
  }),
  visualization: z.object({
    defaultRenderer: BrainRendererSchema.default("2d"),
    colorBy: BrainColorBySchema.default("type"),
    nodeSizing: BrainNodeSizingSchema.default("degree"),
    showEdgeLabels: z.boolean().default(false),
    showOrphans: z.boolean().default(true),
    linkParticles: z.boolean().default(true),
    repulsionStrength: z.number().int().min(30).max(400).default(140),
    linkDistance: z.number().int().min(30).max(200).default(75),
  }),
  consolidation: z.object({
    cadence: ConsolidationCadenceSchema.default("daily"),
    contradictionPolicy: ContradictionPolicySchema.default("supersede"),
    minClusterSize: z.number().int().min(2).max(10).default(3),
  }),
});

export type MemoryLabConfig = z.infer<typeof MemoryLabConfigSchema>;

export type MemoryLabPresetMeta = {
  id: NamedMemoryLabPresetId;
  label: string;
  shortLabel: string;
  config: MemoryLabConfig;
};

export const MEMORY_LAB_PRESETS: Record<
  NamedMemoryLabPresetId,
  MemoryLabPresetMeta
> = {
  balanced: {
    id: "balanced",
    label: "Balanced Personal",
    shortLabel: "Balanced",
    config: MemoryLabConfigSchema.parse({
      version: 1,
      preset: "balanced",
      capture: {
        enabledTypes: [
          "fact",
          "preference",
          "decision",
          "episode",
          "insight",
          "profile",
        ],
        defaultType: "fact",
        defaultTags: [],
      },
      evolution: {
        timeTravelEnabled: true,
        showSuperseded: true,
        decayModel: "fademem",
        decayHalfLifeDays: 45,
      },
      retrieval: {
        semanticWeight: 0.45,
        keywordWeight: 0.25,
        graphWeight: 0.3,
        hopDepth: 2,
        resultLimit: 8,
        aiRerank: true,
      },
      visualization: {
        defaultRenderer: "2d",
        colorBy: "type",
        nodeSizing: "degree",
        showEdgeLabels: false,
        showOrphans: true,
        linkParticles: true,
        repulsionStrength: 140,
        linkDistance: 75,
      },
      consolidation: {
        cadence: "daily",
        contradictionPolicy: "supersede",
        minClusterSize: 3,
      },
    }),
  },
  coding: {
    id: "coding",
    label: "Coding & Decisions",
    shortLabel: "Coding",
    config: MemoryLabConfigSchema.parse({
      version: 1,
      preset: "coding",
      capture: {
        enabledTypes: [
          "decision",
          "fact",
          "procedure",
          "insight",
          "preference",
        ],
        defaultType: "decision",
        defaultTags: ["architecture", "code"],
      },
      evolution: {
        timeTravelEnabled: true,
        showSuperseded: false,
        decayModel: "act_r",
        decayHalfLifeDays: 90,
      },
      retrieval: {
        semanticWeight: 0.35,
        keywordWeight: 0.4,
        graphWeight: 0.25,
        hopDepth: 1,
        resultLimit: 10,
        aiRerank: true,
      },
      visualization: {
        defaultRenderer: "2d",
        colorBy: "region",
        nodeSizing: "degree",
        showEdgeLabels: true,
        showOrphans: false,
        linkParticles: true,
        repulsionStrength: 180,
        linkDistance: 90,
      },
      consolidation: {
        cadence: "daily",
        contradictionPolicy: "supersede",
        minClusterSize: 2,
      },
    }),
  },
  research: {
    id: "research",
    label: "Deep Research & Multi-Hop",
    shortLabel: "Deep Research",
    config: MemoryLabConfigSchema.parse({
      version: 1,
      preset: "research",
      capture: {
        enabledTypes: [
          "fact",
          "preference",
          "decision",
          "episode",
          "insight",
          "profile",
          "procedure",
        ],
        defaultType: "insight",
        defaultTags: ["research"],
      },
      evolution: {
        timeTravelEnabled: true,
        showSuperseded: true,
        decayModel: "act_r",
        decayHalfLifeDays: 180,
      },
      retrieval: {
        semanticWeight: 0.45,
        keywordWeight: 0.1,
        graphWeight: 0.45,
        hopDepth: 3,
        resultLimit: 18,
        aiRerank: true,
      },
      visualization: {
        defaultRenderer: "3d",
        colorBy: "region",
        nodeSizing: "degree",
        showEdgeLabels: true,
        showOrphans: true,
        linkParticles: true,
        repulsionStrength: 210,
        linkDistance: 105,
      },
      consolidation: {
        cadence: "weekly",
        contradictionPolicy: "flag",
        minClusterSize: 4,
      },
    }),
  },
  minimal: {
    id: "minimal",
    label: "Minimal / Deterministic",
    shortLabel: "Minimal",
    config: MemoryLabConfigSchema.parse({
      version: 1,
      preset: "minimal",
      capture: {
        enabledTypes: ["fact", "decision", "profile"],
        defaultType: "fact",
        defaultTags: [],
      },
      evolution: {
        timeTravelEnabled: false,
        showSuperseded: false,
        decayModel: "none",
        decayHalfLifeDays: 365,
      },
      retrieval: {
        semanticWeight: 0.5,
        keywordWeight: 0.4,
        graphWeight: 0.1,
        hopDepth: 1,
        resultLimit: 6,
        aiRerank: false,
      },
      visualization: {
        defaultRenderer: "2d",
        colorBy: "lifecycle",
        nodeSizing: "recency",
        showEdgeLabels: false,
        showOrphans: true,
        linkParticles: false,
        repulsionStrength: 100,
        linkDistance: 60,
      },
      consolidation: {
        cadence: "off",
        contradictionPolicy: "keep_both",
        minClusterSize: 3,
      },
    }),
  },
};

export const MEMORY_LAB_PRESET_LIST: MemoryLabPresetMeta[] = [
  MEMORY_LAB_PRESETS.balanced,
  MEMORY_LAB_PRESETS.coding,
  MEMORY_LAB_PRESETS.research,
  MEMORY_LAB_PRESETS.minimal,
];

export const DEFAULT_MEMORY_LAB_CONFIG: MemoryLabConfig =
  MEMORY_LAB_PRESETS.balanced.config;

function cloneMemoryLabConfig(config: MemoryLabConfig): MemoryLabConfig {
  return {
    version: config.version,
    preset: config.preset,
    capture: {
      enabledTypes: [...config.capture.enabledTypes],
      defaultType: config.capture.defaultType,
      defaultTags: [...config.capture.defaultTags],
    },
    evolution: { ...config.evolution },
    retrieval: { ...config.retrieval },
    visualization: { ...config.visualization },
    consolidation: { ...config.consolidation },
  };
}

export function getMemoryLabPreset(
  presetId: NamedMemoryLabPresetId,
): MemoryLabConfig {
  return cloneMemoryLabConfig(MEMORY_LAB_PRESETS[presetId].config);
}

export function parseMemoryLabConfig(input: unknown): MemoryLabConfig {
  return MemoryLabConfigSchema.parse(input);
}

export function serializeMemoryLabConfig(config: MemoryLabConfig): string {
  return JSON.stringify(MemoryLabConfigSchema.parse(config), null, 2);
}

export function importMemoryLabConfigJson(rawJson: string): MemoryLabConfig {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new Error("Memory Lab config must be valid JSON.");
  }

  return MemoryLabConfigSchema.parse(parsed);
}

export function classifyBrainRegion(memoryType: string): BrainRegion {
  switch (memoryType) {
    case "episode":
    case "insight":
      return "episodic";
    case "decision":
    case "preference":
    case "procedure":
      return "procedural";
    case "fact":
    case "profile":
      return "semantic";
    default:
      switch (memoryType.trim().toLowerCase()) {
        case "episode":
        case "insight":
          return "episodic";
        case "decision":
        case "preference":
        case "procedure":
          return "procedural";
        default:
          return "semantic";
      }
  }
}

/**
 * A partial `MemoryLabConfig` patch, as produced by a Colab/Lab tuning run.
 * Every section and field is optional; present fields keep the full
 * finite-bound validation of `MemoryLabConfigSchema`, and unknown keys are
 * rejected so a typo in a patch cannot be silently dropped.
 */
export const MemoryLabConfigPatchSchema = z
  .object({
    version: z.literal(1).optional(),
    preset: MemoryLabPresetIdSchema.optional(),
    capture: MemoryLabConfigSchema.shape.capture.partial().strict().optional(),
    evolution: MemoryLabConfigSchema.shape.evolution
      .partial()
      .strict()
      .optional(),
    retrieval: MemoryLabConfigSchema.shape.retrieval
      .partial()
      .strict()
      .optional(),
    visualization: MemoryLabConfigSchema.shape.visualization
      .partial()
      .strict()
      .optional(),
    consolidation: MemoryLabConfigSchema.shape.consolidation
      .partial()
      .strict()
      .optional(),
  })
  .strict();
export type MemoryLabConfigPatch = z.infer<typeof MemoryLabConfigPatchSchema>;

/** Validates an untrusted patch, rejecting non-finite and out-of-range values. */
export function validateMemoryLabConfigPatch(
  input: unknown,
): MemoryLabConfigPatch {
  return MemoryLabConfigPatchSchema.parse(input);
}

export function isMemoryLabConfigPatch(
  input: unknown,
): input is MemoryLabConfigPatch {
  return MemoryLabConfigPatchSchema.safeParse(input).success;
}

function leafValuesEqual(left: unknown, right: unknown): boolean {
  if (Array.isArray(left) && Array.isArray(right)) {
    return (
      left.length === right.length &&
      left.every((value, index) => Object.is(value, right[index]))
    );
  }
  return Object.is(left, right);
}

function diffConfigSection(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): Record<string, unknown> | undefined {
  const patch: Record<string, unknown> = {};
  for (const key of Object.keys(after)) {
    if (!leafValuesEqual(before[key], after[key])) {
      patch[key] = Array.isArray(after[key]) ? [...after[key]] : after[key];
    }
  }
  return Object.keys(patch).length > 0 ? patch : undefined;
}

/**
 * Returns the minimal patch turning `base` into `next`: only changed leaf
 * values, with arrays replaced wholesale. Identical configs diff to `{}`.
 * Both inputs are validated first, so a diff never carries a non-finite or
 * out-of-bounds value.
 */
export function diffMemoryLabConfigs(
  base: MemoryLabConfig,
  next: MemoryLabConfig,
): MemoryLabConfigPatch {
  const before = MemoryLabConfigSchema.parse(base);
  const after = MemoryLabConfigSchema.parse(next);
  const patch: Record<string, unknown> = {};
  if (!Object.is(before.version, after.version)) {
    patch.version = after.version;
  }
  if (!Object.is(before.preset, after.preset)) {
    patch.preset = after.preset;
  }
  for (const section of [
    "capture",
    "evolution",
    "retrieval",
    "visualization",
    "consolidation",
  ] as const) {
    const sectionDiff = diffConfigSection(
      before[section] as Record<string, unknown>,
      after[section] as Record<string, unknown>,
    );
    if (sectionDiff) {
      patch[section] = sectionDiff;
    }
  }
  return patch as MemoryLabConfigPatch;
}

/**
 * Merges a validated patch onto a clone of `base` and re-validates the
 * result, so a patch can never leave the config with a non-finite or
 * out-of-bounds value. Neither input is mutated; arrays are replaced,
 * not concatenated.
 */
export function applyMemoryLabConfigPatch(
  base: MemoryLabConfig,
  patch: unknown,
): MemoryLabConfig {
  const validated = validateMemoryLabConfigPatch(patch);
  const merged = cloneMemoryLabConfig(MemoryLabConfigSchema.parse(base));
  if (validated.version !== undefined) {
    merged.version = validated.version;
  }
  if (validated.preset !== undefined) {
    merged.preset = validated.preset;
  }
  for (const section of [
    "capture",
    "evolution",
    "retrieval",
    "visualization",
    "consolidation",
  ] as const) {
    const sectionPatch = validated[section];
    if (!sectionPatch) {
      continue;
    }
    const target = merged[section] as Record<string, unknown>;
    for (const [key, value] of Object.entries(sectionPatch)) {
      target[key] = Array.isArray(value) ? [...value] : value;
    }
  }
  return MemoryLabConfigSchema.parse(merged);
}

/** Extracts `SearchTuning` parameters from a `MemoryLabConfig`. */
export function memoryLabConfigToSearchTuning(config: MemoryLabConfig): {
  semanticWeight: number;
  keywordWeight: number;
  graphWeight: number;
  hopDepth: number;
  decayModel: DecayModel;
  decayHalfLifeDays: number;
} {
  return {
    semanticWeight: config.retrieval.semanticWeight,
    keywordWeight: config.retrieval.keywordWeight,
    graphWeight: config.retrieval.graphWeight,
    hopDepth: config.retrieval.hopDepth,
    decayModel: config.evolution.decayModel,
    decayHalfLifeDays: config.evolution.decayHalfLifeDays,
  };
}
