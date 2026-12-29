import type { MemoryLabConfig } from "@openmemory/core";
import { Badge, Button, Card, Textarea } from "@openmemory/ui";
import { useMutation } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Upload, X } from "lucide-react";
import { type ChangeEvent, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { useMemoryLabConfig } from "../../memory-lab-store";
import {
  useForgetMemory,
  useReinforceMemory,
} from "../memories/memory-actions";
import { useWorkspaceInvalidation } from "../workspace/queries";
import { useWorkspace } from "../workspace/workspace-context";
import {
  computeTunedConfigDiff,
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

export function ColabPatchCard({
  onImportConfigJson,
}: Readonly<{
  onImportConfigJson: (rawJson: string) => MemoryLabConfig;
}>) {
  const { api, canQueryTenant } = useWorkspace();
  const { config: currentConfig } = useMemoryLabConfig();
  const { invalidateMemoryGraph } = useWorkspaceInvalidation();
  const navigate = useNavigate();
  const forgetMemory = useForgetMemory();
  const reinforceMemory = useReinforceMemory();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [rawPatch, setRawPatch] = useState("");
  const [patch, setPatch] = useState<ParsedColabPatch | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const [minEdgeWeight, setMinEdgeWeight] = useState(0.5);
  const [queueFilter, setQueueFilter] = useState<ReviewQueueFilter>("all");
  const [queueQuery, setQueueQuery] = useState("");
  const [dismissedIds, setDismissedIds] = useState<Set<string>>(
    () => new Set(),
  );

  const applyEdges = useMutation({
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

  function handleClear() {
    setRawPatch("");
    setPatch(null);
    setParseError(null);
    setDismissedIds(new Set());
    setQueueQuery("");
  }

  function handleApplyConfig() {
    if (!patch?.tunedConfig) return;
    try {
      onImportConfigJson(JSON.stringify(patch.tunedConfig));
      toast.success("Applied tuned MemoryLabConfig from Colab patch");
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Invalid tunedConfig JSON.",
      );
    }
  }

  function handleInspect(memoryId: string) {
    void navigate({
      params: { memoryId },
      resetScroll: true,
      to: "/brain/$memoryId",
    });
  }

  function handleDismissCandidate(id: string) {
    setDismissedIds((prev) => {
      const next = new Set(prev);
      next.add(id);
      return next;
    });
  }

  const filteredEdges = useMemo(
    () => (patch ? filterEdgesByMinWeight(patch.edges, minEdgeWeight) : []),
    [minEdgeWeight, patch],
  );

  const configDiffRows = useMemo(
    () => computeTunedConfigDiff(currentConfig, patch?.tunedConfig),
    [currentConfig, patch?.tunedConfig],
  );

  const reviewItems = useMemo(
    () =>
      patch
        ? getFilteredReviewCandidates(patch, {
            dismissedIds,
            filter: queueFilter,
            query: queueQuery,
          })
        : [],
    [dismissedIds, patch, queueFilter, queueQuery],
  );

  return (
    <Card className="grid min-w-0 gap-3 rounded-xl border border-border bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h3 className="m-0 text-sm font-semibold text-foreground">
            Colab ML Patch &amp; Review Studio
          </h3>
          <Badge variant="outline">Optional</Badge>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <input
            accept=".json,application/json"
            aria-label="Upload Colab patch JSON file"
            className="hidden"
            onChange={(event) => void handleFileChange(event)}
            ref={fileInputRef}
            type="file"
          />
          <Button
            onClick={() => fileInputRef.current?.click()}
            size="sm"
            type="button"
            variant="outline"
          >
            <Upload aria-hidden="true" className="h-3.5 w-3.5" />
            Upload .json
          </Button>
          {rawPatch || patch ? (
            <Button
              onClick={handleClear}
              size="sm"
              type="button"
              variant="ghost"
            >
              <X aria-hidden="true" className="h-3.5 w-3.5" />
              Clear
            </Button>
          ) : null}
        </div>
      </div>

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
        <div className="grid min-w-0 gap-3.5">
          <ColabPatchSummaryStrip patch={patch} />

          <ColabEdgeFilterBar
            canQueryTenant={canQueryTenant}
            filteredEdges={filteredEdges}
            isApplying={applyEdges.isPending}
            minEdgeWeight={minEdgeWeight}
            onApplyEdges={() => applyEdges.mutate(filteredEdges)}
            onMinEdgeWeightChange={setMinEdgeWeight}
            totalEdges={patch.edges.length}
          />

          {patch.tunedConfig ? (
            <ColabConfigDiffPanel
              bestMrr={patch.evalReport?.bestMrr ?? patch.bestMrr}
              diffRows={configDiffRows}
              evalReport={patch.evalReport}
              onApplyConfig={handleApplyConfig}
            />
          ) : null}

          <ColabClusterExplorer
            clusters={patch.clusterSummaries}
            onInspect={handleInspect}
          />

          <ColabReviewQueue
            contradictionCount={patch.contradictionCandidates.length}
            dismissedCount={dismissedIds.size}
            filter={queueFilter}
            items={reviewItems}
            mergeCount={patch.mergeCandidates.length}
            onDismiss={handleDismissCandidate}
            onFilterChange={setQueueFilter}
            onForget={forgetMemory}
            onInspect={handleInspect}
            onMarkNoisy={(id) => reinforceMemory(id, false)}
            onQueryChange={setQueueQuery}
            onRestoreDismissed={() => setDismissedIds(new Set())}
            query={queueQuery}
          />
        </div>
      ) : null}
    </Card>
  );
}
