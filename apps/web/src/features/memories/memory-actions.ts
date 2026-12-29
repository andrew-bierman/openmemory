import { useMutation } from "@tanstack/react-query";
import { useCallback, useRef } from "react";
import { toast } from "sonner";
import { bulkForgetMessage, runBounded } from "./memory-selection";
import { useWorkspaceInvalidation } from "../workspace/queries";
import {
  useWorkspace,
  useWorkspaceFeedback,
} from "../workspace/workspace-context";

/** Forget a memory once per click; refreshes only memory/graph caches. */
export function useForgetMemory() {
  const { api } = useWorkspace();
  const { reportError, setError } = useWorkspaceFeedback();
  const { invalidateMemoryGraph } = useWorkspaceInvalidation();
  const inFlight = useRef(new Set<string>());
  const { mutateAsync } = useMutation({
    mutationFn: (id: string) => api.forgetMemory(id),
    onError: reportError,
    onMutate: () => setError(null),
    onSuccess: invalidateMemoryGraph,
  });
  return useCallback(
    async (id: string) => {
      if (inFlight.current.has(id)) {
        return;
      }
      inFlight.current.add(id);
      try {
        await mutateAsync(id);
        toast.success("Memory forgotten");
      } catch {
        // Reported through onError.
      } finally {
        inFlight.current.delete(id);
      }
    },
    [mutateAsync],
  );
}

/** Memories forgotten at once, so a big selection never floods the API. */
export const BULK_FORGET_CONCURRENCY = 4;

/**
 * Forget many memories: bounded parallelism, one cache refresh and one toast
 * for the whole batch. Resolves with the ids that were really forgotten.
 */
export function useForgetMemories() {
  const { api } = useWorkspace();
  const { reportError, setError } = useWorkspaceFeedback();
  const { invalidateMemoryGraph } = useWorkspaceInvalidation();
  const running = useRef(false);
  return useCallback(
    async (ids: readonly string[]) => {
      if (running.current || ids.length === 0) {
        return [];
      }
      running.current = true;
      setError(null);
      try {
        const result = await runBounded(
          ids,
          async (id) => {
            await api.forgetMemory(id);
          },
          BULK_FORGET_CONCURRENCY,
        );
        // One refresh for the batch, not one per memory.
        await invalidateMemoryGraph();
        if (result.failed.length > 0) {
          reportError(new Error(bulkForgetMessage(result)));
        } else {
          toast.success(bulkForgetMessage(result));
        }
        return result.succeeded;
      } finally {
        running.current = false;
      }
    },
    [api, invalidateMemoryGraph, reportError, setError],
  );
}

/** Record MemRL helpful/unhelpful utility feedback once per click. */
export function useReinforceMemory() {
  const { api } = useWorkspace();
  const { reportError, setError } = useWorkspaceFeedback();
  const { invalidateMemoryGraph } = useWorkspaceInvalidation();
  const inFlight = useRef(new Set<string>());
  const { mutateAsync } = useMutation({
    mutationFn: ({ id, helpful }: { id: string; helpful: boolean }) =>
      api.feedbackMemory(id, { helpful }),
    onError: reportError,
    onMutate: () => setError(null),
    onSuccess: invalidateMemoryGraph,
  });
  return useCallback(
    async (id: string, helpful: boolean) => {
      if (inFlight.current.has(id)) {
        return;
      }
      inFlight.current.add(id);
      try {
        await mutateAsync({ id, helpful });
        toast.success(
          helpful ? "Marked memory helpful" : "Marked memory noisy",
        );
      } catch {
        // Reported through onError.
      } finally {
        inFlight.current.delete(id);
      }
    },
    [mutateAsync],
  );
}
