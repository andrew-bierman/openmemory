import {
  type Memory,
  OpenMemoryApiError,
  type SearchResult,
} from "@openmemory/client";
import type { MemoryLabConfig } from "@openmemory/core";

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

export function sourceLabel(memory: Memory): string {
  const text = memory.content.replace(/\s+/g, " ").trim();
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
