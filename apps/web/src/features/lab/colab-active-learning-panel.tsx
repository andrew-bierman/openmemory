import { Badge, Button, Collapsible, CollapsibleContent, CollapsibleTrigger } from "@openmemory/ui";
import { ChevronDown, Download, RotateCcw, Sparkles, Upload } from "lucide-react";
import {
  type ChangeEvent,
  memo,
  useCallback,
  useMemo,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";
import {
  type ActiveLearningCalibration,
  type ActiveLearningLabel,
  type ActiveLearningPositiveTarget,
  type ActiveLearningQueueItem,
  type ActiveLearningStratum,
  buildActiveLearningLabelsExportJson,
  buildActiveLearningQueueFromPatch,
  calibrateActiveLearningThresholds,
  formatStratumLabel,
  type ParsedActiveLearningQueue,
  parseActiveLearningQueueJson,
} from "./colab-active-learning-model";
import type { ParsedColabPatch } from "./colab-patch-model";

type StratumFilter = "all" | ActiveLearningStratum;

const EMPTY_QUEUE_ITEMS: readonly ActiveLearningQueueItem[] = [];

const LABEL_OPTIONS: readonly {
  value: ActiveLearningLabel;
  label: string;
}[] = [
  { value: "duplicate", label: "Duplicate" },
  { value: "contradiction", label: "Contradiction" },
  { value: "distinct", label: "Distinct" },
  { value: "skip", label: "Skip" },
];

function CalibrationSummaryStrip({
  calibration,
  totalCount,
}: Readonly<{
  calibration: ActiveLearningCalibration;
  totalCount: number;
}>) {
  const pct =
    totalCount > 0
      ? Math.round(
          ((calibration.labeledCount + calibration.skippedCount) / totalCount) *
            100,
        )
      : 0;

  return (
    <div className="grid gap-2.5 rounded-lg border border-border bg-muted/35 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className="font-medium text-foreground tabular-nums">
          Labeled {calibration.labeledCount} / {totalCount}
          {calibration.skippedCount > 0
            ? ` (${calibration.skippedCount} skipped)`
            : ""}
        </span>
        <span className="text-muted-foreground tabular-nums">
          {calibration.positiveCount} {calibration.positiveLabel} ·{" "}
          {calibration.negativeCount} other · {pct}% triaged
        </span>
      </div>

      <div
        aria-label="Active learning labeling progress"
        aria-valuemax={100}
        aria-valuemin={0}
        aria-valuenow={pct}
        className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
        role="progressbar"
      >
        <div
          className="h-full rounded-full bg-primary"
          style={{ width: `${pct}%` }}
        />
      </div>

      {calibration.status === "ready" ? (
        <dl className="m-0 grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
          <div className="rounded-md border border-border bg-card p-2">
            <dt className="text-[11px] text-muted-foreground">Best F1 cutoff</dt>
            <dd className="m-0 mt-0.5 font-semibold text-foreground tabular-nums">
              {calibration.recommendedF1.threshold.toFixed(2)}{" "}
              <span className="font-normal text-muted-foreground">
                (F1 {(calibration.recommendedF1.f1 * 100).toFixed(0)}%)
              </span>
            </dd>
          </div>
          <div className="rounded-md border border-border bg-card p-2">
            <dt className="text-[11px] text-muted-foreground">
              Safe F0.5 cutoff
            </dt>
            <dd className="m-0 mt-0.5 font-semibold text-foreground tabular-nums">
              {calibration.recommendedSafe.threshold.toFixed(2)}{" "}
              <span className="font-normal text-muted-foreground">
                (P {(calibration.recommendedSafe.precision * 100).toFixed(0)}%)
              </span>
            </dd>
          </div>
          <div className="rounded-md border border-border bg-card p-2">
            <dt className="text-[11px] text-muted-foreground">ROC-AUC</dt>
            <dd className="m-0 mt-0.5 font-semibold text-foreground tabular-nums">
              {calibration.rocAuc.toFixed(3)}
            </dd>
          </div>
          <div className="rounded-md border border-border bg-card p-2">
            <dt className="text-[11px] text-muted-foreground">PR-AUC</dt>
            <dd className="m-0 mt-0.5 font-semibold text-foreground tabular-nums">
              {calibration.prAuc.toFixed(3)}
            </dd>
          </div>
        </dl>
      ) : (
        <p className="m-0 text-xs text-muted-foreground">
          Label at least 1 <strong>{calibration.positiveLabel}</strong> pair and
          1 non-{calibration.positiveLabel} pair to calibrate live cosine
          thresholds and ROC/PR-AUC.
        </p>
      )}
    </div>
  );
}

const ActiveLearningPairRow = memo(function ActiveLearningPairRow({
  currentLabel,
  item,
  onInspect,
  onSelectLabel,
}: Readonly<{
  currentLabel: ActiveLearningLabel | undefined;
  item: ActiveLearningQueueItem;
  onInspect: (memoryId: string) => void;
  onSelectLabel: (pairKey: string, label: ActiveLearningLabel) => void;
}>) {
  return (
    <li className="grid gap-2 rounded-lg border border-border bg-card p-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            className="cursor-pointer rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-foreground hover:bg-muted/80"
            onClick={() => onInspect(item.sourceId)}
            type="button"
          >
            {item.sourceId}
          </button>
          <span aria-hidden="true" className="text-muted-foreground">
            ↔
          </span>
          <button
            className="cursor-pointer rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-foreground hover:bg-muted/80"
            onClick={() => onInspect(item.targetId)}
            type="button"
          >
            {item.targetId}
          </button>
          <Badge variant="secondary">
            cos {item.cosineSimilarity.toFixed(2)}
          </Badge>
          {item.tokenJaccard !== undefined ? (
            <Badge variant="outline">
              jac {item.tokenJaccard.toFixed(2)}
            </Badge>
          ) : null}
        </div>
        <Badge variant="outline">
          {formatStratumLabel(item.samplingStratum)}
        </Badge>
      </div>

      {item.sourcePreview || item.targetPreview ? (
        <div className="grid gap-1 rounded-md bg-muted/40 p-2 text-[11px] text-muted-foreground">
          {item.sourcePreview ? (
            <p className="m-0 line-clamp-2">
              <strong className="text-foreground">A:</strong>{" "}
              {item.sourcePreview}
            </p>
          ) : null}
          {item.targetPreview ? (
            <p className="m-0 line-clamp-2">
              <strong className="text-foreground">B:</strong>{" "}
              {item.targetPreview}
            </p>
          ) : null}
        </div>
      ) : null}

      {item.labelPrompt ? (
        <p className="m-0 text-[11px] text-muted-foreground">
          {item.labelPrompt}
        </p>
      ) : null}

      <div
        aria-label={`Label pair ${item.sourceId} and ${item.targetId}`}
        className="flex flex-wrap items-center gap-1.5"
        role="group"
      >
        {LABEL_OPTIONS.map((opt) => {
          const active = currentLabel === opt.value;
          return (
            <Button
              aria-pressed={active}
              key={opt.value}
              onClick={() => onSelectLabel(item.pairKey, opt.value)}
              size="sm"
              type="button"
              variant={active ? "default" : "outline"}
            >
              {opt.label}
            </Button>
          );
        })}
      </div>
    </li>
  );
});

const ActiveLearningQueueBody = memo(function ActiveLearningQueueBody({
  activeQueue,
  calibration,
  items,
  labels,
  onInspect,
  onPositiveTargetChange,
  onSelectLabel,
  onStratumFilterChange,
  positiveTarget,
  strata,
  stratumFilter,
  uploadedFileName,
  visibleItems,
}: Readonly<{
  activeQueue: ParsedActiveLearningQueue;
  calibration: ActiveLearningCalibration;
  items: readonly ActiveLearningQueueItem[];
  labels: ReadonlyMap<string, ActiveLearningLabel>;
  onInspect: (memoryId: string) => void;
  onPositiveTargetChange: (target: ActiveLearningPositiveTarget) => void;
  onSelectLabel: (pairKey: string, label: ActiveLearningLabel) => void;
  onStratumFilterChange: (stratum: StratumFilter) => void;
  positiveTarget: ActiveLearningPositiveTarget;
  strata: readonly ActiveLearningStratum[];
  stratumFilter: StratumFilter;
  uploadedFileName: string | null;
  visibleItems: readonly ActiveLearningQueueItem[];
}>) {
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
        <span>
          Source:{" "}
          <strong className="text-foreground">
            {uploadedFileName ?? "Loaded Colab patch candidates"}
          </strong>{" "}
          · mean uncertainty {activeQueue.meanUncertainty.toFixed(2)}
        </span>
        <div
          aria-label="Positive class target for threshold calibration"
          className="flex items-center gap-1"
          role="group"
        >
          <span>Calibrate for:</span>
          {(["duplicate", "contradiction"] as const).map((target) => (
            <Button
              aria-pressed={positiveTarget === target}
              key={target}
              onClick={() => onPositiveTargetChange(target)}
              size="sm"
              type="button"
              variant={positiveTarget === target ? "default" : "ghost"}
            >
              {target}
            </Button>
          ))}
        </div>
      </div>

      <CalibrationSummaryStrip
        calibration={calibration}
        totalCount={items.length}
      />

      {strata.length > 1 ? (
        <div
          aria-label="Filter active learning pairs by sampling stratum"
          className="flex flex-wrap items-center gap-1.5"
          role="group"
        >
          <Button
            aria-pressed={stratumFilter === "all"}
            onClick={() => onStratumFilterChange("all")}
            size="sm"
            type="button"
            variant={stratumFilter === "all" ? "default" : "outline"}
          >
            All ({items.length})
          </Button>
          {strata.map((stratum) => (
            <Button
              aria-pressed={stratumFilter === stratum}
              key={stratum}
              onClick={() => onStratumFilterChange(stratum)}
              size="sm"
              type="button"
              variant={stratumFilter === stratum ? "default" : "outline"}
            >
              {formatStratumLabel(stratum)} (
              {activeQueue.stratumCounts[stratum] ?? 0})
            </Button>
          ))}
        </div>
      ) : null}

      <ul className="m-0 grid max-h-96 list-none gap-2 overflow-y-auto p-0 pr-1">
        {visibleItems.map((item) => (
          <ActiveLearningPairRow
            currentLabel={labels.get(item.pairKey)}
            item={item}
            key={item.pairKey}
            onInspect={onInspect}
            onSelectLabel={onSelectLabel}
          />
        ))}
      </ul>
    </>
  );
});

function ActiveLearningToolbar({
  canExport,
  canUsePatchQueue,
  hasLabels,
  onExportLabels,
  onResetLabels,
  onUploadClick,
  onUsePatchQueue,
}: Readonly<{
  canExport: boolean;
  canUsePatchQueue: boolean;
  hasLabels: boolean;
  onExportLabels: () => void;
  onResetLabels: () => void;
  onUploadClick: () => void;
  onUsePatchQueue: () => void;
}>) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex flex-wrap items-center gap-1.5">
        <Button
          onClick={onUploadClick}
          size="sm"
          type="button"
          variant="outline"
        >
          <Upload aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
          Load AL queue .json
        </Button>
        {canUsePatchQueue ? (
          <Button
            onClick={onUsePatchQueue}
            size="sm"
            type="button"
            variant="ghost"
          >
            Use patch queue
          </Button>
        ) : null}
        {hasLabels ? (
          <Button
            onClick={onResetLabels}
            size="sm"
            type="button"
            variant="ghost"
          >
            <RotateCcw aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
            Reset
          </Button>
        ) : null}
      </div>

      <Button
        disabled={!canExport}
        onClick={onExportLabels}
        size="sm"
        type="button"
        variant="default"
      >
        <Download aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
        Export labels .json
      </Button>
    </div>
  );
}

export const ColabActiveLearningPanel = memo(function ColabActiveLearningPanel({
  onInspect,
  patch,
}: Readonly<{
  onInspect: (memoryId: string) => void;
  patch: ParsedColabPatch | null;
}>) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [open, setOpen] = useState(false);
  const [uploadedQueue, setUploadedQueue] =
    useState<ParsedActiveLearningQueue | null>(null);
  const [uploadedFileName, setUploadedFileName] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [labels, setLabels] = useState<Map<string, ActiveLearningLabel>>(
    () => new Map(),
  );
  const [positiveTarget, setPositiveTarget] =
    useState<ActiveLearningPositiveTarget>("duplicate");
  const [stratumFilter, setStratumFilter] = useState<StratumFilter>("all");

  const patchQueue = useMemo(
    () => (patch ? buildActiveLearningQueueFromPatch(patch) : null),
    [patch],
  );
  const activeQueue =
    uploadedQueue ??
    (patchQueue && patchQueue.selectedCount > 0 ? patchQueue : null);

  const items = activeQueue?.queue ?? EMPTY_QUEUE_ITEMS;

  const calibration = useMemo(
    () => calibrateActiveLearningThresholds(items, labels, positiveTarget),
    [items, labels, positiveTarget],
  );

  const visibleItems = useMemo(() => {
    if (stratumFilter === "all") return items;
    return items.filter((item) => item.samplingStratum === stratumFilter);
  }, [items, stratumFilter]);

  const strata = useMemo(
    () =>
      activeQueue
        ? (Object.keys(activeQueue.stratumCounts) as ActiveLearningStratum[])
        : [],
    [activeQueue],
  );

  async function handleUploadQueue(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    try {
      const parsed = parseActiveLearningQueueJson(await file.text());
      setUploadedQueue(parsed);
      setUploadedFileName(file.name);
      setUploadError(null);
      setLabels(new Map());
      setStratumFilter("all");
      setOpen(true);
      toast.success(
        `Loaded ${parsed.selectedCount} active-learning pairs from ${file.name}`,
      );
    } catch (error) {
      setUploadError(
        error instanceof Error
          ? error.message
          : `Failed to parse ${file.name}.`,
      );
    }
  }

  const handleSelectLabel = useCallback(
    (pairKey: string, label: ActiveLearningLabel) => {
      setLabels((prev) => {
        const next = new Map(prev);
        if (next.get(pairKey) === label) {
          next.delete(pairKey);
        } else {
          next.set(pairKey, label);
        }
        return next;
      });
    },
    [],
  );

  function handleExportLabels() {
    if (!activeQueue || calibration.labeledCount === 0) return;
    const json = buildActiveLearningLabelsExportJson(items, labels, calibration);
    const blob = new Blob([json], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "openmemory-active-learning-labels.json";
    link.click();
    URL.revokeObjectURL(url);
    toast.success(
      `Exported ${calibration.labeledCount} calibrated labels for Colab`,
    );
  }

  const canUsePatchQueue = Boolean(
    uploadedQueue && patchQueue && patchQueue.selectedCount > 0,
  );

  return (
    <Collapsible
      className="min-w-0 overflow-hidden rounded-lg border border-border bg-muted/20"
      onOpenChange={setOpen}
      open={open}
    >
      <input
        accept=".json,application/json"
        aria-label="Upload Colab active-learning queue JSON"
        className="hidden"
        onChange={(event) => void handleUploadQueue(event)}
        ref={fileInputRef}
        type="file"
      />
      <CollapsibleTrigger asChild>
        <button
          className="flex min-h-10 w-full cursor-pointer items-center justify-between gap-2 px-3 py-2 text-left text-xs font-semibold text-foreground transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          type="button"
        >
          <span className="inline-flex min-w-0 items-center gap-1.5">
            <Sparkles
              aria-hidden="true"
              className="h-3.5 w-3.5 shrink-0 text-primary"
            />
            <span className="min-w-0">
              Active-Learning Labeler &amp; Threshold Calibrator
            </span>
            {activeQueue ? (
              <Badge variant="secondary">
                {activeQueue.selectedCount} pairs
              </Badge>
            ) : null}
          </span>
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

      <CollapsibleContent className="grid gap-3 border-t border-border p-3">
        <ActiveLearningToolbar
          canExport={calibration.labeledCount > 0}
          canUsePatchQueue={canUsePatchQueue}
          hasLabels={labels.size > 0}
          onExportLabels={handleExportLabels}
          onResetLabels={() => setLabels(new Map())}
          onUploadClick={() => fileInputRef.current?.click()}
          onUsePatchQueue={() => {
            setUploadedQueue(null);
            setUploadedFileName(null);
            setLabels(new Map());
          }}
        />

        {uploadError ? (
          <p className="m-0 text-xs text-destructive" role="alert">
            {uploadError}
          </p>
        ) : null}

        {activeQueue ? (
          <ActiveLearningQueueBody
            activeQueue={activeQueue}
            calibration={calibration}
            items={items}
            labels={labels}
            onInspect={onInspect}
            onPositiveTargetChange={setPositiveTarget}
            onSelectLabel={handleSelectLabel}
            onStratumFilterChange={setStratumFilter}
            positiveTarget={positiveTarget}
            strata={strata}
            stratumFilter={stratumFilter}
            uploadedFileName={uploadedFileName}
            visibleItems={visibleItems}
          />
        ) : (
          <p className="m-0 text-xs text-muted-foreground">
            Upload an{" "}
            <code className="font-mono">
              openmemory-active-learning-queue.json
            </code>{" "}
            from Colab Notebook 08 /{" "}
            <code className="font-mono">
              run_pipeline.py --active-learning-out
            </code>
            , or parse a Colab patch with merge/contradiction candidates above
            to interactively calibrate cosine thresholds.
          </p>
        )}
      </CollapsibleContent>
    </Collapsible>
  );
});
