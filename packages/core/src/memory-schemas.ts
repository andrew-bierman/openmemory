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
const CORE_TEXT_ENCODER = new TextEncoder();
const MAX_ASCII_METADATA_SAFE_CHARS = Math.floor(MAX_METADATA_BYTES / 3);
const GRAPH_RELATIONSHIP_SEP_RE = /[\s-]+/g;
const NON_WHITESPACE_RE = /\S/;
const LENS_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export function isMetadataWithinByteLimit(
  metadata: Record<string, unknown>,
): boolean {
  let empty = true;
  for (const key in metadata) {
    if (Object.hasOwn(metadata, key)) {
      empty = false;
      break;
    }
  }
  if (empty) return true;
  const json = JSON.stringify(metadata);
  // Every UTF-16 code unit encodes to 1..3 UTF-8 bytes (surrogate pairs: 2 -> 4).
  if (json.length <= MAX_ASCII_METADATA_SAFE_CHARS) return true;
  if (json.length > MAX_METADATA_BYTES) return false;
  return CORE_TEXT_ENCODER.encode(json).byteLength <= MAX_METADATA_BYTES;
}

const MemoryMetadataInputSchema = z
  .record(z.unknown())
  .refine(isMetadataWithinByteLimit, {
    message: `metadata must be at most ${MAX_METADATA_BYTES} bytes of JSON`,
  })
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
  if (Object.hasOwn(GraphRelationshipDefinitions, value)) {
    return value as GraphRelationship;
  }
  return GraphRelationshipSchema.parse(
    value.trim().toLowerCase().replace(GRAPH_RELATIONSHIP_SEP_RE, "_"),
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
  .regex(NON_WHITESPACE_RE, "content must not be blank");

/** Search text: not empty and not only whitespace, which matches nothing. */
const SearchQuerySchema = z
  .string()
  .min(1)
  .max(4_000)
  .regex(NON_WHITESPACE_RE, "query must not be blank");

/** Input tags are trimmed and deduplicated, keeping the caller's case. */
const MemoryTagSchema = z.string().trim().min(1).max(80);
const MemoryTagListSchema = z.array(MemoryTagSchema).max(50);
const uniqueTags = (tags: string[]) =>
  tags.length <= 1 ? tags : [...new Set(tags)];
export const MemoryTagsSchema = MemoryTagListSchema.transform(uniqueTags).default([]);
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
  .regex(LENS_ID_RE, "use 1 to 64 lowercase letters, digits, - or _");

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
      Object.hasOwn(GraphRelationshipDefinitions, value)
        ? value
        : value.trim().toLowerCase().replace(GRAPH_RELATIONSHIP_SEP_RE, "_"),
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

export type GraphExportPayload = z.infer<typeof GraphExportPayloadSchema>;

export type SearchResult = MemoryRecord & {
  score: number;
  reason: "semantic" | "keyword" | "graph";
  breakdown?: SearchBreakdown;
};

export const createMemoryId = () => `mem_${crypto.randomUUID()}`;
export const createSourceId = () => `src_${crypto.randomUUID()}`;
