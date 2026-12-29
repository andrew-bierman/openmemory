import type { Api, DreamRun } from "./ingest/index";
import { printable } from "./ingest/errors";
import { CliError } from "./types";

export const DREAM_ACTIONS = ["analyze", "runs", "apply", "revert"] as const;
export type DreamAction = (typeof DREAM_ACTIONS)[number];

export type DreamOptions = {
  runId?: string;
  lens?: string;
  proposalIds?: string[];
  maxProposals?: number;
  limit?: number;
  useAi?: boolean;
  dryRun?: boolean;
};

type DreamOutput = { data: unknown; text: string };

const scopeOf = (run: DreamRun) =>
  run.lens === undefined ? "all memories" : `lens ${printable(run.lens, 64)}`;

const proposalLines = (proposals: DreamRun["proposals"]) =>
  proposals.map(
    ({ id, kind, summary }) =>
      `  ${printable(id, 80)}  ${printable(kind, 40)}: ${printable(summary)}`,
  );

/** Runs one `openmemory dream` action. Never retires or rewrites a memory. */
export async function runDream(
  api: Api,
  action: DreamAction,
  options: DreamOptions,
): Promise<DreamOutput> {
  if (action === "analyze") {
    const run = await api.analyzeDream({
      lens: options.lens,
      maxProposals: options.maxProposals,
      useAi: options.useAi,
    });
    const found = `${run.analyzedMemoryCount} memories analyzed in ${scopeOf(run)}`;
    return {
      data: run,
      text: run.proposals.length
        ? [
            `${found}, ${run.proposals.length} proposals. Nothing was applied.`,
            ...proposalLines(run.proposals),
            `To apply them, run: openmemory dream apply ${printable(run.id, 80)}`,
          ].join("\n")
        : `${found}. Nothing to propose.`,
    };
  }

  if (action === "runs") {
    const runs = await api.listDreams({
      lens: options.lens,
      limit: options.limit,
    });
    return {
      data: runs,
      text: runs.length
        ? runs
            .map(
              (run) =>
                `${printable(run.id, 80)}  ${printable(run.createdAt, 40)}  ${printable(run.status, 40)}  ${run.proposals.length} proposals  ${scopeOf(run)}`,
            )
            .join("\n")
        : "No dream runs.",
    };
  }

  const runId = options.runId?.trim();
  if (!runId) {
    throw new CliError("Dream run id is required.");
  }
  const run = await api.getDream(runId);
  if (options.lens !== undefined && run.lens !== options.lens) {
    throw new CliError(
      `${printable(run.id, 80)} covers ${scopeOf(run)}, not lens ${printable(options.lens, 64)}.`,
    );
  }
  if (!run.nonDestructive) {
    throw new CliError(
      `${printable(run.id, 80)} rewrites memories, so it can only be applied or reverted in the dashboard.`,
    );
  }
  const wanted = options.proposalIds && new Set(options.proposalIds);
  const targets = run.proposals.filter(
    ({ id, status }) =>
      status === (action === "apply" ? "pending" : "applied") &&
      (!wanted || wanted.has(id)),
  );
  const unmatched = [...(wanted ?? [])].filter(
    (id) => !targets.some((target) => target.id === id),
  );
  if (unmatched.length) {
    throw new CliError(
      `Not ${action === "apply" ? "a pending" : "an applied"} proposal of this run: ${printable(unmatched.join(", "))}`,
    );
  }
  if (options.dryRun) {
    return {
      data: { dryRun: true, runId: run.id, action, proposals: targets },
      text: [
        `Dry run: ${targets.length} proposals to ${action} in ${scopeOf(run)}.`,
        ...proposalLines(targets),
      ].join("\n"),
    };
  }

  if (action === "apply") {
    const result = await api.applyDream(run.id, options.proposalIds);
    const applied = result.appliedProposalIds.length;
    const refused = targets.length - applied;
    return {
      data: result,
      text: [
        `Applied ${applied} of ${targets.length} proposals in ${scopeOf(run)}; ${result.createdMemoryIds.length} memories distilled. Existing memories were not changed.`,
        ...(refused > 0
          ? [`${refused} no longer fit the graph and were rejected.`]
          : []),
        ...(applied > 0
          ? [`To undo, run: openmemory dream revert ${printable(run.id, 80)}`]
          : []),
      ].join("\n"),
    };
  }
  const result = await api.revertDream(run.id);
  return {
    data: result,
    text: `Reverted ${result.revertedProposalIds.length} proposals in ${scopeOf(run)}.`,
  };
}
