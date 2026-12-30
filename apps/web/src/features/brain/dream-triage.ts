import type {
  DreamProposal,
  DreamProposalKind,
  DreamRun,
  DreamRunStatus,
} from "@openmemory/client";

export const HIGH_CONFIDENCE_THRESHOLD = 0.8;

export type DreamProposalKindFilter = "all" | DreamProposalKind;
export type DreamRunStatusFilter = "all" | DreamRunStatus;

export type ProposalMemoryLink = {
  id: string;
  role: string;
};

/** Extracts unique referenced memory ids with human-readable roles for quick inspection. */
export function getProposalMemoryLinks(
  proposal: DreamProposal,
): ProposalMemoryLink[] {
  const candidates: ProposalMemoryLink[] = [];
  switch (proposal.kind) {
    case "link_memories":
      candidates.push(
        { id: proposal.payload.sourceId, role: "Source" },
        { id: proposal.payload.targetId, role: "Target" },
      );
      break;
    case "merge_duplicate":
      candidates.push(
        { id: proposal.payload.keepId, role: "Keep" },
        { id: proposal.payload.duplicateId, role: "Duplicate" },
      );
      break;
    case "supersede_outdated":
      candidates.push(
        { id: proposal.payload.newerId, role: "Newer" },
        { id: proposal.payload.outdatedId, role: "Outdated" },
      );
      break;
    case "distill_procedure":
      for (const [index, id] of proposal.payload.sourceIds
        .slice(0, 4)
        .entries()) {
        candidates.push({ id, role: `Source ${index + 1}` });
      }
      break;
  }

  const seen = new Set<string>();
  const unique: ProposalMemoryLink[] = [];
  for (const item of candidates) {
    const trimmed = item.id.trim();
    if (!trimmed || seen.has(trimmed)) {
      continue;
    }
    seen.add(trimmed);
    unique.push({ id: trimmed, role: item.role });
  }
  return unique;
}

/** Returns a concise rationale when it adds context beyond the proposal summary. */
export function getProposalRationale(
  proposal: DreamProposal,
  nonDestructive = false,
): string | null {
  const rationale = proposal.payload.rationale?.replace(/\s+/g, " ").trim();
  if (!rationale) {
    return null;
  }
  const normalizedSummary = proposal.summary.replace(/\s+/g, " ").trim();
  if (rationale.toLowerCase() === normalizedSummary.toLowerCase()) {
    return null;
  }
  if (nonDestructive && /\bmerge\b/i.test(rationale)) {
    const prefix = rationale.split(";")[0]?.trim() ?? "";
    if (!prefix || /\bmerge\b/i.test(prefix)) {
      return null;
    }
    return prefix;
  }
  return rationale;
}

/** Returns duplicate similarity score when available and finite. */
export function getProposalSimilarity(proposal: DreamProposal): number | null {
  if (proposal.kind !== "merge_duplicate") {
    return null;
  }
  const value = proposal.payload.similarity;
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** Counts proposals per operation kind while preserving insertion order. */
export function countProposalsByKind(
  proposals: readonly DreamProposal[],
): Map<DreamProposalKind, number> {
  const counts = new Map<DreamProposalKind, number>();
  for (const proposal of proposals) {
    counts.set(proposal.kind, (counts.get(proposal.kind) ?? 0) + 1);
  }
  return counts;
}

/** Filters proposals by operation kind and free-text query across summary, rationale, and ids. */
export function filterDreamProposals(
  proposals: readonly DreamProposal[],
  filter: Readonly<{ kind: DreamProposalKindFilter; query: string }>,
): DreamProposal[] {
  const needle = filter.query.trim().toLowerCase();
  return proposals.filter((proposal) => {
    if (filter.kind !== "all" && proposal.kind !== filter.kind) {
      return false;
    }
    if (!needle) {
      return true;
    }
    if (proposal.summary.toLowerCase().includes(needle)) {
      return true;
    }
    const rationale = proposal.payload.rationale?.toLowerCase() ?? "";
    if (rationale.includes(needle)) {
      return true;
    }
    return getProposalMemoryLinks(proposal).some((link) =>
      link.id.toLowerCase().includes(needle),
    );
  });
}

/** Returns ids of proposals meeting or exceeding the confidence threshold. */
export function selectHighConfidenceProposalIds(
  proposals: readonly DreamProposal[],
  minConfidence = HIGH_CONFIDENCE_THRESHOLD,
): string[] {
  return proposals
    .filter(
      (proposal) =>
        Number.isFinite(proposal.confidence) &&
        proposal.confidence >= minConfidence,
    )
    .map((proposal) => proposal.id);
}

/** Filters Dream Journal runs by status. */
export function filterDreamRunsByStatus(
  runs: readonly DreamRun[],
  status: DreamRunStatusFilter,
): DreamRun[] {
  if (status === "all") {
    return [...runs];
  }
  return runs.filter((run) => run.status === status);
}
