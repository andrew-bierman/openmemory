import type {
  DreamProposal,
  DreamProposalKind,
  DreamRun,
  DreamRunStatus,
} from "@openmemory/client";
import { Badge, Button, InfoTooltip, Input, Switch } from "@openmemory/ui";
import { useNavigate } from "@tanstack/react-router";
import { useMachine } from "@xstate/react";
import { Sparkles, Undo2, Wand2 } from "lucide-react";
import { memo, useCallback, useMemo, useState } from "react";
import { toast } from "sonner";
import { fromPromise } from "xstate";
import { useSafetySnapshotNotice } from "../history/snapshot-restore";
import { useLensDialogs } from "../lenses/lens-controls";
import { lensLabel } from "../lenses/lens-model";
import {
  EMPTY_LENSES,
  useActiveLens,
  useLensesQuery,
} from "../lenses/lens-queries";
import {
  DREAM_JOURNAL_PAGE_SIZE,
  useAccountQuery,
  useAwaitingData,
  useDreamRunsQuery,
  usePrefetchMemory,
  useWorkspaceInvalidation,
} from "../workspace/queries";
import { EMPTY_DREAM_RUNS } from "../workspace/query-keys";
import { useWorkspace } from "../workspace/workspace-context";
import type { BrainSearch } from "./brain-search";
import { dreamMachine, toErrorMessage } from "./dream-machine";
import {
  countProposalsByKind,
  type DreamProposalKindFilter,
  type DreamRunStatusFilter,
  filterDreamProposals,
  filterDreamRunsByStatus,
  getProposalMemoryLinks,
  getProposalRationale,
  getProposalSimilarity,
  selectHighConfidenceProposalIds,
} from "./dream-triage";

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

const FILTER_PILL_BASE =
  "cursor-pointer rounded-full border px-2 py-0.5 text-[11px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const FILTER_PILL_ACTIVE = `${FILTER_PILL_BASE} border-primary bg-muted font-semibold text-foreground`;
const FILTER_PILL_IDLE = `${FILTER_PILL_BASE} border-border bg-card font-medium text-muted-foreground hover:border-foreground/30 hover:text-foreground`;

function ProposalTriageToolbar({
  activeKind,
  highConfidenceIds,
  kindCounts,
  labels,
  onKindChange,
  onQueryChange,
  onSetSelected,
  pending,
  query,
  selectedCount,
  visibleIds,
}: Readonly<{
  activeKind: DreamProposalKindFilter;
  highConfidenceIds: readonly string[];
  kindCounts: ReadonlyMap<DreamProposalKind, number>;
  labels: ProposalLabels;
  onKindChange: (kind: DreamProposalKindFilter) => void;
  onQueryChange: (query: string) => void;
  onSetSelected: (opIds: readonly string[]) => void;
  pending: readonly DreamProposal[];
  query: string;
  selectedCount: number;
  visibleIds: readonly string[];
}>) {
  const kinds = Array.from(kindCounts.keys());
  const showSearch = pending.length >= 4;
  const isFiltered = activeKind !== "all" || query.trim().length > 0;
  const hasHighConfidenceSubset =
    highConfidenceIds.length > 0 && highConfidenceIds.length < pending.length;

  return (
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-muted/30 px-2.5 py-2">
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        {kinds.length > 1 ? (
          <div
            aria-label="Filter proposals by operation type"
            className="flex flex-wrap items-center gap-1"
            role="group"
          >
            <button
              aria-pressed={activeKind === "all"}
              className={
                activeKind === "all" ? FILTER_PILL_ACTIVE : FILTER_PILL_IDLE
              }
              onClick={() => onKindChange("all")}
              type="button"
            >
              All ({pending.length})
            </button>
            {kinds.map((kind) => {
              const active = activeKind === kind;
              return (
                <button
                  aria-pressed={active}
                  className={active ? FILTER_PILL_ACTIVE : FILTER_PILL_IDLE}
                  key={kind}
                  onClick={() => onKindChange(active ? "all" : kind)}
                  type="button"
                >
                  {labels[kind]} ({kindCounts.get(kind) ?? 0})
                </button>
              );
            })}
          </div>
        ) : null}
        {showSearch ? (
          <Input
            aria-label="Filter proposed operations"
            className="h-7 w-44 text-xs"
            onChange={(event) => onQueryChange(event.target.value)}
            placeholder="Filter proposals…"
            value={query}
          />
        ) : null}
      </div>
      <div
        aria-label="Bulk proposal selection"
        className="flex flex-wrap items-center gap-1"
        role="group"
      >
        <Button
          className="h-6 px-2 text-[11px]"
          disabled={selectedCount === pending.length}
          onClick={() => onSetSelected(pending.map((item) => item.id))}
          size="sm"
          type="button"
          variant="ghost"
        >
          Select all
        </Button>
        {isFiltered && visibleIds.length > 0 ? (
          <Button
            className="h-6 px-2 text-[11px]"
            onClick={() => onSetSelected(visibleIds)}
            size="sm"
            type="button"
            variant="ghost"
          >
            Select shown ({visibleIds.length})
          </Button>
        ) : null}
        {hasHighConfidenceSubset ? (
          <Button
            className="h-6 px-2 text-[11px]"
            onClick={() => onSetSelected(highConfidenceIds)}
            size="sm"
            type="button"
            variant="ghost"
          >
            High conf ({highConfidenceIds.length})
          </Button>
        ) : null}
        <Button
          className="h-6 px-2 text-[11px]"
          disabled={selectedCount === 0}
          onClick={() => onSetSelected([])}
          size="sm"
          type="button"
          variant="ghost"
        >
          Select none
        </Button>
      </div>
    </div>
  );
}

const ProposalItem = memo(function ProposalItem({
  checked,
  label,
  nonDestructive,
  onInspectMemory,
  onPrefetchMemory,
  onToggle,
  proposal,
}: Readonly<{
  checked: boolean;
  label: string;
  nonDestructive: boolean;
  onInspectMemory: (memoryId: string) => void;
  onPrefetchMemory: (memoryId: string) => void;
  onToggle: (opId: string) => void;
  proposal: DreamProposal;
}>) {
  const id = `dream-op-${proposal.id}`;
  const rationale = getProposalRationale(proposal, nonDestructive);
  const similarity = getProposalSimilarity(proposal);
  const memoryLinks = getProposalMemoryLinks(proposal);

  return (
    <li className="flex min-w-0 items-start gap-2.5 rounded-md border border-border bg-card px-3 py-2">
      <input
        checked={checked}
        className="mt-0.5 h-4 w-4 shrink-0 rounded border-input accent-primary"
        id={id}
        onChange={() => onToggle(proposal.id)}
        type="checkbox"
      />
      <div className="grid min-w-0 flex-1 gap-1.5 text-xs">
        <label className="grid min-w-0 cursor-pointer gap-1" htmlFor={id}>
          <span className="flex flex-wrap items-center gap-1.5">
            <Badge variant="outline">{label}</Badge>
            <span className="text-muted-foreground tabular-nums">
              {Math.round(proposal.confidence * 100)}%
            </span>
            {similarity !== null ? (
              <span className="text-muted-foreground tabular-nums">
                sim {similarity.toFixed(2)}
              </span>
            ) : null}
            {proposal.origin === "workers_ai" ? (
              <Sparkles
                aria-label="AI synthesized"
                className="h-3 w-3 shrink-0 text-muted-foreground"
              />
            ) : null}
          </span>
          <span className="break-words text-foreground">
            {proposal.summary}
          </span>
          {rationale ? (
            <span className="break-words text-[11px] text-muted-foreground">
              {rationale}
            </span>
          ) : null}
        </label>
        {memoryLinks.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1.5">
            {memoryLinks.map((link) => (
              <button
                aria-label={`Inspect ${link.role.toLowerCase()} memory ${link.id}`}
                className="inline-flex max-w-[200px] cursor-pointer items-center gap-1 rounded border border-border bg-muted/40 px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:border-foreground/30 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                key={`${link.role}:${link.id}`}
                onClick={() => onInspectMemory(link.id)}
                onFocus={() => onPrefetchMemory(link.id)}
                onMouseEnter={() => onPrefetchMemory(link.id)}
                title={`Inspect ${link.role} (${link.id})`}
                type="button"
              >
                <span className="font-medium text-foreground">{link.role}</span>
                <span className="truncate font-mono text-[10px]">
                  {link.id.slice(0, 10)}
                </span>
              </button>
            ))}
          </div>
        ) : null}
      </div>
    </li>
  );
});

function ProposalReview({
  onApply,
  onDiscard,
  onInspectMemory,
  onPrefetchMemory,
  onSetSelected,
  onToggle,
  run,
  selectedOpIds,
}: Readonly<{
  onApply: () => void;
  onDiscard: () => void;
  onInspectMemory: (memoryId: string) => void;
  onPrefetchMemory: (memoryId: string) => void;
  onSetSelected: (opIds: readonly string[]) => void;
  onToggle: (opId: string) => void;
  run: DreamRun;
  selectedOpIds: readonly string[];
}>) {
  const [kindFilter, setKindFilter] = useState<DreamProposalKindFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const pending = useMemo(
    () => run.proposals.filter((proposal) => proposal.status === "pending"),
    [run.proposals],
  );
  const labels = proposalLabels(run);
  const selected = useMemo(() => new Set(selectedOpIds), [selectedOpIds]);
  const kindCounts = useMemo(() => countProposalsByKind(pending), [pending]);
  const effectiveKind =
    kindFilter !== "all" && kindCounts.has(kindFilter) ? kindFilter : "all";
  const visibleProposals = useMemo(
    () =>
      filterDreamProposals(pending, {
        kind: effectiveKind,
        query: searchQuery,
      }),
    [effectiveKind, pending, searchQuery],
  );
  const highConfidenceIds = useMemo(
    () => selectHighConfidenceProposalIds(pending),
    [pending],
  );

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
      {pending.length > 1 ? (
        <ProposalTriageToolbar
          activeKind={effectiveKind}
          highConfidenceIds={highConfidenceIds}
          kindCounts={kindCounts}
          labels={labels}
          onKindChange={setKindFilter}
          onQueryChange={setSearchQuery}
          onSetSelected={onSetSelected}
          pending={pending}
          query={searchQuery}
          selectedCount={selectedOpIds.length}
          visibleIds={visibleProposals.map((item) => item.id)}
        />
      ) : null}
      {visibleProposals.length === 0 ? (
        <p className="m-0 rounded-md border border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
          No proposed operations match this filter.
        </p>
      ) : (
        <ul className="m-0 grid list-none gap-1.5 p-0">
          {visibleProposals.map((proposal) => (
            <ProposalItem
              checked={selected.has(proposal.id)}
              key={proposal.id}
              label={labels[proposal.kind]}
              nonDestructive={Boolean(run.nonDestructive)}
              onInspectMemory={onInspectMemory}
              onPrefetchMemory={onPrefetchMemory}
              onToggle={onToggle}
              proposal={proposal}
            />
          ))}
        </ul>
      )}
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

const DreamRunRow = memo(function DreamRunRow({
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
          <Undo2 aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
          Undo
        </Button>
      ) : null}
    </li>
  );
});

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
  const [statusFilter, setStatusFilter] = useState<DreamRunStatusFilter>("all");
  const [limit, setLimit] = useState(DREAM_JOURNAL_PAGE_SIZE);
  const viewedLens = showsAll ? null : lensId;
  const runsQuery = useDreamRunsQuery(viewedLens, limit);
  const lenses = useLensesQuery().data ?? EMPTY_LENSES;
  const lensNameById = useMemo(
    () => new Map(lenses.map((item) => [item.id, lensLabel(item)])),
    [lenses],
  );
  const isAwaiting = useAwaitingData()(runsQuery);
  const runs = runsQuery.data ?? EMPTY_DREAM_RUNS;
  const statusCounts = useMemo(() => {
    const counts = new Map<DreamRunStatus, number>();
    for (const run of runs) {
      counts.set(run.status, (counts.get(run.status) ?? 0) + 1);
    }
    return counts;
  }, [runs]);
  const effectiveStatus =
    statusFilter !== "all" && statusCounts.has(statusFilter)
      ? statusFilter
      : "all";
  const visibleRuns = useMemo(
    () => filterDreamRunsByStatus(runs, effectiveStatus),
    [effectiveStatus, runs],
  );
  // A full page means older runs may exist; grow the limit to show them.
  const hasMore = runs.length >= limit || runsQuery.isPlaceholderData;
  return (
    <section aria-label="Dream Journal" className="flex min-w-0 flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h4 className="m-0 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Dream Journal
          </h4>
          {statusCounts.size > 1 ? (
            <div
              aria-label="Filter dream runs by status"
              className="flex flex-wrap items-center gap-1"
              role="group"
            >
              <button
                aria-pressed={effectiveStatus === "all"}
                className={
                  effectiveStatus === "all"
                    ? FILTER_PILL_ACTIVE
                    : FILTER_PILL_IDLE
                }
                onClick={() => setStatusFilter("all")}
                type="button"
              >
                All ({runs.length})
              </button>
              {Array.from(statusCounts, ([status, count]) => {
                const active = effectiveStatus === status;
                return (
                  <button
                    aria-pressed={active}
                    className={active ? FILTER_PILL_ACTIVE : FILTER_PILL_IDLE}
                    key={status}
                    onClick={() => setStatusFilter(active ? "all" : status)}
                    type="button"
                  >
                    {RUN_STATUS_LABELS[status]} ({count})
                  </button>
                );
              })}
            </div>
          ) : null}
        </div>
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
      {visibleRuns.length === 0 ? (
        <p className="m-0 text-xs text-muted-foreground">
          {emptyJournalText({
            isAwaiting,
            isError: runsQuery.isError,
            isLens: viewedLens !== null,
          })}
        </p>
      ) : (
        <ul className="m-0 grid list-none gap-1.5 p-0">
          {visibleRuns.map((run) => (
            <DreamRunRow
              busy={busy}
              key={run.id}
              lensName={
                run.lens ? (lensNameById.get(run.lens) ?? run.lens) : null
              }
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
  onInspectMemory,
  onPrefetchMemory,
  send,
  snapshot,
}: Readonly<{
  onInspectMemory: (memoryId: string) => void;
  onPrefetchMemory: (memoryId: string) => void;
  send: DreamSend;
  snapshot: DreamSnapshot;
}>) {
  const { activeRun, error, lastResult, selectedOpIds } = snapshot.context;
  const handleToggle = useCallback(
    (opId: string) => send({ opId, type: "TOGGLE_OP" }),
    [send],
  );
  const handleSetSelected = useCallback(
    (opIds: readonly string[]) => send({ opIds, type: "SET_SELECTED_OPS" }),
    [send],
  );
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
        key={activeRun.id}
        onApply={() => send({ type: "APPLY" })}
        onDiscard={() => send({ type: "DISCARD" })}
        onInspectMemory={onInspectMemory}
        onPrefetchMemory={onPrefetchMemory}
        onSetSelected={handleSetSelected}
        onToggle={handleToggle}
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
  const navigate = useNavigate();
  const prefetchMemory = usePrefetchMemory();
  const plan = useAccountQuery().data?.plan;
  const aiAllowed = usesLocalTenant || plan === "pro";
  const [snapshot, send] = useDreamMachine();
  const busy = isDreamBusy(snapshot);
  const handleInspectMemory = useCallback(
    (memoryId: string) => {
      void navigate({
        params: { memoryId },
        resetScroll: false,
        search: (previous: BrainSearch) => previous,
        to: "/brain/$memoryId",
      });
    },
    [navigate],
  );
  const handleRevertRun = useCallback(
    (runId: string) => send({ runId, type: "REVERT" }),
    [send],
  );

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
            <Wand2 aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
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
      <DreamStage
        onInspectMemory={handleInspectMemory}
        onPrefetchMemory={prefetchMemory}
        send={send}
        snapshot={snapshot}
      />
      <DreamJournal
        // The machine takes no undo while a review is open.
        busy={busy || snapshot.matches("reviewing")}
        onRevert={handleRevertRun}
      />
    </section>
  );
}
