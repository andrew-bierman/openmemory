import { GRAPH_NODE_CAP_ALL, type GraphNodeCapParam } from "./brain-search";

export type GraphLoadProgressInput = Readonly<{
  edgesLoading: boolean;
  edgesTotal: number | null;
  error: string | null;
  hasMoreMemories: boolean;
  isAwaitingMemories: boolean;
  isLoadingMemories: boolean;
  loadedEdges: number;
  loadedMemories: number;
  memoriesTotal: number;
  memoriesTotalIsLowerBound: boolean;
  memoriesUnavailable: boolean;
}>;

export type GraphLoadStatusTone = "error" | "loading" | "capped" | "complete";

export type GraphLoadProgress = Readonly<{
  avgDegree: number | null;
  isCapped: boolean;
  isStreaming: boolean;
  memoryPercent: number | null;
  showProgressBar: boolean;
  statusBadge: string;
  tone: GraphLoadStatusTone;
}>;

/**
 * Derives progress percentage, cap state, average links/node, and accessible
 * status label for the Brain graph streaming status bar.
 */
export function computeGraphLoadProgress(
  input: GraphLoadProgressInput,
  cap: GraphNodeCapParam,
): GraphLoadProgress {
  const isStreaming = input.isLoadingMemories || input.edgesLoading;
  const isCapped = input.hasMoreMemories && cap !== GRAPH_NODE_CAP_ALL;

  let memoryPercent: number | null = null;
  if (!input.isAwaitingMemories && !input.memoriesUnavailable) {
    if (input.memoriesTotal <= 0) {
      memoryPercent = 100;
    } else {
      const rawPct = Math.round(
        (input.loadedMemories / input.memoriesTotal) * 100,
      );
      if (input.memoriesTotalIsLowerBound && (isStreaming || isCapped)) {
        memoryPercent = Math.min(99, Math.max(0, rawPct));
      } else {
        memoryPercent = Math.min(100, Math.max(0, rawPct));
      }
    }
  }

  const avgDegree =
    !input.isAwaitingMemories &&
    !input.memoriesUnavailable &&
    input.loadedMemories > 0 &&
    input.edgesTotal !== null
      ? Math.round(((2 * input.loadedEdges) / input.loadedMemories) * 10) / 10
      : null;

  let tone: GraphLoadStatusTone = "complete";
  let statusBadge = "Ready";
  if (input.error) {
    tone = "error";
    statusBadge = "Error";
  } else if (isStreaming) {
    tone = "loading";
    statusBadge =
      memoryPercent !== null ? `Streaming ${memoryPercent}%` : "Streaming";
  } else if (isCapped) {
    tone = "capped";
    statusBadge =
      memoryPercent !== null ? `Capped (${memoryPercent}%)` : "Capped";
  }

  const showProgressBar =
    memoryPercent !== null && (isStreaming || isCapped) && !input.error;

  return {
    avgDegree,
    isCapped,
    isStreaming,
    memoryPercent,
    showProgressBar,
    statusBadge,
    tone,
  };
}
