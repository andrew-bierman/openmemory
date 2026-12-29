import type { UpdateMemoryInput } from "@openmemory/client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useRef } from "react";
import { toast } from "sonner";
import { useWorkspaceInvalidation } from "../workspace/queries";
import { type QueryScope, workspaceKeys } from "../workspace/query-keys";
import {
  useWorkspace,
  useWorkspaceFeedback,
} from "../workspace/workspace-context";
import { loadEarlierVersions } from "./memory-history-model";

/** Under the `memory` prefix, so whatever refreshes a memory refreshes this. */
const memoryHistoryKey = (scope: QueryScope, memoryId: string) =>
  ["openmemory", "memory", "history", memoryId, ...scope] as const;

/** The history of one memory and the versions it replaced. */
export function useMemoryHistoryQuery(memoryId: string, enabled: boolean) {
  const { api, canQueryTenant, queryScope } = useWorkspace();
  return useQuery({
    enabled: canQueryTenant && enabled,
    queryKey: memoryHistoryKey(queryScope, memoryId),
    queryFn: async ({ signal }) => {
      const history = await api.getMemoryHistory(memoryId, {}, { signal });
      const earlier = await loadEarlierVersions(history.current, (id) =>
        api.getMemory(id, { signal }),
      );
      return { earlier, history };
    },
  });
}

/**
 * Save an edit once per click. Resolves with the new version, which has an id
 * of its own, or with `null` when nothing was saved.
 */
export function useUpdateMemory() {
  const { api, queryScope } = useWorkspace();
  const { reportError, setError } = useWorkspaceFeedback();
  const { invalidateMemoryGraph } = useWorkspaceInvalidation();
  const queryClient = useQueryClient();
  const inFlight = useRef(new Set<string>());
  const { isPending, mutateAsync } = useMutation({
    mutationFn: ({ id, input }: { id: string; input: UpdateMemoryInput }) =>
      api.updateMemory(id, input),
    onError: reportError,
    onMutate: () => setError(null),
    onSuccess: (updated) => {
      // The inspector moves on to this version: show it without a loading gap.
      queryClient.setQueryData(
        workspaceKeys.memory(queryScope, updated.id),
        updated,
      );
      // Not awaited: the edit is stored, so the dialog need not wait for it.
      void invalidateMemoryGraph();
    },
  });
  const update = useCallback(
    async (id: string, input: UpdateMemoryInput) => {
      if (inFlight.current.has(id)) {
        return null;
      }
      inFlight.current.add(id);
      try {
        const updated = await mutateAsync({ id, input });
        toast.success("Memory updated");
        return updated;
      } catch {
        // Reported through onError.
        return null;
      } finally {
        inFlight.current.delete(id);
      }
    },
    [mutateAsync],
  );
  return { isPending, update };
}
