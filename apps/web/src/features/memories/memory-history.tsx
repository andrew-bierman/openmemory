import type { Memory } from "@openmemory/client";
import {
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@openmemory/ui";
import { ChevronDown } from "lucide-react";
import { useMemo, useState } from "react";
import { formatError } from "../../lib/format";
import { formatTimestamp } from "../sandboxes/sandbox-model";
import { PendingBlock } from "../workspace/pending-value";
import { usePrefetchMemory } from "../workspace/queries";
import { memoryActionLabel } from "./memory-action-labels";
import {
  buildHistoryTimeline,
  type HistoryEntry,
} from "./memory-history-model";
import { useMemoryHistoryQuery } from "./memory-queries";

function Timestamp({ value }: Readonly<{ value: string }>) {
  return (
    <time className="tabular-nums" dateTime={value}>
      {formatTimestamp(value)} UTC
    </time>
  );
}

function HistoryRow({
  entry,
  onInspect,
}: Readonly<{ entry: HistoryEntry; onInspect: (id: string) => void }>) {
  const prefetchMemory = usePrefetchMemory();
  const { memoryId } = entry;
  return (
    <li className="grid min-w-0 gap-1 rounded-lg border border-border bg-card p-3">
      <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-2 text-xs text-muted-foreground">
        <strong className="font-semibold text-foreground">{entry.label}</strong>
        <Timestamp value={entry.at} />
      </div>
      <p className="m-0 line-clamp-4 wrap-anywhere text-xs leading-snug text-muted-foreground">
        {entry.content}
      </p>
      {memoryId ? (
        <Button
          aria-label={memoryActionLabel("Inspect", entry.content)}
          className="justify-self-start"
          onClick={() => onInspect(memoryId)}
          onFocus={() => prefetchMemory(memoryId)}
          onMouseEnter={() => prefetchMemory(memoryId)}
          size="sm"
          type="button"
          variant="outline"
        >
          Inspect
        </Button>
      ) : null}
    </li>
  );
}

function HistoryTimelineView({
  memoryId,
  onInspect,
}: Readonly<{ memoryId: string; onInspect: (id: string) => void }>) {
  const query = useMemoryHistoryQuery(memoryId, true);
  const { data } = query;
  const timeline = useMemo(
    () => (data ? buildHistoryTimeline(data.history, data.earlier) : null),
    [data],
  );
  if (!timeline) {
    return query.isError ? (
      <div className="grid justify-items-start gap-2 text-xs" role="alert">
        <p className="m-0 text-muted-foreground">
          Couldn’t load the version history. {formatError(query.error)}
        </p>
        <Button
          disabled={query.isFetching}
          onClick={() => void query.refetch()}
          size="sm"
          type="button"
          variant="outline"
        >
          Retry
        </Button>
      </div>
    ) : (
      <PendingBlock className="h-20" label="Loading version history" />
    );
  }
  const { entries, linkChanges, notes } = timeline;
  return (
    <>
      <ol
        aria-label="Version history"
        className="m-0 grid min-w-0 list-none gap-2 p-0"
      >
        {entries.map((entry) => (
          <HistoryRow entry={entry} key={entry.key} onInspect={onInspect} />
        ))}
      </ol>
      {linkChanges ? (
        <p className="m-0 text-xs text-muted-foreground">
          {linkChanges.count === 1
            ? "1 link change"
            : `${linkChanges.count} link changes`}
          , last on <Timestamp value={linkChanges.lastAt} />
        </p>
      ) : null}
      {notes.map((note) => (
        <p className="m-0 text-xs text-muted-foreground" key={note}>
          {note}
        </p>
      ))}
    </>
  );
}

/**
 * What a memory said before. Closed at first, and only loaded once opened: most
 * looks at a memory do not need it.
 */
export function MemoryHistorySection({
  memory,
  onInspect,
}: Readonly<{ memory: Memory; onInspect: (id: string) => void }>) {
  const [open, setOpen] = useState(false);
  return (
    <Collapsible
      className="min-w-0"
      data-testid="memory-history"
      onOpenChange={setOpen}
      open={open}
    >
      <CollapsibleTrigger asChild>
        <button
          className="flex min-h-10 w-full cursor-pointer items-center justify-between gap-3 rounded-md border-0 bg-transparent p-0 text-left text-sm font-semibold tracking-tight text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          type="button"
        >
          <span>Version history</span>
          <ChevronDown
            aria-hidden="true"
            className={
              open
                ? "h-4 w-4 shrink-0 rotate-180 text-muted-foreground transition-transform"
                : "h-4 w-4 shrink-0 text-muted-foreground transition-transform"
            }
          />
        </button>
      </CollapsibleTrigger>
      <CollapsibleContent className="grid min-w-0 gap-2 pt-2">
        <HistoryTimelineView memoryId={memory.id} onInspect={onInspect} />
      </CollapsibleContent>
    </Collapsible>
  );
}
