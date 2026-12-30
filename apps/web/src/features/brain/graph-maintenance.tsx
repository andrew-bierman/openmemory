import { Button } from "@openmemory/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Copy } from "lucide-react";
import { toast } from "sonner";
import { useWorkspaceInvalidation } from "../workspace/queries";
import {
  useWorkspace,
  useWorkspaceFeedback,
} from "../workspace/workspace-context";
import { formatExportBytes } from "./graph-stats-model";

const COLAB_PIPELINE_CMD =
  "openmemory export > openmemory-export.json && python3 ml/colab/run_pipeline.py --export openmemory-export.json --auto-eval --out openmemory-colab-patch.json";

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

  async function copyText(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(`Copied ${label}`);
    } catch {
      toast.error(`Unable to copy ${label}.`);
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        disabled={busy}
        onClick={() => exportGraph.mutate()}
        type="button"
        variant="outline"
      >
        {exportGraph.isPending ? "Exporting..." : "Export"}
      </Button>
      <Button
        disabled={busy}
        onClick={() => repairIndex.mutate()}
        type="button"
        variant="outline"
      >
        {repairIndex.isPending ? "Repairing..." : "Repair index"}
      </Button>
      {exportGraph.data ? (
        <>
          <Button
            onClick={() => void copyText(exportGraph.data.key, "export key")}
            size="sm"
            type="button"
            variant="ghost"
          >
            <Copy aria-hidden="true" className="h-3.5 w-3.5" />
            Copy key
          </Button>
          <Button
            onClick={() =>
              void copyText(COLAB_PIPELINE_CMD, "Colab ML pipeline command")
            }
            size="sm"
            type="button"
            variant="ghost"
          >
            <Copy aria-hidden="true" className="h-3.5 w-3.5" />
            Colab CLI
          </Button>
        </>
      ) : null}
      <span
        aria-live="polite"
        className="text-xs text-muted-foreground tabular-nums"
        role="status"
      >
        {exportGraph.data
          ? `${exportGraph.data.memoryCount.toLocaleString("en-US")} memories · ${exportGraph.data.edgeCount.toLocaleString("en-US")} edges · ${formatExportBytes(exportGraph.data.bytes)} exported`
          : null}
        {exportGraph.data && repairIndex.data ? " · " : null}
        {repairIndex.data
          ? `${repairIndex.data.attempted} memories queued · ${repairIndex.data.staleVectors.attempted} stale checked`
          : null}
      </span>
    </div>
  );
}
