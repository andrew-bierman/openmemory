import type { GraphEdge, Memory } from "@openmemory/client";
import { Badge, Button } from "@openmemory/ui";
import { getMemoryNeighborDetails } from "../../dashboard-model";
import { LensAssignment } from "../lenses/lens-assignment";
import { AllMemoriesNote } from "../lenses/lens-controls";
import type { LoadState } from "../workspace/load-state";
import { PendingBlock } from "../workspace/pending-value";

export function MemoryMeta({ memory }: Readonly<{ memory: Memory }>) {
  return (
    <div className="flex min-w-0 flex-wrap gap-1.5">
      <Badge variant="secondary">{memory.type}</Badge>
      <Badge variant="outline">{memory.status}</Badge>
      {memory.tags.map((tag) => (
        <Badge key={tag} variant="outline">
          {tag}
        </Badge>
      ))}
      {memory.entityIds.map((entityId) => (
        <Badge key={entityId} variant="secondary">
          {entityId}
        </Badge>
      ))}
    </div>
  );
}

function NeighborList({
  memories,
  memory,
  neighbors,
  neighborsState,
  onInspect,
}: Readonly<{
  memories: Memory[];
  memory: Memory;
  neighbors: GraphEdge[];
  neighborsState: LoadState;
  onInspect: (id: string) => void;
}>) {
  if (neighborsState === "loading") {
    return <PendingBlock className="h-20" label="Loading graph neighbors" />;
  }
  if (neighborsState !== "ready") {
    return (
      <p className="m-0 text-xs text-muted-foreground">
        Graph neighbors are unavailable.
      </p>
    );
  }
  const neighborDetails = getMemoryNeighborDetails(memory, neighbors, memories);
  if (neighborDetails.length === 0) {
    return (
      <p className="m-0 text-xs text-muted-foreground">
        No graph neighbors yet.
      </p>
    );
  }
  return (
    <ul
      aria-label="Graph neighbor relationships"
      className="m-0 grid list-none gap-2 p-0"
    >
      {neighborDetails.map((detail) => (
        <li
          className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2.5 rounded-lg border border-border bg-card p-3"
          key={`${detail.edge.sourceId}:${detail.edge.relationship}:${detail.edge.targetId}`}
        >
          <div className="col-span-full flex items-center justify-between gap-2 text-xs text-muted-foreground">
            <Badge variant="secondary">{detail.edge.relationship}</Badge>
            <span className="tabular-nums">
              {detail.edge.weight.toFixed(2)}
            </span>
          </div>
          <div className="min-w-0">
            <strong className="mb-0.5 block text-xs font-semibold text-foreground">
              {detail.direction === "outgoing" ? "To" : "From"} ·{" "}
              {detail.relatedMemory?.type ?? "External memory"}
            </strong>
            <p className="m-0 line-clamp-2 wrap-anywhere text-xs leading-snug text-muted-foreground">
              {detail.relatedMemory?.content ??
                `Memory ${detail.relatedMemoryId}`}
            </p>
          </div>
          {detail.relatedMemory ? (
            <Button
              onClick={() => onInspect(detail.relatedMemoryId)}
              size="sm"
              type="button"
              variant="outline"
            >
              Inspect
            </Button>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

/** Focused memory card plus its typed graph neighbors. */
export function MemoryDetail({
  memory,
  memories,
  neighbors,
  neighborsState = "ready",
  onForget,
  onInspect,
}: Readonly<{
  memory: Memory | null;
  memories: Memory[];
  neighbors: GraphEdge[];
  neighborsState?: LoadState;
  onForget: (id: string) => Promise<void>;
  onInspect: (id: string) => void;
}>) {
  if (!memory) {
    return (
      <p className="m-0 text-xs text-muted-foreground">
        Select a memory to inspect its graph.
      </p>
    );
  }
  return (
    <div className="flex min-w-0 flex-col gap-3.5">
      <h2 className="m-0 text-sm font-semibold tracking-tight text-foreground">
        Memory Detail
      </h2>
      <article className="memory flex min-w-0 flex-col gap-2.5 rounded-lg border border-border bg-card p-3.5 shadow-xs">
        <p className="m-0 break-words text-sm leading-relaxed text-foreground">
          {memory.content}
        </p>
        <MemoryMeta memory={memory} />
        {memory.status !== "forgotten" && (
          <div>
            <Button
              onClick={() => void onForget(memory.id)}
              size="sm"
              type="button"
              variant="outline"
            >
              Forget
            </Button>
          </div>
        )}
        {memory.status !== "forgotten" && (
          <LensAssignment key={memory.id} memoryId={memory.id} />
        )}
      </article>
      <div className="flex flex-wrap items-baseline gap-2">
        <h2 className="m-0 text-sm font-semibold tracking-tight text-foreground">
          Neighbors
        </h2>
        <AllMemoriesNote />
      </div>
      <NeighborList
        memories={memories}
        memory={memory}
        neighbors={neighbors}
        neighborsState={neighborsState}
        onInspect={onInspect}
      />
    </div>
  );
}
