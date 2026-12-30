import { Badge, Button, Input, Label, Slider } from "@openmemory/ui";
import {
  ArrowRight,
  Compass,
  GitCompareArrows,
  RotateCcw,
  Sparkles,
  X,
} from "lucide-react";
import type {
  ColabClusterSummary,
  ColabEdgeInput,
  ColabReviewCandidate,
  ConfigDiffRow,
  ParsedColabPatch,
  ReviewQueueFilter,
  TaggedReviewCandidate,
} from "./colab-patch-model";
import { formatSuggestedActionLabel } from "./colab-patch-model";

const TAB_BASE =
  "inline-flex cursor-pointer items-center gap-1 rounded-md px-2.5 py-1 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const TAB_ACTIVE = `${TAB_BASE} bg-background font-semibold text-foreground shadow-xs`;
const TAB_IDLE = `${TAB_BASE} font-medium text-muted-foreground hover:text-foreground`;

export function ColabPatchSummaryStrip({
  patch,
}: Readonly<{ patch: ParsedColabPatch }>) {
  const evalReport = patch.evalReport;
  const modularity = patch.summary?.modularity;
  const mrr = evalReport?.bestMrr ?? patch.bestMrr;
  const mrrDelta = evalReport?.mrrDelta;

  return (
    <div
      aria-label="Colab patch overview metrics"
      className="grid grid-cols-2 gap-2 sm:grid-cols-4"
    >
      <div className="rounded-lg border border-border bg-muted/30 px-3 py-2">
        <div className="text-[11px] font-medium text-muted-foreground">
          Latent edges
        </div>
        <div className="mt-0.5 text-sm font-semibold text-foreground tabular-nums">
          {patch.edges.length}
        </div>
      </div>

      <div className="rounded-lg border border-border bg-muted/30 px-3 py-2">
        <div className="text-[11px] font-medium text-muted-foreground">
          Semantic clusters
        </div>
        <div className="mt-0.5 flex items-baseline gap-1.5 text-sm font-semibold text-foreground tabular-nums">
          <span>
            {patch.clusterSummaries.length || patch.communities?.length || 0}
          </span>
          {typeof modularity === "number" ? (
            <span className="text-[11px] font-normal text-muted-foreground">
              Q={modularity.toFixed(2)}
            </span>
          ) : null}
        </div>
      </div>

      <div className="rounded-lg border border-border bg-muted/30 px-3 py-2">
        <div className="text-[11px] font-medium text-muted-foreground">
          Review queue
        </div>
        <div className="mt-0.5 flex items-baseline gap-1.5 text-sm font-semibold text-foreground tabular-nums">
          <span>{patch.mergeCandidates.length} merge</span>
          <span className="text-[11px] font-normal text-muted-foreground">
            · {patch.contradictionCandidates.length} conflict
          </span>
        </div>
      </div>

      <div className="rounded-lg border border-border bg-muted/30 px-3 py-2">
        <div className="text-[11px] font-medium text-muted-foreground">
          Retrieval eval
        </div>
        {typeof mrr === "number" ? (
          <div className="mt-0.5 flex flex-wrap items-baseline gap-1.5 text-sm font-semibold text-foreground tabular-nums">
            <span>MRR {mrr.toFixed(2)}</span>
            {typeof mrrDelta === "number" ? (
              <span className="text-[11px] font-normal text-muted-foreground">
                ({mrrDelta >= 0 ? "+" : ""}
                {mrrDelta.toFixed(2)})
              </span>
            ) : null}
            {typeof evalReport?.bestNdcgAt10 === "number" ? (
              <span className="text-[11px] font-normal text-muted-foreground">
                NDCG {evalReport.bestNdcgAt10.toFixed(2)}
              </span>
            ) : null}
          </div>
        ) : (
          <div className="mt-0.5 text-xs text-muted-foreground">Not tuned</div>
        )}
      </div>
    </div>
  );
}

export function ColabEdgeFilterBar({
  canQueryTenant,
  filteredEdges,
  isApplying,
  minEdgeWeight,
  onApplyEdges,
  onMinEdgeWeightChange,
  totalEdges,
}: Readonly<{
  canQueryTenant: boolean;
  filteredEdges: ColabEdgeInput[];
  isApplying: boolean;
  minEdgeWeight: number;
  onApplyEdges: () => void;
  onMinEdgeWeightChange: (weight: number) => void;
  totalEdges: number;
}>) {
  if (totalEdges === 0) return null;

  return (
    <div className="grid gap-2.5 rounded-lg border border-border bg-muted/25 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Label
            className="text-xs font-medium text-foreground"
            htmlFor="colab-min-edge-weight"
          >
            Min edge weight: {minEdgeWeight.toFixed(2)}
          </Label>
          <Badge variant="secondary">
            {filteredEdges.length} of {totalEdges} selected
          </Badge>
        </div>
        <Button
          disabled={
            !canQueryTenant || isApplying || filteredEdges.length === 0
          }
          onClick={onApplyEdges}
          size="sm"
          type="button"
        >
          {isApplying
            ? "Applying edges..."
            : `Apply ${filteredEdges.length} latent edge(s)`}
        </Button>
      </div>

      <Slider
        aria-label="Minimum latent edge weight"
        id="colab-min-edge-weight"
        max={0.95}
        min={0.5}
        onValueChange={onMinEdgeWeightChange}
        step={0.05}
        value={minEdgeWeight}
      />

      {filteredEdges.length > 0 ? (
        <ul className="m-0 grid list-none gap-1 p-0 text-xs text-muted-foreground">
          {filteredEdges.slice(0, 4).map((edge) => (
            <li
              className="flex flex-wrap items-center justify-between gap-2 font-mono"
              key={`${edge.sourceId}:${edge.relationship}:${edge.targetId}`}
            >
              <span className="truncate">
                {edge.sourceId} —{edge.relationship}→ {edge.targetId}
              </span>
              {typeof edge.weight === "number" ? (
                <span className="tabular-nums">{edge.weight.toFixed(2)}</span>
              ) : null}
            </li>
          ))}
          {filteredEdges.length > 4 ? (
            <li className="text-[11px] text-muted-foreground">
              +{filteredEdges.length - 4} more latent edge(s)
            </li>
          ) : null}
        </ul>
      ) : (
        <p className="m-0 text-xs text-muted-foreground">
          No edges meet the {minEdgeWeight.toFixed(2)} threshold. Lower the
          slider to include more bridges.
        </p>
      )}
    </div>
  );
}

export function ColabConfigDiffPanel({
  bestMrr,
  diffRows,
  evalReport,
  onApplyConfig,
}: Readonly<{
  bestMrr: number | undefined;
  diffRows: ConfigDiffRow[];
  evalReport: ParsedColabPatch["evalReport"];
  onApplyConfig: () => void;
}>) {
  return (
    <div className="grid gap-2.5 rounded-lg border border-border bg-muted/25 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <Sparkles
            aria-hidden="true"
            className="h-3.5 w-3.5 shrink-0 text-muted-foreground"
          />
          <strong className="text-xs font-semibold text-foreground">
            Tuned MemoryLabConfig
          </strong>
          {typeof bestMrr === "number" ? (
            <Badge variant="secondary">MRR {bestMrr.toFixed(2)}</Badge>
          ) : null}
          {typeof evalReport?.bestRecallAt5 === "number" ? (
            <Badge variant="outline">
              Recall@5 {evalReport.bestRecallAt5.toFixed(2)}
            </Badge>
          ) : null}
          {evalReport?.bestDecayModel ? (
            <Badge variant="outline">
              Decay: {evalReport.bestDecayModel}
              {typeof evalReport.bestDecayHalfLifeDays === "number"
                ? ` (${evalReport.bestDecayHalfLifeDays}d)`
                : ""}
            </Badge>
          ) : null}
        </div>
        <Button
          onClick={onApplyConfig}
          size="sm"
          type="button"
          variant="outline"
        >
          Apply tuned config
        </Button>
      </div>

      {diffRows.length > 0 ? (
        <ul className="m-0 grid list-none gap-1.5 p-0 text-xs">
          {diffRows.map((row) => (
            <li
              className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/70 bg-card px-2.5 py-1.5"
              key={`${row.section}.${row.field}`}
            >
              <span className="font-medium text-foreground">{row.label}</span>
              <span className="inline-flex items-center gap-1.5 font-mono text-[11px] tabular-nums">
                <span className="text-muted-foreground">
                  {row.currentValue}
                </span>
                <ArrowRight
                  aria-hidden="true"
                  className="h-3 w-3 shrink-0 text-muted-foreground"
                />
                <span className="font-semibold text-foreground">
                  {row.nextValue}
                </span>
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="m-0 text-xs text-muted-foreground">
          Current Memory Lab settings already match the tuned config.
        </p>
      )}
    </div>
  );
}

export function ColabClusterExplorer({
  activeClusterId,
  clusters,
  onFocusCluster,
  onInspect,
}: Readonly<{
  activeClusterId?: string | null;
  clusters: ColabClusterSummary[];
  onFocusCluster?: (clusterId: string | null) => void;
  onInspect: (id: string) => void;
}>) {
  if (clusters.length === 0) return null;

  return (
    <div className="grid min-w-0 gap-2">
      <div className="flex items-center gap-1.5">
        <Compass
          aria-hidden="true"
          className="h-3.5 w-3.5 shrink-0 text-muted-foreground"
        />
        <h4 className="m-0 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          Semantic Clusters ({clusters.length})
        </h4>
      </div>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {clusters.slice(0, 6).map((cluster) => {
          const isFocused = activeClusterId === cluster.clusterId;
          return (
            <div
              className={
                isFocused
                  ? "flex min-w-0 flex-col justify-between gap-2 rounded-lg border border-primary bg-card p-3 text-xs"
                  : "flex min-w-0 flex-col justify-between gap-2 rounded-lg border border-border bg-card p-3 text-xs"
              }
              key={cluster.clusterId}
            >
              <div className="grid gap-1">
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <strong className="truncate font-semibold text-foreground">
                    {cluster.label}
                  </strong>
                  <div className="flex items-center gap-1">
                    <Badge variant="secondary">{cluster.size} mem</Badge>
                    <Badge variant="outline">
                      {cluster.cohesion.toFixed(2)}
                    </Badge>
                  </div>
                </div>
                {cluster.medoidPreview ? (
                  <p className="m-0 line-clamp-2 text-[11px] text-muted-foreground">
                    {cluster.medoidPreview}
                  </p>
                ) : null}
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Badge variant="outline">{cluster.dominantType}</Badge>
                <div className="flex flex-wrap items-center gap-1">
                  {onFocusCluster ? (
                    <Button
                      aria-pressed={isFocused}
                      onClick={() =>
                        onFocusCluster(isFocused ? null : cluster.clusterId)
                      }
                      size="sm"
                      type="button"
                      variant={isFocused ? "default" : "outline"}
                    >
                      {isFocused ? "Focused" : "Focus map"}
                    </Button>
                  ) : null}
                  <Button
                    onClick={() => onInspect(cluster.medoidId)}
                    size="sm"
                    type="button"
                    variant="ghost"
                  >
                    Inspect medoid
                  </Button>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function ReviewCandidateRow({
  candidate,
  itemId,
  label,
  onDismiss,
  onForget,
  onInspect,
  onMarkNoisy,
}: Readonly<{
  candidate: ColabReviewCandidate;
  itemId: string;
  label: string;
  onDismiss: (id: string) => void;
  onForget: (id: string) => Promise<void>;
  onInspect: (id: string) => void;
  onMarkNoisy: (id: string) => Promise<void>;
}>) {
  const targetToActOn = candidate.olderId ?? candidate.targetId;
  const forgetLabel = candidate.olderId ? "Forget older" : "Forget target";

  return (
    <li className="grid gap-2 rounded-lg border border-border bg-card px-3 py-2.5 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <Badge variant="outline">{label}</Badge>
          <Badge variant="secondary">
            sim {candidate.similarity.toFixed(2)}
          </Badge>
          {typeof candidate.tokenJaccard === "number" ? (
            <Badge variant="outline">
              jaccard {candidate.tokenJaccard.toFixed(2)}
            </Badge>
          ) : null}
          {candidate.suggestedAction ? (
            <Badge variant="secondary">
              {formatSuggestedActionLabel(candidate.suggestedAction)}
            </Badge>
          ) : null}
          <span className="truncate font-mono text-foreground">
            {candidate.sourceId} ↔ {candidate.targetId}
          </span>
        </div>
        <Button
          aria-label={`Dismiss ${label.toLowerCase()} candidate ${candidate.sourceId} and ${candidate.targetId}`}
          className="h-6 w-6 p-0"
          onClick={() => onDismiss(itemId)}
          size="icon"
          type="button"
          variant="ghost"
        >
          <X aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
        </Button>
      </div>

      {candidate.reason ? (
        <p className="m-0 text-[11px] text-muted-foreground">
          {candidate.reason}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1">
          {candidate.signals?.slice(0, 3).map((signal) => (
            <Badge className="font-mono text-[10px]" key={signal} variant="outline">
              {signal}
            </Badge>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            onClick={() => onInspect(candidate.sourceId)}
            size="sm"
            type="button"
            variant="outline"
          >
            Inspect A
          </Button>
          <Button
            onClick={() => onInspect(candidate.targetId)}
            size="sm"
            type="button"
            variant="outline"
          >
            Inspect B
          </Button>
          <Button
            onClick={() => void onMarkNoisy(targetToActOn)}
            size="sm"
            type="button"
            variant="outline"
          >
            Mark noisy
          </Button>
          <Button
            onClick={() => void onForget(targetToActOn)}
            size="sm"
            type="button"
            variant="outline"
          >
            {forgetLabel}
          </Button>
        </div>
      </div>
    </li>
  );
}

export function ColabReviewQueue({
  contradictionCount,
  dismissedCount,
  filter,
  items,
  mergeCount,
  onDismiss,
  onFilterChange,
  onForget,
  onInspect,
  onMarkNoisy,
  onQueryChange,
  onRestoreDismissed,
  query,
}: Readonly<{
  contradictionCount: number;
  dismissedCount: number;
  filter: ReviewQueueFilter;
  items: TaggedReviewCandidate[];
  mergeCount: number;
  onDismiss: (id: string) => void;
  onFilterChange: (next: ReviewQueueFilter) => void;
  onForget: (id: string) => Promise<void>;
  onInspect: (id: string) => void;
  onMarkNoisy: (id: string) => Promise<void>;
  onQueryChange: (next: string) => void;
  onRestoreDismissed: () => void;
  query: string;
}>) {
  const totalCount = mergeCount + contradictionCount;
  if (totalCount === 0) return null;

  return (
    <div className="grid gap-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <GitCompareArrows
            aria-hidden="true"
            className="h-3.5 w-3.5 shrink-0 text-muted-foreground"
          />
          <h4 className="m-0 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Review Queue
          </h4>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div
            aria-label="Filter review queue"
            className="inline-flex items-center gap-0.5 rounded-lg border border-border bg-muted p-0.5"
            role="group"
          >
            <button
              aria-pressed={filter === "all"}
              className={filter === "all" ? TAB_ACTIVE : TAB_IDLE}
              onClick={() => onFilterChange("all")}
              type="button"
            >
              All ({totalCount})
            </button>
            <button
              aria-pressed={filter === "merge"}
              className={filter === "merge" ? TAB_ACTIVE : TAB_IDLE}
              onClick={() => onFilterChange("merge")}
              type="button"
            >
              Merges ({mergeCount})
            </button>
            <button
              aria-pressed={filter === "contradiction"}
              className={filter === "contradiction" ? TAB_ACTIVE : TAB_IDLE}
              onClick={() => onFilterChange("contradiction")}
              type="button"
            >
              Conflicts ({contradictionCount})
            </button>
          </div>
          {dismissedCount > 0 ? (
            <Button
              onClick={onRestoreDismissed}
              size="sm"
              type="button"
              variant="ghost"
            >
              <RotateCcw aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
              Restore ({dismissedCount})
            </Button>
          ) : null}
        </div>
      </div>

      <Input
        aria-label="Search review queue by memory ID or reason"
        onChange={(event) => onQueryChange(event.target.value)}
        placeholder="Filter queue by memory ID, signal, or reason..."
        value={query}
      />

      {items.length > 0 ? (
        <ul className="m-0 grid list-none gap-2 p-0">
          {items.slice(0, 15).map((entry) => (
            <ReviewCandidateRow
              candidate={entry.candidate}
              itemId={entry.id}
              key={entry.id}
              label={entry.kind === "merge" ? "Merge" : "Contradiction"}
              onDismiss={onDismiss}
              onForget={onForget}
              onInspect={onInspect}
              onMarkNoisy={onMarkNoisy}
            />
          ))}
        </ul>
      ) : (
        <p className="m-0 text-xs text-muted-foreground">
          No review candidates match the current filter.
        </p>
      )}
    </div>
  );
}
