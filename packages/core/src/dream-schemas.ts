import { z } from "zod";
import {
  GraphRelationshipSchema,
  LensIdSchema,
  MemoryTagsSchema,
} from "./memory-schemas";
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
  "plugin",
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
