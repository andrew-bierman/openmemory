import type { SnapshotRestorePreview } from "@openmemory/client";
import {
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  InfoTooltip,
  Input,
  Label,
} from "@openmemory/ui";
import { useMutation, useQuery } from "@tanstack/react-query";
import { History } from "lucide-react";
import { type FormEvent, useState } from "react";
import { formatError } from "../../lib/format";
import { StatList } from "../sandboxes/stat-list";
import {
  formatTimestamp,
  snapshotReasonLabel,
  snapshotTitle,
} from "../sandboxes/sandbox-model";
import { useMainTenantId } from "../sandboxes/sandbox-queries";
import { PendingBlock } from "../workspace/pending-value";
import {
  useAccountQuery,
  useWorkspaceInvalidation,
} from "../workspace/queries";
import { useSessionLoadState } from "../workspace/use-load-state";
import { workspaceKeys } from "../workspace/query-keys";
import { useWorkspace } from "../workspace/workspace-context";
import { useSafetySnapshotNotice } from "./snapshot-restore";

function PluginPlan({
  preview,
}: Readonly<{ preview: SnapshotRestorePreview }>) {
  const plan = preview.plugins;
  const notRestored = preview.pluginsNotRestored;
  if (!plan && notRestored.length === 0) {
    return null;
  }
  const parts = plan
    ? [
        plan.restored.length > 0 ? `${plan.restored.length} restored` : null,
        plan.disabled.length > 0 ? `${plan.disabled.length} disabled` : null,
        plan.unchanged.length > 0 ? `${plan.unchanged.length} unchanged` : null,
      ].filter(Boolean)
    : [];
  return (
    <div className="grid gap-1 text-xs text-muted-foreground">
      {parts.length > 0 ? (
        <p className="m-0 flex items-center gap-1.5">
          <span>Plugins: {parts.join(" · ")}</span>
          <InfoTooltip
            content="Plugins added after this snapshot are disabled, not deleted. Signing secrets are kept."
            label="About plugin changes"
          />
        </p>
      ) : null}
      {notRestored.length > 0 ? (
        <p
          className="m-0 text-amber-700 dark:text-amber-300"
          data-testid="plugins-not-restored"
        >
          Not restored (deleted since):{" "}
          {notRestored.map((plugin) => plugin.name).join(", ")}
        </p>
      ) : null}
    </div>
  );
}

function LensPlan({ preview }: Readonly<{ preview: SnapshotRestorePreview }>) {
  const { lensesNotRestored, lensesRestored } = preview;
  const names = (lenses: ReadonlyArray<{ name: string }>) =>
    lenses.map((lens) => lens.name).join(", ");
  if (lensesRestored.length === 0 && lensesNotRestored.length === 0) {
    return null;
  }
  return (
    <div className="grid min-w-0 gap-1 text-xs wrap-anywhere text-muted-foreground">
      {lensesRestored.length > 0 ? (
        <p className="m-0" data-testid="lenses-restored">
          Lenses brought back: {names(lensesRestored)}
        </p>
      ) : null}
      {lensesNotRestored.length > 0 ? (
        <p
          className="m-0 text-amber-700 dark:text-amber-300"
          data-testid="lenses-not-restored"
        >
          Lenses not restored (limit reached): {names(lensesNotRestored)}
        </p>
      ) : null}
    </div>
  );
}

function RestorePreviewBody({
  preview,
}: Readonly<{ preview: SnapshotRestorePreview }>) {
  return (
    <div className="grid gap-3">
      <StatList
        label="Restore preview"
        stats={[
          ["Memories", preview.incoming.memories],
          ["Edges", preview.incoming.edges],
          ["Replaces", preview.impact.wouldDelete.memories],
        ]}
      />
      <PluginPlan preview={preview} />
      <LensPlan preview={preview} />
    </div>
  );
}

/**
 * Preview-then-confirm restore of a Main snapshot. Restoring replaces the
 * graph, so the user types the tenant id, as for a replace import.
 */
export function RestoreSnapshotDialog({
  onOpenChange,
  open,
  snapshotId,
}: Readonly<{
  onOpenChange: (open: boolean) => void;
  open: boolean;
  snapshotId: string;
}>) {
  const { mainApi, mainScope, sandboxId } = useWorkspace();
  const tenantId = useMainTenantId();
  const accountState = useSessionLoadState()(useAccountQuery());
  const { invalidateMemoryGraph } = useWorkspaceInvalidation();
  const notify = useSafetySnapshotNotice();
  const [confirmTenantId, setConfirmTenantId] = useState("");
  const preview = useQuery({
    enabled: open && Boolean(tenantId),
    gcTime: 0,
    queryKey: workspaceKeys.restorePreview(mainScope, snapshotId),
    queryFn: ({ signal }) =>
      mainApi.restoreSnapshot(
        snapshotId,
        { confirmTenantId: tenantId ?? "", preview: true },
        { signal },
      ),
    retry: false,
    staleTime: 0,
  });
  const restore = useMutation({
    mutationFn: () =>
      mainApi.restoreSnapshot(snapshotId, {
        confirmTenantId: confirmTenantId.trim(),
      }),
    onSuccess: async (result) => {
      onOpenChange(false);
      notify("Snapshot restored", result);
      await invalidateMemoryGraph();
    },
  });
  const canRestore =
    Boolean(tenantId) &&
    confirmTenantId.trim() === tenantId &&
    preview.isSuccess &&
    !restore.isPending;
  const snapshot = preview.data?.snapshot;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (canRestore) {
      restore.mutate();
    }
  }

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className="sm:max-w-md">
        <form className="grid gap-4" onSubmit={submit}>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <History aria-hidden="true" className="size-4 shrink-0" />
              Restore snapshot
            </DialogTitle>
            <DialogDescription>
              {snapshot
                ? `${snapshotTitle(snapshot)} · ${snapshotReasonLabel(snapshot)} · ${formatTimestamp(snapshot.createdAt)} UTC`
                : "Replaces Main with this snapshot."}
            </DialogDescription>
          </DialogHeader>
          {preview.data ? (
            <RestorePreviewBody preview={preview.data} />
          ) : preview.isError ? (
            <p className="m-0 text-xs text-destructive" role="alert">
              {formatError(preview.error)}
            </p>
          ) : tenantId || accountState === "loading" ? (
            <PendingBlock className="h-16" label="Loading restore preview" />
          ) : (
            // The preview needs the tenant id, which comes with the account.
            <p className="m-0 text-xs text-destructive" role="alert">
              Couldn’t load your account, so this restore can’t be previewed.
            </p>
          )}
          {sandboxId ? (
            <p className="m-0 text-xs text-muted-foreground">
              Restores Main, not this sandbox.
            </p>
          ) : null}
          <div className="grid gap-1.5">
            <Label htmlFor="restore-confirm-tenant">
              Type{" "}
              <code className="font-mono wrap-anywhere">
                {tenantId ?? "tenant id"}
              </code>{" "}
              to confirm
            </Label>
            <Input
              autoComplete="off"
              disabled={restore.isPending}
              id="restore-confirm-tenant"
              onChange={(event) => setConfirmTenantId(event.target.value)}
              placeholder={tenantId}
              value={confirmTenantId}
            />
          </div>
          {restore.isError ? (
            <p className="m-0 text-xs text-destructive" role="alert">
              {formatError(restore.error)}
            </p>
          ) : null}
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </DialogClose>
            <Button disabled={!canRestore} type="submit" variant="destructive">
              {restore.isPending ? "Restoring…" : "Restore"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
