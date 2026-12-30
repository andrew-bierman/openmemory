import type {
  DreamProposal,
  DreamProposalKind,
  DreamRun,
  DreamRunStatus,
} from "@openmemory/client";

export const HIGH_CONFIDENCE_THRESHOLD = 0.8;

export const DREAM_FILTER_PILL_BASE =
  "cursor-pointer rounded-full border px-2 py-0.5 text-[11px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
export const DREAM_FILTER_PILL_ACTIVE = `${DREAM_FILTER_PILL_BASE} border-primary bg-muted font-semibold text-foreground`;
export const DREAM_FILTER_PILL_IDLE = `${DREAM_FILTER_PILL_BASE} border-border bg-card font-medium text-muted-foreground hover:border-foreground/30 hover:text-foreground`;

export type ProposalLabels = Record<DreamProposal["kind"], string>;

const REWRITE_LABELS: ProposalLabels = {
  distill_procedure: "add a procedure",
  link_memories: "link",
  merge_duplicate: "merge",
  supersede_outdated: "supersede",
};
const MARK_LABELS: ProposalLabels = {
  ...REWRITE_LABELS,
  merge_duplicate: "mark as duplicate",
  supersede_outdated: "mark as outdated",
};
const LENS_LABELS: ProposalLabels = {
  ...REWRITE_LABELS,
  merge_duplicate: "hide in this lens",
  supersede_outdated: "hide in this lens",
};

export function getDreamProposalLabels(run: DreamRun): ProposalLabels {
  if (!run.nonDestructive) {
    return REWRITE_LABELS;
  }
  return run.lens ? LENS_LABELS : MARK_LABELS;
}

export type DreamProposalKindFilter = "all" | DreamProposalKind;
export type DreamProposalSortMode =
  | "default"
  | "confidence_desc"
  | "confidence_asc"
  | "kind";
export type DreamRunStatusFilter = "all" | DreamRunStatus;

export type DreamProposalSummaryStats = {
  aiCount: number;
  highConfidenceCount: number;
  meanConfidencePct: number;
  selectedCount: number;
  total: number;
};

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

/** Sorts proposals without mutating the input array. */
export function sortDreamProposals(
  proposals: readonly DreamProposal[],
  sortMode: DreamProposalSortMode,
): DreamProposal[] {
  if (sortMode === "default") {
    return [...proposals];
  }
  const safeConf = (proposal: DreamProposal) =>
    Number.isFinite(proposal.confidence) ? proposal.confidence : 0;

  return [...proposals].sort((left, right) => {
    if (sortMode === "confidence_desc") {
      return (
        safeConf(right) - safeConf(left) || left.id.localeCompare(right.id)
      );
    }
    if (sortMode === "confidence_asc") {
      return (
        safeConf(left) - safeConf(right) || left.id.localeCompare(right.id)
      );
    }
    return (
      left.kind.localeCompare(right.kind) ||
      safeConf(right) - safeConf(left) ||
      left.id.localeCompare(right.id)
    );
  });
}

/** Computes aggregate confidence, AI origin, and selection counts in one pass. */
export function summarizeDreamProposals(
  proposals: readonly DreamProposal[],
  selectedIds: ReadonlySet<string>,
  minHighConfidence = HIGH_CONFIDENCE_THRESHOLD,
): DreamProposalSummaryStats {
  let aiCount = 0;
  let highConfidenceCount = 0;
  let selectedCount = 0;
  let confSum = 0;
  let confCount = 0;

  for (const proposal of proposals) {
    if (selectedIds.has(proposal.id)) {
      selectedCount += 1;
    }
    if (proposal.origin === "workers_ai") {
      aiCount += 1;
    }
    if (Number.isFinite(proposal.confidence)) {
      confSum += proposal.confidence;
      confCount += 1;
      if (proposal.confidence >= minHighConfidence) {
        highConfidenceCount += 1;
      }
    }
  }

  return {
    aiCount,
    highConfidenceCount,
    meanConfidencePct:
      confCount > 0 ? Math.round((confSum / confCount) * 100) : 0,
    selectedCount,
    total: proposals.length,
  };
}

/** Formats a Markdown audit summary for a Dream run's pending proposals. */
export function buildDreamRunAuditMarkdown(
  run: DreamRun,
  labels: Readonly<Record<DreamProposalKind, string>>,
): string {
  const pending = run.proposals.filter((item) => item.status === "pending");
  const stats = summarizeDreamProposals(pending, new Set());
  const lines = [
    `# Dream Run Audit (\`${run.id}\`)`,
    "",
    `- Created: ${run.createdAt.slice(0, 16).replace("T", " ")} UTC`,
    `- Mode: ${run.nonDestructive ? "Non-destructive marks" : "Rewrite memories"}${run.aiUsed ? " (Workers AI)" : ""}`,
    `- Analyzed memories: ${run.analyzedMemoryCount}`,
    `- Pending proposals: ${stats.total} (mean confidence ${stats.meanConfidencePct}%, ${stats.highConfidenceCount} >= 80%, ${stats.aiCount} AI-synthesized)`,
    "",
  ];

  for (const proposal of pending) {
    const label = labels[proposal.kind] ?? proposal.kind;
    const pct = Math.round(
      (Number.isFinite(proposal.confidence) ? proposal.confidence : 0) * 100,
    );
    const links = getProposalMemoryLinks(proposal)
      .map((item) => `${item.role}: \`${item.id}\``)
      .join(", ");
    const rationale = getProposalRationale(
      proposal,
      Boolean(run.nonDestructive),
    );
    lines.push(`- **[${label} · ${pct}%]** ${proposal.summary}`);
    if (links) {
      lines.push(`  - Memories: ${links}`);
    }
    if (rationale) {
      lines.push(`  - Rationale: ${rationale}`);
    }
  }

  return `${lines.join("\n")}\n`;
}
