import { Badge, Button } from "@openmemory/ui";
import {
  AlertTriangle,
  CheckCircle2,
  GitCompare,
  ShieldCheck,
  X,
} from "lucide-react";
import { useMemo } from "react";
import { buildEdgeWeightHistogram } from "./colab-patch-diagnostics";
import type {
  ColabEdgeInput,
  ColabPatchDiffSummary,
  ColabPatchQualityAudit,
} from "./colab-patch-model";

function formatSignedDelta(value: number, digits = 3): string {
  const formatted = value.toFixed(digits);
  return value > 0 ? `+${formatted}` : formatted;
}

function ColabEdgeWeightHistogram({
  allEdges,
  minEdgeWeight,
  onSelectThreshold,
}: Readonly<{
  allEdges: readonly ColabEdgeInput[];
  minEdgeWeight: number;
  onSelectThreshold?: (next: number) => void;
}>) {
  const histogram = useMemo(
    () => buildEdgeWeightHistogram(allEdges, minEdgeWeight),
    [allEdges, minEdgeWeight],
  );

  if (histogram.totalEdges === 0) return null;

  return (
    <div className="grid gap-1.5 rounded-md border border-border/70 bg-card p-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
        <span className="font-medium text-foreground">
          Weight distribution (click a bin to set cutoff)
        </span>
        <span className="tabular-nums">
          {histogram.retainedEdges} kept · {histogram.prunedEdges} pruned @{" "}
          {minEdgeWeight.toFixed(2)}
        </span>
      </div>
      <div
        aria-label="Latent edge weight histogram"
        className="relative flex h-16 items-end gap-1 pt-2"
        role="group"
      >
        <div
          aria-hidden="true"
          className="pointer-events-none absolute top-0 bottom-0 z-10 border-l border-dashed border-primary/80"
          style={{ left: `${histogram.thresholdPct}%` }}
        />
        {histogram.bins.map((bin) => {
          const hasRetained = bin.retainedCount > 0;
          const barHeight =
            bin.count > 0 ? `${Math.max(12, bin.heightPct)}%` : "4%";
          const barClass =
            bin.count === 0
              ? "bg-muted/60"
              : hasRetained
                ? "bg-emerald-500/85 hover:bg-emerald-500"
                : "bg-muted-foreground/30 hover:bg-muted-foreground/50";
          return (
            <button
              aria-label={`Edge weight ${bin.label}: ${bin.count} edge(s). Set min weight to ${bin.thresholdTarget.toFixed(2)}`}
              className="group flex h-full min-w-0 flex-1 cursor-pointer flex-col items-center justify-end gap-0.5 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              key={bin.id}
              onClick={() => onSelectThreshold?.(bin.thresholdTarget)}
              title={`${bin.label}: ${bin.count} edge(s) (${bin.retainedCount} kept)`}
              type="button"
            >
              <span
                className={`block w-full rounded-t-xs transition-colors ${barClass}`}
                style={{ height: barHeight }}
              />
            </button>
          );
        })}
      </div>
      <div className="flex items-center justify-between font-mono text-[10px] text-muted-foreground tabular-nums">
        <span>{histogram.bins[0]?.label.split("–")[0] ?? "0.50"}</span>
        <span>0.75</span>
        <span>1.00</span>
      </div>
    </div>
  );
}

export function ColabPatchQualityAuditPanel({
  allEdges,
  audit,
  minEdgeWeight = 0.5,
  onMinEdgeWeightChange,
}: Readonly<{
  allEdges?: readonly ColabEdgeInput[];
  audit: ColabPatchQualityAudit;
  minEdgeWeight?: number;
  onMinEdgeWeightChange?: (next: number) => void;
}>) {
  const histogramEdges = allEdges ?? [];
  if (audit.totalEdges === 0 && histogramEdges.length === 0) return null;

  const segments = [
    {
      color: "bg-emerald-500",
      count: audit.weightBuckets.high,
      label: "High ≥0.80",
    },
    {
      color: "bg-sky-500",
      count: audit.weightBuckets.medium,
      label: "Mid 0.65–0.79",
    },
    {
      color: "bg-amber-500",
      count: audit.weightBuckets.low,
      label: "Low <0.65",
    },
  ];

  return (
    <div className="grid min-w-0 gap-2.5 rounded-lg border border-border bg-muted/20 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <ShieldCheck
            aria-hidden="true"
            className="h-3.5 w-3.5 shrink-0 text-muted-foreground"
          />
          <h4 className="m-0 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Pre-Import Edge Hygiene &amp; Impact
          </h4>
        </div>
        {audit.hygieneStatus === "clean" ? (
          <Badge className="gap-1" variant="secondary">
            <CheckCircle2 aria-hidden="true" className="h-3 w-3 shrink-0" />
            {audit.validEdgeCount}/{audit.totalEdges} hygiene clean
          </Badge>
        ) : (
          <Badge
            className="gap-1 border-destructive/40 text-destructive"
            variant="outline"
          >
            <AlertTriangle aria-hidden="true" className="h-3 w-3 shrink-0" />
            {audit.issues.length} hygiene warning(s)
          </Badge>
        )}
      </div>

      {histogramEdges.length > 0 ? (
        <ColabEdgeWeightHistogram
          allEdges={histogramEdges}
          minEdgeWeight={minEdgeWeight}
          onSelectThreshold={onMinEdgeWeightChange}
        />
      ) : null}

      {audit.totalEdges > 0 ? (
        <>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <div className="rounded-md border border-border/70 bg-card px-2.5 py-1.5">
              <div className="text-[11px] text-muted-foreground">
                Nodes touched
              </div>
              <div className="text-xs font-semibold text-foreground tabular-nums">
                {audit.uniqueNodesTouched}
              </div>
            </div>
            <div className="rounded-md border border-border/70 bg-card px-2.5 py-1.5">
              <div className="text-[11px] text-muted-foreground">
                Cluster bridges
              </div>
              <div className="text-xs font-semibold text-foreground tabular-nums">
                {audit.crossClusterBridgeCount}
              </div>
            </div>
            <div className="rounded-md border border-border/70 bg-card px-2.5 py-1.5">
              <div className="text-[11px] text-muted-foreground">
                Mean weight
              </div>
              <div className="text-xs font-semibold text-foreground tabular-nums">
                {audit.meanEdgeWeight.toFixed(2)}
              </div>
            </div>
            <div className="rounded-md border border-border/70 bg-card px-2.5 py-1.5">
              <div className="text-[11px] text-muted-foreground">
                High confidence
              </div>
              <div className="text-xs font-semibold text-foreground tabular-nums">
                {audit.weightBuckets.high}/{audit.totalEdges}
              </div>
            </div>
          </div>

          <div className="grid gap-1">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
              <span>Edge confidence distribution</span>
              <span className="tabular-nums">
                {segments.map((s) => `${s.label}: ${s.count}`).join(" · ")}
              </span>
            </div>
            <div className="flex h-2 w-full overflow-hidden rounded-full bg-muted">
              {segments.map((segment) =>
                segment.count > 0 ? (
                  <div
                    className={segment.color}
                    key={segment.label}
                    style={{
                      width: `${(segment.count / audit.totalEdges) * 100}%`,
                    }}
                    title={`${segment.label}: ${segment.count}`}
                  />
                ) : null,
              )}
            </div>
          </div>
        </>
      ) : null}

      {audit.relationshipCounts.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5">
          {audit.relationshipCounts.map(({ count, relationship }) => (
            <Badge
              className="font-mono text-[10px]"
              key={relationship}
              variant="outline"
            >
              {relationship}: {count}
            </Badge>
          ))}
        </div>
      ) : null}

      {audit.issues.length > 0 ? (
        <ul className="m-0 grid list-none gap-1 p-0 text-[11px] text-destructive">
          {audit.issues.map((issue) => (
            <li key={issue}>• {issue}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export function ColabPatchDiffPanel({
  baselineError,
  baselineLabel,
  diff,
  onClearBaseline,
}: Readonly<{
  baselineError: string | null;
  baselineLabel: string | null;
  diff: ColabPatchDiffSummary | null;
  onClearBaseline: () => void;
}>) {
  if (!baselineError && !diff) return null;

  return (
    <div className="grid min-w-0 gap-2.5 rounded-lg border border-border bg-muted/20 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <GitCompare
            aria-hidden="true"
            className="h-3.5 w-3.5 shrink-0 text-muted-foreground"
          />
          <h4 className="m-0 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Patch Snapshot Diff
          </h4>
          {baselineLabel ? (
            <Badge className="font-mono text-[10px]" variant="outline">
              vs {baselineLabel}
            </Badge>
          ) : null}
        </div>
        <Button
          onClick={onClearBaseline}
          size="sm"
          type="button"
          variant="ghost"
        >
          <X aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
          Clear baseline
        </Button>
      </div>

      {baselineError ? (
        <p className="m-0 text-xs text-destructive" role="alert">
          {baselineError}
        </p>
      ) : null}

      {diff ? (
        <>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <div className="rounded-md border border-border/70 bg-card px-2.5 py-1.5">
              <div className="text-[11px] text-muted-foreground">
                Latent edges
              </div>
              <div className="text-xs font-semibold text-foreground tabular-nums">
                +{diff.addedEdges.length} / -{diff.removedEdges.length}
                <span className="ml-1 font-normal text-muted-foreground">
                  ({diff.retainedEdgeCount} kept)
                </span>
              </div>
            </div>
            <div className="rounded-md border border-border/70 bg-card px-2.5 py-1.5">
              <div className="text-[11px] text-muted-foreground">
                Modularity ΔQ
              </div>
              <div className="text-xs font-semibold text-foreground tabular-nums">
                {diff.modularityDelta !== null
                  ? formatSignedDelta(diff.modularityDelta)
                  : "—"}
              </div>
            </div>
            <div className="rounded-md border border-border/70 bg-card px-2.5 py-1.5">
              <div className="text-[11px] text-muted-foreground">
                Retrieval ΔMRR
              </div>
              <div className="text-xs font-semibold text-foreground tabular-nums">
                {diff.mrrDelta !== null ? formatSignedDelta(diff.mrrDelta) : "—"}
              </div>
            </div>
            <div className="rounded-md border border-border/70 bg-card px-2.5 py-1.5">
              <div className="text-[11px] text-muted-foreground">
                Queue churn
              </div>
              <div className="text-xs font-semibold text-foreground tabular-nums">
                -{diff.resolvedMergeCount + diff.resolvedContradictionCount}{" "}
                resolved · +{diff.newMergeCount + diff.newContradictionCount} new
              </div>
            </div>
          </div>

          {diff.addedEdges.length > 0 ? (
            <ul className="m-0 grid list-none gap-1 p-0 text-[11px] text-muted-foreground">
              {diff.addedEdges.slice(0, 4).map((edge) => (
                <li
                  className="flex flex-wrap items-center justify-between gap-2 font-mono"
                  key={`added:${edge.sourceId}:${edge.relationship}:${edge.targetId}`}
                >
                  <span className="truncate text-foreground">
                    + {edge.sourceId} —{edge.relationship}→ {edge.targetId}
                  </span>
                  {typeof edge.weight === "number" ? (
                    <span className="tabular-nums">
                      {edge.weight.toFixed(2)}
                    </span>
                  ) : null}
                </li>
              ))}
              {diff.addedEdges.length > 4 ? (
                <li>+{diff.addedEdges.length - 4} more added edge(s)</li>
              ) : null}
            </ul>
          ) : (
            <p className="m-0 text-xs text-muted-foreground">
              No newly added latent edges compared to baseline.
            </p>
          )}
        </>
      ) : null}
    </div>
  );
}
