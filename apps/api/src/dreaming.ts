import {
  createDreamProposalId,
  createDreamRunId,
  DreamAnalyzeRequestSchema,
  type DreamProposal,
  DreamProposalSchema,
  type DreamRun,
  DreamRunSchema,
  type GraphRelationship,
  GraphRelationshipSchema,
  type MemoryRecord,
  type OpenMemoryPlan,
} from "@openmemory/core";
import { type DreamGraphEdge, runWorkersAiDreamPass } from "./dreaming-ai";
import {
  buildDreamCandidateIndex,
  chooseKeptDuplicate,
  computeDuplicateSimilarity,
  computeSharedDomainSignals,
  detectDistillableEpisodeClusters,
  detectSupersessionCandidate,
  DUPLICATE_JACCARD_THRESHOLD,
  extractFeatures,
  inferWeaveRelationship,
  MAX_LINK_SUMMARY,
  MAX_SIGNAL_LABEL,
  proposalDedupeKey,
  sortMemoriesNewestFirst,
  truncate,
  undirectedPairKey,
} from "./dreaming-features";
import type { Env } from "./env";
import type { MemoryGraph } from "./memory-graph";
import {
  type PluginHookGraph,
  type PluginRunScope,
  runDreamPlugins,
} from "./plugin-hooks";
import { mergeUnique } from "./memory-signals";

export {
  DEFAULT_DREAM_AI_TIMEOUT_MS,
  DREAM_AI_MODEL,
  type DreamGraphEdge,
  MAX_DREAM_AI_MEMORIES,
  runWorkersAiDreamPass,
  type WorkersAiDreamOptions,
  type WorkersAiDreamPassResult,
} from "./dreaming-ai";
export {
  DUPLICATE_JACCARD_THRESHOLD,
  STALE_SUPERSEDE_GAP_MS,
} from "./dreaming-features";

export type DreamAnalyzeGraph = Pick<
  MemoryGraph,
  "readDreamScope" | "saveDreamRun"
>;

export type DeterministicDreamOptions = {
  runId: string;
  now?: string;
  maxProposals?: number;
};

export function summarizeDreamProposals(proposals: DreamProposal[]) {
  let pending = 0;
  let applied = 0;
  let rejected = 0;
  let reverted = 0;
  for (const proposal of proposals) {
    if (proposal.status === "pending") pending += 1;
    else if (proposal.status === "applied") applied += 1;
    else if (proposal.status === "rejected") rejected += 1;
    else if (proposal.status === "reverted") reverted += 1;
  }
  return {
    total: proposals.length,
    pending,
    applied,
    rejected,
    reverted,
  };
}

export function computeDreamApplyQuota(
  run: Pick<DreamRun, "status" | "proposals">,
  proposalIds?: string[],
): {
  targetProposals: DreamProposal[];
  memoryDelta: number;
  writeCost: number;
} {
  if (run.status === "reverted") {
    return { targetProposals: [], memoryDelta: 0, writeCost: 0 };
  }
  const filterIds =
    proposalIds !== undefined ? new Set(proposalIds) : undefined;
  const targetProposals = run.proposals.filter(
    (proposal) =>
      proposal.status === "pending" &&
      (!filterIds || filterIds.has(proposal.id)),
  );
  if (targetProposals.length === 0) {
    return { targetProposals: [], memoryDelta: 0, writeCost: 0 };
  }
  const distillCount = targetProposals.filter(
    (proposal) => proposal.kind === "distill_procedure",
  ).length;
  return {
    targetProposals,
    memoryDelta: distillCount,
    writeCost: targetProposals.length,
  };
}

export function computeDreamRevertQuota(
  run: Pick<DreamRun, "proposals"> & Partial<Pick<DreamRun, "nonDestructive">>,
  /** Active procedures of the run that its undo removes again. */
  removedCount = 0,
): {
  appliedCount: number;
  restoreCount: number;
  memoryDelta: number;
  writeCost: number;
} {
  const appliedProposals = run.proposals.filter(
    (proposal) => proposal.status === "applied",
  );
  if (appliedProposals.length === 0) {
    return { appliedCount: 0, restoreCount: 0, memoryDelta: 0, writeCost: 0 };
  }
  // A non-destructive run retired nothing, so its undo restores nothing.
  const restoreCount = run.nonDestructive
    ? 0
    : appliedProposals.filter(
        (proposal) =>
          proposal.kind === "merge_duplicate" ||
          proposal.kind === "supersede_outdated",
      ).length;
  const safeRemoved =
    Number.isFinite(removedCount) && removedCount > 0
      ? Math.trunc(removedCount)
      : 0;
  return {
    appliedCount: appliedProposals.length,
    restoreCount,
    memoryDelta: Math.max(0, restoreCount - safeRemoved),
    writeCost: 1,
  };
}

export async function analyzeDreamGraph(options: {
  env: Env;
  graph: DreamAnalyzeGraph;
  plan: OpenMemoryPlan;
  request?: unknown;
  now?: string;
  aiModel?: string;
  aiTimeoutMs?: number;
  /** When set, `on_dream` plugins propose operations over the dream scope. */
  plugins?: {
    graph: PluginHookGraph;
    fetchImpl?: typeof fetch;
    scope?: PluginRunScope;
  };
}): Promise<DreamRun> {
  const parsed = DreamAnalyzeRequestSchema.parse(options.request ?? {});
  const now = options.now ?? new Date().toISOString();
  const runId = createDreamRunId();

  const { memories, edges, redundantIds } = await options.graph.readDreamScope(
    parsed.maxMemories,
    parsed.lens,
  );
  // Non-destructive runs leave redundant memories active, so without this
  // every later run would propose them again.
  const redundant = new Set(parsed.nonDestructive ? redundantIds : []);
  const activeMemories = memories.filter(
    (memory) =>
      memory.status === "active" &&
      memory.isLatest &&
      !redundant.has(memory.id),
  );

  const deterministicProposals = runDeterministicDreamPass(
    activeMemories,
    edges,
    {
      runId,
      now,
      maxProposals: parsed.maxProposals,
    },
  );

  let aiUsed = false;
  let aiModel: string | undefined;
  let aiFallbackReason: string | undefined;
  let aiProposals: DreamProposal[] = [];

  if (parsed.useAi && options.plan === "pro") {
    const aiResult = await runWorkersAiDreamPass(
      options.env,
      activeMemories,
      edges,
      {
        runId,
        now,
        maxProposals: Math.min(12, parsed.maxProposals),
        model: options.aiModel,
        timeoutMs: options.aiTimeoutMs,
      },
    );
    aiUsed = aiResult.aiUsed;
    aiModel = aiResult.aiModel;
    aiFallbackReason = aiResult.aiFallbackReason;
    aiProposals = aiResult.proposals;
  }

  // Run plugins before merging so their proposals reserve slots:
  // merging deterministic+AI first at full maxProposals would starve
  // every plugin proposal when the deterministic pass fills the cap.
  let pluginProposals: DreamProposal[] = [];
  if (options.plugins) {
    // Fail-open: a plugin error, timeout, or bad output never aborts
    // the run; only operations on memories in scope become proposals.
    const dreamPlugins = await runDreamPlugins({
      env: options.env,
      graph: options.plugins.graph,
      memories: activeMemories,
      runId,
      maxProposals: parsed.maxProposals,
      now,
      fetchImpl: options.plugins.fetchImpl,
      scope: options.plugins.scope,
    }).catch(() => ({ proposals: [] as DreamProposal[], results: [] }));
    pluginProposals = dreamPlugins.proposals;
  }
  const mergedProposals = mergeDreamProposals(
    deterministicProposals,
    aiProposals,
    Math.max(0, parsed.maxProposals - pluginProposals.length),
  );
  const allProposals = mergeDreamProposals(
    mergedProposals,
    pluginProposals,
    parsed.maxProposals,
  ).map((proposal) =>
    parsed.nonDestructive ? describeNonDestructive(proposal) : proposal,
  );

  const run = DreamRunSchema.parse({
    id: runId,
    status: "pending",
    useAi: parsed.useAi,
    aiUsed,
    aiModel,
    aiFallbackReason,
    lens: parsed.lens,
    nonDestructive: parsed.nonDestructive,
    analyzedMemoryCount: activeMemories.length,
    proposals: allProposals,
    summary: summarizeDreamProposals(allProposals),
    createdAt: now,
  });

  await options.graph.saveDreamRun(run);
  return run;
}

/** Says what applying does when both memories stay as they are. */
function describeNonDestructive(proposal: DreamProposal): DreamProposal {
  if (proposal.kind === "merge_duplicate") {
    const { keepId, duplicateId } = proposal.payload;
    return {
      ...proposal,
      summary: `Mark ${duplicateId} as a duplicate of ${keepId}; both stay stored.`,
    };
  }
  if (proposal.kind === "supersede_outdated") {
    const { newerId, outdatedId } = proposal.payload;
    return {
      ...proposal,
      summary: `Mark ${outdatedId} as outdated by ${newerId}; both stay stored.`,
    };
  }
  return proposal;
}

export function runDeterministicDreamPass(
  memories: MemoryRecord[],
  edges: DreamGraphEdge[],
  options: DeterministicDreamOptions,
): DreamProposal[] {
  const now = options.now ?? new Date().toISOString();
  const rawMaxProposals = Number.isFinite(options.maxProposals)
    ? Math.trunc(options.maxProposals as number)
    : 25;
  const maxProposals = Math.max(1, Math.min(rawMaxProposals, 50));
  const active = sortMemoriesNewestFirst(
    memories.filter((memory) => memory.status === "active" && memory.isLatest),
  );

  if (active.length < 2) {
    return [];
  }

  const existingEdgePairs = new Set<string>();
  const derivedTargetsByProcedure = new Map<string, Set<string>>();
  for (const edge of edges) {
    existingEdgePairs.add(undirectedPairKey(edge.sourceId, edge.targetId));
    if (
      edge.relationship === "derived_from" ||
      edge.relationship === "derives"
    ) {
      let targets = derivedTargetsByProcedure.get(edge.sourceId);
      if (!targets) {
        targets = new Set();
        derivedTargetsByProcedure.set(edge.sourceId, targets);
      }
      targets.add(edge.targetId);
    }
  }

  const featureList = active.map((memory) => extractFeatures(memory));
  let episodeCount = 0;
  for (const memory of active) {
    if (memory.type === "episode") episodeCount += 1;
  }
  const candidateIndex = buildDreamCandidateIndex(featureList);
  const proposals: DreamProposal[] = [];
  const supersededIds = new Set<string>();
  const duplicatePairs = new Set<string>();

  // 1. Duplicate detection -> merge_duplicate (inverted-index candidate pruning)
  for (let i = 0; i < active.length; i += 1) {
    const left = active[i];
    if (!left || supersededIds.has(left.id)) continue;
    const leftFeat = featureList[i];
    if (!leftFeat) continue;

    for (const j of candidateIndex.collectDuplicateCandidates(i)) {
      const right = active[j];
      if (!right || supersededIds.has(right.id)) continue;
      const rightFeat = featureList[j];
      if (!rightFeat) continue;

      const similarity = computeDuplicateSimilarity(leftFeat, rightFeat);
      if (similarity < DUPLICATE_JACCARD_THRESHOLD) {
        continue;
      }

      const [keep, duplicate] = chooseKeptDuplicate(left, right);
      supersededIds.add(duplicate.id);
      duplicatePairs.add(undirectedPairKey(keep.id, duplicate.id));

      const mergedTags = mergeUnique([...keep.tags, ...duplicate.tags]).slice(
        0,
        50,
      );
      const mergedEntityIds = mergeUnique([
        ...keep.entityIds,
        ...duplicate.entityIds,
      ]).slice(0, 50);

      proposals.push(
        DreamProposalSchema.parse({
          id: createDreamProposalId(),
          runId: options.runId,
          kind: "merge_duplicate",
          status: "pending",
          origin: "deterministic",
          confidence: Number(
            Math.min(0.98, Math.max(0.76, similarity)).toFixed(3),
          ),
          summary: `Merge duplicate memory ${duplicate.id} into ${keep.id} (${Math.round(similarity * 100)}% similarity).`,
          payload: {
            keepId: keep.id,
            duplicateId: duplicate.id,
            mergedTags,
            mergedEntityIds,
            similarity: Number(similarity.toFixed(3)),
            rationale: `Near-duplicate content (${Math.round(similarity * 100)}% lexical overlap); preserve richer/newer record and merge tags/entities.`,
          },
          createdAt: now,
        }),
      );
      if (proposals.length >= maxProposals) {
        return proposals;
      }
      if (duplicate.id === left.id) {
        break;
      }
    }
  }

  // 2. Supersession / outdated fact & episode cleanup -> supersede_outdated
  for (let i = 0; i < active.length; i += 1) {
    const left = active[i];
    if (!left || supersededIds.has(left.id)) continue;
    const leftFeat = featureList[i];
    if (!leftFeat) continue;

    for (const j of candidateIndex.collectSupersessionCandidates(i)) {
      const right = active[j];
      if (!right || supersededIds.has(right.id)) continue;
      if (duplicatePairs.has(undirectedPairKey(left.id, right.id))) continue;
      const rightFeat = featureList[j];
      if (!rightFeat) continue;

      const candidate = detectSupersessionCandidate(
        left,
        right,
        leftFeat,
        rightFeat,
      );
      if (!candidate) continue;

      supersededIds.add(candidate.outdated.id);
      proposals.push(
        DreamProposalSchema.parse({
          id: createDreamProposalId(),
          runId: options.runId,
          kind: "supersede_outdated",
          status: "pending",
          origin: "deterministic",
          confidence: candidate.confidence,
          summary: `Supersede outdated memory ${candidate.outdated.id} with newer memory ${candidate.newer.id}.`,
          payload: {
            newerId: candidate.newer.id,
            outdatedId: candidate.outdated.id,
            rationale: candidate.rationale,
          },
          createdAt: now,
        }),
      );
      if (proposals.length >= maxProposals) {
        return proposals;
      }
      if (candidate.outdated.id === left.id) {
        break;
      }
    }
  }

  // 3. Episode cluster distillation -> distill_procedure
  if (episodeCount >= 3) {
    const features = new Map(
      active.map((memory, index) => [memory.id, featureList[index]!]),
    );
    const procedureProposals = detectDistillableEpisodeClusters(
      active,
      features,
      supersededIds,
      derivedTargetsByProcedure,
      options.runId,
      now,
      Math.max(0, maxProposals - proposals.length),
    );
    proposals.push(...procedureProposals);
    if (proposals.length >= maxProposals) {
      return proposals.slice(0, maxProposals);
    }
  }

  // 4. Graph weaving -> link_memories for unlinked pairs sharing >= 2 significant signals
  const linkCandidates: Array<{
    sourceId: string;
    targetId: string;
    sortKey: string;
    relationship: GraphRelationship;
    weight: number;
    confidence: number;
    sharedSignals: string[];
    summary: string;
    rationale: string;
  }> = [];

  for (let i = 0; i < active.length; i += 1) {
    const left = active[i];
    if (!left || supersededIds.has(left.id)) continue;
    const leftFeat = featureList[i];
    if (!leftFeat) continue;

    for (const j of candidateIndex.collectLinkCandidates(i)) {
      const right = active[j];
      if (!right || supersededIds.has(right.id)) continue;
      const pairKey = undirectedPairKey(left.id, right.id);
      if (existingEdgePairs.has(pairKey) || duplicatePairs.has(pairKey)) {
        continue;
      }
      const rightFeat = featureList[j];
      if (!rightFeat) continue;

      const sharedSignals = computeSharedDomainSignals(leftFeat, rightFeat);
      if (sharedSignals.length < 2) {
        continue;
      }

      const { source, target, relationship } = inferWeaveRelationship(
        left,
        right,
      );
      const validatedRelationship = GraphRelationshipSchema.parse(relationship);
      const weight = Number(
        Math.min(0.9, 0.54 + Math.min(sharedSignals.length, 6) * 0.055).toFixed(
          3,
        ),
      );
      const confidence = Number(
        Math.min(0.92, 0.62 + Math.min(sharedSignals.length, 6) * 0.05).toFixed(
          3,
        ),
      );
      const topSignals = sharedSignals
        .slice(0, 4)
        .map((signal) => truncate(signal, MAX_SIGNAL_LABEL))
        .join(", ");

      linkCandidates.push({
        sourceId: source.id,
        targetId: target.id,
        sortKey: `${source.id}:${target.id}`,
        relationship: validatedRelationship,
        weight,
        confidence,
        sharedSignals,
        summary: truncate(
          `Link ${source.id} -[${validatedRelationship}]-> ${target.id} via shared signals (${topSignals}).`,
          MAX_LINK_SUMMARY,
        ),
        rationale: `Unlinked memories share ${sharedSignals.length} significant domain signals: ${topSignals}.`,
      });
    }
  }

  linkCandidates.sort((a, b) => {
    if (b.sharedSignals.length !== a.sharedSignals.length) {
      return b.sharedSignals.length - a.sharedSignals.length;
    }
    if (b.weight !== a.weight) {
      return b.weight - a.weight;
    }
    return a.sortKey.localeCompare(b.sortKey);
  });

  const remainingSlots = Math.max(0, maxProposals - proposals.length);
  for (const candidate of linkCandidates.slice(0, remainingSlots)) {
    proposals.push(
      DreamProposalSchema.parse({
        id: createDreamProposalId(),
        runId: options.runId,
        kind: "link_memories",
        status: "pending",
        origin: "deterministic",
        confidence: candidate.confidence,
        summary: candidate.summary,
        payload: {
          sourceId: candidate.sourceId,
          targetId: candidate.targetId,
          relationship: candidate.relationship,
          weight: candidate.weight,
          rationale: candidate.rationale,
        },
        createdAt: now,
      }),
    );
  }

  return proposals;
}

function mergeDreamProposals(
  deterministic: DreamProposal[],
  aiProposals: DreamProposal[],
  maxProposals: number,
): DreamProposal[] {
  const merged: DreamProposal[] = [];
  const seenKeys = new Set<string>();
  const supersededIds = new Set<string>();

  for (const proposal of [...deterministic, ...aiProposals]) {
    if (merged.length >= maxProposals) {
      break;
    }
    const key = proposalDedupeKey(proposal);
    if (seenKeys.has(key)) {
      continue;
    }
    if (
      proposal.kind === "merge_duplicate" &&
      supersededIds.has(proposal.payload.duplicateId)
    ) {
      continue;
    }
    if (
      proposal.kind === "supersede_outdated" &&
      supersededIds.has(proposal.payload.outdatedId)
    ) {
      continue;
    }
    seenKeys.add(key);
    if (proposal.kind === "merge_duplicate") {
      supersededIds.add(proposal.payload.duplicateId);
    } else if (proposal.kind === "supersede_outdated") {
      supersededIds.add(proposal.payload.outdatedId);
    }
    merged.push(proposal);
  }

  return merged;
}
