import {
  type Memory,
  OpenMemoryApiError,
  type SearchResult,
  type SearchTuning,
} from "@openmemory/client";
import {
  type DecayModel,
  type MemoryLabConfig,
  memoryLabConfigToSearchTuning,
} from "@openmemory/core";

export const CONTEXT_PRE_CLASS =
  "context m-0 min-w-0 max-w-full overflow-x-auto whitespace-pre-wrap break-words rounded-md border border-border bg-muted/50 px-3 py-2.5 font-mono text-xs leading-relaxed text-foreground";

export const RECALL_SUGGESTIONS = [
  "recent project decisions",
  "coding conventions & procedures",
  "open bugs and follow-ups",
] as const;

const SOURCE_LABEL_MAX = 48;

/** Why the API recalled a memory, in the reader's words. */
export const REASON_LABELS: Record<SearchResult["reason"], string> = {
  graph: "Linked",
  keyword: "Keywords",
  semantic: "Meaning",
};

/** Every weight, the hop depth and the decay; a half-life only if decay is on. */
export type RecallTuning = Required<Omit<SearchTuning, "decayHalfLifeDays">> &
  Pick<SearchTuning, "decayHalfLifeDays">;

/**
 * What Memory Lab asks recall to rank with. Recall is metered and this is part
 * of its query key, so a half-life that nothing reads is left out.
 */
export function recallTuningFromConfig(config: MemoryLabConfig): RecallTuning {
  const { decayHalfLifeDays, ...tuning } =
    memoryLabConfigToSearchTuning(config);
  return tuning.decayModel === "none"
    ? tuning
    : { ...tuning, decayHalfLifeDays };
}

/**
 * With neither weight, the API scores every match 0, and the graph too, since
 * it is scaled by the best match. What is left is the order of last update.
 */
export function ignoresHowWellMemoriesMatch({
  keywordWeight,
  semanticWeight,
}: Pick<RecallTuning, "keywordWeight" | "semanticWeight">): boolean {
  return semanticWeight + keywordWeight === 0;
}

const DECAY_LABELS: Record<DecayModel, string> = {
  act_r: "ACT-R",
  fademem: "FadeMem",
  none: "none",
};

/** The tuning a recall was sent, as labels and values for its trace. */
export function recallTuningSignals(
  tuning: RecallTuning,
): Array<{ label: string; value: string }> {
  const { decayHalfLifeDays, decayModel } = tuning;
  const decay = DECAY_LABELS[decayModel];
  return [
    { label: "Semantic weight", value: tuning.semanticWeight.toFixed(2) },
    { label: "Keyword weight", value: tuning.keywordWeight.toFixed(2) },
    { label: "Graph weight", value: tuning.graphWeight.toFixed(2) },
    { label: "Graph hops", value: String(tuning.hopDepth) },
    {
      label: "Decay",
      value:
        decayHalfLifeDays === undefined
          ? decay
          : `${decay}, ${decayHalfLifeDays}d`,
    },
  ];
}

export function sourceLabel(memory: Memory): string {
  const text = memory.content.replace(/\s+/g, " ").trim();
  if (!text) {
    return memory.id;
  }
  return text.length > SOURCE_LABEL_MAX
    ? `${text.slice(0, SOURCE_LABEL_MAX - 1)}…`
    : text;
}

/** Today's recalls are used up; asking again before tomorrow cannot help. */
export function isRecallLimitError(error: unknown): boolean {
  return (
    error instanceof OpenMemoryApiError &&
    error.code === "daily_recall_limit_exceeded"
  );
}

export const RECALL_LIMIT_MESSAGE =
  "You have used all of today’s recalls. They reset at midnight UTC.";
