import { Button } from "@openmemory/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useWorkspaceInvalidation } from "../workspace/queries";
import {
  useWorkspace,
  useWorkspaceFeedback,
} from "../workspace/workspace-context";

/** Export the graph to R2 and queue a semantic index repair. */
export function GraphMaintenanceActions() {
  const { api } = useWorkspace();
  const { reportError, setError } = useWorkspaceFeedback();
  const queryClient = useQueryClient();
  const { invalidateIndexHealth } = useWorkspaceInvalidation();
  const exportGraph = useMutation({
    mutationFn: api.exportGraph,
    onError: reportError,
    onMutate: () => setError(null),
    // Exports count against the account's daily export quota.
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: ["openmemory", "account"] }),
  });
  const repairIndex = useMutation({
    mutationFn: api.repairIndex,
    onError: reportError,
    onMutate: () => setError(null),
    onSuccess: invalidateIndexHealth,
  });
  const busy = exportGraph.isPending || repairIndex.isPending;

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        disabled={busy}
        onClick={() => exportGraph.mutate()}
        type="button"
        variant="outline"
      >
        Export
      </Button>
      <Button
        disabled={busy}
        onClick={() => repairIndex.mutate()}
        type="button"
        variant="outline"
      >
        Repair index
      </Button>
      <span
        aria-live="polite"
        className="text-xs text-muted-foreground"
        role="status"
      >
        {exportGraph.data
          ? `${exportGraph.data.memoryCount} memories exported`
          : null}
        {exportGraph.data && repairIndex.data ? " · " : null}
        {repairIndex.data
          ? `${repairIndex.data.attempted} memories queued · ${repairIndex.data.staleVectors.attempted} stale checked`
          : null}
      </span>
    </div>
  );
}
