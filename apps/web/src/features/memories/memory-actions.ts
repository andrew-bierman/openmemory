import { useMutation } from "@tanstack/react-query";
import { useCallback, useRef } from "react";
import { toast } from "sonner";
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
