import type {
  DreamProposal,
  DreamProposalKind,
  DreamRun,
} from "@openmemory/client";
import { Badge, Button, Input, NativeSelect } from "@openmemory/ui";
import { Copy, Sparkles } from "lucide-react";
import { memo, useMemo, useState } from "react";
import { toast } from "sonner";
import { useLensDialogs } from "../lenses/lens-controls";
import { useActiveLens } from "../lenses/lens-queries";
import { useWorkspace } from "../workspace/workspace-context";
import {
  buildDreamRunAuditMarkdown,
  countProposalsByKind,
  DREAM_FILTER_PILL_ACTIVE,
  DREAM_FILTER_PILL_IDLE,
  type DreamProposalKindFilter,
  type DreamProposalSortMode,
  filterDreamProposals,
  getDreamProposalLabels,
  getProposalMemoryLinks,
  getProposalRationale,
  getProposalSimilarity,
  type ProposalLabels,
  selectHighConfidenceProposalIds,
  sortDreamProposals,
  summarizeDreamProposals,
} from "./dream-triage";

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

function ProposalTriageToolbar({
  activeKind,
  highConfidenceIds,
  kindCounts,
  labels,
  onKindChange,
  onQueryChange,
  onSetSelected,
  onSortChange,
  pending,
  query,
  selectedCount,
  sortMode,
  visibleIds,
}: Readonly<{
  activeKind: DreamProposalKindFilter;
  highConfidenceIds: readonly string[];
  kindCounts: ReadonlyMap<DreamProposalKind, number>;
  labels: ProposalLabels;
  onKindChange: (kind: DreamProposalKindFilter) => void;
  onQueryChange: (query: string) => void;
  onSetSelected: (opIds: readonly string[]) => void;
  onSortChange: (sortMode: DreamProposalSortMode) => void;
  pending: readonly DreamProposal[];
  query: string;
  selectedCount: number;
  sortMode: DreamProposalSortMode;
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
                activeKind === "all"
                  ? DREAM_FILTER_PILL_ACTIVE
                  : DREAM_FILTER_PILL_IDLE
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
                  className={
                    active ? DREAM_FILTER_PILL_ACTIVE : DREAM_FILTER_PILL_IDLE
                  }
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
        <NativeSelect
          aria-label="Sort proposed operations"
          className="h-7 w-auto text-xs"
          onChange={(event) =>
            onSortChange(event.target.value as DreamProposalSortMode)
          }
          value={sortMode}
        >
          <option value="default">Sort: Default</option>
          <option value="confidence_desc">Sort: Highest conf</option>
          <option value="confidence_asc">Sort: Borderline first</option>
          <option value="kind">Sort: Operation type</option>
        </NativeSelect>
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

export function ProposalReview({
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
  const [sortMode, setSortMode] = useState<DreamProposalSortMode>("default");
  const pending = useMemo(
    () => run.proposals.filter((proposal) => proposal.status === "pending"),
    [run.proposals],
  );
  const labels = getDreamProposalLabels(run);
  const selected = useMemo(() => new Set(selectedOpIds), [selectedOpIds]);
  const kindCounts = useMemo(() => countProposalsByKind(pending), [pending]);
  const summaryStats = useMemo(
    () => summarizeDreamProposals(pending, selected),
    [pending, selected],
  );
  const effectiveKind =
    kindFilter !== "all" && kindCounts.has(kindFilter) ? kindFilter : "all";
  const visibleProposals = useMemo(() => {
    const filtered = filterDreamProposals(pending, {
      kind: effectiveKind,
      query: searchQuery,
    });
    return sortDreamProposals(filtered, sortMode);
  }, [effectiveKind, pending, searchQuery, sortMode]);
  const highConfidenceIds = useMemo(
    () => selectHighConfidenceProposalIds(pending),
    [pending],
  );

  async function handleCopyAudit() {
    try {
      await navigator.clipboard.writeText(
        buildDreamRunAuditMarkdown(run, labels),
      );
      toast.success("Copied Dream run Markdown audit");
    } catch {
      toast.error("Unable to copy Dream run audit to clipboard.");
    }
  }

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
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
        <span className="tabular-nums">
          {summaryStats.total} proposed · avg conf{" "}
          <strong className="text-foreground">
            {summaryStats.meanConfidencePct}%
          </strong>{" "}
          · {summaryStats.highConfidenceCount} high conf
          {summaryStats.aiCount > 0 ? ` · ${summaryStats.aiCount} AI` : ""}
        </span>
        <Button
          className="h-6 px-2 text-[11px]"
          onClick={() => void handleCopyAudit()}
          size="sm"
          type="button"
          variant="ghost"
        >
          <Copy aria-hidden="true" className="h-3 w-3 shrink-0" />
          Copy audit
        </Button>
      </div>
      {pending.length > 1 ? (
        <ProposalTriageToolbar
          activeKind={effectiveKind}
          highConfidenceIds={highConfidenceIds}
          kindCounts={kindCounts}
          labels={labels}
          onKindChange={setKindFilter}
          onQueryChange={setSearchQuery}
          onSetSelected={onSetSelected}
          onSortChange={setSortMode}
          pending={pending}
          query={searchQuery}
          selectedCount={selectedOpIds.length}
          sortMode={sortMode}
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
