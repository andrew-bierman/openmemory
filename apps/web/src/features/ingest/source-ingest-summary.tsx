import type { SourceIngestResult } from "@openmemory/client";
import { Badge } from "@openmemory/ui";
import { Link } from "@tanstack/react-router";
import { getSourceIngestSummary } from "../../dashboard-model";
import { usePrefetchMemory } from "../workspace/queries";

function SummaryStat({
  label,
  truncate,
  value,
}: Readonly<{ label: string; truncate?: boolean; value: string | number }>) {
  return (
    <li className="grid gap-1 rounded-md border border-border bg-card p-2.5">
      <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
        {label}
      </span>
      <strong
        className={
          truncate
            ? "truncate text-lg font-bold text-foreground"
            : "text-lg font-bold text-foreground tabular-nums"
        }
      >
        {value}
      </strong>
    </li>
  );
}

export function SourceIngestSummaryPanel({
  isPending,
  result,
}: Readonly<{ isPending: boolean; result: SourceIngestResult | null }>) {
  const prefetchMemory = usePrefetchMemory();
  if (!result) {
    return (
      <section
        aria-busy={isPending}
        aria-label="Source ingest summary"
        className="grid gap-1 rounded-lg border border-border bg-muted/40 p-3.5 text-xs text-muted-foreground"
      >
        <span className="font-semibold text-foreground">
          {isPending ? "Ingesting…" : "No ingest yet"}
        </span>
        <p className="m-0">
          {isPending
            ? "Counts appear once the source is indexed."
            : "Submit a conversation or document to index memories."}
        </p>
      </section>
    );
  }
  const summary = getSourceIngestSummary(result);
  const firstMemoryId = result.memories[0]?.id ?? null;
  const previewMemories = result.memories.slice(0, 4);
  return (
    <section
      aria-label="Source ingest summary"
      className="grid gap-3 rounded-lg border border-border bg-muted/40 p-3.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
          Ingestion indexed
        </span>
        <strong className="break-all text-xs font-semibold text-foreground">
          {summary.sourceId}
        </strong>
      </div>
      <ul className="m-0 grid list-none grid-cols-2 gap-2 p-0 sm:grid-cols-4">
        <SummaryStat label="Chunks" value={summary.chunkCount} />
        <SummaryStat label="Memories" value={summary.memoryCount} />
        <SummaryStat label="Edges" value={summary.edgeCount} />
        <SummaryStat
          label="Leading type"
          truncate
          value={summary.leadingType}
        />
      </ul>
      {previewMemories.length > 0 ? (
        <ul
          aria-label="Indexed memories preview"
          className="m-0 grid list-none gap-1.5 p-0"
        >
          {previewMemories.map((memory) => (
            <li key={memory.id}>
              <Link
                className="flex min-w-0 items-center justify-between gap-2 rounded-md border border-border bg-card px-2.5 py-1.5 text-xs transition-colors hover:border-foreground/30 hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                onFocus={() => prefetchMemory(memory.id)}
                onMouseEnter={() => prefetchMemory(memory.id)}
                params={{ memoryId: memory.id }}
                resetScroll
                to="/brain/$memoryId"
              >
                <span className="min-w-0 truncate text-foreground">
                  {memory.content}
                </span>
                <Badge className="shrink-0" variant="outline">
                  {memory.type}
                </Badge>
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
      {firstMemoryId ? (
        <Link
          className="inline-flex h-8 w-fit items-center justify-center rounded-md border border-input bg-background px-3 text-xs font-medium text-foreground shadow-xs transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onFocus={() => prefetchMemory(firstMemoryId)}
          onMouseEnter={() => prefetchMemory(firstMemoryId)}
          params={{ memoryId: firstMemoryId }}
          resetScroll
          to="/brain/$memoryId"
        >
          Inspect first chunk
        </Link>
      ) : null}
    </section>
  );
}
