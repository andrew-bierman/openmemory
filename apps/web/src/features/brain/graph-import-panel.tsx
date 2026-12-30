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
  NativeSelect,
  Textarea,
} from "@openmemory/ui";
import { useMachine } from "@xstate/react";
import { ChevronDown } from "lucide-react";
import {
  type DragEvent,
  type FormEvent,
  useMemo,
  useRef,
  useState,
} from "react";
import { fromPromise } from "xstate";
import { getGraphImportPreviewSummary } from "../../dashboard-model";
import { useSafetySnapshotNotice } from "../history/snapshot-restore";
import { useWorkspaceInvalidation } from "../workspace/queries";
import { useWorkspace } from "../workspace/workspace-context";
import {
  formatImportBytes,
  type ImportPayloadInspection,
  readImportFile,
} from "./import-file";
import {
  canPreviewDraft,
  type ConflictPolicy,
  type ImportDraft,
  type ImportMode,
  importMachine,
} from "./import-machine";

const TONE_BADGE_CLASS: Record<string, string | undefined> = {
  danger:
    "border-red-200 bg-red-50 text-red-800 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-200",
  warn: "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200",
};

type LoadedFile = {
  inspection: Extract<ImportPayloadInspection, { ok: true }>;
  name: string;
};

/** Drop or pick an export file, or paste JSON; large files skip the textarea. */
function ImportPayloadField({
  busy,
  draft,
  onChange,
}: Readonly<{
  busy: boolean;
  draft: ImportDraft;
  onChange: (patch: Partial<ImportDraft>) => void;
}>) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [loaded, setLoaded] = useState<LoadedFile | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  async function load(file: File | undefined) {
    if (!file) return;
    const result = await readImportFile(file);
    if (!result.ok) {
      setFileError(result.error);
      return;
    }
    setFileError(null);
    setLoaded({ inspection: result.inspection, name: file.name });
    onChange({ payload: result.text });
  }

  function clear() {
    setLoaded(null);
    setFileError(null);
    onChange({ payload: "" });
    if (inputRef.current) inputRef.current.value = "";
  }

  function onDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragging(false);
    if (!busy) void load(event.dataTransfer.files[0]);
  }

  return (
    <div className="grid min-w-0 gap-1.5 md:col-span-3">
      <Label htmlFor="importPayload">Graph export JSON</Label>
      <div
        className={
          dragging
            ? "grid gap-2 rounded-lg border border-dashed border-primary bg-primary/5 p-2"
            : "grid gap-2 rounded-lg border border-dashed border-border p-2"
        }
        onDragLeave={() => setDragging(false)}
        onDragOver={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
        onDrop={onDrop}
      >
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <input
            accept=".json,application/json"
            aria-label="Choose export file"
            className="sr-only"
            disabled={busy}
            id="importFile"
            onChange={(event) => void load(event.target.files?.[0])}
            ref={inputRef}
            type="file"
          />
          <Button
            disabled={busy}
            onClick={() => inputRef.current?.click()}
            size="sm"
            type="button"
            variant="outline"
          >
            Choose file
          </Button>
          <span>or drop an export .json here, or paste it below.</span>
        </div>
        {loaded ? (
          <div
            aria-label="Loaded export file"
            className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-muted/50 px-3 py-2 text-xs"
          >
            <span className="grid gap-0.5">
              <strong className="break-all text-foreground">
                {loaded.name}
              </strong>
              <span className="text-muted-foreground">
                {loaded.inspection.memoryCount} memories ·{" "}
                {loaded.inspection.edgeCount} edges ·{" "}
                {formatImportBytes(loaded.inspection.bytes)}
                {loaded.inspection.exportedAt
                  ? ` · exported ${loaded.inspection.exportedAt.slice(0, 10)}`
                  : ""}
              </span>
            </span>
            <Button
              disabled={busy}
              onClick={clear}
              size="sm"
              type="button"
              variant="ghost"
            >
              Remove file
            </Button>
          </div>
        ) : (
          <Textarea
            className="min-h-[120px] font-mono text-xs"
            disabled={busy}
            id="importPayload"
            onChange={(event) => {
              setFileError(null);
              onChange({ payload: event.target.value });
            }}
            placeholder={`{"version":1,"exportedAt":"2026-07-18T00:00:00.000Z","memories":[],"edges":[]}`}
            value={draft.payload}
          />
        )}
      </div>
      {fileError ? (
        <p className="m-0 text-xs text-destructive" role="alert">
          {fileError}
        </p>
      ) : null}
    </div>
  );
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
  const busy = isImporting || isPreviewing;
  return (
    <form
      className="grid min-w-0 grid-cols-1 gap-3 md:grid-cols-3"
      onSubmit={onPreview}
    >
      <div className="grid min-w-0 gap-1.5">
        <Label htmlFor="importConfirmTenantId">Confirm tenant id</Label>
        <Input
          disabled={busy}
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
        <NativeSelect
          disabled={busy}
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
        </NativeSelect>
      </div>
      <div className="grid min-w-0 gap-1.5">
        <Label htmlFor="importConflictPolicy">Conflict policy</Label>
        <NativeSelect
          disabled={busy || draft.mode === "replace"}
          id="importConflictPolicy"
          onChange={(event) =>
            onChange({ conflictPolicy: event.target.value as ConflictPolicy })
          }
          value={draft.conflictPolicy}
        >
          <option value="skip">Skip changed duplicates</option>
          <option value="semantic_merge">Merge changed duplicates</option>
          <option value="overwrite">Overwrite changed duplicates</option>
        </NativeSelect>
      </div>
      <ImportPayloadField busy={busy} draft={draft} onChange={onChange} />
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

/** Graph import state machine wired to the workspace API. */
function useGraphImportMachine() {
  const { api } = useWorkspace();
  const { invalidateMemoryGraph } = useWorkspaceInvalidation();
  const notify = useSafetySnapshotNotice();
  const machine = useMemo(
    () =>
      importMachine.provide({
        actors: {
          preview: fromPromise(({ input }) => api.previewGraphImport(input)),
          runImport: fromPromise(async ({ input }) => {
            const result = await api.importGraph(input);
            notify("Graph imported", result);
            await invalidateMemoryGraph();
            return result;
          }),
        },
      }),
    [api, invalidateMemoryGraph, notify],
  );
  return useMachine(machine);
}

/** Collapsible restore flow: preview an export, then import it. */
export function GraphImportSection() {
  const [open, setOpen] = useState(false);
  const [snapshot, send] = useGraphImportMachine();
  const { draft, error, preview: lastPreview, result } = snapshot.context;
  const summary = getGraphImportPreviewSummary(lastPreview);
  const isPreviewing = snapshot.matches("parsing");
  const isImporting = snapshot.matches("importing");
  const busy = isPreviewing || isImporting;

  function submitPreview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    send({ type: "PREVIEW" });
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
              snapshot.matches("ready") &&
              lastPreview?.tenantId === draft.confirmTenantId.trim()
            }
            canPreview={canPreviewDraft(draft) && !busy}
            draft={draft}
            isImporting={isImporting}
            isPreviewing={isPreviewing}
            onChange={(patch) => send({ patch, type: "EDIT" })}
            onImport={() => send({ type: "IMPORT" })}
            onPreview={submitPreview}
            previewMode={lastPreview?.mode}
          />
          {error ? (
            <p className="m-0 text-xs text-destructive" role="alert">
              {error}
            </p>
          ) : null}
          <GraphImportPreviewSummary preview={lastPreview} />
          <GraphImportResultSummary result={result} />
        </section>
      </CollapsibleContent>
    </Collapsible>
  );
}
