import type { Snapshot, SnapshotList } from "@openmemory/client";
import {
  Badge,
  Button,
  Card,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  InfoTooltip,
  Input,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@openmemory/ui";
import { useMutation } from "@tanstack/react-query";
import { Camera, History, ShieldCheck, Trash2 } from "lucide-react";
import { type FormEvent, memo, useMemo, useState } from "react";
import { toast } from "sonner";
import { useMinuteClock } from "../../lib/clock";
import { formatError } from "../../lib/format";
import {
  formatBytes,
  formatRelativeTime,
  formatTimestamp,
  snapshotReasonLabel,
  snapshotTitle,
} from "../sandboxes/sandbox-model";
import { useSnapshotsQuery } from "../sandboxes/sandbox-queries";
import { PendingBlock, PendingValue } from "../workspace/pending-value";
import { useWorkspaceInvalidation } from "../workspace/queries";
import { useTenantLoadState } from "../workspace/use-load-state";
import { useWorkspace } from "../workspace/workspace-context";
import { useSnapshotRestore } from "./snapshot-restore";
import {
  countSnapshotsByFilter,
  filterSnapshots,
  groupSnapshotsByDay,
  type SnapshotFilter,
} from "./snapshot-timeline-model";

/** Rows rendered per "Show more" step. Plans keep at most 70 snapshots. */
const PAGE_SIZE = 20;
const LABEL_MAX = 120;
const EMPTY_SNAPSHOTS: Snapshot[] = [];

function SnapshotNowForm({
  list,
}: Readonly<{ list: SnapshotList | undefined }>) {
  const { mainApi } = useWorkspace();
  const { invalidateHistory } = useWorkspaceInvalidation();
  const [label, setLabel] = useState("");
  const atCap =
    list !== undefined && list.usage.manual >= list.limits.maxSnapshots;
  const unavailable = list !== undefined && !list.storageConfigured;
  const create = useMutation({
    mutationFn: (input: { label?: string }) => mainApi.createSnapshot(input),
    onError: (caught) => toast.error(formatError(caught)),
    onSuccess: async () => {
      setLabel("");
      toast.success("Snapshot saved");
      await invalidateHistory();
    },
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (atCap || unavailable || create.isPending) {
      return;
    }
    const trimmed = label.trim();
    create.mutate(trimmed ? { label: trimmed } : {});
  }

  return (
    <form
      className="flex min-w-0 flex-1 flex-col gap-2 sm:flex-row sm:items-center"
      onSubmit={submit}
    >
      <Input
        aria-label="Snapshot label"
        autoComplete="off"
        className="h-10 sm:h-9 sm:max-w-64"
        disabled={create.isPending || unavailable}
        maxLength={LABEL_MAX}
        onChange={(event) => setLabel(event.target.value)}
        placeholder="Label (optional)"
        value={label}
      />
      <Button
        className="h-10 sm:h-9"
        disabled={atCap || unavailable || create.isPending}
        type="submit"
      >
        <Camera aria-hidden="true" className="size-4" />
        {create.isPending ? "Saving…" : "Snapshot now"}
      </Button>
    </form>
  );
}

function PlanCaps({ list }: Readonly<{ list: SnapshotList }>) {
  return (
    <p
      className="m-0 flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground tabular-nums"
      data-testid="snapshot-caps"
    >
      {list.usage.manual}/{list.limits.maxSnapshots} manual · {list.usage.auto}/
      {list.limits.autoSnapshotRetention} auto
      <InfoTooltip
        content="Manual snapshots are kept until you delete them. Safety snapshots are taken before risky changes; the oldest are pruned past the limit."
        label="About snapshot limits"
      />
    </p>
  );
}

function DeleteSnapshotDialog({
  onOpenChange,
  snapshot,
}: Readonly<{
  onOpenChange: (open: boolean) => void;
  snapshot: Snapshot;
}>) {
  const { mainApi } = useWorkspace();
  const { invalidateHistory } = useWorkspaceInvalidation();
  const remove = useMutation({
    mutationFn: () => mainApi.deleteSnapshot(snapshot.id),
    onError: (caught) => toast.error(formatError(caught)),
    onSuccess: async () => {
      onOpenChange(false);
      toast.success("Snapshot deleted");
      await invalidateHistory();
    },
  });
  return (
    <Dialog onOpenChange={onOpenChange} open>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Delete snapshot?</DialogTitle>
          <DialogDescription>
            {snapshotTitle(snapshot)} · {formatTimestamp(snapshot.createdAt)}{" "}
            UTC. This cannot be undone.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose asChild>
            <Button type="button" variant="outline">
              Cancel
            </Button>
          </DialogClose>
          <Button
            disabled={remove.isPending}
            onClick={() => remove.mutate()}
            type="button"
            variant="destructive"
          >
            {remove.isPending ? "Deleting…" : "Delete"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const SnapshotRow = memo(function SnapshotRow({
  now,
  onDelete,
  onRestore,
  snapshot,
}: Readonly<{
  now: Date;
  onDelete: (snapshot: Snapshot) => void;
  onRestore: (snapshotId: string) => void;
  snapshot: Snapshot;
}>) {
  const isManual = snapshot.reason === "manual";
  const Icon = isManual ? Camera : ShieldCheck;
  const title = snapshotTitle(snapshot);
  return (
    <li className="relative pb-5 pl-7 last:pb-0" data-testid="snapshot-row">
      <span
        aria-hidden="true"
        className="absolute top-0.5 -left-3 grid size-6 place-items-center rounded-full border border-border bg-background text-muted-foreground"
      >
        <Icon className="size-3.5" />
      </span>
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-x-3 gap-y-2">
        <div className="grid min-w-0 gap-1">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="min-w-0 truncate text-sm font-medium text-foreground">
              {title}
            </span>
            <Badge
              className="px-1.5 py-0 text-[11px]"
              variant={isManual ? "outline" : "secondary"}
            >
              {snapshotReasonLabel(snapshot)}
            </Badge>
          </div>
          <p className="m-0 text-xs text-muted-foreground tabular-nums">
            {snapshot.memoryCount} memories · {snapshot.edgeCount} edges ·{" "}
            {formatBytes(snapshot.bytes)} ·{" "}
            <Tooltip>
              <TooltipTrigger asChild>
                <time
                  className="underline decoration-dotted underline-offset-2"
                  dateTime={snapshot.createdAt}
                >
                  {formatRelativeTime(snapshot.createdAt, now)}
                </time>
              </TooltipTrigger>
              <TooltipContent>
                {formatTimestamp(snapshot.createdAt)} UTC
              </TooltipContent>
            </Tooltip>
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            aria-label={`Restore ${title}`}
            className="h-9 sm:h-8"
            onClick={() => onRestore(snapshot.id)}
            size="sm"
            type="button"
            variant="outline"
          >
            Restore
          </Button>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                aria-label={`Delete ${title}`}
                className="size-9 sm:size-8"
                onClick={() => onDelete(snapshot)}
                size="icon"
                type="button"
                variant="ghost"
              >
                <Trash2 aria-hidden="true" className="size-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Delete snapshot</TooltipContent>
          </Tooltip>
        </div>
      </div>
    </li>
  );
});

const FILTERS: ReadonlyArray<{ id: SnapshotFilter; label: string }> = [
  { id: "all", label: "All" },
  { id: "manual", label: "Manual" },
  { id: "auto", label: "Automatic" },
];

function SnapshotFilterBar({
  counts,
  filter,
  onFilter,
  onQuery,
  query,
}: Readonly<{
  counts: Record<SnapshotFilter, number>;
  filter: SnapshotFilter;
  onFilter: (filter: SnapshotFilter) => void;
  onQuery: (query: string) => void;
  query: string;
}>) {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <div
        aria-label="Filter snapshots"
        className="flex items-center gap-1"
        role="group"
      >
        {FILTERS.map(({ id, label }) => (
          <Button
            aria-pressed={filter === id}
            key={id}
            onClick={() => onFilter(id)}
            size="sm"
            type="button"
            variant={filter === id ? "default" : "ghost"}
          >
            {label} ({counts[id]})
          </Button>
        ))}
      </div>
      <Input
        aria-label="Search snapshots"
        className="h-8 max-w-56"
        onChange={(event) => onQuery(event.target.value)}
        placeholder="Search by label"
        type="search"
        value={query}
      />
    </div>
  );
}

function SnapshotTimeline({
  snapshots,
}: Readonly<{ snapshots: readonly Snapshot[] }>) {
  const now = useMinuteClock();
  const { openRestore } = useSnapshotRestore();
  const [visible, setVisible] = useState(PAGE_SIZE);
  const [deleting, setDeleting] = useState<Snapshot | null>(null);
  const [filter, setFilter] = useState<SnapshotFilter>("all");
  const [query, setQuery] = useState("");
  const counts = useMemo(() => countSnapshotsByFilter(snapshots), [snapshots]);
  const matches = useMemo(
    () => filterSnapshots(snapshots, filter, query),
    [snapshots, filter, query],
  );
  const shown = useMemo(() => matches.slice(0, visible), [matches, visible]);
  const groups = useMemo(() => groupSnapshotsByDay(shown, now), [shown, now]);
  if (snapshots.length === 0) {
    return (
      <div className="grid place-items-center gap-1 rounded-lg border border-dashed border-border px-4 py-10 text-center">
        <History aria-hidden="true" className="size-5 text-muted-foreground" />
        <p className="m-0 text-sm font-medium text-foreground">
          No snapshots yet
        </p>
        <p className="m-0 text-xs text-muted-foreground">
          Take one before you experiment.
        </p>
      </div>
    );
  }
  return (
    <>
      <SnapshotFilterBar
        counts={counts}
        filter={filter}
        onFilter={(next) => {
          setFilter(next);
          setVisible(PAGE_SIZE);
        }}
        onQuery={(next) => {
          setQuery(next);
          setVisible(PAGE_SIZE);
        }}
        query={query}
      />
      {matches.length === 0 ? (
        <p className="m-0 py-6 text-center text-sm text-muted-foreground">
          No snapshots match.
        </p>
      ) : (
        <div className="grid gap-3">
          {groups.map((group) => (
            <section aria-label={group.label} key={group.day}>
              <h3 className="m-0 mb-2 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                {group.label}
              </h3>
              <ol
                aria-label={`Snapshot history, ${group.label}`}
                className="m-0 ml-3 list-none border-l border-border p-0"
              >
                {group.snapshots.map((snapshot) => (
                  <SnapshotRow
                    key={snapshot.id}
                    now={now}
                    onDelete={setDeleting}
                    onRestore={openRestore}
                    snapshot={snapshot}
                  />
                ))}
              </ol>
            </section>
          ))}
        </div>
      )}
      {matches.length > visible ? (
        <Button
          className="self-start"
          onClick={() => setVisible((count) => count + PAGE_SIZE)}
          size="sm"
          type="button"
          variant="ghost"
        >
          Show more ({matches.length - visible})
        </Button>
      ) : null}
      {deleting ? (
        <DeleteSnapshotDialog
          key={deleting.id}
          onOpenChange={(open) => {
            if (!open) {
              setDeleting(null);
            }
          }}
          snapshot={deleting}
        />
      ) : null}
    </>
  );
}

/** Snapshot history of Main: take, restore, and delete snapshots. */
export function HistoryPage() {
  const { sandboxId } = useWorkspace();
  const query = useSnapshotsQuery();
  const state = useTenantLoadState()(query);
  const list = query.data;
  const snapshots = list?.snapshots ?? EMPTY_SNAPSHOTS;
  return (
    <Card className="flex min-w-0 flex-col gap-4 p-4 sm:p-5">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
        <SnapshotNowForm list={list} />
        {list ? (
          <PlanCaps list={list} />
        ) : state === "loading" ? (
          <p className="m-0 shrink-0 text-xs">
            <PendingValue className="w-36" state={state}>
              {null}
            </PendingValue>
          </p>
        ) : null}
      </div>
      {sandboxId ? (
        <p className="m-0 text-xs text-muted-foreground">
          History covers Main. Sandbox changes reach it when you promote.
        </p>
      ) : null}
      {list && !list.storageConfigured ? (
        <p className="m-0 text-xs text-amber-700 dark:text-amber-300">
          Snapshot storage is not configured on this server.
        </p>
      ) : null}
      {state === "disabled" ? (
        <p className="m-0 text-sm text-muted-foreground">
          Sign in to see your history.
        </p>
      ) : state === "loading" ? (
        <PendingBlock className="h-12" count={3} label="Loading snapshots" />
      ) : state === "error" ? (
        <p className="m-0 text-xs text-destructive" role="alert">
          {formatError(query.error)}
        </p>
      ) : (
        <SnapshotTimeline snapshots={snapshots} />
      )}
    </Card>
  );
}
