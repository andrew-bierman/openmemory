import type { Lens, LensHidden, Memory } from "@openmemory/client";
import { Badge, Button, Input, Label } from "@openmemory/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Columns2 } from "lucide-react";
import { type FormEvent, memo, useCallback, useMemo, useState } from "react";
import { formatError } from "../../lib/format";
import { useMemoryLabConfig } from "../../memory-lab-store";
import type { BrainSearch } from "../brain/brain-search";
import {
  isRecallLimitError,
  RECALL_LIMIT_MESSAGE,
} from "../memories/recall-model";
import { LIVE_QUERY } from "../workspace/live-queries";
import { usePrefetchMemory } from "../workspace/queries";
import { workspaceKeys } from "../workspace/query-keys";
import { useWorkspace } from "../workspace/workspace-context";
import {
  countHiddenByReason,
  filterHiddenItems,
  getRankDeltaLabel,
  type HiddenReasonFilter,
  summarizeLensComparison,
} from "./compare-model";
import { useLensDialogs } from "./lens-controls";
import { lensLabel } from "./lens-model";

const QUESTION_MAX = 4_000;
const EMPTY_HIDDEN_ITEMS: LensHidden["items"] = [];

const HIDDEN_REASONS: Record<LensHidden["items"][number]["reason"], string> = {
  distilled: "Part of a procedure",
  duplicate: "Duplicate",
  outdated: "Outdated",
};

const REASON_PILL_BASE =
  "cursor-pointer rounded-full border px-2 py-0.5 text-[11px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const REASON_PILL_ACTIVE = `${REASON_PILL_BASE} border-primary bg-muted font-semibold text-foreground`;
const REASON_PILL_IDLE = `${REASON_PILL_BASE} border-border bg-card font-medium text-muted-foreground hover:border-foreground/30 hover:text-foreground`;

/** One side of the comparison, in rank order. */
const ResultColumn = memo(function ResultColumn({
  label,
  memories,
  onInspect,
  onPrefetch,
  onlyHere,
  otherRankById,
}: Readonly<{
  label: string;
  memories: Memory[];
  onInspect: (memoryId: string) => void;
  onPrefetch: (memoryId: string) => void;
  onlyHere: string;
  otherRankById: ReadonlyMap<string, number>;
}>) {
  return (
    <section aria-label={label} className="grid min-w-0 content-start gap-2">
      <h4 className="m-0 truncate text-xs font-semibold text-foreground">
        {label} ({memories.length})
      </h4>
      {memories.length === 0 ? (
        <p className="m-0 text-xs text-muted-foreground">Nothing recalled.</p>
      ) : (
        <ol className="m-0 grid list-none gap-1.5 p-0">
          {memories.map((memory, index) => {
            const rank = index + 1;
            const isUnique = !otherRankById.has(memory.id);
            const delta = isUnique
              ? null
              : getRankDeltaLabel(memory.id, rank, otherRankById);
            return (
              <li
                className="rounded-md border border-border bg-card text-xs"
                key={memory.id}
              >
                <button
                  className="flex w-full min-w-0 cursor-pointer gap-2 rounded-md px-3 py-2 text-left transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  onClick={() => onInspect(memory.id)}
                  onFocus={() => onPrefetch(memory.id)}
                  onMouseEnter={() => onPrefetch(memory.id)}
                  type="button"
                >
                  <span className="shrink-0 text-muted-foreground tabular-nums">
                    {rank}
                  </span>
                  <span className="grid min-w-0 flex-1 justify-items-start gap-1">
                    <span className="wrap-anywhere text-foreground">
                      {memory.content}
                    </span>
                    <span className="flex flex-wrap items-center gap-1.5">
                      {isUnique ? (
                        <Badge variant="secondary">{onlyHere}</Badge>
                      ) : null}
                      {delta ? (
                        <Badge className="tabular-nums" variant="outline">
                          {delta}
                        </Badge>
                      ) : null}
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
});

function useCompare(lens: Lens) {
  const { api } = useWorkspace();
  const queryClient = useQueryClient();
  const limit = useMemoryLabConfig().config.retrieval.resultLimit;
  return useMutation({
    mutationFn: async (question: string) => {
      const options = { includeProfile: false, limit };
      const [all, inLens] = await Promise.all([
        api.getContext(question, options),
        api.getContext(question, { ...options, lens: lens.id }),
      ]);
      return { all: all.memories, inLens: inLens.memories, question };
    },
    // Settings shows the recalls left today; even a failed pair may use one.
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: ["openmemory", "account"] }),
  });
}

function CompareResults({
  all,
  inLens,
  lens,
  onInspect,
  onPrefetch,
  question,
}: Readonly<{
  all: Memory[];
  inLens: Memory[];
  lens: Lens;
  onInspect: (memoryId: string) => void;
  onPrefetch: (memoryId: string) => void;
  question: string;
}>) {
  const summary = useMemo(
    () => summarizeLensComparison(all, inLens),
    [all, inLens],
  );
  return (
    <div className="grid min-w-0 gap-2" data-testid="compare-results">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <p className="m-0 wrap-anywhere">Recalled for “{question}”</p>
        <span className="tabular-nums">
          {summary.sharedCount} shared · {summary.onlyAllCount} only in all ·{" "}
          {summary.onlyLensCount} only in lens ({summary.overlapPercent}%
          overlap)
        </span>
      </div>
      <div className="grid min-w-0 gap-3 md:grid-cols-2">
        <ResultColumn
          label="All memories"
          memories={all}
          onInspect={onInspect}
          onPrefetch={onPrefetch}
          onlyHere="Only in all memories"
          otherRankById={summary.lensRankById}
        />
        <ResultColumn
          label={lensLabel(lens)}
          memories={inLens}
          onInspect={onInspect}
          onPrefetch={onPrefetch}
          onlyHere="Only in the lens"
          otherRankById={summary.allRankById}
        />
      </div>
    </div>
  );
}

const HiddenMemoryItem = memo(function HiddenMemoryItem({
  item,
  onInspect,
  onPrefetch,
}: Readonly<{
  item: LensHidden["items"][number];
  onInspect: (memoryId: string) => void;
  onPrefetch: (memoryId: string) => void;
}>) {
  const { memory, reason, standIn } = item;
  return (
    <li className="grid min-w-0 justify-items-start gap-1 rounded-md border border-border bg-card px-3 py-2 text-xs">
      <Badge variant="outline">{HIDDEN_REASONS[reason]}</Badge>
      <button
        className="min-w-0 cursor-pointer border-0 bg-transparent p-0 text-left wrap-anywhere text-foreground transition-colors hover:text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        onClick={() => onInspect(memory.id)}
        onFocus={() => onPrefetch(memory.id)}
        onMouseEnter={() => onPrefetch(memory.id)}
        type="button"
      >
        {memory.content}
      </button>
      <button
        className="min-w-0 cursor-pointer border-0 bg-transparent p-0 text-left wrap-anywhere text-muted-foreground transition-colors hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        onClick={() => onInspect(standIn.id)}
        onFocus={() => onPrefetch(standIn.id)}
        onMouseEnter={() => onPrefetch(standIn.id)}
        type="button"
      >
        Shown instead: {standIn.content}
      </button>
    </li>
  );
});

function HiddenList({
  lens,
  onInspect,
  onPrefetch,
}: Readonly<{
  lens: Lens;
  onInspect: (memoryId: string) => void;
  onPrefetch: (memoryId: string) => void;
}>) {
  const { api, canQueryTenant, readScope } = useWorkspace();
  const { openDialog } = useLensDialogs();
  const [reasonFilter, setReasonFilter] = useState<HiddenReasonFilter>("all");
  const query = useQuery({
    ...LIVE_QUERY,
    enabled: canQueryTenant && lens.consolidated === true,
    queryKey: workspaceKeys.lensHidden(readScope),
    queryFn: ({ signal }) => api.getLensHidden(lens.id, { signal }),
  });

  const items = query.data?.items ?? EMPTY_HIDDEN_ITEMS;
  const reasonCounts = useMemo(() => countHiddenByReason(items), [items]);
  const effectiveReason =
    reasonFilter !== "all" && reasonCounts.has(reasonFilter)
      ? reasonFilter
      : "all";
  const visibleItems = useMemo(
    () => filterHiddenItems(items, effectiveReason),
    [effectiveReason, items],
  );

  if (!lens.consolidated) {
    return (
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span>This lens does not hide redundant memories.</span>
        <Button
          onClick={() => openDialog({ kind: "edit", lens })}
          size="sm"
          type="button"
          variant="outline"
        >
          Change
        </Button>
      </div>
    );
  }
  if (query.isPending) {
    return (
      <p className="m-0 text-xs text-muted-foreground">
        Loading hidden memories…
      </p>
    );
  }
  if (!query.data) {
    return (
      <div className="flex flex-wrap items-center gap-2 text-xs" role="alert">
        <span className="text-destructive">
          Couldn’t load hidden memories: {formatError(query.error)}
        </span>
        <Button
          onClick={() => void query.refetch()}
          size="sm"
          type="button"
          variant="outline"
        >
          Retry
        </Button>
      </div>
    );
  }
  const { truncated } = query.data;
  if (items.length === 0) {
    return (
      <p className="m-0 text-xs text-muted-foreground">Nothing is hidden.</p>
    );
  }
  return (
    <>
      {reasonCounts.size > 1 ? (
        <div
          aria-label="Filter hidden memories by reason"
          className="flex flex-wrap items-center gap-1"
          role="group"
        >
          <button
            aria-pressed={effectiveReason === "all"}
            className={
              effectiveReason === "all" ? REASON_PILL_ACTIVE : REASON_PILL_IDLE
            }
            onClick={() => setReasonFilter("all")}
            type="button"
          >
            All ({items.length})
          </button>
          {Array.from(reasonCounts, ([reason, count]) => {
            const active = effectiveReason === reason;
            return (
              <button
                aria-pressed={active}
                className={active ? REASON_PILL_ACTIVE : REASON_PILL_IDLE}
                key={reason}
                onClick={() => setReasonFilter(active ? "all" : reason)}
                type="button"
              >
                {HIDDEN_REASONS[reason]} ({count})
              </button>
            );
          })}
        </div>
      ) : null}
      <ul className="m-0 grid list-none gap-1.5 p-0">
        {visibleItems.map((item) => (
          <HiddenMemoryItem
            item={item}
            key={item.memory.id}
            onInspect={onInspect}
            onPrefetch={onPrefetch}
          />
        ))}
      </ul>
      {truncated ? (
        <p className="m-0 text-xs text-muted-foreground">
          More are hidden than the {items.length} listed here.
        </p>
      ) : null}
    </>
  );
}

/** One question asked of everything and of the lens, and what the lens hides. */
export function ComparePanel({ lens }: Readonly<{ lens: Lens }>) {
  const [question, setQuestion] = useState("");
  const navigate = useNavigate();
  const prefetchMemory = usePrefetchMemory();
  const compare = useCompare(lens);
  const trimmed = question.trim();
  const inspectMemory = useCallback(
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
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (trimmed && !compare.isPending) {
      compare.mutate(trimmed);
    }
  };
  return (
    <section
      aria-label="Compare"
      className="flex min-w-0 flex-col gap-3 rounded-lg border border-border bg-card p-3.5"
    >
      <h3 className="m-0 text-sm font-semibold tracking-tight text-foreground">
        Compare
      </h3>
      <form className="grid min-w-0 gap-1.5" onSubmit={submit}>
        <Label htmlFor="compare-question">
          Ask all memories and this lens the same question
        </Label>
        <div className="flex min-w-0 gap-2">
          <Input
            aria-describedby="compare-cost"
            className="h-10 min-w-0 sm:h-9"
            id="compare-question"
            maxLength={QUESTION_MAX}
            onChange={(event) => setQuestion(event.target.value)}
            placeholder="How do we deploy?"
            value={question}
          />
          <Button
            className="h-10 shrink-0 sm:h-9"
            disabled={!trimmed || compare.isPending}
            type="submit"
          >
            <Columns2 aria-hidden="true" className="h-4 w-4 shrink-0" />
            {compare.isPending ? "Comparing…" : "Compare"}
          </Button>
        </div>
        <p className="m-0 text-xs text-muted-foreground" id="compare-cost">
          Uses two of today’s recalls.
        </p>
      </form>
      {compare.error ? (
        <p className="m-0 text-xs text-destructive" role="alert">
          {isRecallLimitError(compare.error)
            ? RECALL_LIMIT_MESSAGE
            : `Couldn’t compare: ${formatError(compare.error)}`}
        </p>
      ) : null}
      {compare.data ? (
        <CompareResults
          {...compare.data}
          lens={lens}
          onInspect={inspectMemory}
          onPrefetch={prefetchMemory}
        />
      ) : null}
      <section
        aria-label="Hidden in this lens"
        className="grid min-w-0 gap-2 border-t border-border pt-3"
      >
        <h4 className="m-0 text-xs font-semibold text-foreground">
          Hidden in this lens
        </h4>
        <HiddenList
          lens={lens}
          onInspect={inspectMemory}
          onPrefetch={prefetchMemory}
        />
      </section>
    </section>
  );
}
