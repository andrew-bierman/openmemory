import {
  Badge,
  Button,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@openmemory/ui";
import { Loader2 } from "lucide-react";
import { memo, useMemo } from "react";
import {
  GRAPH_NODE_CAP_ALL,
  GRAPH_NODE_CAP_OPTIONS,
  type GraphNodeCapParam,
} from "./brain-search";
import { computeGraphLoadProgress } from "./graph-load-status-model";
import type { BrainGraphData } from "./use-brain-graph-data";

const formatCount = (value: number) => value.toLocaleString("en-US");

function capLabel(cap: GraphNodeCapParam) {
  return cap === GRAPH_NODE_CAP_ALL ? "All nodes" : `${formatCount(cap)} nodes`;
}

function MemoryCount({ data }: Readonly<{ data: BrainGraphData }>) {
  if (data.isAwaitingMemories) {
    return <span>Loading memories…</span>;
  }
  const loaded = data.memoriesUnavailable
    ? "—"
    : formatCount(data.memories.length);
  const total = data.memoriesUnavailable
    ? "—"
    : `${data.memoriesTotalIsEstimate ? "~" : ""}${formatCount(data.memoriesTotal)}${data.memoriesTotalIsLowerBound ? "+" : ""}`;
  return (
    <span>
      Loaded <strong className="font-semibold text-foreground">{loaded}</strong>{" "}
      of {total} memories
    </span>
  );
}

function EdgeCount({ data }: Readonly<{ data: BrainGraphData }>) {
  const loaded = formatCount(data.edges.length);
  if (data.edgesTotal === null) {
    return <span>— edges</span>;
  }
  return (
    <span>
      {data.edgesLoading
        ? `${loaded} of ~${formatCount(data.edgesTotal)}`
        : loaded}{" "}
      edges
    </span>
  );
}

/**
 * "Loaded X of ~Y" for the Brain's streamed memory pages, the explicit
 * render cap, live streaming/cap progress bar, and a "Load all" escape hatch.
 * The graph never drops nodes without this bar saying so.
 */
export const GraphLoadStatus = memo(function GraphLoadStatus({
  cap,
  data,
  onCapChange,
}: Readonly<{
  cap: GraphNodeCapParam;
  data: BrainGraphData;
  onCapChange: (cap: GraphNodeCapParam) => void;
}>) {
  const options = useMemo(
    () =>
      GRAPH_NODE_CAP_OPTIONS.includes(cap)
        ? GRAPH_NODE_CAP_OPTIONS
        : [...GRAPH_NODE_CAP_OPTIONS, cap],
    [cap],
  );
  const progress = useMemo(
    () =>
      computeGraphLoadProgress(
        {
          edgesLoading: data.edgesLoading,
          edgesTotal: data.edgesTotal,
          error: data.error,
          hasMoreMemories: data.hasMoreMemories,
          isAwaitingMemories: data.isAwaitingMemories,
          isLoadingMemories: data.isLoadingMemories,
          loadedEdges: data.edges.length,
          loadedMemories: data.memories.length,
          memoriesTotal: data.memoriesTotal,
          memoriesTotalIsLowerBound: data.memoriesTotalIsLowerBound,
          memoriesUnavailable: data.memoriesUnavailable,
        },
        cap,
      ),
    [
      cap,
      data.edges.length,
      data.edgesLoading,
      data.edgesTotal,
      data.error,
      data.hasMoreMemories,
      data.isAwaitingMemories,
      data.isLoadingMemories,
      data.memories.length,
      data.memoriesTotal,
      data.memoriesTotalIsLowerBound,
      data.memoriesUnavailable,
    ],
  );

  return (
    <section
      aria-label="Graph loading status"
      className="grid min-w-0 gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs"
    >
      <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <p
          aria-live="polite"
          className="m-0 inline-flex min-w-0 flex-wrap items-center gap-1.5 text-muted-foreground tabular-nums"
          data-testid="graph-load-status"
        >
          {progress.isStreaming ? (
            <Loader2 aria-hidden="true" className="size-3 animate-spin" />
          ) : null}
          <MemoryCount data={data} />
          <span aria-hidden="true">·</span>
          <EdgeCount data={data} />
          {progress.avgDegree !== null ? (
            <span className="hidden sm:inline">
              · {progress.avgDegree.toFixed(1)} avg links/node
            </span>
          ) : null}
          {progress.tone !== "complete" ? (
            <Badge
              className="h-5 px-1.5 text-[10px]"
              variant={progress.tone === "error" ? "outline" : "secondary"}
            >
              {progress.statusBadge}
            </Badge>
          ) : null}
          {data.lensTruncated ? (
            <span>· This lens holds more than the graph can show</span>
          ) : null}
          {data.error ? (
            <span className="text-destructive" role="alert">
              · {data.error}
            </span>
          ) : null}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          {data.error ? (
            <Button
              onClick={data.retry}
              size="sm"
              type="button"
              variant="outline"
            >
              Retry
            </Button>
          ) : null}
          <Select
            onValueChange={(value) =>
              onCapChange(
                value === GRAPH_NODE_CAP_ALL
                  ? GRAPH_NODE_CAP_ALL
                  : Number(value),
              )
            }
            value={String(cap)}
          >
            <SelectTrigger aria-label="Node cap" className="h-9 w-[176px]">
              <span className="text-muted-foreground">Cap</span>
              <SelectValue />
            </SelectTrigger>
            <SelectContent align="end">
              {options.map((option) => (
                <SelectItem key={option} value={String(option)}>
                  {capLabel(option)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {progress.isCapped ? (
            <Button
              onClick={() => onCapChange(GRAPH_NODE_CAP_ALL)}
              size="sm"
              type="button"
              variant="outline"
            >
              Load all
            </Button>
          ) : null}
        </div>
      </div>

      {progress.showProgressBar && progress.memoryPercent !== null ? (
        <div
          aria-label="Graph memory loading progress"
          aria-valuemax={100}
          aria-valuemin={0}
          aria-valuenow={progress.memoryPercent}
          className="h-1.5 w-full overflow-hidden rounded-full bg-border"
          role="progressbar"
        >
          <div
            className={
              progress.isStreaming
                ? "h-full rounded-full bg-primary transition-[width] duration-300"
                : "h-full rounded-full bg-amber-500 transition-[width] duration-300"
            }
            style={{ width: `${Math.max(4, progress.memoryPercent)}%` }}
          />
        </div>
      ) : null}
    </section>
  );
});
