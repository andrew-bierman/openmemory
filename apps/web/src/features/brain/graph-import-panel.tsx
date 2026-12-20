import type {
  GraphImportPreviewResult,
  GraphImportResult,
} from "@openmemory/client";
import {
  Badge,
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  Input,
  Label,
  Select,
  Textarea,
} from "@openmemory/ui";
import { useMutation } from "@tanstack/react-query";
import { ChevronDown } from "lucide-react";
import { type FormEvent, useState } from "react";
import { getGraphImportPreviewSummary } from "../../dashboard-model";
import { useWorkspaceInvalidation } from "../workspace/queries";
import {
  useWorkspace,
  useWorkspaceFeedback,
} from "../workspace/workspace-context";

type ConflictPolicy = "skip" | "overwrite" | "semantic_merge";
type ImportMode = "replace" | "merge";
type ImportDraft = {
  confirmTenantId: string;
  conflictPolicy: ConflictPolicy;
  mode: ImportMode;
  payload: string;
};

const INITIAL_DRAFT: ImportDraft = {
  confirmTenantId: "",
  conflictPolicy: "skip",
  mode: "merge",
  payload: "",
};

const TONE_BADGE_CLASS: Record<string, string | undefined> = {
  danger:
    "border-red-200 bg-red-50 text-red-800 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-200",
  warn: "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200",
};

function parsePayload(
  value: string,
): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(value) as unknown };
  } catch {
    return { ok: false };
  }
}

function GraphImportForm({
  canImport,
  canPreview,
  draft,
  isImporting,
  isPreviewing,
  onChange,
  onImport,
  onPreview,
  previewMode,
}: Readonly<{
  canImport: boolean;
  canPreview: boolean;
  draft: ImportDraft;
  isImporting: boolean;
  isPreviewing: boolean;
  onChange: (patch: Partial<ImportDraft>) => void;
  onImport: () => void;
  onPreview: (event: FormEvent<HTMLFormElement>) => void;
  previewMode: ImportMode | undefined;
}>) {
  return (
    <form
      className="grid min-w-0 grid-cols-1 gap-3 md:grid-cols-3"
      onSubmit={onPreview}
    >
      <div className="grid min-w-0 gap-1.5">
        <Label htmlFor="importConfirmTenantId">Confirm tenant id</Label>
        <Input
          id="importConfirmTenantId"
          onChange={(event) =>
            onChange({ confirmTenantId: event.target.value })
          }
          placeholder="tenant-id"
          value={draft.confirmTenantId}
        />
      </div>
      <div className="grid min-w-0 gap-1.5">
        <Label htmlFor="importMode">Import mode</Label>
        <Select
          id="importMode"
          onChange={(event) =>
            onChange({
              mode: event.target.value === "replace" ? "replace" : "merge",
            })
          }
          value={draft.mode}
        >
          <option value="merge">Merge</option>
          <option value="replace">Replace</option>
        </Select>
      </div>
      <div className="grid min-w-0 gap-1.5">
        <Label htmlFor="importConflictPolicy">Conflict policy</Label>
        <Select
          disabled={draft.mode === "replace"}
          id="importConflictPolicy"
          onChange={(event) =>
            onChange({ conflictPolicy: event.target.value as ConflictPolicy })
          }
          value={draft.conflictPolicy}
        >
          <option value="skip">Skip changed duplicates</option>
          <option value="semantic_merge">Merge changed duplicates</option>
          <option value="overwrite">Overwrite changed duplicates</option>
        </Select>
      </div>
      <div className="grid min-w-0 gap-1.5 md:col-span-3">
        <Label htmlFor="importPayload">Graph export JSON</Label>
        <Textarea
          className="min-h-[120px] font-mono text-xs"
          id="importPayload"
          onChange={(event) => onChange({ payload: event.target.value })}
          placeholder={`{"version":1,"exportedAt":"2026-07-18T00:00:00.000Z","memories":[],"edges":[]}`}
          value={draft.payload}
        />
      </div>
      <div className="flex flex-wrap items-center gap-2 md:col-span-3">
        <Button
          disabled={!canPreview}
          size="sm"
          type="submit"
          variant="outline"
        >
          {isPreviewing ? "Previewing" : "Preview import"}
        </Button>
        <Button
          disabled={!canImport}
          onClick={onImport}
          size="sm"
          type="button"
          variant={previewMode === "replace" ? "destructive" : "default"}
        >
          {isImporting ? "Importing" : "Import graph"}
        </Button>
      </div>
    </form>
  );
}

function GraphImportPreviewSummary({
  preview,
}: Readonly<{ preview: GraphImportPreviewResult | null }>) {
  if (!preview) {
    return (
      <div className="grid gap-0.5 rounded-lg border border-border bg-muted/40 p-3 text-xs text-muted-foreground">
        <span className="font-semibold text-foreground">No import preview</span>
        <p className="m-0">Preview an export before restoring a graph.</p>
      </div>
    );
  }
  const summary = getGraphImportPreviewSummary(preview);
  const rows: Array<[string, number]> = [
    ["Incoming", summary.memoriesImported],
    ["New", summary.newMemories],
    ["Changed", summary.changedDuplicates],
    ["Edges", summary.edgesImported],
    ["Would skip", summary.memoriesSkipped],
    ["Would overwrite", summary.memoriesOverwritten],
    ["Would merge", summary.memoriesMerged],
    ["Duplicates", summary.duplicateMemories],
    ["Would delete", preview.impact.wouldDelete.memories],
  ];
  const fieldConflicts = preview.conflicts.fieldConflicts;
  return (
    <section
      aria-label="Graph import preview summary"
      className="grid gap-3 rounded-lg border border-border bg-muted/40 p-3.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
          Previewed tenant
        </span>
        <strong className="break-all text-xs font-semibold text-foreground">
          {preview.tenantId}
        </strong>
      </div>
      <ul className="m-0 grid list-none grid-cols-2 gap-2 p-0 sm:grid-cols-3 lg:grid-cols-5">
        {rows.map(([label, value]) => (
          <li
            className="grid gap-0.5 rounded-md border border-border bg-card p-2.5"
            key={label}
          >
            <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
              {label}
            </span>
            <strong className="text-base font-bold text-foreground tabular-nums">
              {value}
            </strong>
          </li>
        ))}
      </ul>
      {fieldConflicts.length > 0 ? (
        <ul
          aria-label="Changed memory conflicts"
          className="m-0 grid list-none gap-1.5 p-0"
        >
          {fieldConflicts.slice(0, 5).map((conflict) => (
            <li
              className="grid gap-0.5 rounded-md border border-border bg-card px-3 py-2 text-xs"
              key={conflict.id}
            >
              <span className="break-all font-semibold text-foreground">
                {conflict.id}
              </span>
              <strong className="font-medium text-muted-foreground">
                {conflict.fields.join(", ")}
              </strong>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

function GraphImportResultSummary({
  result,
}: Readonly<{ result: GraphImportResult | null }>) {
  if (!result) {
    return null;
  }
  const chips = [
    `Imported ${result.memoriesImported} memories and ${result.edgesImported} edges.`,
    `Skipped ${result.memoriesSkipped ?? 0} · overwrote ${result.memoriesOverwritten ?? 0}.`,
    `Merged ${result.memoriesMerged ?? 0}.`,
    `Indexed ${result.activeMemoriesIndexed}.`,
  ];
  return (
    <section
      aria-label="Graph import result"
      className="flex flex-wrap gap-2 text-xs text-muted-foreground"
    >
      {chips.map((chip) => (
        <span
          className="rounded-md border border-border bg-muted/50 px-2.5 py-1.5"
          key={chip}
        >
          {chip}
        </span>
      ))}
    </section>
  );
}

function useGraphImport(draft: ImportDraft) {
  const { api } = useWorkspace();
  const { reportError, setError } = useWorkspaceFeedback();
  const { invalidateMemoryGraph } = useWorkspaceInvalidation();
  const preview = useMutation({
    mutationFn: api.previewGraphImport,
    onError: reportError,
    onMutate: () => setError(null),
  });
  const runImport = useMutation({
    mutationFn: api.importGraph,
    onError: reportError,
    onMutate: () => setError(null),
    onSuccess: invalidateMemoryGraph,
  });

  function buildInput() {
    const parsed = parsePayload(draft.payload);
    if (!parsed.ok) {
      setError("Import payload must be valid JSON.");
      return null;
    }
    return {
      confirmTenantId: draft.confirmTenantId.trim(),
      conflictPolicy: draft.conflictPolicy,
      export: parsed.value,
      mode: draft.mode,
    };
  }

  return { buildInput, preview, runImport };
}

/** Collapsible restore flow: preview an export, then import it. */
export function GraphImportSection() {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<ImportDraft>(INITIAL_DRAFT);
  const { buildInput, preview, runImport } = useGraphImport(draft);
  const lastPreview = preview.data ?? null;
  const summary = getGraphImportPreviewSummary(lastPreview);
  const busy = preview.isPending || runImport.isPending;

  function updateDraft(patch: Partial<ImportDraft>) {
    setDraft((previous) => ({ ...previous, ...patch }));
    preview.reset();
    runImport.reset();
  }
  function submitPreview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const input = busy ? null : buildInput();
    if (input) {
      preview.mutate(input);
    }
  }
  function submitImport() {
    const input = busy ? null : buildInput();
    if (input) {
      runImport.mutate(input);
    }
  }

  return (
    <Collapsible
      className="min-w-0 overflow-hidden rounded-lg border border-border bg-card"
      onOpenChange={setOpen}
      open={open}
    >
      <CollapsibleTrigger asChild>
        <button
          className="flex min-h-10 w-full items-center justify-between gap-2 px-3.5 py-2 text-left text-sm font-medium text-foreground transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          type="button"
        >
          <span>Import / restore graph</span>
          <ChevronDown
            aria-hidden="true"
            className={
              open
                ? "h-4 w-4 shrink-0 rotate-180 text-muted-foreground transition-transform"
                : "h-4 w-4 shrink-0 text-muted-foreground transition-transform"
            }
          />
        </button>
      </CollapsibleTrigger>
      <CollapsibleContent className="border-t border-border p-3.5">
        <section
          aria-label="Graph import preview"
          className="grid min-w-0 gap-3.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="m-0 text-sm font-semibold tracking-tight text-foreground">
              Import Preview
            </h2>
            <Badge
              className={TONE_BADGE_CLASS[summary.tone]}
              variant={summary.tone === "good" ? "default" : "secondary"}
            >
              {summary.status}
            </Badge>
          </div>
          <GraphImportForm
            canImport={
              Boolean(lastPreview) &&
              lastPreview?.tenantId === draft.confirmTenantId.trim() &&
              !busy
            }
            canPreview={
              draft.confirmTenantId.trim().length > 0 &&
              draft.payload.trim().length > 0 &&
              !busy
            }
            draft={draft}
            isImporting={runImport.isPending}
            isPreviewing={preview.isPending}
            onChange={updateDraft}
            onImport={submitImport}
            onPreview={submitPreview}
            previewMode={lastPreview?.mode}
          />
          <GraphImportPreviewSummary preview={lastPreview} />
          <GraphImportResultSummary result={runImport.data ?? null} />
        </section>
      </CollapsibleContent>
    </Collapsible>
  );
}
