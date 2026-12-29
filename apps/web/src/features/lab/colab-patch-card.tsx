import type { MemoryLabConfig } from "@openmemory/core";
import { Badge, Button, Card, Textarea } from "@openmemory/ui";
import { useMutation } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";
import {
  useForgetMemory,
  useReinforceMemory,
} from "../memories/memory-actions";
import { useWorkspaceInvalidation } from "../workspace/queries";
import { useWorkspace } from "../workspace/workspace-context";
import {
  type ColabReviewCandidate,
  type ParsedColabPatch,
  parseColabPatchJson,
} from "./colab-patch-model";

function ReviewCandidateRow({
  candidate,
  label,
  onForget,
  onInspect,
  onMarkNoisy,
}: Readonly<{
  candidate: ColabReviewCandidate;
  label: string;
  onForget: (id: string) => Promise<void>;
  onInspect: (id: string) => void;
  onMarkNoisy: (id: string) => Promise<void>;
}>) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card px-3 py-2 text-xs">
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <Badge variant="outline">{label}</Badge>
        <Badge variant="secondary">{candidate.similarity.toFixed(2)}</Badge>
        <span className="truncate font-mono text-foreground">
          {candidate.sourceId} ↔ {candidate.targetId}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <Button
          onClick={() => onInspect(candidate.sourceId)}
          size="sm"
          type="button"
          variant="outline"
        >
          Inspect
        </Button>
        <Button
          onClick={() => void onMarkNoisy(candidate.targetId)}
          size="sm"
          type="button"
          variant="outline"
        >
          Mark noisy
        </Button>
        <Button
          onClick={() => void onForget(candidate.targetId)}
          size="sm"
          type="button"
          variant="outline"
        >
          Forget target
        </Button>
      </div>
    </li>
  );
}

export function ColabPatchCard({
  onImportConfigJson,
}: Readonly<{
  onImportConfigJson: (rawJson: string) => MemoryLabConfig;
}>) {
  const { api, canQueryTenant } = useWorkspace();
  const { invalidateMemoryGraph } = useWorkspaceInvalidation();
  const navigate = useNavigate();
  const forgetMemory = useForgetMemory();
  const reinforceMemory = useReinforceMemory();
  const [rawPatch, setRawPatch] = useState("");
  const [patch, setPatch] = useState<ParsedColabPatch | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);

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

  function handleParse() {
    try {
      const parsed = parseColabPatchJson(rawPatch);
      setPatch(parsed);
      setParseError(null);
    } catch (error) {
      setPatch(null);
      setParseError(
        error instanceof Error ? error.message : "Invalid Colab patch.",
      );
    }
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

  return (
    <Card className="grid min-w-0 gap-3 rounded-xl border border-border bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h3 className="m-0 text-sm font-semibold text-foreground">
            Colab ML Patch &amp; Review Queue
          </h3>
          <Badge variant="outline">Optional</Badge>
        </div>
        {patch ? (
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="secondary">{patch.edges.length} edges</Badge>
            <Badge variant="secondary">
              {patch.mergeCandidates.length} merge
            </Badge>
            <Badge variant="secondary">
              {patch.contradictionCandidates.length} contradiction
            </Badge>
          </div>
        ) : null}
      </div>

      <Textarea
        aria-label="Colab ML patch JSON"
        className="min-h-24 font-mono text-xs"
        onChange={(event) => setRawPatch(event.target.value)}
        placeholder="Paste output from ml/colab export_colab_patch(...) here..."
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
          onClick={handleParse}
          size="sm"
          type="button"
          variant="outline"
        >
          Parse patch
        </Button>
        {patch && patch.edges.length > 0 ? (
          <Button
            disabled={!canQueryTenant || applyEdges.isPending}
            onClick={() => applyEdges.mutate(patch.edges)}
            size="sm"
            type="button"
          >
            {applyEdges.isPending
              ? "Applying edges..."
              : `Apply ${patch.edges.length} latent edge(s)`}
          </Button>
        ) : null}
        {patch?.tunedConfig ? (
          <Button
            onClick={handleApplyConfig}
            size="sm"
            type="button"
            variant="outline"
          >
            Apply tuned config
            {typeof patch.bestMrr === "number"
              ? ` (MRR ${patch.bestMrr.toFixed(2)})`
              : ""}
          </Button>
        ) : null}
      </div>

      {patch &&
      (patch.mergeCandidates.length > 0 ||
        patch.contradictionCandidates.length > 0) ? (
        <ul className="m-0 grid list-none gap-2 p-0">
          {patch.mergeCandidates.slice(0, 10).map((candidate) => (
            <ReviewCandidateRow
              candidate={candidate}
              key={`merge:${candidate.sourceId}:${candidate.targetId}`}
              label="Merge"
              onForget={forgetMemory}
              onInspect={handleInspect}
              onMarkNoisy={(id) => reinforceMemory(id, false)}
            />
          ))}
          {patch.contradictionCandidates.slice(0, 10).map((candidate) => (
            <ReviewCandidateRow
              candidate={candidate}
              key={`contra:${candidate.sourceId}:${candidate.targetId}`}
              label="Contradiction"
              onForget={forgetMemory}
              onInspect={handleInspect}
              onMarkNoisy={(id) => reinforceMemory(id, false)}
            />
          ))}
        </ul>
      ) : null}
    </Card>
  );
}
