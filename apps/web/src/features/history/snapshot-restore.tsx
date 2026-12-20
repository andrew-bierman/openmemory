import {
  createContext,
  lazy,
  type ReactNode,
  Suspense,
  useCallback,
  useContext,
  useMemo,
  useState,
} from "react";
import { toast } from "sonner";
import {
  readSafetySnapshot,
  safetyWarningLabel,
} from "../sandboxes/sandbox-model";
import { useWorkspaceInvalidation } from "../workspace/queries";

const RestoreSnapshotDialog = lazy(() =>
  import("./restore-snapshot-dialog").then((module) => ({
    default: module.RestoreSnapshotDialog,
  })),
);

type SnapshotRestoreContextValue = {
  openRestore: (snapshotId: string) => void;
};

const SnapshotRestoreContext =
  createContext<SnapshotRestoreContextValue | null>(null);

/**
 * Owns the one restore dialog, so History rows and "Undo" toasts open the
 * same preview-and-confirm flow. The dialog code loads on first use.
 */
export function SnapshotRestoreProvider({
  children,
}: Readonly<{ children: ReactNode }>) {
  const [snapshotId, setSnapshotId] = useState<string | null>(null);
  const value = useMemo(() => ({ openRestore: setSnapshotId }), []);
  return (
    <SnapshotRestoreContext.Provider value={value}>
      {children}
      {snapshotId ? (
        <Suspense fallback={null}>
          <RestoreSnapshotDialog
            key={snapshotId}
            onOpenChange={(open) => {
              if (!open) {
                setSnapshotId(null);
              }
            }}
            open
            snapshotId={snapshotId}
          />
        </Suspense>
      ) : null}
    </SnapshotRestoreContext.Provider>
  );
}

export function useSnapshotRestore(): SnapshotRestoreContextValue {
  const value = useContext(SnapshotRestoreContext);
  if (!value) {
    throw new Error(
      "useSnapshotRestore must be used inside SnapshotRestoreProvider.",
    );
  }
  return value;
}

const NOTICE_DURATION_MS = 12_000;

/**
 * Toast for a destructive operation's result. A saved safety snapshot gets an
 * "Undo" action that opens its restore confirm; a failed one says the change
 * has no undo point.
 */
export function useSafetySnapshotNotice() {
  const { openRestore } = useSnapshotRestore();
  const { invalidateHistory } = useWorkspaceInvalidation();
  return useCallback(
    (title: string, result: unknown) => {
      const outcome = readSafetySnapshot(result);
      void invalidateHistory();
      if (outcome?.status === "created" || outcome?.status === "reused") {
        const { snapshotId } = outcome;
        toast.success(title, {
          action: { label: "Undo", onClick: () => openRestore(snapshotId) },
          description: "Safety snapshot saved in History.",
          duration: NOTICE_DURATION_MS,
        });
        return;
      }
      if (outcome?.status === "failed") {
        toast.warning(title, {
          description: `No safety snapshot: ${safetyWarningLabel(outcome.warning)}.`,
          duration: NOTICE_DURATION_MS,
        });
        return;
      }
      toast.success(title);
    },
    [invalidateHistory, openRestore],
  );
}
