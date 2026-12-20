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
    mutationFn: api.forgetMemory,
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
