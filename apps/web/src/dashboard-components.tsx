import type {
  GraphEdge,
  GraphRelationshipDefinition,
  Memory,
} from "@openmemory/client";
import type { MemoryLabConfig } from "@openmemory/core";
import { lazy, Suspense } from "react";

const BrainKnowledgeMap = lazy(() =>
  import("./brain-graph")
    .then((module) => ({
      default: module.BrainKnowledgeMap,
    }))
    .catch(() => ({
      default: () => (
        <div
          className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-200"
          role="alert"
        >
          Unable to load the Knowledge Map explorer. Try refreshing the page.
        </div>
      ),
    })),
);

export function KnowledgeMap(
  props: Readonly<{
    graphRelationship: string;
    graphSearch: string;
    graphType: string;
    memories: Memory[];
    /** Render cap; nodes past it are counted, never silently dropped. */
    maxNodes?: number;
    memoryLabConfig?: MemoryLabConfig;
    neighbors: GraphEdge[];
    onGraphRelationshipChange: (value: string) => void;
    onGraphSearchChange: (value: string) => void;
    onGraphTypeChange: (value: string) => void;
    onInspect: (id: string) => Promise<void>;
    onPrefetch?: (id: string) => void;
    onUpdateMemoryLabConfig?: (
      updater: (previous: MemoryLabConfig) => MemoryLabConfig,
    ) => void;
    relationshipCatalog: GraphRelationshipDefinition[];
    selectedMemoryId: string | null;
  }>,
) {
  return (
    <Suspense
      fallback={
        <div className="grid min-h-[360px] place-items-center">
          <p className="text-sm text-muted-foreground">
            Loading Knowledge Map...
          </p>
        </div>
      }
    >
      <BrainKnowledgeMap {...props} />
    </Suspense>
  );
}
