import type { Memory } from "@openmemory/client";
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
import { Check, Copy, Send, ThumbsDown, ThumbsUp } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import { toast } from "sonner";
import { formatError } from "../../lib/format";
import { lensLabel } from "../lenses/lens-model";
import {
  EMPTY_LENSES,
  useActiveLens,
  useLensesQuery,
} from "../lenses/lens-queries";
import { useContextQuery, useProfileQuery } from "../workspace/queries";
import { toAsOfIsoTimestamp } from "./memories-search";
import type { LoadState } from "../workspace/load-state";
import { useTenantLoadState } from "../workspace/use-load-state";
import { useWorkspace } from "../workspace/workspace-context";
import {
  CONTEXT_PRE_CLASS,
  isRecallLimitError,
  RECALL_LIMIT_MESSAGE,
  RECALL_SUGGESTIONS,
  REASON_LABELS,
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
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    onSubmit(draft, asOfDate.trim() || undefined);
  }
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <form
        aria-label="Recall memories"
        className="toolbar flex min-w-0 flex-wrap items-center gap-2.5"
        onSubmit={submit}
      >
        <Input
          aria-label="Recall query"
          className="min-w-[180px] flex-1"
          onChange={(event) => setDraft(event.target.value)}
          placeholder="Ask for context"
          value={draft}
        />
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
                onSubmit(draft, undefined);
              }
            }}
            type="button"
            variant="ghost"
          >
            Clear date
          </Button>
        ) : null}
        <Button disabled={!draft.trim()} type="submit">
          <Send aria-hidden="true" className="h-3.5 w-3.5" />
          Recall
        </Button>
      </form>
      {initialQuery ? null : (
        <Suggestions
          items={RECALL_SUGGESTIONS}
          label="Recall suggestions"
          onSelect={(query) => onSubmit(query, asOfDate.trim() || undefined)}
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

/** What this recall was asked for and what the API said about each memory. */
function RecallReasoning({ recall }: Readonly<{ recall: Recall }>) {
  const { asked, memories, rerank } = recall;
  const lenses = useLensesQuery().data ?? EMPTY_LENSES;
  const lens = lenses.find((item) => item.id === asked.lensId);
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
          {rerank ? (
            <SignalBadge
              label="AI rerank"
              value={rerank.applied ? "applied" : "not applied"}
            />
          ) : null}
        </div>
        <ol className="m-0 grid min-w-0 list-none gap-2 p-0">
          {memories.map((memory) => {
            const breakdown = (
              memory as { breakdown?: RecallMemoryBreakdown }
            ).breakdown;
            return (
              <li className="grid min-w-0 gap-1" key={memory.id}>
                <span className="truncate text-foreground">
                  {memory.content}
                </span>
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
}

function useMemoryFeedback() {
  const { api } = useWorkspace();
  const queryClient = useQueryClient();
  const [votes, setVotes] = useState<Readonly<Record<string, boolean>>>({});
  const [pendingIds, setPendingIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const feedback = useMutation({
    mutationFn: ({ helpful, id }: { helpful: boolean; id: string }) =>
      api.feedbackMemory(id, { helpful }),
    onMutate: ({ helpful, id }) => {
      const previous = votes[id];
      setVotes((current) => ({ ...current, [id]: helpful }));
      setPendingIds((current) => new Set(current).add(id));
      return { previous };
    },
    onError: (caught, { id }, context) => {
      setVotes((current) => {
        const { [id]: _removed, ...rest } = current;
        return context?.previous === undefined
          ? rest
          : { ...rest, [id]: context.previous };
      });
      toast.error(formatError(caught));
    },
    // Feedback updates the memory's MemRL utility; refresh memory records
    // without re-running recall (which would reshuffle the citations).
    onSettled: (_memory, _error, { id }) => {
      setPendingIds((current) => {
        const next = new Set(current);
        next.delete(id);
        return next;
      });
      return Promise.all([
        queryClient.invalidateQueries({ queryKey: ["openmemory", "memories"] }),
        queryClient.invalidateQueries({ queryKey: ["openmemory", "memory"] }),
      ]);
    },
    onSuccess: (_memory, { helpful }) => {
      toast.success(helpful ? "Marked helpful" : "Marked not helpful");
    },
  });
  // Feedback reinforcement is not idempotent: ignore repeat votes and
  // clicks while a vote for the same memory is still in flight.
  const submit = (input: { helpful: boolean; id: string }) => {
    if (pendingIds.has(input.id) || votes[input.id] === input.helpful) {
      return;
    }
    feedback.mutate(input);
  };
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
function RecallSources({
  memories,
  onInspect,
  selectedMemoryId,
}: Readonly<{
  memories: readonly Memory[];
  onInspect: (memoryId: string) => void;
  selectedMemoryId: string | undefined;
}>) {
  const { submit, votes } = useMemoryFeedback();
  return (
    <Sources count={memories.length} defaultOpen>
      {memories.map((memory) => (
        <SourceChip
          active={memory.id === selectedMemoryId}
          key={memory.id}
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
      ))}
    </Sources>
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

function CopyTextButton({
  label,
  text,
}: Readonly<{
  label: string;
  text: string | undefined;
}>) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) {
      return;
    }
    const timer = window.setTimeout(() => setCopied(false), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);

  if (!text?.trim()) {
    return null;
  }

  async function handleCopy() {
    if (!text) {
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      toast.success("Copied to clipboard");
    } catch {
      toast.error("Couldn’t copy to clipboard");
    }
  }

  return (
    <Button
      aria-label={label}
      className="h-7 gap-1 px-2 text-xs text-muted-foreground"
      onClick={handleCopy}
      size="sm"
      type="button"
      variant="ghost"
    >
      {copied ? (
        <Check aria-hidden="true" className="h-3.5 w-3.5 text-primary" />
      ) : (
        <Copy aria-hidden="true" className="h-3.5 w-3.5" />
      )}
      {copied ? "Copied" : "Copy"}
    </Button>
  );
}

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
  return (
    <>
      <Card className="flex min-w-0 flex-col gap-2.5 overflow-hidden p-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="m-0 text-sm font-semibold tracking-tight text-foreground">
            Context
          </h2>
          <CopyTextButton
            label="Copy context"
            text={contextQuery.data?.context}
          />
        </div>
        <pre className={CONTEXT_PRE_CLASS}>
          {contextQuery.data?.context || contextMessage}
        </pre>
        {contextQuery.data && recalled.length > 0 ? (
          <>
            <RecallSources
              key={recallQuery ?? ""}
              memories={recalled}
              onInspect={onInspect}
              selectedMemoryId={selectedMemoryId}
            />
            <RecallReasoning recall={contextQuery.data} />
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
