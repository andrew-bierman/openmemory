// Import zod from "zod", not "zod/v3". Better Auth 1.7 pulls in a lazily loaded
// module that imports the zod root, which makes esbuild wrap the v3 tree. A
// namespace import of "zod/v3" then loses its init call and the Worker crashes at
// startup ("enumType is not a function").
import { z } from "zod";

export const MemoryMetadataSchema = z.record(z.unknown()).default({});

/**
 * A memory is stored as one row of at most 2 MB, content included. Only new
 * input is held to this: graphs already stored must still export and restore.
 */
export const MAX_METADATA_BYTES = 1_000_000;
const MemoryMetadataInputSchema = z
  .record(z.unknown())
  .refine(
    (metadata) =>
      new TextEncoder().encode(JSON.stringify(metadata)).byteLength <=
      MAX_METADATA_BYTES,
    { message: `metadata must be at most ${MAX_METADATA_BYTES} bytes of JSON` },
  )
  .default({});

export const MEMORY_TYPES = [
  "fact",
  "preference",
  "decision",
  "episode",
  "insight",
  "profile",
  "procedure",
] as const;

export const MemoryTypeSchema = z.enum(MEMORY_TYPES);

export const MemoryStatusSchema = z.enum([
  "active",
  "superseded",
  "forgotten",
  "archived",
]);

export const GraphRelationshipDefinitions = {
  updates: {
    category: "versioning",
    direction: "forward",
    label: "Updates",
    defaultWeight: 1,
    description: "A newer memory supersedes an older memory.",
  },
  extends: {
    category: "versioning",
    direction: "forward",
    label: "Extends",
    defaultWeight: 0.8,
    description: "A memory adds detail without replacing the target.",
  },
  derives: {
    category: "provenance",
    direction: "forward",
    label: "Derives",
    defaultWeight: 0.72,
    description: "A memory was inferred from or derived from the target.",
  },
  derived_from: {
    category: "provenance",
    direction: "forward",
    label: "Derived from",
    defaultWeight: 0.78,
    description: "A distilled memory was synthesized from the target memory.",
  },
  supports: {
    category: "causal",
    direction: "forward",
    label: "Supports",
    defaultWeight: 0.72,
    description: "The source strengthens or enables the target.",
  },
  blocks: {
    category: "causal",
    direction: "forward",
    label: "Blocks",
    defaultWeight: 0.72,
    description: "The source prevents or conflicts with the target.",
  },
  depends_on: {
    category: "causal",
    direction: "forward",
    label: "Depends on",
    defaultWeight: 0.72,
    description: "The source requires the target.",
  },
  replaces: {
    category: "versioning",
    direction: "forward",
    label: "Replaces",
    defaultWeight: 0.86,
    description: "The source explicitly replaces the target.",
  },
  uses: {
    category: "reference",
    direction: "forward",
    label: "Uses",
    defaultWeight: 0.68,
    description: "The source uses or calls the target.",
  },
  improves: {
    category: "causal",
    direction: "forward",
    label: "Improves",
    defaultWeight: 0.74,
    description: "The source improves or optimizes the target.",
  },
  relates_to: {
    category: "similarity",
    direction: "bidirectional",
    label: "Relates to",
    defaultWeight: 0.65,
    description: "Memories are semantically or topically related.",
  },
  shares_entity: {
    category: "similarity",
    direction: "bidirectional",
    label: "Shares entity",
    defaultWeight: 0.5,
    description: "Memories mention at least one shared canonical entity.",
  },
  next_chunk: {
    category: "document",
    direction: "forward",
    label: "Next chunk",
    defaultWeight: 0.82,
    description: "The target is the next chunk from the same source document.",
  },
  previous_chunk: {
    category: "document",
    direction: "reverse",
    label: "Previous chunk",
    defaultWeight: 0.82,
    description:
      "The target is the previous chunk from the same source document.",
  },
} as const;

export const GRAPH_RELATIONSHIPS = Object.keys(
  GraphRelationshipDefinitions,
) as [
  keyof typeof GraphRelationshipDefinitions,
  ...(keyof typeof GraphRelationshipDefinitions)[],
];

export const GraphRelationshipSchema = z.enum(GRAPH_RELATIONSHIPS);

export type GraphRelationship = z.infer<typeof GraphRelationshipSchema>;
export type GraphRelationshipCategory =
  (typeof GraphRelationshipDefinitions)[GraphRelationship]["category"];

export type GraphRelationshipDefinition = {
  relationship: GraphRelationship;
  category: GraphRelationshipCategory;
  direction: "forward" | "reverse" | "bidirectional";
  label: string;
  defaultWeight: number;
  description: string;
};

export const GraphRelationshipCatalog: GraphRelationshipDefinition[] =
  Object.entries(GraphRelationshipDefinitions).map(
    ([relationship, definition]) => ({
      relationship: relationship as GraphRelationship,
      ...definition,
    }),
  );

export function normalizeGraphRelationship(value: string): GraphRelationship {
  return GraphRelationshipSchema.parse(
    value
      .trim()
      .toLowerCase()
      .replace(/[\s-]+/g, "_"),
  );
}

export function getGraphRelationshipDefinition(
  relationship: GraphRelationship,
) {
  return GraphRelationshipDefinitions[relationship];
}

/** Text to store: not empty and not only whitespace, which recalls as nothing. */
const MemoryContentSchema = z
  .string()
  .min(1)
  .max(200_000)
  .regex(/\S/, "content must not be blank");

/** Search text: not empty and not only whitespace, which matches nothing. */
const SearchQuerySchema = z
  .string()
  .min(1)
  .max(4_000)
  .regex(/\S/, "query must not be blank");

/** Input tags are trimmed and deduplicated, keeping the caller's case. */
const MemoryTagSchema = z.string().trim().min(1).max(80);
const MemoryTagListSchema = z.array(MemoryTagSchema).max(50);
const uniqueTags = (tags: string[]) => [...new Set(tags)];
const MemoryTagsSchema = MemoryTagListSchema.transform(uniqueTags).default([]);
const OptionalMemoryTagsSchema =
  MemoryTagListSchema.transform(uniqueTags).optional();

/**
 * A memory or edge is visible from `validFrom` up to, not including,
 * `validUntil`. A window that ends before or when it starts is never visible at
 * any time, so it would be stored and then unreachable by recall.
 */
const requireNonEmptyValidityWindow = (
  value: { validFrom?: string; validUntil?: string },
  ctx: z.RefinementCtx,
) => {
  if (value.validFrom === undefined || value.validUntil === undefined) return;
  if (Date.parse(value.validUntil) <= Date.parse(value.validFrom)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["validUntil"],
      message: "validUntil must be after validFrom",
    });
  }
};

/** The fields of `CreateMemorySchema`, for callers that need `.shape`. */
export const CreateMemoryFieldsSchema = z.object({
  content: MemoryContentSchema,
  source: z.string().min(1).max(120).default("api"),
  conversationId: z.string().min(1).max(200).optional(),
  tags: MemoryTagsSchema,
  metadata: MemoryMetadataInputSchema,
  type: MemoryTypeSchema.default("fact"),
  confidence: z.number().min(0).max(1).default(0.8),
  importance: z.number().min(0).max(1).default(0.5),
  validFrom: z.string().datetime().optional(),
  validUntil: z.string().datetime().optional(),
  entityIds: z.array(z.string().min(1).max(160)).max(50).default([]),
});

export const CreateMemorySchema = CreateMemoryFieldsSchema.superRefine(
  requireNonEmptyValidityWindow,
);

/** Names a lens. Chosen by the user; OpenMemory defines none of its own. */
export const LensIdSchema = z
  .string()
  .regex(
    /^[a-z0-9][a-z0-9_-]{0,63}$/,
    "use 1 to 64 lowercase letters, digits, - or _",
  );

export const SearchTuningSchema = z.object({
  semanticWeight: z.number().min(0).max(1).optional(),
  keywordWeight: z.number().min(0).max(1).optional(),
  graphWeight: z.number().min(0).max(1).optional(),
  hopDepth: z.number().int().min(1).max(3).optional(),
  decayModel: z.enum(["fademem", "act_r", "none"]).optional(),
  decayHalfLifeDays: z.number().int().min(7).max(365).optional(),
});

export type SearchTuning = z.infer<typeof SearchTuningSchema>;

export const SearchBreakdownSchema = z.object({
  vector: z.number().min(0).max(1),
  bm25: z.number().min(0).max(1),
  ppr: z.number().min(0).max(1),
  directRelevance: z.number().min(0).max(1),
  relevance: z.number().min(0).max(1),
  freshness: z.number().min(0).max(1),
  activation: z.number().min(0).max(1),
  utilityQ: z.number().min(0).max(1),
  prior: z.number().min(0).max(1),
});

export type SearchBreakdown = z.infer<typeof SearchBreakdownSchema>;

export const SearchSchema = z.object({
  q: SearchQuerySchema,
  limit: z.number().int().min(1).max(50).default(10),
  tags: MemoryTagsSchema,
  includeHistorical: z.boolean().default(false),
  includeForgotten: z.boolean().default(false),
  asOf: z.string().datetime().optional(),
  now: z.string().datetime().optional(),
  lens: LensIdSchema.optional(),
  explain: z.boolean().optional(),
  tuning: SearchTuningSchema.optional(),
});

/** The fields of `GraphEdgeSchema`, for stored edges and `.shape` callers. */
export const GraphEdgeFieldsSchema = z.object({
  sourceId: z.string().min(1).max(200),
  targetId: z.string().min(1).max(200),
  relationship: z
    .string()
    .min(1)
    .max(80)
    .transform((value) =>
      value
        .trim()
        .toLowerCase()
        .replace(/[\s-]+/g, "_"),
    )
    .pipe(GraphRelationshipSchema),
  weight: z.number().min(0).max(1).optional(),
  metadata: MemoryMetadataSchema,
  validFrom: z.string().datetime().optional(),
  validUntil: z.string().datetime().optional(),
});

/** An edge to save. */
export const GraphEdgeSchema = GraphEdgeFieldsSchema.refine(
  (edge) => edge.sourceId !== edge.targetId,
  { path: ["targetId"], message: "An edge must join two memories." },
).superRefine(requireNonEmptyValidityWindow);

export const BulkGraphEdgesSchema = z.object({
  edges: z.array(GraphEdgeSchema).min(1).max(100),
});

export const MemoryRecordSchema = z.object({
  id: z.string().min(1).max(200),
  content: z.string().min(1).max(200_000),
  source: z.string().min(1).max(120),
  conversationId: z.string().min(1).max(200).optional(),
  tags: z.array(z.string().min(1).max(80)).max(50),
  metadata: MemoryMetadataSchema,
  type: MemoryTypeSchema,
  status: MemoryStatusSchema,
  isLatest: z.boolean(),
  confidence: z.number().min(0).max(1),
  importance: z.number().min(0).max(1),
  validFrom: z.string().datetime().optional(),
  validUntil: z.string().datetime().optional(),
  supersededAt: z.string().datetime().optional(),
  supersedesId: z.string().min(1).max(200).optional(),
  accessCount: z.number().int().min(0).optional(),
  lastAccessedAt: z.string().datetime().optional(),
  utilityQ: z.number().min(0).max(1).optional(),
  entityIds: z.array(z.string().min(1).max(160)).max(50),
  forgottenAt: z.string().datetime().optional(),
  forgetReason: z.string().min(1).max(500).optional(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});

/**
 * A stored edge. Older graphs can hold self-loops and empty validity windows,
 * and their exports must still import.
 */
export const GraphEdgeRecordSchema = GraphEdgeFieldsSchema.extend({
  weight: z.number().min(0).max(1),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});

export const GraphExportPayloadSchema = z.object({
  version: z.literal(1),
  exportedAt: z.string().datetime(),
  stats: z.unknown().optional(),
  memories: z.array(MemoryRecordSchema).max(10_000),
  edges: z.array(GraphEdgeRecordSchema).max(50_000),
});

export const BenchmarkMemoryFixtureSchema = z.object({
  key: z.string().min(1).max(160),
  content: z.string().min(1).max(200_000),
  query: SearchQuerySchema.optional(),
  tags: MemoryTagsSchema,
  type: MemoryTypeSchema.default("fact"),
  confidence: z.number().min(0).max(1).default(0.8),
  importance: z.number().min(0).max(1).default(0.5),
  metadata: MemoryMetadataSchema,
});

export const BenchmarkDistractorFixtureSchema = z.union([
  z.string().min(1).max(200_000),
  BenchmarkMemoryFixtureSchema.omit({ query: true }),
]);

export const BenchmarkCaseFixtureSchema = z.object({
  query: SearchQuerySchema,
  targetKey: z.string().min(1).max(160),
});

export const BenchmarkEdgeFixtureSchema = z.object({
  sourceKey: z.string().min(1).max(160),
  targetKey: z.string().min(1).max(160),
  relationship: GraphRelationshipSchema.default("supports"),
  weight: z.number().min(0).max(1).optional(),
  metadata: MemoryMetadataSchema,
});

export const BenchmarkFixtureSchema = z.object({
  version: z.literal(1).default(1),
  name: z.string().min(1).max(200).default("memorybench-fixture"),
  importedAt: z.string().datetime().optional(),
  memories: z.array(BenchmarkMemoryFixtureSchema).min(1).max(10_000),
  distractors: z
    .array(BenchmarkDistractorFixtureSchema)
    .max(10_000)
    .default([]),
  cases: z.array(BenchmarkCaseFixtureSchema).max(10_000).default([]),
  edges: z.array(BenchmarkEdgeFixtureSchema).max(50_000).default([]),
});

export const UpdateMemorySchema = z
  .object({
    content: MemoryContentSchema,
    relationship: z.enum(["updates", "extends", "derives"]).default("updates"),
    source: z.string().min(1).max(120).default("api"),
    tags: OptionalMemoryTagsSchema,
    metadata: MemoryMetadataInputSchema,
    confidence: z.number().min(0).max(1).optional(),
    importance: z.number().min(0).max(1).optional(),
    validFrom: z.string().datetime().optional(),
    validUntil: z.string().datetime().optional(),
  })
  .superRefine(requireNonEmptyValidityWindow);

export const ForgetMemorySchema = z.object({
  reason: z.string().min(1).max(500).optional(),
});

export const BulkForgetMemoriesSchema = ForgetMemorySchema.extend({
  ids: z.array(z.string().min(1).max(200)).min(1).max(1_000),
});

export const MemoryFeedbackSchema = z.object({
  helpful: z.boolean(),
  weight: z.number().min(0.05).max(1).optional(),
});

const LensTagsSchema = MemoryTagsSchema;

/**
 * A saved, read-only view over the memory graph. A memory is in the lens when
 * it was assigned to it, or when it matches every rule below; one excluded by
 * hand never is. Lenses filter reads and never change a memory.
 */
export const LensInputSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  description: z.string().trim().max(500).optional(),
  /** `any`: rules select memories. `assigned`: only assigned memories count. */
  match: z.enum(["any", "assigned"]).default("any"),
  /** At least one of these tags. Empty means no tag is required. */
  includeTags: LensTagsSchema,
  /** None of these tags. */
  excludeTags: LensTagsSchema,
  /** One of these types. Empty means every type. */
  types: z.array(MemoryTypeSchema).max(20).default([]),
  /** Hide memories that dreaming found redundant. */
  consolidated: z.boolean().default(false),
});

/** Rules to try without saving them. `id` names the saved lens they edit. */
export const LensPreviewSchema = LensInputSchema.extend({
  id: LensIdSchema.optional(),
});

export const LensAssignmentSchema = z.object({
  include: z.array(z.string().min(1).max(200)).max(1_000).default([]),
  exclude: z.array(z.string().min(1).max(200)).max(1_000).default([]),
  /** Drops the assignment, so the lens rules decide again. */
  clear: z.array(z.string().min(1).max(200)).max(1_000).default([]),
});

export type LensInput = z.infer<typeof LensInputSchema>;
export type Lens = LensInput & {
  id: string;
  createdAt: string;
  updatedAt: string;
};
/** Why a consolidated lens hides a memory. */
export type LensHiddenReason = "duplicate" | "outdated" | "distilled";
export const MAX_LENSES = 50;
export const LENS_HEADER = "x-openmemory-lens";
/** Query parameter equivalent of {@link LENS_HEADER} for MCP URLs. */
export const LENS_QUERY_PARAM = "lens";

export const ContextSchema = z.object({
  q: SearchQuerySchema,
  limit: z.number().int().min(1).max(30).default(8),
  includeProfile: z.boolean().default(true),
  includeHistorical: z.boolean().default(false),
  asOf: z.string().datetime().optional(),
  lens: LensIdSchema.optional(),
  explain: z.boolean().optional(),
  tuning: SearchTuningSchema.optional(),
});

const chunkOverlapWithinHalfChunkSize = (value: {
  chunkSize: number;
  overlap: number;
}) => value.overlap <= Math.floor(value.chunkSize / 2);

const chunkOverlapValidation = {
  message: "overlap must be less than or equal to half of chunkSize",
  path: ["overlap"],
};

const IngestSourceBaseSchema = z.object({
  content: z.string().min(1).max(500_000),
  source: z.string().min(1).max(120).default("document"),
  conversationId: z.string().min(1).max(200).optional(),
  title: z.string().min(1).max(200).optional(),
  tags: MemoryTagsSchema,
  metadata: MemoryMetadataInputSchema,
  chunkSize: z.number().int().min(400).max(4_000).default(1_600),
  overlap: z.number().int().min(0).max(800).default(180),
});

export const IngestSourceSchema = Object.assign(
  IngestSourceBaseSchema.refine(
    chunkOverlapWithinHalfChunkSize,
    chunkOverlapValidation,
  ),
  { shape: IngestSourceBaseSchema.shape },
);

export const ConversationMessageSchema = z.object({
  role: z.enum(["system", "developer", "user", "assistant", "tool"]),
  content: z.string().min(1).max(200_000),
  name: z.string().min(1).max(120).optional(),
  timestamp: z.string().datetime().optional(),
});

const IngestConversationBaseSchema = z.object({
  conversationId: z.string().min(1).max(200),
  source: z.string().min(1).max(120).default("conversation"),
  title: z.string().min(1).max(200).optional(),
  tags: MemoryTagsSchema,
  metadata: MemoryMetadataInputSchema,
  messages: z.array(ConversationMessageSchema).min(1).max(1_000),
  chunkSize: z.number().int().min(400).max(4_000).default(1_600),
  overlap: z.number().int().min(0).max(800).default(180),
});

export const IngestConversationSchema = Object.assign(
  IngestConversationBaseSchema.refine(
    chunkOverlapWithinHalfChunkSize,
    chunkOverlapValidation,
  ),
  { shape: IngestConversationBaseSchema.shape },
);

export type CreateMemoryInput = z.infer<typeof CreateMemorySchema>;
export type SearchInput = z.infer<typeof SearchSchema>;
export type GraphEdgeInput = z.infer<typeof GraphEdgeSchema>;
export type UpdateMemoryInput = z.infer<typeof UpdateMemorySchema>;
export type ForgetMemoryInput = z.infer<typeof ForgetMemorySchema>;
export type BulkForgetMemoriesInput = z.infer<typeof BulkForgetMemoriesSchema>;
export type MemoryFeedbackInput = z.infer<typeof MemoryFeedbackSchema>;
export type ContextInput = z.infer<typeof ContextSchema>;
export type IngestSourceInput = z.infer<typeof IngestSourceSchema>;
export type ConversationMessageInput = z.infer<
  typeof ConversationMessageSchema
>;
export type IngestConversationInput = z.infer<typeof IngestConversationSchema>;
export type MemoryType = z.infer<typeof MemoryTypeSchema>;
export type MemoryStatus = z.infer<typeof MemoryStatusSchema>;

export type MemoryRecord = {
  id: string;
  content: string;
  source: string;
  conversationId?: string;
  tags: string[];
  metadata: Record<string, unknown>;
  type: MemoryType;
  status: MemoryStatus;
  isLatest: boolean;
  confidence: number;
  importance: number;
  validFrom?: string;
  validUntil?: string;
  supersededAt?: string;
  supersedesId?: string;
  accessCount?: number;
  lastAccessedAt?: string;
  utilityQ?: number;
  entityIds: string[];
  forgottenAt?: string;
  forgetReason?: string;
  createdAt: string;
  updatedAt: string;
};

export type BenchmarkFixture = z.infer<typeof BenchmarkFixtureSchema>;

export type BenchmarkImportResult = {
  graphExport: z.infer<typeof GraphExportPayloadSchema>;
  cases: Array<{
    query: string;
    targetKey: string;
    targetId: string;
  }>;
};

export function importBenchmarkFixture(
  input: unknown,
  options: { importedAt?: string } = {},
): BenchmarkImportResult {
  const fixture = BenchmarkFixtureSchema.parse(input);
  const importedAt =
    options.importedAt ?? fixture.importedAt ?? new Date().toISOString();
  const memoryKeyToId = new Map<string, string>();
  const memoryIds = new Set<string>();
  const memories = fixture.memories.map((memory) => {
    const id = benchmarkMemoryId(memory.key);
    registerBenchmarkMemoryKey(memoryKeyToId, memoryIds, memory.key, id);
    return benchmarkMemoryRecord(memory, id, importedAt, {
      benchmarkName: fixture.name,
      benchmarkKey: memory.key,
      benchmarkRole: "target",
      benchmarkQuery: memory.query,
    });
  });

  for (let index = 0; index < fixture.distractors.length; index += 1) {
    const distractor = normalizeBenchmarkDistractor(
      fixture.distractors[index],
      index,
    );
    const id = benchmarkMemoryId(distractor.key);
    registerBenchmarkMemoryKey(memoryKeyToId, memoryIds, distractor.key, id);
    memories.push(
      benchmarkMemoryRecord(distractor, id, importedAt, {
        benchmarkName: fixture.name,
        benchmarkKey: distractor.key,
        benchmarkRole: "distractor",
      }),
    );
  }

  const cases = fixture.cases.map((benchmarkCase) => {
    const targetId = memoryKeyToId.get(benchmarkCase.targetKey);
    if (!targetId) {
      throw new Error(
        `Benchmark case references unknown targetKey: ${benchmarkCase.targetKey}`,
      );
    }
    return {
      query: benchmarkCase.query,
      targetKey: benchmarkCase.targetKey,
      targetId,
    };
  });

  const edges = fixture.edges.map((edge) => {
    const sourceId = memoryKeyToId.get(edge.sourceKey);
    const targetId = memoryKeyToId.get(edge.targetKey);
    if (!sourceId || !targetId) {
      throw new Error(
        `Benchmark edge references unknown keys: ${edge.sourceKey} -> ${edge.targetKey}`,
      );
    }
    const definition = getGraphRelationshipDefinition(edge.relationship);
    return {
      sourceId,
      targetId,
      relationship: edge.relationship,
      weight: edge.weight ?? definition.defaultWeight,
      metadata: edge.metadata,
      createdAt: importedAt,
      updatedAt: importedAt,
    };
  });

  const graphExport = GraphExportPayloadSchema.parse({
    version: 1,
    exportedAt: importedAt,
    stats: {
      source: "benchmark-fixture",
      name: fixture.name,
      targetCount: fixture.memories.length,
      distractorCount: fixture.distractors.length,
      caseCount: cases.length,
      edgeCount: edges.length,
      cases,
    },
    memories,
    edges,
  });

  return { graphExport, cases };
}

function benchmarkMemoryRecord(
  memory: z.infer<typeof BenchmarkMemoryFixtureSchema>,
  id: string,
  importedAt: string,
  metadata: Record<string, unknown>,
) {
  return {
    id,
    content: memory.content,
    source: "memorybench",
    tags: memory.tags,
    metadata: {
      ...memory.metadata,
      ...metadata,
    },
    type: memory.type,
    status: "active" as const,
    isLatest: true,
    confidence: memory.confidence,
    importance: memory.importance,
    entityIds: [],
    createdAt: importedAt,
    updatedAt: importedAt,
  };
}

function normalizeBenchmarkDistractor(
  distractor: z.infer<typeof BenchmarkDistractorFixtureSchema>,
  index: number,
): z.infer<typeof BenchmarkMemoryFixtureSchema> {
  if (typeof distractor === "string") {
    return BenchmarkMemoryFixtureSchema.parse({
      key: `distractor-${index + 1}`,
      content: distractor,
      tags: ["distractor"],
      type: "fact",
      metadata: {},
    });
  }
  return BenchmarkMemoryFixtureSchema.parse({
    ...distractor,
    query: undefined,
  });
}

function benchmarkMemoryId(key: string) {
  return `mem_benchmark_${slugifyBenchmarkKey(key)}`;
}

function registerBenchmarkMemoryKey(
  keyToId: Map<string, string>,
  ids: Set<string>,
  key: string,
  id: string,
) {
  if (keyToId.has(key)) {
    throw new Error(`Duplicate benchmark memory key: ${key}`);
  }
  if (ids.has(id)) {
    throw new Error(`Benchmark memory keys produce duplicate ids: ${key}`);
  }
  keyToId.set(key, id);
  ids.add(id);
}

function slugifyBenchmarkKey(key: string) {
  return key
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 160);
}

export type GraphExportPayload = z.infer<typeof GraphExportPayloadSchema>;

export type SearchResult = MemoryRecord & {
  score: number;
  reason: "semantic" | "keyword" | "graph";
  breakdown?: SearchBreakdown;
};

export const createMemoryId = () => `mem_${crypto.randomUUID()}`;
export const createSourceId = () => `src_${crypto.randomUUID()}`;
export const createDreamRunId = () => `dream_${crypto.randomUUID()}`;
export const createDreamProposalId = () => `dprop_${crypto.randomUUID()}`;

export const DREAM_PROPOSAL_KINDS = [
  "link_memories",
  "merge_duplicate",
  "supersede_outdated",
  "distill_procedure",
] as const;

export const DreamProposalKindSchema = z.enum(DREAM_PROPOSAL_KINDS);
export type DreamProposalKind = z.infer<typeof DreamProposalKindSchema>;

export const DREAM_PROPOSAL_STATUSES = [
  "pending",
  "applied",
  "rejected",
  "reverted",
] as const;

export const DreamProposalStatusSchema = z.enum(DREAM_PROPOSAL_STATUSES);
export type DreamProposalStatus = z.infer<typeof DreamProposalStatusSchema>;

export const DREAM_RUN_STATUSES = [
  "pending",
  "applied",
  "partial",
  "rejected",
  "reverted",
] as const;

export const DreamRunStatusSchema = z.enum(DREAM_RUN_STATUSES);
export type DreamRunStatus = z.infer<typeof DreamRunStatusSchema>;

export const DreamProposalOriginSchema = z.enum([
  "deterministic",
  "workers_ai",
]);
export type DreamProposalOrigin = z.infer<typeof DreamProposalOriginSchema>;

export const DreamLinkMemoriesPayloadSchema = z.object({
  sourceId: z.string().min(1).max(200),
  targetId: z.string().min(1).max(200),
  relationship: GraphRelationshipSchema,
  weight: z.number().min(0.1).max(1).default(0.7),
  rationale: z.string().min(1).max(500),
});

export const DreamMergeDuplicatePayloadSchema = z.object({
  keepId: z.string().min(1).max(200),
  duplicateId: z.string().min(1).max(200),
  mergedTags: MemoryTagsSchema,
  mergedEntityIds: z.array(z.string().min(1).max(160)).max(50).default([]),
  similarity: z.number().min(0).max(1).optional(),
  rationale: z.string().min(1).max(500),
});

export const DreamSupersedeOutdatedPayloadSchema = z.object({
  newerId: z.string().min(1).max(200),
  outdatedId: z.string().min(1).max(200),
  rationale: z.string().min(1).max(500),
});

export const DreamDistillProcedurePayloadSchema = z.object({
  sourceIds: z.array(z.string().min(1).max(200)).min(2).max(20),
  content: z.string().min(1).max(8_000),
  tags: MemoryTagsSchema,
  importance: z.number().min(0).max(1).default(0.82),
  confidence: z.number().min(0).max(1).default(0.85),
  rationale: z.string().min(1).max(500),
});

const DreamProposalBaseShape = {
  id: z.string().min(1).max(200),
  runId: z.string().min(1).max(200),
  status: DreamProposalStatusSchema.default("pending"),
  origin: DreamProposalOriginSchema.default("deterministic"),
  confidence: z.number().min(0).max(1).default(0.8),
  summary: z.string().min(1).max(500),
  rollback: z.record(z.unknown()).optional(),
  createdAt: z.string().datetime(),
  appliedAt: z.string().datetime().optional(),
  revertedAt: z.string().datetime().optional(),
};

export const DreamProposalSchema = z.discriminatedUnion("kind", [
  z.object({
    ...DreamProposalBaseShape,
    kind: z.literal("link_memories"),
    payload: DreamLinkMemoriesPayloadSchema,
  }),
  z.object({
    ...DreamProposalBaseShape,
    kind: z.literal("merge_duplicate"),
    payload: DreamMergeDuplicatePayloadSchema,
  }),
  z.object({
    ...DreamProposalBaseShape,
    kind: z.literal("supersede_outdated"),
    payload: DreamSupersedeOutdatedPayloadSchema,
  }),
  z.object({
    ...DreamProposalBaseShape,
    kind: z.literal("distill_procedure"),
    payload: DreamDistillProcedurePayloadSchema,
  }),
]);

export type DreamProposal = z.infer<typeof DreamProposalSchema>;

export const DreamRunSummarySchema = z.object({
  total: z.number().int().min(0),
  pending: z.number().int().min(0),
  applied: z.number().int().min(0),
  rejected: z.number().int().min(0),
  reverted: z.number().int().min(0),
});

export const DreamRunSchema = z.object({
  id: z.string().min(1).max(200),
  status: DreamRunStatusSchema.default("pending"),
  useAi: z.boolean().default(false),
  aiUsed: z.boolean().default(false),
  aiModel: z.string().min(1).max(200).optional(),
  aiFallbackReason: z.string().min(1).max(200).optional(),
  /** The lens the run read, and the only one its results show in. */
  lens: LensIdSchema.optional(),
  /** Applying it only adds edges and distilled memories. */
  nonDestructive: z.boolean().default(false),
  analyzedMemoryCount: z.number().int().min(0),
  proposals: z.array(DreamProposalSchema),
  summary: DreamRunSummarySchema,
  createdAt: z.string().datetime(),
  appliedAt: z.string().datetime().optional(),
  revertedAt: z.string().datetime().optional(),
});

export type DreamRun = z.infer<typeof DreamRunSchema>;

/**
 * A lens run is always non-destructive: retiring a memory would change it for
 * every other lens that shows it.
 */
export const DreamAnalyzeRequestSchema = z
  .object({
    useAi: z.boolean().default(false),
    maxMemories: z.number().int().min(2).max(200).default(100),
    maxProposals: z.number().int().min(1).max(50).default(25),
    lens: LensIdSchema.optional(),
    nonDestructive: z.boolean().optional(),
  })
  .refine(
    ({ lens, nonDestructive }) =>
      lens === undefined || nonDestructive !== false,
    {
      message: "a run scoped to a lens is always non-destructive",
      path: ["nonDestructive"],
    },
  )
  .transform((request) => ({
    ...request,
    nonDestructive: request.nonDestructive ?? request.lens !== undefined,
  }));

export type DreamAnalyzeRequest = z.infer<typeof DreamAnalyzeRequestSchema>;

export const DreamApplyRequestSchema = z.object({
  proposalIds: z.array(z.string().min(1).max(200)).max(50).optional(),
});

export type DreamApplyRequest = z.infer<typeof DreamApplyRequestSchema>;

export const normalizeTenantId = (value: string) =>
  value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "-")
    .slice(0, 120);

export const PLAN_LIMITS = {
  free: {
    maxMemories: 250,
    maxMemoryChars: 8_000,
    maxSourceChars: 32_000,
    dailyWrites: 50,
    dailyRecalls: 100,
    dailyExports: 3,
    requestsPerMinute: 60,
    maxOAuthClients: 3,
    maxWorkspaceMembers: 3,
    maxPlugins: 2,
    maxSnapshots: 3,
    autoSnapshotRetention: 3,
    maxSandboxes: 1,
    allowAiRerank: false,
    allowAsyncIngestion: false,
  },
  pro: {
    maxMemories: 25_000,
    maxMemoryChars: 200_000,
    maxSourceChars: 500_000,
    dailyWrites: 5_000,
    dailyRecalls: 10_000,
    dailyExports: 100,
    requestsPerMinute: 600,
    maxOAuthClients: 50,
    maxWorkspaceMembers: 50,
    maxPlugins: 20,
    maxSnapshots: 50,
    autoSnapshotRetention: 20,
    maxSandboxes: 10,
    allowAiRerank: true,
    allowAsyncIngestion: true,
  },
} as const;

export type OpenMemoryPlan = keyof typeof PLAN_LIMITS;

/**
 * Snapshots are full graph exports stored in R2. `manual` snapshots count
 * against `maxSnapshots`; `auto` safety snapshots taken before destructive
 * operations are pruned oldest-first beyond `autoSnapshotRetention`.
 */
export const SNAPSHOT_REASONS = ["manual", "auto"] as const;
export type SnapshotReason = (typeof SNAPSHOT_REASONS)[number];

export const SnapshotCreateSchema = z.object({
  label: z.string().trim().min(1).max(120).optional(),
});

export const SnapshotRestoreSchema = z.object({
  confirmTenantId: z.string().min(1).max(256),
  preview: z.boolean().default(false),
  mode: z.enum(["replace", "merge"]).default("replace"),
  conflictPolicy: z
    .enum(["skip", "overwrite", "semantic_merge"])
    .default("skip"),
});

export const SandboxCreateSchema = z.object({
  name: z.string().trim().min(1).max(80),
});

export const SandboxPromoteSchema = z.object({
  preview: z.boolean().default(false),
  conflictPolicy: z
    .enum(["skip", "overwrite", "semantic_merge"])
    .default("skip"),
});

/** Header that routes a tenant API request to one of the caller's sandboxes. */
export const SANDBOX_HEADER = "x-openmemory-sandbox";
/** Query parameter equivalent of {@link SANDBOX_HEADER} for MCP URLs. */
export const SANDBOX_QUERY_PARAM = "sandbox";

const SANDBOX_ID_PATTERN = /^[a-z0-9]{12}$/;
/**
 * `~` never survives {@link normalizeTenantId}, so a derived sandbox tenant id
 * can never collide with a real user or header tenant id.
 */
const SANDBOX_TENANT_SEPARATOR = "~sbx-";

export const createSnapshotId = () => `snap_${crypto.randomUUID()}`;
export const isValidSnapshotId = (value: string) =>
  /^snap_[0-9a-f-]{36}$/.test(value);

export const createSandboxId = () =>
  crypto.randomUUID().replace(/-/g, "").slice(0, 12);

export const isValidSandboxId = (value: string) =>
  SANDBOX_ID_PATTERN.test(value);

export const sandboxTenantId = (parentTenantId: string, sandboxId: string) =>
  `${parentTenantId}${SANDBOX_TENANT_SEPARATOR}${sandboxId}`;

export const isSandboxTenantId = (tenantId: string) =>
  tenantId.includes(SANDBOX_TENANT_SEPARATOR);

export type PlanLimits = (typeof PLAN_LIMITS)[OpenMemoryPlan];

export type PlanUsageSnapshot = {
  activeMemories: number;
  dailyWrites: number;
  dailyRecalls: number;
  dailyExports: number;
  oauthClients?: number;
  workspaceMembers?: number;
  dayUtc: string;
  resetsAt: string;
};

/** Sort keys accepted by the paginated `GET /v1/memories` listing. */
export const MEMORY_LIST_SORTS = [
  "updated",
  "created",
  "signals",
  "type",
] as const;
export type MemoryListSort = (typeof MEMORY_LIST_SORTS)[number];

/**
 * Status filters for the paginated memory listing. `historical` is every
 * memory except forgotten ones (the legacy `includeHistorical=true` set);
 * `all` includes forgotten memories too.
 */
export const MEMORY_LIST_STATUSES = [
  "active",
  "superseded",
  "archived",
  "forgotten",
  "historical",
  "all",
] as const;
export type MemoryListStatus = (typeof MEMORY_LIST_STATUSES)[number];

export const MEMORY_LIST_ORDERS = ["asc", "desc"] as const;
export type MemoryListOrder = (typeof MEMORY_LIST_ORDERS)[number];

export const MEMORY_PAGE_DEFAULT_LIMIT = 50;
export const MEMORY_PAGE_MAX_LIMIT = 200;
export const MEMORY_SEARCH_MAX_CHARS = 500;
export const GRAPH_EDGE_PAGE_DEFAULT_LIMIT = 1000;
export const GRAPH_EDGE_PAGE_MAX_LIMIT = 5000;
export const GRAPH_NEIGHBOR_DEFAULT_LIMIT = 100;
export const GRAPH_NEIGHBOR_MAX_LIMIT = 500;

export * from "./memory-config";
export * from "./plugins";
