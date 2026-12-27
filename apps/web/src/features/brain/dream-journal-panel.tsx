import type {
  DreamProposal,
  DreamRun,
  DreamRunStatus,
} from "@openmemory/client";
import { Badge, Button, InfoTooltip, Switch } from "@openmemory/ui";
import { useMachine } from "@xstate/react";
import { Sparkles, Undo2, Wand2 } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { fromPromise } from "xstate";
import { useLensDialogs } from "../lenses/lens-controls";
import { lensLabel } from "../lenses/lens-model";
import {
  EMPTY_LENSES,
  useActiveLens,
  useLensesQuery,
} from "../lenses/lens-queries";
import { useSafetySnapshotNotice } from "../history/snapshot-restore";
import { EMPTY_DREAM_RUNS } from "../workspace/query-keys";
import {
  useAccountQuery,
  DREAM_JOURNAL_PAGE_SIZE,
  useAwaitingData,
  useDreamRunsQuery,
  useWorkspaceInvalidation,
} from "../workspace/queries";
import { useWorkspace } from "../workspace/workspace-context";
import { dreamMachine, toErrorMessage } from "./dream-machine";

type ProposalLabels = Record<DreamProposal["kind"], string>;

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

function proposalLabels(run: DreamRun): ProposalLabels {
  if (!run.nonDestructive) {
    return REWRITE_LABELS;
  }
  return run.lens ? LENS_LABELS : MARK_LABELS;
}

const RUN_STATUS_LABELS: Record<DreamRunStatus, string> = {
  applied: "applied",
  partial: "partially applied",
  pending: "proposed",
  rejected: "rejected",
  reverted: "reverted",
};

const AI_LOCKED_HINT = "Pro AI synthesis uses Workers AI. Upgrade to Pro.";

function formatRunTime(iso: string): string {
  // Deterministic (locale-free) so server and client markup always agree.
  return iso.slice(0, 16).replace("T", " ");
}

function isRevertible(run: DreamRun): boolean {
  return run.status === "applied" || run.status === "partial";
}

/** A panel that is gone has no inline alert, so a toast reports the failure. */
async function reportIfGone<T>(
  signal: AbortSignal,
  failure: string,
  request: Promise<T>,
): Promise<T> {
  try {
    return await request;
  } catch (caught) {
    if (signal.aborted) {
      toast.error(`${failure}: ${toErrorMessage(caught)}`);
    }
    throw caught;
  }
}

/** Dream actors bound to the workspace API, refreshing caches on success. */
function useDreamMachine() {
  const { api, lensId } = useWorkspace();
  const { invalidateMemoryGraph } = useWorkspaceInvalidation();
  const notify = useSafetySnapshotNotice();
  const machine = useMemo(
    () =>
      dreamMachine.provide({
        actors: {
          analyze: fromPromise(async ({ input }) => {
            const run = await api.analyzeDream({
              lens: input.lens ?? undefined,
              nonDestructive: input.nonDestructive,
              useAi: input.useAi,
            });
            // Suggestions alone already change what a consolidated lens shows.
            void invalidateMemoryGraph();
            return run;
          }),
          apply: fromPromise(async ({ input, signal }) => {
            const result = await reportIfGone(
              signal,
              "Applying the dream run failed",
              api.applyDreamRun(input.runId, {
                proposalIds: input.proposalIds,
              }),
            );
            await invalidateMemoryGraph();
            notify(
              `Applied ${result.appliedProposalIds.length} graph operations`,
              result,
            );
            return result;
          }),
          revert: fromPromise(async ({ input, signal }) => {
            const result = await reportIfGone(
              signal,
              "Undoing the dream run failed",
              api.revertDreamRun(input.runId),
            );
            await invalidateMemoryGraph();
            toast.success("Dream run reverted");
            return result;
          }),
        },
      }),
    [api, invalidateMemoryGraph, notify],
  );
  return useMachine(machine, { input: { lens: lensId, useAi: false } });
}

function AiSynthesisToggle({
  allowed,
  checked,
  onChange,
}: Readonly<{
  allowed: boolean;
  checked: boolean;
  onChange: (value: boolean) => void;
}>) {
  const toggle = (
    <span className="inline-flex items-center gap-2">
      <Switch
        aria-label="Pro AI synthesis"
        checked={allowed ? checked : false}
        disabled={!allowed}
        id="dreamUseAi"
        onCheckedChange={onChange}
      />
      <label
        className="text-xs font-medium text-muted-foreground"
        htmlFor="dreamUseAi"
      >
        Pro AI synthesis
      </label>
    </span>
  );
  return allowed ? (
    toggle
  ) : (
    <span className="inline-flex items-center gap-1">
      {toggle}
      <InfoTooltip content={AI_LOCKED_HINT} label="Pro AI synthesis locked" />
    </span>
  );
}

/** Says what applying this run does, and where its marks can be seen. */
function RunEffect({ run }: Readonly<{ run: DreamRun }>) {
  const { openDialog } = useLensDialogs();
  const { sandboxId } = useWorkspace();
  const { lens } = useActiveLens();
  if (!run.nonDestructive) {
    return (
      <p className="m-0 text-xs text-foreground">
        Applying rewrites stored memories: duplicates are merged and outdated
        ones superseded. Undo puts them back
        {sandboxId === null ? ", and a safety snapshot is taken first." : "."}
      </p>
    );
  }
  const marks = run.proposals.some(
    ({ kind }) => kind === "merge_duplicate" || kind === "supersede_outdated",
  );
  if (!marks) {
    return null;
  }
  if (lens?.consolidated) {
    return (
      <p className="m-0 text-xs text-muted-foreground">
        This lens already hides these suggestions until the next analysis. Apply
        to keep them hidden. Every memory stays stored as it is.
      </p>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
      <span className="min-w-0 flex-1 basis-56">
        {lens
          ? "This lens still shows redundant memories, so hiding has no effect yet."
          : "Marks have no visible effect here. A lens that hides redundant memories uses them."}
      </span>
      <Button
        onClick={() =>
          openDialog(
            lens
              ? { kind: "edit", lens }
              : { consolidated: true, kind: "create" },
          )
        }
        size="sm"
        type="button"
        variant="outline"
      >
        {lens ? "Change this lens" : "Make such a lens"}
      </Button>
    </div>
  );
}

function ProposalReview({
  onApply,
  onDiscard,
  onToggle,
  run,
  selectedOpIds,
}: Readonly<{
  onApply: () => void;
  onDiscard: () => void;
  onToggle: (opId: string) => void;
  run: DreamRun;
  selectedOpIds: readonly string[];
}>) {
  const pending = run.proposals.filter(
    (proposal) => proposal.status === "pending",
  );
  const labels = proposalLabels(run);
  const selected = new Set(selectedOpIds);
  if (pending.length === 0) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
        <span>
          Graph is already tidy — {run.analyzedMemoryCount} memories analyzed.
        </span>
        <Button onClick={onDiscard} size="sm" type="button" variant="ghost">
          Dismiss
        </Button>
      </div>
    );
  }
  return (
    <section
      aria-label="Proposed graph operations"
      className="flex min-w-0 flex-col gap-2"
    >
      <RunEffect run={run} />
      <ul className="m-0 grid list-none gap-1.5 p-0">
        {pending.map((proposal) => {
          const id = `dream-op-${proposal.id}`;
          return (
            <li
              className="flex min-w-0 items-start gap-2.5 rounded-md border border-border bg-card px-3 py-2"
              key={proposal.id}
            >
              <input
                checked={selected.has(proposal.id)}
                className="mt-0.5 h-4 w-4 shrink-0 rounded border-input accent-primary"
                id={id}
                onChange={() => onToggle(proposal.id)}
                type="checkbox"
              />
              <label className="grid min-w-0 gap-1 text-xs" htmlFor={id}>
                <span className="flex flex-wrap items-center gap-1.5">
                  <Badge variant="outline">{labels[proposal.kind]}</Badge>
                  <span className="text-muted-foreground tabular-nums">
                    {Math.round(proposal.confidence * 100)}%
                  </span>
                  {proposal.origin === "workers_ai" ? (
                    <Sparkles
                      aria-label="AI synthesized"
                      className="h-3 w-3 text-muted-foreground"
                    />
                  ) : null}
                </span>
                <span className="break-words text-foreground">
                  {proposal.summary}
                </span>
              </label>
            </li>
          );
        })}
      </ul>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          disabled={selectedOpIds.length === 0}
          onClick={onApply}
          size="sm"
          type="button"
        >
          Apply selected ({selectedOpIds.length})
        </Button>
        <Button onClick={onDiscard} size="sm" type="button" variant="ghost">
          {run.nonDestructive ? "Close" : "Discard"}
        </Button>
      </div>
    </section>
  );
}

function DreamRunRow({
  busy,
  lensName,
  onRevert,
  run,
}: Readonly<{
  busy: boolean;
  lensName: string | null;
  onRevert: (runId: string) => void;
  run: DreamRun;
}>) {
  return (
    <li className="flex min-w-0 flex-wrap items-center gap-2 rounded-md border border-border bg-card px-3 py-1.5 text-xs">
      <Badge variant={run.status === "applied" ? "default" : "secondary"}>
        {RUN_STATUS_LABELS[run.status]}
      </Badge>
      <span className="font-mono text-muted-foreground">
        {formatRunTime(run.createdAt)}
      </span>
      <span className="min-w-0 text-muted-foreground">
        {run.summary.total} ops · {run.summary.applied} applied
        {run.aiUsed ? " · AI" : ""}
        {lensName ? ` · in lens ${lensName}` : ""}
        {run.nonDestructive ? "" : " · rewrites memories"}
      </span>
      {isRevertible(run) ? (
        <Button
          className="ml-auto"
          disabled={busy}
          onClick={() => onRevert(run.id)}
          size="sm"
          type="button"
          variant="outline"
        >
          <Undo2 aria-hidden="true" />
          Undo
        </Button>
      ) : null}
    </li>
  );
}

function emptyJournalText({
  isAwaiting,
  isError,
  isLens,
}: Readonly<{ isAwaiting: boolean; isError: boolean; isLens: boolean }>) {
  if (isAwaiting) {
    return "Loading dream runs…";
  }
  if (isError) {
    return "Dream runs unavailable.";
  }
  return isLens ? "No dream runs in this lens yet." : "No dream runs yet.";
}

function DreamJournal({
  busy,
  onRevert,
}: Readonly<{ busy: boolean; onRevert: (runId: string) => void }>) {
  const { lensId } = useWorkspace();
  const [showsAll, setShowsAll] = useState(false);
  const [limit, setLimit] = useState(DREAM_JOURNAL_PAGE_SIZE);
  const viewedLens = showsAll ? null : lensId;
  const runsQuery = useDreamRunsQuery(viewedLens, limit);
  const lenses = useLensesQuery().data ?? EMPTY_LENSES;
  const lensName = (id: string) => {
    const lens = lenses.find((item) => item.id === id);
    return lens ? lensLabel(lens) : id;
  };
  const isAwaiting = useAwaitingData()(runsQuery);
  const runs = runsQuery.data ?? EMPTY_DREAM_RUNS;
  // A full page means older runs may exist; grow the limit to show them.
  const hasMore = runs.length >= limit || runsQuery.isPlaceholderData;
  return (
    <section aria-label="Dream Journal" className="flex min-w-0 flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="m-0 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          Dream Journal
        </h4>
        {lensId === null ? null : (
          <span className="inline-flex items-center gap-2">
            <Switch
              checked={showsAll}
              id="dreamAllRuns"
              onCheckedChange={setShowsAll}
            />
            <label
              className="text-xs font-medium text-muted-foreground"
              htmlFor="dreamAllRuns"
            >
              Show runs outside this lens
            </label>
          </span>
        )}
      </div>
      {runs.length === 0 ? (
        <p className="m-0 text-xs text-muted-foreground">
          {emptyJournalText({
            isAwaiting,
            isError: runsQuery.isError,
            isLens: viewedLens !== null,
          })}
        </p>
      ) : (
        <ul className="m-0 grid list-none gap-1.5 p-0">
          {runs.map((run) => (
            <DreamRunRow
              busy={busy}
              key={run.id}
              lensName={run.lens ? lensName(run.lens) : null}
              onRevert={onRevert}
              run={run}
            />
          ))}
        </ul>
      )}
      {hasMore ? (
        <Button
          className="h-10 w-full sm:h-8 sm:w-fit"
          disabled={runsQuery.isFetching}
          onClick={() =>
            setLimit((current) => current + DREAM_JOURNAL_PAGE_SIZE)
          }
          size="sm"
          type="button"
          variant="outline"
        >
          {runsQuery.isFetching ? "Loading…" : "Show more runs"}
        </Button>
      ) : null}
    </section>
  );
}

type DreamSnapshot = ReturnType<typeof useDreamMachine>[0];
type DreamSend = ReturnType<typeof useDreamMachine>[1];

const BUSY_STATUS = {
  analyzing: "Looking for overlaps…",
  applying: "Applying operations…",
  reverting: "Reverting run…",
} as const;

function dreamStatusText(snapshot: DreamSnapshot): string {
  for (const [state, text] of Object.entries(BUSY_STATUS)) {
    if (snapshot.matches(state as keyof typeof BUSY_STATUS)) {
      return text;
    }
  }
  const { lastResult } = snapshot.context;
  if (
    snapshot.matches("idle") &&
    lastResult &&
    "revertedProposalIds" in lastResult
  ) {
    return `Reverted ${lastResult.revertedProposalIds.length} operations`;
  }
  return "";
}

function isDreamBusy(snapshot: DreamSnapshot): boolean {
  return Object.keys(BUSY_STATUS).some((state) =>
    snapshot.matches(state as keyof typeof BUSY_STATUS),
  );
}

function DreamError({
  message,
  onDismiss,
}: Readonly<{ message: string; onDismiss: () => void }>) {
  return (
    <div
      className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-destructive/40 px-3 py-2 text-xs text-destructive"
      role="alert"
    >
      <span>{message}</span>
      <Button onClick={onDismiss} size="sm" type="button" variant="ghost">
        Dismiss
      </Button>
    </div>
  );
}

function AppliedSummary({
  appliedCount,
  onDone,
  onUndo,
}: Readonly<{ appliedCount: number; onDone: () => void; onUndo: () => void }>) {
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-muted/40 px-3 py-2 text-xs">
      <span className="text-foreground">
        Applied {appliedCount} operations.
      </span>
      <Button onClick={onUndo} size="sm" type="button" variant="outline">
        <Undo2 aria-hidden="true" />
        Undo
      </Button>
      <Button onClick={onDone} size="sm" type="button" variant="ghost">
        Done
      </Button>
    </div>
  );
}

/** Review / applied / error body driven by the current machine state. */
function DreamStage({
  send,
  snapshot,
}: Readonly<{ send: DreamSend; snapshot: DreamSnapshot }>) {
  const { activeRun, error, lastResult, selectedOpIds } = snapshot.context;
  if (error) {
    return (
      <DreamError message={error} onDismiss={() => send({ type: "RESET" })} />
    );
  }
  if (!activeRun) {
    return null;
  }
  if (snapshot.matches("reviewing")) {
    return (
      <ProposalReview
        onApply={() => send({ type: "APPLY" })}
        onDiscard={() => send({ type: "DISCARD" })}
        onToggle={(opId) => send({ opId, type: "TOGGLE_OP" })}
        run={activeRun}
        selectedOpIds={selectedOpIds}
      />
    );
  }
  if (snapshot.matches("applied")) {
    return (
      <AppliedSummary
        appliedCount={
          lastResult && "appliedProposalIds" in lastResult
            ? lastResult.appliedProposalIds.length
            : 0
        }
        onDone={() => send({ type: "RESET" })}
        onUndo={() => send({ runId: activeRun.id, type: "REVERT" })}
      />
    );
  }
  return null;
}

/**
 * Dreaming / Graph-Weaver: analyze the graph, or the active lens, for overlaps,
 * review the proposed operations, apply a selection, and undo any applied run
 * from the Dream Journal.
 */
export function DreamJournalPanel() {
  const { readScope } = useWorkspace();
  // A run belongs to the view it was made in, so another view starts afresh.
  return <DreamWorkbench key={JSON.stringify(readScope)} />;
}

function DreamWorkbench() {
  const { lensId, usesLocalTenant } = useWorkspace();
  const plan = useAccountQuery().data?.plan;
  const aiAllowed = usesLocalTenant || plan === "pro";
  const [snapshot, send] = useDreamMachine();
  const busy = isDreamBusy(snapshot);

  return (
    <section
      aria-label="Dreaming / Graph-Weaver"
      className="flex min-w-0 flex-col gap-3 rounded-lg border border-border bg-card p-3.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h3 className="m-0 text-sm font-semibold tracking-tight text-foreground">
            Dreaming / Graph-Weaver
          </h3>
          <InfoTooltip
            content="Finds duplicates, outdated facts and missing links. Find overlaps never changes a stored memory, and every applied run can be undone."
            label="About Dreaming"
          />
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <AiSynthesisToggle
            allowed={aiAllowed}
            checked={snapshot.context.useAi}
            onChange={(value) => send({ type: "SET_USE_AI", value })}
          />
          <Button
            disabled={busy}
            onClick={() => send({ nonDestructive: true, type: "ANALYZE" })}
            size="sm"
            type="button"
          >
            <Wand2 aria-hidden="true" />
            Find overlaps
          </Button>
          {lensId === null ? (
            <Button
              disabled={busy}
              onClick={() => send({ nonDestructive: false, type: "ANALYZE" })}
              size="sm"
              type="button"
              variant="outline"
            >
              Rewrite memories
            </Button>
          ) : null}
        </div>
      </div>
      <p
        aria-live="polite"
        className="m-0 text-xs text-muted-foreground empty:hidden"
        role="status"
      >
        {dreamStatusText(snapshot)}
      </p>
      <DreamStage send={send} snapshot={snapshot} />
      <DreamJournal
        // The machine takes no undo while a review is open.
        busy={busy || snapshot.matches("reviewing")}
        onRevert={(runId) => send({ runId, type: "REVERT" })}
      />
    </section>
  );
}
