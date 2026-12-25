import type {
  GraphImportConflictPolicy,
  Sandbox,
  SandboxPromoteResult,
} from "@openmemory/client";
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
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@openmemory/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { GitBranch, GitMerge, Trash2 } from "lucide-react";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";
import { formatError } from "../../lib/format";
import {
  useSafetySnapshotNotice,
  useSnapshotRestore,
} from "../history/snapshot-restore";
import type { LoadState } from "../workspace/load-state";
import { PendingBlock, PendingValue } from "../workspace/pending-value";
import {
  useAccountQuery,
  useForgottenMemoryIdsQuery,
  useWorkspaceInvalidation,
} from "../workspace/queries";
import { useTenantLoadState } from "../workspace/use-load-state";
import { workspaceKeys } from "../workspace/query-keys";
import { useWorkspace } from "../workspace/workspace-context";
import {
  getPromoteCounts,
  type PromoteCounts,
  safetyWarningLabel,
} from "./sandbox-model";
import { useSandboxesQuery } from "./sandbox-queries";
import { StatList } from "./stat-list";
import { useSwitchSandbox } from "./use-switch-sandbox";

const EMPTY_IDS: readonly string[] = [];

type DialogProps = Readonly<{
  onOpenChange: (open: boolean) => void;
  open: boolean;
}>;

const NAME_MAX = 80;

function InlineError({ error }: Readonly<{ error: unknown }>) {
  return error ? (
    <p className="m-0 text-xs text-destructive" role="alert">
      {formatError(error)}
    </p>
  ) : null;
}

/** Fork Main into a new sandbox, then switch to it. */
export function ForkSandboxDialog({ onOpenChange, open }: DialogProps) {
  const { mainApi } = useWorkspace();
  const switchSandbox = useSwitchSandbox();
  const { invalidateHistory } = useWorkspaceInvalidation();
  const plan = useAccountQuery().data?.plan;
  const sandboxesQuery = useSandboxesQuery();
  const list = sandboxesQuery.data;
  const listState = useTenantLoadState()(sandboxesQuery);
  const used = list?.sandboxes.length ?? 0;
  const cap = list?.limits.maxSandboxes;
  const atCap = cap !== undefined && used >= cap;
  const [name, setName] = useState("");
  const create = useMutation({
    mutationFn: (input: { name: string }) => mainApi.createSandbox(input),
    onSuccess: async (sandbox) => {
      onOpenChange(false);
      setName("");
      await invalidateHistory();
      switchSandbox(sandbox.id);
      toast.success(`Switched to ${sandbox.name}`, {
        description:
          sandbox.semanticIndex.pending > 0
            ? `${sandbox.semanticIndex.pending} memories are still indexing.`
            : "Changes stay here until you promote them.",
      });
    },
  });
  const trimmed = name.trim();

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (trimmed && !atCap && !create.isPending) {
      create.mutate({ name: trimmed });
    }
  }

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className="sm:max-w-md">
        <form className="grid gap-4" onSubmit={submit}>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <GitBranch aria-hidden="true" className="size-4 shrink-0" />
              Fork to sandbox
            </DialogTitle>
            <DialogDescription>
              A private copy of Main to experiment in.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-1.5">
            <Label htmlFor="sandbox-name">Name</Label>
            <Input
              autoComplete="off"
              disabled={create.isPending || atCap}
              id="sandbox-name"
              maxLength={NAME_MAX}
              onChange={(event) => setName(event.target.value)}
              placeholder="Try a new tagging scheme"
              value={name}
            />
          </div>
          <p
            className="m-0 flex items-center gap-1.5 text-xs text-muted-foreground tabular-nums"
            data-testid="sandbox-quota"
          >
            {cap === undefined
              ? listState === "loading"
                ? "Checking plan…"
                : "Plan limits unavailable."
              : `${used} of ${cap} sandboxes${plan ? ` · ${plan === "pro" ? "Pro" : "Free"}` : ""}`}
            <InfoTooltip
              content="Forking copies every memory and uses one daily export. Writes inside a sandbox count toward your daily limits."
              label="About sandbox limits"
            />
          </p>
          {atCap ? (
            <p className="m-0 text-xs text-amber-700 dark:text-amber-300">
              Delete a sandbox to fork another.
            </p>
          ) : null}
          <InlineError error={create.error} />
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </DialogClose>
            <Button
              disabled={!trimmed || atCap || create.isPending}
              type="submit"
            >
              {create.isPending ? "Forking…" : "Fork"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const CONFLICT_POLICIES: ReadonlyArray<
  readonly [GraphImportConflictPolicy, string]
> = [
  ["skip", "Keep Main's version"],
  ["overwrite", "Use the sandbox's version"],
  ["semantic_merge", "Merge both"],
];

function isConflictPolicy(value: string): value is GraphImportConflictPolicy {
  return CONFLICT_POLICIES.some(([policy]) => policy === value);
}

function PromoteResult({
  onDone,
  result,
}: Readonly<{ onDone: () => void; result: SandboxPromoteResult }>) {
  const { openRestore } = useSnapshotRestore();
  const switchSandbox = useSwitchSandbox();
  const outcome = result.safetySnapshot;
  return (
    <div className="grid gap-4" data-testid="promote-result">
      <StatList
        label="Promote result"
        stats={[
          ["Imported", result.memoriesImported],
          ["Skipped", result.memoriesSkipped ?? 0],
          ["Edges", result.edgesImported],
        ]}
      />
      {outcome.status === "created" || outcome.status === "reused" ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-muted/40 px-3 py-2 text-xs">
          <span className="text-muted-foreground">
            Main was snapshotted first.
          </span>
          <Button
            onClick={() => {
              onDone();
              openRestore(outcome.snapshotId);
            }}
            size="sm"
            type="button"
            variant="outline"
          >
            Undo
          </Button>
        </div>
      ) : null}
      {outcome.status === "failed" ? (
        <p
          className="m-0 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200"
          role="status"
        >
          No safety snapshot: {safetyWarningLabel(outcome.warning)}.
        </p>
      ) : null}
      <DialogFooter>
        <Button onClick={onDone} type="button" variant="outline">
          Stay in sandbox
        </Button>
        <Button
          onClick={() => {
            onDone();
            switchSandbox(null);
          }}
          type="button"
        >
          Go to Main
        </Button>
      </DialogFooter>
    </div>
  );
}

function ConflictPolicySelect({
  disabled,
  onChange,
  value,
}: Readonly<{
  disabled: boolean;
  onChange: (policy: GraphImportConflictPolicy) => void;
  value: GraphImportConflictPolicy;
}>) {
  return (
    <div className="grid gap-1.5">
      <Label className="flex items-center gap-1.5" htmlFor="promote-policy">
        When both changed
        <InfoTooltip
          content="Applies to memories changed in both Main and the sandbox. A forget in the sandbox reaches Main only with “Use the sandbox's version”."
          label="About conflict policy"
        />
      </Label>
      <Select
        disabled={disabled}
        onValueChange={(next) => {
          if (isConflictPolicy(next)) {
            onChange(next);
          }
        }}
        value={value}
      >
        <SelectTrigger className="h-10 sm:h-9" id="promote-policy">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {CONFLICT_POLICIES.map(([policy, label]) => (
            <SelectItem key={policy} value={policy}>
              {label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

function PromotePreviewStats({
  counts,
  error,
  forgottenState,
  isPending,
}: Readonly<{
  counts: PromoteCounts | null;
  error: unknown;
  forgottenState: LoadState;
  isPending: boolean;
}>) {
  if (isPending) {
    return <PendingBlock className="h-16" label="Loading promote preview" />;
  }
  if (error) {
    return <InlineError error={error} />;
  }
  if (!counts) {
    return null;
  }
  return (
    <StatList
      label="Promote preview"
      stats={[
        ["New", `${counts.new}${counts.isTruncated ? "+" : ""}`],
        ["Changed", counts.changed],
        [
          "Forgotten",
          <PendingValue key="forgotten" state={forgottenState}>
            {counts.forgotten}
          </PendingValue>,
        ],
        ["Edges", counts.edges],
      ]}
    />
  );
}

function promoteLabel(isPending: boolean, isEmpty: boolean) {
  if (isPending) {
    return "Promoting…";
  }
  return isEmpty ? "Nothing to promote" : "Promote";
}

/** Preview step: counts, conflict policy, confirm. */
function PromotePreviewStep({
  onPromoted,
  sandbox,
}: Readonly<{
  onPromoted: (result: SandboxPromoteResult) => void;
  sandbox: Sandbox;
}>) {
  const { mainApi, mainScope, sandboxId } = useWorkspace();
  const { invalidateMemoryGraph } = useWorkspaceInvalidation();
  const notify = useSafetySnapshotNotice();
  const [policy, setPolicy] = useState<GraphImportConflictPolicy>("skip");
  // Forget counts need the sandbox's forgotten ids, readable while active.
  const isActiveSandbox = sandboxId === sandbox.id;
  const forgottenQuery = useForgottenMemoryIdsQuery({
    enabled: isActiveSandbox,
  });
  const forgottenIds = forgottenQuery.data ?? EMPTY_IDS;
  const loadState = useTenantLoadState();
  const preview = useQuery({
    gcTime: 0,
    queryKey: workspaceKeys.promotePreview(mainScope, sandbox.id, policy),
    queryFn: ({ signal }) =>
      mainApi.promoteSandbox(
        sandbox.id,
        { conflictPolicy: policy, preview: true },
        { signal },
      ),
    retry: false,
    staleTime: 0,
  });
  const promote = useMutation({
    mutationFn: () =>
      mainApi.promoteSandbox(sandbox.id, { conflictPolicy: policy }),
    onSuccess: async (promoted) => {
      onPromoted(promoted);
      notify(`Promoted ${sandbox.name} to Main`, promoted);
      await invalidateMemoryGraph();
    },
  });
  const counts = preview.data
    ? getPromoteCounts(preview.data, isActiveSandbox ? forgottenIds : EMPTY_IDS)
    : null;
  const isEmpty =
    counts !== null && counts.new + counts.changed + counts.edges === 0;

  return (
    <div className="grid gap-4">
      <PromotePreviewStats
        counts={counts}
        error={preview.error}
        forgottenState={
          isActiveSandbox ? loadState(forgottenQuery) : "disabled"
        }
        isPending={preview.isPending}
      />
      <ConflictPolicySelect
        disabled={promote.isPending}
        onChange={setPolicy}
        value={policy}
      />
      <InlineError error={promote.error} />
      <DialogFooter>
        <DialogClose asChild>
          <Button type="button" variant="outline">
            Cancel
          </Button>
        </DialogClose>
        <Button
          disabled={!preview.isSuccess || isEmpty || promote.isPending}
          onClick={() => promote.mutate()}
          type="button"
        >
          {promoteLabel(promote.isPending, isEmpty)}
        </Button>
      </DialogFooter>
    </div>
  );
}

/** Preview, then merge a sandbox's changes into Main. */
export function PromoteSandboxDialog({
  onOpenChange,
  open,
  sandbox,
}: DialogProps & Readonly<{ sandbox: Sandbox }>) {
  const [result, setResult] = useState<SandboxPromoteResult | null>(null);
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent
        className="sm:max-w-md"
        // The first focusable is a help tooltip; opening it on focus would
        // cover the preview, so focus stays on the dialog itself.
        onOpenAutoFocus={(event) => event.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <GitMerge aria-hidden="true" className="size-4 shrink-0" />
            {result ? "Promoted" : `Promote ${sandbox.name}`}
          </DialogTitle>
          <DialogDescription>
            {result
              ? "Sandbox changes are now in Main."
              : "Merges changes made since the fork into Main."}
          </DialogDescription>
        </DialogHeader>
        {result ? (
          <PromoteResult onDone={() => onOpenChange(false)} result={result} />
        ) : (
          <PromotePreviewStep onPromoted={setResult} sandbox={sandbox} />
        )}
      </DialogContent>
    </Dialog>
  );
}

/** Hard-deletes a sandbox; Main is untouched. */
export function DeleteSandboxDialog({
  onOpenChange,
  open,
  sandbox,
}: DialogProps & Readonly<{ sandbox: Sandbox }>) {
  const { mainApi, sandboxId } = useWorkspace();
  const queryClient = useQueryClient();
  const switchSandbox = useSwitchSandbox();
  const { invalidateHistory } = useWorkspaceInvalidation();
  const remove = useMutation({
    mutationFn: () => mainApi.deleteSandbox(sandbox.id),
    onSuccess: async () => {
      onOpenChange(false);
      if (sandboxId === sandbox.id) {
        switchSandbox(null);
      }
      // Drop the sandbox's cached graph so a stale copy never shows again.
      queryClient.removeQueries({
        predicate: (query) =>
          query.queryKey[0] === "openmemory" &&
          query.queryKey.some(
            (part) =>
              typeof part === "object" &&
              part !== null &&
              "sandbox" in part &&
              part.sandbox === sandbox.id,
          ),
      });
      await invalidateHistory();
      toast.success(`Deleted ${sandbox.name}`);
    },
  });
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Trash2 aria-hidden="true" className="size-4 shrink-0" />
            Delete {sandbox.name}?
          </DialogTitle>
          <DialogDescription>
            Its memories are deleted for good. Main is not affected.
          </DialogDescription>
        </DialogHeader>
        <InlineError error={remove.error} />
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
            {remove.isPending ? "Deleting…" : "Delete sandbox"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
