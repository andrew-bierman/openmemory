import type { Memory, MemoryPage } from "@openmemory/client";
import type { InfiniteData } from "@tanstack/react-query";
import { EMPTY_MEMORIES } from "./query-keys";

export type MemoryPageSummary = {
  /** Loaded rows, de-duplicated by id, in server order. */
  memories: Memory[];
  /** First-page `totalEstimate`, or the loaded count when the server omits it. */
  total: number;
  totalIsLowerBound: boolean;
};

export function summarizeMemoryPages(
  data: InfiniteData<MemoryPage, unknown> | undefined,
): MemoryPageSummary {
  if (!data || data.pages.length === 0) {
    return { memories: EMPTY_MEMORIES, total: 0, totalIsLowerBound: false };
  }
  const seen = new Set<string>();
  const memories: Memory[] = [];
  for (const page of data.pages) {
    for (const memory of page.items) {
      if (!seen.has(memory.id)) {
        seen.add(memory.id);
        memories.push(memory);
      }
    }
  }
  const [first] = data.pages;
  const lastPage = data.pages.at(-1);
  const hasMore = Boolean(lastPage?.nextCursor);
  const estimate = first?.totalEstimate;
  return {
    memories,
    total: Math.max(estimate ?? memories.length, memories.length),
    // Without a server estimate, more pages mean the count is a floor.
    totalIsLowerBound:
      first?.totalIsLowerBound ?? (estimate === undefined && hasMore),
  };
}
