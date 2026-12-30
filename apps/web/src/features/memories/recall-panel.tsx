import type { Memory, SearchResult } from "@openmemory/client";
import {
  Button,
  Card,
  Input,
  Reasoning,
  SignalBadge,
  SourceChip,
  Sources,
  Suggestions,
} from "@openmemory/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Check,
  Clock,
  History,
  Quote,
  Send,
  ThumbsDown,
  ThumbsUp,
  X,
} from "lucide-react";
import {
  type FormEvent,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";
import { useMinuteClock } from "../../lib/clock";
import { formatError } from "../../lib/format";
import { lensLabel } from "../lenses/lens-model";
import {
  EMPTY_LENSES,
  useActiveLens,
  useLensesQuery,
} from "../lenses/lens-queries";
import { CopyTextButton } from "../workspace/copy-text-button";
import type { LoadState } from "../workspace/load-state";
import {
  useContextQuery,
  usePrefetchMemory,
  useProfileQuery,
} from "../workspace/queries";
import { useTenantLoadState } from "../workspace/use-load-state";
import { useWorkspace } from "../workspace/workspace-context";
import { toAsOfIsoTimestamp } from "./memories-search";
import { useRecallHistory } from "./recall-history";
import {
  CONTEXT_PRE_CLASS,
  estimateTokenCount,
  formatContextWithCitations,
  formatRelativeDateInput,
  isRecallLimitError,
  normalizeTraceScoreWidth,
  RECALL_DATE_PRESETS,
  RECALL_LIMIT_MESSAGE,
  RECALL_SUGGESTIONS,
  REASON_LABELS,
  recallTuningSignals,
  sourceLabel,
} from "./recall-model";

/**
 * Recall query input. Its parent keys it by the URL `recallQuery` + `recallAsOf`,
 * so a URL change remounts it with the new initial value (no prop-mirroring effect).
 */
export function RecallForm({
  initialAsOf,
  initialQuery,
  onSubmit,
}: Readonly<{
  initialAsOf?: string;
  initialQuery: string | undefined;
  onSubmit: (query: string, asOf?: string) => void;
}>) {
  const [draft, setDraft] = useState(initialQuery ?? "recent project context");
  const [asOfDate, setAsOfDate] = useState(initialAsOf ?? "");
  const now = useMinuteClock();
  const { clear: clearHistory, history, record } = useRecallHistory();

  function runRecall(query: string, nextAsOf: string | undefined) {
    const trimmed = query.trim();
    if (trimmed) {
      record(trimmed);
    }
    onSubmit(query, nextAsOf);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    runRecall(draft, asOfDate.trim() || undefined);
  }

  const activeQueryKey = initialQuery?.trim().toLowerCase() ?? "";
  const recentQueries = useMemo(
    () => history.filter((item) => item.toLowerCase() !== activeQueryKey),
    [activeQueryKey, history],
  );
  const datePresets = useMemo(
    () =>
      RECALL_DATE_PRESETS.map((preset) => ({
        dateValue: formatRelativeDateInput(preset.daysAgo, now),
        label: preset.label,
      })),
    [now],
  );

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <form
        aria-label="Recall memories"
        className="toolbar flex min-w-0 flex-wrap items-center gap-2.5"
        onSubmit={submit}
      >
        <div className="relative flex min-w-[180px] flex-1 items-center">
          <Input
            aria-label="Recall query"
            className={draft ? "pr-8" : undefined}
            onChange={(event) => setDraft(event.target.value)}
            placeholder="Ask for context"
            value={draft}
          />
          {draft ? (
            <button
              aria-label="Clear input"
              className="absolute right-1.5 inline-flex size-6 cursor-pointer items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              onClick={() => setDraft("")}
              type="button"
            >
              <X aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
            </button>
          ) : null}
        </div>
        <Input
          aria-label="Recall as of date"
          className="sm:w-40"
          onChange={(event) => setAsOfDate(event.target.value)}
          title="Optional bi-temporal point-in-time date"
          type="date"
          value={asOfDate}
        />
        {asOfDate ? (
          <Button
            aria-label="Clear as-of date"
            onClick={() => {
              setAsOfDate("");
              if (initialQuery) {
                runRecall(draft, undefined);
              }
            }}
            type="button"
            variant="ghost"
          >
            Clear date
          </Button>
        ) : null}
        <Button disabled={!draft.trim()} type="submit">
          <Send aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
          Recall
        </Button>
      </form>
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5">
        <div
          aria-label="Point-in-time presets"
          className="inline-flex flex-wrap items-center gap-1"
          role="group"
        >
          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-muted-foreground">
            <Clock aria-hidden="true" className="h-3 w-3 shrink-0" />
            As of
          </span>
          {datePresets.map((preset) => {
            const isActive = asOfDate === preset.dateValue;
            return (
              <button
                aria-pressed={isActive}
                className={
                  isActive
                    ? "cursor-pointer rounded-full border border-primary bg-muted px-2 py-0.5 text-[11px] font-semibold text-foreground transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    : "cursor-pointer rounded-full border border-border bg-card px-2 py-0.5 text-[11px] font-medium text-muted-foreground transition-colors hover:border-foreground/30 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                }
                key={preset.label}
                onClick={() => {
                  const nextDate = isActive ? "" : preset.dateValue;
                  setAsOfDate(nextDate);
                  if (draft.trim() && initialQuery) {
                    runRecall(draft, nextDate || undefined);
                  }
                }}
                title={`Recall memories as of ${preset.dateValue}`}
                type="button"
              >
                {preset.label}
              </button>
            );
          })}
        </div>
        {recentQueries.length > 0 ? (
          <div
            aria-label="Recent recall queries"
            className="flex min-w-0 flex-wrap items-center gap-1.5"
            role="group"
          >
            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-muted-foreground">
              <History aria-hidden="true" className="h-3 w-3 shrink-0" />
              Recent
            </span>
            {recentQueries.map((query) => (
              <button
                className="max-w-[200px] cursor-pointer truncate rounded-full border border-border bg-card px-2.5 py-0.5 text-[11px] font-medium text-foreground transition-colors hover:border-foreground/30 hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                key={query}
                onClick={() => runRecall(query, asOfDate.trim() || undefined)}
                title={query}
                type="button"
              >
                {query}
              </button>
            ))}
            <button
              aria-label="Clear recent recall queries"
              className="cursor-pointer rounded px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              onClick={clearHistory}
              type="button"
            >
              Clear
            </button>
          </div>
        ) : null}
      </div>
      {initialQuery ? null : (
        <Suggestions
          items={RECALL_SUGGESTIONS}
          label="Recall suggestions"
          onSelect={(query) => runRecall(query, asOfDate.trim() || undefined)}
        />
      )}
    </div>
  );
}

type Recall = NonNullable<ReturnType<typeof useContextQuery>["data"]>;
type RecallMemoryBreakdown = {
  vector?: number;
  bm25?: number;
  ppr?: number;
  freshness?: number;
  activation?: number;
  utilityQ?: number;
};

function BreakdownBadges({
  breakdown,
}: Readonly<{ breakdown: RecallMemoryBreakdown }>) {
  return (
    <>
      {typeof breakdown.vector === "number" && breakdown.vector > 0 ? (
        <SignalBadge label="Vector" value={breakdown.vector.toFixed(2)} />
      ) : null}
      {typeof breakdown.bm25 === "number" && breakdown.bm25 > 0 ? (
        <SignalBadge label="BM25" value={breakdown.bm25.toFixed(2)} />
      ) : null}
      {typeof breakdown.ppr === "number" && breakdown.ppr > 0 ? (
        <SignalBadge label="PPR" value={breakdown.ppr.toFixed(2)} />
      ) : null}
      {typeof breakdown.freshness === "number" ? (
        <SignalBadge label="Freshness" value={breakdown.freshness.toFixed(2)} />
      ) : null}
      {typeof breakdown.activation === "number" ? (
        <SignalBadge
          label="Activation"
          value={breakdown.activation.toFixed(2)}
        />
      ) : null}
    </>
  );
}

type TraceReasonFilter = "all" | SearchResult["reason"];

/** What this recall was asked for and what the API said about each memory. */
const RecallReasoning = memo(function RecallReasoning({
  onInspect,
  recall,
  selectedMemoryId,
}: Readonly<{
  onInspect: (memoryId: string) => void;
  recall: Recall;
  selectedMemoryId: string | undefined;
}>) {
  const { asked, memories, rerank } = recall;
  const lenses = useLensesQuery().data ?? EMPTY_LENSES;
  const prefetchMemory = usePrefetchMemory();
  const [reasonFilter, setReasonFilter] = useState<TraceReasonFilter>("all");
  const lens = lenses.find((item) => item.id === asked.lensId);
  const distinctReasons = useMemo(() => {
    const found = new Set<SearchResult["reason"]>();
    for (const memory of memories) {
      found.add(memory.reason);
    }
    return Array.from(found);
  }, [memories]);
  const effectiveFilter =
    reasonFilter !== "all" && distinctReasons.includes(reasonFilter)
      ? reasonFilter
      : "all";
  const visibleMemories = useMemo(
    () =>
      effectiveFilter === "all"
        ? memories
        : memories.filter((memory) => memory.reason === effectiveFilter),
    [effectiveFilter, memories],
  );
  const maxScore = useMemo(() => {
    let highest = 0;
    for (const memory of memories) {
      if (Number.isFinite(memory.score) && memory.score > highest) {
        highest = memory.score;
      }
    }
    return highest;
  }, [memories]);

  return (
    <Reasoning summary={`${memories.length} recalled`} title="Retrieval trace">
      <div className="grid min-w-0 gap-2.5" data-testid="recall-trace">
        <div className="flex min-w-0 flex-wrap gap-1.5">
          <SignalBadge
            label="Lens"
            value={lens ? lensLabel(lens) : (asked.lensId ?? "All memories")}
          />
          <SignalBadge label="Result limit" value={String(asked.limit)} />
          <SignalBadge
            label="History"
            value={asked.includeHistorical ? "included" : "left out"}
          />
          {asked.asOf ? (
            <SignalBadge label="As of" value={asked.asOf.slice(0, 10)} />
          ) : null}
          {recallTuningSignals(asked.tuning).map(({ label, value }) => (
            <SignalBadge key={label} label={label} value={value} />
          ))}
          {rerank ? (
            <SignalBadge
              label="AI rerank"
              value={rerank.applied ? "applied" : "not applied"}
            />
          ) : null}
        </div>
        {distinctReasons.length > 1 ? (
          <div
            aria-label="Filter trace by match reason"
            className="flex min-w-0 flex-wrap items-center gap-1"
            role="group"
          >
            <button
              aria-pressed={effectiveFilter === "all"}
              className={
                effectiveFilter === "all"
                  ? "cursor-pointer rounded-full border border-primary bg-muted px-2 py-0.5 text-[11px] font-semibold text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  : "cursor-pointer rounded-full border border-border bg-card px-2 py-0.5 text-[11px] font-medium text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              }
              onClick={() => setReasonFilter("all")}
              type="button"
            >
              All
            </button>
            {distinctReasons.map((reason) => {
              const active = effectiveFilter === reason;
              return (
                <button
                  aria-pressed={active}
                  className={
                    active
                      ? "cursor-pointer rounded-full border border-primary bg-muted px-2 py-0.5 text-[11px] font-semibold text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      : "cursor-pointer rounded-full border border-border bg-card px-2 py-0.5 text-[11px] font-medium text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  }
                  key={reason}
                  onClick={() => setReasonFilter(active ? "all" : reason)}
                  type="button"
                >
                  {REASON_LABELS[reason]}
                </button>
              );
            })}
          </div>
        ) : null}
        <ol className="m-0 grid min-w-0 list-none gap-2 p-0">
          {visibleMemories.map((memory) => {
            const breakdown = (memory as { breakdown?: RecallMemoryBreakdown })
              .breakdown;
            const barWidth = normalizeTraceScoreWidth(memory.score, maxScore);
            const isSelected = memory.id === selectedMemoryId;
            return (
              <li className="grid min-w-0 gap-1" key={memory.id}>
                <button
                  aria-pressed={isSelected}
                  className={
                    isSelected
                      ? "min-w-0 cursor-pointer truncate rounded border-0 bg-muted/70 px-1.5 py-0.5 text-left font-medium text-foreground transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      : "min-w-0 cursor-pointer truncate rounded border-0 bg-transparent px-0 py-0.5 text-left text-foreground transition-colors hover:text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  }
                  onClick={() => onInspect(memory.id)}
                  onFocus={() => prefetchMemory(memory.id)}
                  onMouseEnter={() => prefetchMemory(memory.id)}
                  title={memory.content}
                  type="button"
                >
                  {memory.content}
                </button>
                <div
                  aria-hidden="true"
                  className="h-1 w-full overflow-hidden rounded-full bg-border/60"
                >
                  <span
                    className="block h-full rounded-full bg-primary/70"
                    style={{ inlineSize: `${barWidth}%` }}
                  />
                </div>
                <span className="flex flex-wrap gap-1.5">
                  <SignalBadge
                    label="Found by"
                    value={REASON_LABELS[memory.reason]}
                  />
                  <SignalBadge label="Score" value={memory.score.toFixed(2)} />
                  {breakdown ? <BreakdownBadges breakdown={breakdown} /> : null}
                  {typeof memory.utilityQ === "number" ? (
                    <SignalBadge
                      label="Usefulness"
                      value={memory.utilityQ.toFixed(2)}
                    />
                  ) : null}
                  {memory.accessCount ? (
                    <SignalBadge
                      label="Marked helpful"
                      value={String(memory.accessCount)}
                    />
                  ) : null}
                </span>
              </li>
            );
          })}
        </ol>
      </div>
    </Reasoning>
  );
});

function useMemoryFeedback() {
  const { api } = useWorkspace();
  const queryClient = useQueryClient();
  const [votes, setVotes] = useState<Readonly<Record<string, boolean>>>({});
  const votesRef = useRef(votes);
  const pendingIdsRef = useRef<Set<string>>(new Set());
  const feedback = useMutation({
    mutationFn: ({ helpful, id }: { helpful: boolean; id: string }) =>
      api.feedbackMemory(id, { helpful }),
    onMutate: ({ helpful, id }) => {
      const previous = votesRef.current[id];
      const next = { ...votesRef.current, [id]: helpful };
      votesRef.current = next;
      setVotes(next);
      pendingIdsRef.current.add(id);
      return { previous };
    },
    onError: (caught, { id }, context) => {
      // `votesRef` always holds the latest votes, so no state updater is needed.
      const { [id]: _removed, ...rest } = votesRef.current;
      const next =
        context?.previous === undefined
          ? rest
          : { ...rest, [id]: context.previous };
      votesRef.current = next;
      setVotes(next);
      toast.error(formatError(caught));
    },
    // Feedback updates the memory's MemRL utility; refresh memory records
    // without re-running recall (which would reshuffle the citations).
    onSettled: (_memory, _error, { id }) => {
      pendingIdsRef.current.delete(id);
      return Promise.all([
        queryClient.invalidateQueries({ queryKey: ["openmemory", "memories"] }),
        queryClient.invalidateQueries({ queryKey: ["openmemory", "memory"] }),
      ]);
    },
    onSuccess: (_memory, { helpful }) => {
      toast.success(helpful ? "Marked helpful" : "Marked not helpful");
    },
  });
  const mutate = feedback.mutate;
  // Feedback reinforcement is not idempotent: ignore repeat votes and
  // clicks while a vote for the same memory is still in flight.
  const submit = useCallback(
    (input: { helpful: boolean; id: string }) => {
      if (
        pendingIdsRef.current.has(input.id) ||
        votesRef.current[input.id] === input.helpful
      ) {
        return;
      }
      mutate(input);
    },
    [mutate],
  );
  return { submit, votes };
}

function FeedbackButtons({
  memoryId,
  onVote,
  vote,
}: Readonly<{
  memoryId: string;
  onVote: (input: { helpful: boolean; id: string }) => void;
  vote: boolean | undefined;
}>) {
  const options = [
    { helpful: true, Icon: ThumbsUp, label: "Helpful" },
    { helpful: false, Icon: ThumbsDown, label: "Not helpful" },
  ] as const;
  return (
    <span
      aria-label="Memory feedback"
      className="inline-flex shrink-0 items-center"
      role="group"
    >
      {options.map(({ helpful, Icon, label }) => (
        <Button
          aria-label={label}
          aria-pressed={vote === helpful}
          className={
            vote === helpful
              ? "h-6 w-6 text-primary"
              : "h-6 w-6 text-muted-foreground"
          }
          key={label}
          onClick={() => onVote({ helpful, id: memoryId })}
          size="icon"
          title={label}
          type="button"
          variant="ghost"
        >
          <Icon
            aria-hidden="true"
            className="h-3.5 w-3.5"
            fill={vote === helpful ? "currentColor" : "none"}
          />
        </Button>
      ))}
    </span>
  );
}

/** Clickable citations for recalled memories, with MemRL feedback. */
const RecallSources = memo(function RecallSources({
  memories,
  onInspect,
  selectedMemoryId,
}: Readonly<{
  memories: readonly Memory[];
  onInspect: (memoryId: string) => void;
  selectedMemoryId: string | undefined;
}>) {
  const { submit, votes } = useMemoryFeedback();
  const prefetchMemory = usePrefetchMemory();
  return (
    <Sources count={memories.length} defaultOpen>
      {memories.map((memory) => (
        <span
          className="contents"
          key={memory.id}
          onFocus={() => prefetchMemory(memory.id)}
          onMouseEnter={() => prefetchMemory(memory.id)}
        >
          <SourceChip
            active={memory.id === selectedMemoryId}
            label={sourceLabel(memory)}
            meta={memory.type}
            onClick={() => onInspect(memory.id)}
          >
            <FeedbackButtons
              memoryId={memory.id}
              onVote={submit}
              vote={votes[memory.id]}
            />
          </SourceChip>
        </span>
      ))}
    </Sources>
  );
});

function CopyCitationsButton({
  context,
  memories,
}: Readonly<{
  context: string | undefined;
  memories: readonly Memory[];
}>) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) {
      return;
    }
    const timer = window.setTimeout(() => setCopied(false), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);

  if (!context?.trim() || memories.length === 0) {
    return null;
  }

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(
        formatContextWithCitations(context, memories),
      );
      setCopied(true);
      toast.success("Copied context with citations");
    } catch {
      toast.error("Couldn’t copy to clipboard");
    }
  }

  return (
    <Button
      aria-label="Copy with citations"
      className="h-7 gap-1 px-2 text-xs text-muted-foreground"
      onClick={() => void handleCopy()}
      size="sm"
      type="button"
      variant="ghost"
    >
      {copied ? (
        <Check
          aria-hidden="true"
          className="h-3.5 w-3.5 shrink-0 text-primary"
        />
      ) : (
        <Quote aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
      )}
      {copied ? "Copied" : "Cite"}
    </Button>
  );
}

const CONTEXT_MESSAGES: Record<LoadState, string> = {
  disabled: "Run recall to assemble graph context.",
  error: "Couldn’t assemble graph context.",
  loading: "Assembling graph context...",
  ready: "Run recall to assemble graph context.",
};
const LENS_GONE_MESSAGE = "This lens no longer exists.";
const PROFILE_MESSAGES: Record<LoadState, string> = {
  disabled: "No profile yet.",
  error: "Profile unavailable.",
  loading: "Loading profile…",
  ready: "No profile yet.",
};

export function ContextAndProfile({
  onInspect,
  recallAsOf,
  recallQuery,
  selectedMemoryId,
}: Readonly<{
  onInspect: (memoryId: string) => void;
  recallAsOf?: string;
  recallQuery: string | undefined;
  selectedMemoryId?: string;
}>) {
  const contextQuery = useContextQuery(
    recallQuery,
    toAsOfIsoTimestamp(recallAsOf),
  );
  const profileQuery = useProfileQuery();
  const loadState = useTenantLoadState();
  // Without a recall query there is nothing to wait for.
  const contextState = recallQuery ? loadState(contextQuery) : "disabled";
  const lensMissing = useActiveLens().missing;
  const contextMessage = lensMissing
    ? LENS_GONE_MESSAGE
    : isRecallLimitError(contextQuery.error)
      ? RECALL_LIMIT_MESSAGE
      : CONTEXT_MESSAGES[contextState];
  const recalled = contextQuery.data?.memories ?? [];
  const contextTokens = estimateTokenCount(contextQuery.data?.context);
  return (
    <>
      <Card className="flex min-w-0 flex-col gap-2.5 overflow-hidden p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-baseline gap-2">
            <h2 className="m-0 text-sm font-semibold tracking-tight text-foreground">
              Context
            </h2>
            {contextTokens > 0 ? (
              <span className="text-[11px] font-medium text-muted-foreground tabular-nums">
                ~{contextTokens.toLocaleString("en-US")} tok
              </span>
            ) : null}
          </div>
          <div className="flex items-center gap-1">
            <CopyCitationsButton
              context={contextQuery.data?.context}
              memories={recalled}
            />
            <CopyTextButton
              label="Copy context"
              text={contextQuery.data?.context}
            />
          </div>
        </div>
        <pre className={CONTEXT_PRE_CLASS}>
          {contextQuery.data?.context || contextMessage}
        </pre>
        {contextQuery.data && recalled.length > 0 ? (
          <>
            <RecallSources
              key={`sources:${recallQuery ?? ""}`}
              memories={recalled}
              onInspect={onInspect}
              selectedMemoryId={selectedMemoryId}
            />
            <RecallReasoning
              key={`trace:${recallQuery ?? ""}`}
              onInspect={onInspect}
              recall={contextQuery.data}
              selectedMemoryId={selectedMemoryId}
            />
          </>
        ) : null}
      </Card>
      <Card className="min-w-0 overflow-hidden p-4">
        <div className="mb-2.5 flex items-center justify-between gap-2">
          <h2 className="m-0 text-sm font-semibold tracking-tight text-foreground">
            Profile
          </h2>
          <CopyTextButton
            label="Copy profile"
            text={profileQuery.data?.summary}
          />
        </div>
        <pre className={CONTEXT_PRE_CLASS}>
          {profileQuery.data?.summary ||
            (lensMissing
              ? LENS_GONE_MESSAGE
              : PROFILE_MESSAGES[loadState(profileQuery)])}
        </pre>
      </Card>
    </>
  );
}
