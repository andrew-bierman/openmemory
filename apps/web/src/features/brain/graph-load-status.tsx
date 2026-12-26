import {
  Button,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@openmemory/ui";
import { Loader2 } from "lucide-react";
import type { BrainGraphData } from "./use-brain-graph-data";
import {
  GRAPH_NODE_CAP_ALL,
  GRAPH_NODE_CAP_OPTIONS,
  type GraphNodeCapParam,
} from "./brain-search";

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
 * render cap, and a "Load all" escape hatch. The graph never drops nodes
 * without this bar saying so.
 */
export function GraphLoadStatus({
  cap,
  data,
  onCapChange,
}: Readonly<{
  cap: GraphNodeCapParam;
  data: BrainGraphData;
  onCapChange: (cap: GraphNodeCapParam) => void;
}>) {
  const options = GRAPH_NODE_CAP_OPTIONS.includes(cap)
    ? GRAPH_NODE_CAP_OPTIONS
    : [...GRAPH_NODE_CAP_OPTIONS, cap];
  const isLoading = data.isLoadingMemories || data.edgesLoading;
  return (
    <section
      aria-label="Graph loading status"
      className="flex min-w-0 flex-col gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs sm:flex-row sm:items-center sm:justify-between"
    >
      <p
        aria-live="polite"
        className="m-0 inline-flex min-w-0 flex-wrap items-center gap-1.5 text-muted-foreground tabular-nums"
        data-testid="graph-load-status"
      >
        {isLoading ? (
          <Loader2 aria-hidden="true" className="size-3 animate-spin" />
        ) : null}
        <MemoryCount data={data} />
        <span aria-hidden="true">·</span>
        <EdgeCount data={data} />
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
              value === GRAPH_NODE_CAP_ALL ? GRAPH_NODE_CAP_ALL : Number(value),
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
        {data.hasMoreMemories && cap !== GRAPH_NODE_CAP_ALL ? (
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
    </section>
  );
}
