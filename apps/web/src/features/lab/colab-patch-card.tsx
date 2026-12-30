import type { MemoryLabConfig } from "@openmemory/core";
import { Badge, Button, Card, Textarea } from "@openmemory/ui";
import { useMutation } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Copy, Download, FileText, GitCompare, Upload, X } from "lucide-react";
import { type ChangeEvent, useCallback, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { useMemoryLabConfig } from "../../memory-lab-store";
import {
  useForgetMemory,
  useReinforceMemory,
} from "../memories/memory-actions";
import { useWorkspaceInvalidation } from "../workspace/queries";
import { useWorkspace } from "../workspace/workspace-context";
import { ColabActiveLearningPanel } from "./colab-active-learning-panel";
import {
  ColabPatchDiffPanel,
  ColabPatchQualityAuditPanel,
} from "./colab-patch-audit";
import { buildColabPatchMarkdownReport } from "./colab-patch-diagnostics";
import {
  ColabEvalLeaderboardPanel,
  ColabSemanticScatterMap,
} from "./colab-patch-map";
import {
  auditColabPatchQuality,
  buildFilteredPatchJson,
  computeTunedConfigDiff,
  diffColabPatches,
  filterEdgesByMinWeight,
  getFilteredReviewCandidates,
  type ParsedColabPatch,
  parseColabPatchJson,
  type ReviewQueueFilter,
} from "./colab-patch-model";
import {
  ColabClusterExplorer,
  ColabConfigDiffPanel,
  ColabEdgeFilterBar,
  ColabPatchSummaryStrip,
  ColabReviewQueue,
} from "./colab-patch-sections";

const CLI_IMPORT_CMD =
  "openmemory colab import-patch openmemory-colab-patch.json --dry-run";

function useApplyLatentEdges() {
  const { api } = useWorkspace();
  const { invalidateMemoryGraph } = useWorkspaceInvalidation();

  return useMutation({
    mutationFn: async (edges: ParsedColabPatch["edges"]) => {
      const batches = Array.from(
        { length: Math.ceil(edges.length / 100) },
        (_, index) =>
          api.addGraphEdgesBulk(edges.slice(index * 100, (index + 1) * 100)),
      );
      const results = await Promise.all(batches);
      return results.reduce(
        (acc, res) => ({
          added: acc.added + res.added.length,
          skippedMissing: acc.skippedMissing + res.skippedMissing,
        }),
        { added: 0, skippedMissing: 0 },
      );
    },
    onSuccess: async ({ added, skippedMissing }) => {
      await invalidateMemoryGraph();
      toast.success(
        `Applied ${added} latent edge(s) (${skippedMissing} skipped)`,
      );
    },
    onError: (err) => {
      toast.error(
        err instanceof Error ? err.message : "Failed to apply latent edges.",
      );
    },
  });
}

function ColabPatchCardHeader({
  hasContent,
  hasPatch,
  onClear,
  onCompareClick,
  onCopyCli,
  onCopyMarkdownReport,
  onDownloadFiltered,
  onUploadClick,
}: Readonly<{
  hasContent: boolean;
  hasPatch: boolean;
  onClear: () => void;
  onCompareClick: () => void;
  onCopyCli: () => void;
  onCopyMarkdownReport: () => void;
  onDownloadFiltered: () => void;
  onUploadClick: () => void;
}>) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex min-w-0 items-center gap-2">
        <h3 className="m-0 text-sm font-semibold text-foreground">
          Colab ML Patch &amp; Review Studio
        </h3>
        <Badge variant="outline">Optional</Badge>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <Button
          onClick={onUploadClick}
          size="sm"
          type="button"
          variant="outline"
        >
          <Upload aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
          Upload .json
        </Button>
        {hasPatch ? (
          <>
            <Button
              onClick={onCompareClick}
              size="sm"
              type="button"
              variant="outline"
            >
              <GitCompare aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
              Compare .json
            </Button>
            <Button
              onClick={onDownloadFiltered}
              size="sm"
              type="button"
              variant="outline"
            >
              <Download aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
              Export filtered
            </Button>
            <Button
              onClick={onCopyMarkdownReport}
              size="sm"
              type="button"
              variant="outline"
            >
              <FileText aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
              Copy audit .md
            </Button>
            <Button
              onClick={onCopyCli}
              size="sm"
              type="button"
              variant="ghost"
            >
              <Copy aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
              CLI cmd
            </Button>
          </>
        ) : null}
        {hasContent ? (
          <Button onClick={onClear} size="sm" type="button" variant="ghost">
            <X aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
            Clear
          </Button>
        ) : null}
      </div>
    </div>
  );
}

function ColabPatchStudioBody({
  baselineError,
  baselineLabel,
  baselinePatch,
  canQueryTenant,
  currentConfig,
  dismissedIds,
  isApplyingEdges,
  minEdgeWeight,
  onApplyConfigObject,
  onApplyEdges,
  onClearBaseline,
  onDismissCandidate,
  onForget,
  onInspect,
  onMarkNoisy,
  onMinEdgeWeightChange,
  onQueueFilterChange,
  onQueueQueryChange,
  onRestoreDismissed,
  patch,
  queueFilter,
  queueQuery,
}: Readonly<{
  baselineError: string | null;
  baselineLabel: string | null;
  baselinePatch: ParsedColabPatch | null;
  canQueryTenant: boolean;
  currentConfig: MemoryLabConfig;
  dismissedIds: Set<string>;
  isApplyingEdges: boolean;
  minEdgeWeight: number;
  onApplyConfigObject: (
    configObj: Record<string, unknown>,
    label?: string,
  ) => void;
  onApplyEdges: (edges: ParsedColabPatch["edges"]) => void;
  onClearBaseline: () => void;
  onDismissCandidate: (id: string) => void;
  onForget: (id: string) => Promise<void>;
  onInspect: (id: string) => void;
  onMarkNoisy: (id: string) => Promise<void>;
  onMinEdgeWeightChange: (next: number) => void;
  onQueueFilterChange: (next: ReviewQueueFilter) => void;
  onQueueQueryChange: (next: string) => void;
  onRestoreDismissed: () => void;
  patch: ParsedColabPatch;
  queueFilter: ReviewQueueFilter;
  queueQuery: string;
}>) {
  const [activeClusterId, setActiveClusterId] = useState<string | null>(null);

  const filteredEdges = useMemo(
    () => filterEdgesByMinWeight(patch.edges, minEdgeWeight),
    [minEdgeWeight, patch.edges],
  );
  const qualityAudit = useMemo(
    () => auditColabPatchQuality(patch, filteredEdges),
    [filteredEdges, patch],
  );
  const patchDiff = useMemo(
    () => (baselinePatch ? diffColabPatches(baselinePatch, patch) : null),
    [baselinePatch, patch],
  );
  const configDiffRows = useMemo(
    () => computeTunedConfigDiff(currentConfig, patch.tunedConfig),
    [currentConfig, patch.tunedConfig],
  );
  const reviewItems = useMemo(
    () =>
      getFilteredReviewCandidates(patch, {
        dismissedIds,
        filter: queueFilter,
        query: queueQuery,
      }),
    [dismissedIds, patch, queueFilter, queueQuery],
  );

  return (
    <div className="grid min-w-0 gap-3.5">
      <ColabPatchSummaryStrip patch={patch} />

      <ColabPatchDiffPanel
        baselineError={baselineError}
        baselineLabel={baselineLabel}
        diff={patchDiff}
        onClearBaseline={onClearBaseline}
      />

      <ColabSemanticScatterMap
        activeClusterId={activeClusterId}
        clusters={patch.clusterSummaries}
        filteredEdges={filteredEdges}
        onActiveClusterChange={setActiveClusterId}
        onInspect={onInspect}
        projections={patch.projections}
      />

      <ColabEdgeFilterBar
        canQueryTenant={canQueryTenant}
        filteredEdges={filteredEdges}
        isApplying={isApplyingEdges}
        minEdgeWeight={minEdgeWeight}
        onApplyEdges={() => onApplyEdges(filteredEdges)}
        onMinEdgeWeightChange={onMinEdgeWeightChange}
        totalEdges={patch.edges.length}
      />

      <ColabPatchQualityAuditPanel
        allEdges={patch.edges}
        audit={qualityAudit}
        minEdgeWeight={minEdgeWeight}
        onMinEdgeWeightChange={onMinEdgeWeightChange}
      />

      {patch.tunedConfig ? (
        <ColabConfigDiffPanel
          bestMrr={patch.evalReport?.bestMrr ?? patch.bestMrr}
          diffRows={configDiffRows}
          evalReport={patch.evalReport}
          onApplyConfig={() => {
            if (patch.tunedConfig) {
              onApplyConfigObject(patch.tunedConfig);
            }
          }}
        />
      ) : null}

      {patch.evalReport ? (
        <ColabEvalLeaderboardPanel
          ageBuckets={patch.evalReport.ageBuckets}
          leaderboard={patch.evalReport.leaderboard}
          onApplyConfigJson={onApplyConfigObject}
        />
      ) : null}

      <ColabClusterExplorer
        activeClusterId={activeClusterId}
        clusters={patch.clusterSummaries}
        onFocusCluster={setActiveClusterId}
        onInspect={onInspect}
      />

      <ColabReviewQueue
        contradictionCount={patch.contradictionCandidates.length}
        dismissedCount={dismissedIds.size}
        filter={queueFilter}
        items={reviewItems}
        mergeCount={patch.mergeCandidates.length}
        onDismiss={onDismissCandidate}
        onFilterChange={onQueueFilterChange}
        onForget={onForget}
        onInspect={onInspect}
        onMarkNoisy={onMarkNoisy}
        onQueryChange={onQueueQueryChange}
        onRestoreDismissed={onRestoreDismissed}
        query={queueQuery}
      />
    </div>
  );
}

export function ColabPatchCard({
  onImportConfigJson,
}: Readonly<{
  onImportConfigJson: (rawJson: string) => MemoryLabConfig;
}>) {
  const { canQueryTenant } = useWorkspace();
  const { config: currentConfig } = useMemoryLabConfig();
  const navigate = useNavigate();
  const forgetMemory = useForgetMemory();
  const reinforceMemory = useReinforceMemory();
  const applyEdges = useApplyLatentEdges();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const baselineInputRef = useRef<HTMLInputElement | null>(null);

  const [rawPatch, setRawPatch] = useState("");
  const [patch, setPatch] = useState<ParsedColabPatch | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const [baselinePatch, setBaselinePatch] = useState<ParsedColabPatch | null>(
    null,
  );
  const [baselineLabel, setBaselineLabel] = useState<string | null>(null);
  const [baselineError, setBaselineError] = useState<string | null>(null);
  const [minEdgeWeight, setMinEdgeWeight] = useState(0.5);
  const [queueFilter, setQueueFilter] = useState<ReviewQueueFilter>("all");
  const [queueQuery, setQueueQuery] = useState("");
  const [dismissedIds, setDismissedIds] = useState<Set<string>>(
    () => new Set(),
  );

  function parseAndLoad(jsonText: string, sourceLabel?: string) {
    try {
      const parsed = parseColabPatchJson(jsonText);
      setPatch(parsed);
      setParseError(null);
      setDismissedIds(new Set());
      setQueueFilter("all");
      setQueueQuery("");
      setMinEdgeWeight(0.5);
      if (sourceLabel) {
        toast.success(`Loaded Colab patch from ${sourceLabel}`);
      }
    } catch (error) {
      setPatch(null);
      setParseError(
        error instanceof Error ? error.message : "Invalid Colab patch.",
      );
    }
  }

  async function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    try {
      const text = await file.text();
      setRawPatch(text);
      parseAndLoad(text, file.name);
    } catch {
      setParseError(`Failed to read ${file.name}.`);
    }
  }

  async function handleBaselineFileChange(
    event: ChangeEvent<HTMLInputElement>,
  ) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    try {
      const parsed = parseColabPatchJson(await file.text());
      setBaselinePatch(parsed);
      setBaselineLabel(file.name);
      setBaselineError(null);
      toast.success(`Comparing against baseline ${file.name}`);
    } catch (error) {
      setBaselinePatch(null);
      setBaselineLabel(file.name);
      setBaselineError(
        error instanceof Error
          ? error.message
          : `Failed to parse ${file.name}.`,
      );
    }
  }

  function handleClearBaseline() {
    setBaselinePatch(null);
    setBaselineLabel(null);
    setBaselineError(null);
  }

  function handleClear() {
    setRawPatch("");
    setPatch(null);
    setParseError(null);
    handleClearBaseline();
    setDismissedIds(new Set());
    setQueueQuery("");
  }

  function handleApplyConfigObject(
    configObj: Record<string, unknown>,
    label?: string,
  ) {
    try {
      onImportConfigJson(JSON.stringify(configObj));
      toast.success(
        label
          ? `Applied leaderboard config ${label}`
          : "Applied tuned MemoryLabConfig from Colab patch",
      );
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Invalid tunedConfig JSON.",
      );
    }
  }

  async function handleCopyCliCommand() {
    try {
      await navigator.clipboard.writeText(CLI_IMPORT_CMD);
      toast.success("Copied CLI import command");
    } catch {
      toast.error("Unable to copy CLI command to clipboard.");
    }
  }

  async function handleCopyMarkdownReport() {
    if (!patch) return;
    const filtered = filterEdgesByMinWeight(patch.edges, minEdgeWeight);
    const audit = auditColabPatchQuality(patch, filtered);
    const diff = baselinePatch ? diffColabPatches(baselinePatch, patch) : null;
    const markdown = buildColabPatchMarkdownReport(patch, audit, diff, {
      baselineLabel,
      dismissedIds,
      minEdgeWeight,
    });
    try {
      await navigator.clipboard.writeText(markdown);
      toast.success("Copied Markdown diagnostic audit report");
    } catch {
      toast.error("Unable to copy Markdown report to clipboard.");
    }
  }

  function handleDownloadFilteredPatch() {
    if (!patch) return;
    const json = buildFilteredPatchJson(patch, { dismissedIds, minEdgeWeight });
    const blob = new Blob([json], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "openmemory-colab-patch-filtered.json";
    link.click();
    URL.revokeObjectURL(url);
    toast.success("Downloaded filtered Colab patch JSON");
  }

  const handleInspect = useCallback(
    (memoryId: string) => {
      void navigate({
        params: { memoryId },
        resetScroll: true,
        to: "/brain/$memoryId",
      });
    },
    [navigate],
  );

  function handleDismissCandidate(id: string) {
    setDismissedIds((prev) => {
      const next = new Set(prev);
      next.add(id);
      return next;
    });
  }

  return (
    <Card className="grid min-w-0 gap-3 rounded-xl border border-border bg-card p-4">
      <input
        accept=".json,application/json"
        aria-label="Upload Colab patch JSON file"
        className="hidden"
        onChange={(event) => void handleFileChange(event)}
        ref={fileInputRef}
        type="file"
      />
      <input
        accept=".json,application/json"
        aria-label="Upload baseline Colab patch JSON to compare"
        className="hidden"
        onChange={(event) => void handleBaselineFileChange(event)}
        ref={baselineInputRef}
        type="file"
      />
      <ColabPatchCardHeader
        hasContent={Boolean(rawPatch || patch)}
        hasPatch={Boolean(patch)}
        onClear={handleClear}
        onCompareClick={() => baselineInputRef.current?.click()}
        onCopyCli={() => void handleCopyCliCommand()}
        onCopyMarkdownReport={() => void handleCopyMarkdownReport()}
        onDownloadFiltered={handleDownloadFilteredPatch}
        onUploadClick={() => fileInputRef.current?.click()}
      />

      <Textarea
        aria-label="Colab ML patch JSON"
        className="min-h-24 font-mono text-xs"
        onChange={(event) => setRawPatch(event.target.value)}
        placeholder="Upload or paste openmemory-colab-patch.json from ml/colab/run_pipeline.py or Colab notebooks..."
        value={rawPatch}
      />

      {parseError ? (
        <p className="m-0 text-xs text-destructive" role="alert">
          {parseError}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        <Button
          disabled={!rawPatch.trim()}
          onClick={() => parseAndLoad(rawPatch)}
          size="sm"
          type="button"
          variant="outline"
        >
          Parse patch
        </Button>
      </div>

      {patch ? (
        <ColabPatchStudioBody
          baselineError={baselineError}
          baselineLabel={baselineLabel}
          baselinePatch={baselinePatch}
          canQueryTenant={canQueryTenant}
          currentConfig={currentConfig}
          dismissedIds={dismissedIds}
          isApplyingEdges={applyEdges.isPending}
          minEdgeWeight={minEdgeWeight}
          onApplyConfigObject={handleApplyConfigObject}
          onApplyEdges={(edges) => applyEdges.mutate(edges)}
          onClearBaseline={handleClearBaseline}
          onDismissCandidate={handleDismissCandidate}
          onForget={forgetMemory}
          onInspect={handleInspect}
          onMarkNoisy={(id) => reinforceMemory(id, false)}
          onMinEdgeWeightChange={setMinEdgeWeight}
          onQueueFilterChange={setQueueFilter}
          onQueueQueryChange={setQueueQuery}
          onRestoreDismissed={() => setDismissedIds(new Set())}
          patch={patch}
          queueFilter={queueFilter}
          queueQuery={queueQuery}
        />
      ) : null}

      <ColabActiveLearningPanel onInspect={handleInspect} patch={patch} />
    </Card>
  );
}
