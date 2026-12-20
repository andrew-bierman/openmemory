import {
  type BrainColorBy,
  type BrainNodeSizing,
  type BrainRenderer,
  type CapturableMemoryType,
  type ConsolidationCadence,
  type ContradictionPolicy,
  type DecayModel,
  type LabMemoryType,
  MEMORY_LAB_PRESET_LIST,
  MEMORY_LAB_PRESETS,
  type MemoryLabConfig,
  type NamedMemoryLabPresetId,
  normalizeRetrievalWeights,
  serializeMemoryLabConfig,
} from "@openmemory/core";
import {
  Badge,
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  InfoTooltip,
  Input,
  Label,
  SectionCard,
  NativeSelect,
  Separator,
  Slider,
  Switch,
  Textarea,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@openmemory/ui";
import {
  Check,
  ChevronDown,
  Copy,
  Download,
  RotateCcw,
  Sparkles,
  Upload,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";

const ALL_LAB_MEMORY_TYPES: Array<{
  id: LabMemoryType;
  label: string;
}> = [
  { id: "fact", label: "Fact" },
  { id: "preference", label: "Preference" },
  { id: "decision", label: "Decision" },
  { id: "episode", label: "Episode" },
  { id: "insight", label: "Insight" },
  { id: "profile", label: "Profile" },
  { id: "procedure", label: "Procedure" },
];

const CAPTURABLE_TYPES: CapturableMemoryType[] = [
  "fact",
  "preference",
  "decision",
  "episode",
  "insight",
  "profile",
  "procedure",
];

export function MemoryLabPanel({
  config,
  onImportJson,
  onReset,
  onSelectPreset,
  onUpdateConfig,
}: Readonly<{
  config: MemoryLabConfig;
  onImportJson: (rawJson: string) => MemoryLabConfig;
  onReset: () => void;
  onSelectPreset: (presetId: NamedMemoryLabPresetId) => void;
  onUpdateConfig: (
    updater: (previous: MemoryLabConfig) => MemoryLabConfig,
  ) => void;
}>) {
  const [jsonDraft, setJsonDraft] = useState(() =>
    serializeMemoryLabConfig(config),
  );
  const [defaultTagsDraft, setDefaultTagsDraft] = useState(() =>
    config.capture.defaultTags.join(", "),
  );
  const [jsonStatus, setJsonStatus] = useState<{
    tone: "good" | "error";
    message: string;
  } | null>(null);
  const [copied, setCopied] = useState(false);
  const [jsonOpen, setJsonOpen] = useState(false);

  const canonicalTagsKey = config.capture.defaultTags.join(", ");
  useEffect(() => {
    setJsonDraft(serializeMemoryLabConfig(config));
  }, [config]);

  useEffect(() => {
    setDefaultTagsDraft((current) => {
      const normalizedCurrent = current
        .split(",")
        .map((tag) => tag.trim().slice(0, 60))
        .filter(Boolean)
        .slice(0, 20)
        .join(", ");
      return normalizedCurrent === canonicalTagsKey
        ? current
        : canonicalTagsKey;
    });
  }, [canonicalTagsKey]);

  const weights = useMemo(
    () => normalizeRetrievalWeights(config.retrieval),
    [config.retrieval],
  );

  const toggleMemoryType = (memoryType: LabMemoryType) => {
    onUpdateConfig((prev) => {
      const exists = prev.capture.enabledTypes.includes(memoryType);
      const nextTypes = exists
        ? prev.capture.enabledTypes.filter((item) => item !== memoryType)
        : [...prev.capture.enabledTypes, memoryType];
      if (nextTypes.length === 0) {
        return prev;
      }

      const nextDefault = nextTypes.includes(prev.capture.defaultType)
        ? prev.capture.defaultType
        : ((nextTypes.find((t) =>
            CAPTURABLE_TYPES.includes(t as CapturableMemoryType),
          ) ?? "fact") as CapturableMemoryType);

      return {
        ...prev,
        capture: {
          ...prev.capture,
          defaultType: nextDefault,
          enabledTypes: nextTypes,
        },
      };
    });
  };

  const handleCopyJson = async () => {
    const serialized = serializeMemoryLabConfig(config);
    try {
      await navigator.clipboard.writeText(serialized);
      setCopied(true);
      setJsonStatus({
        tone: "good",
        message: "Copied JSON config.",
      });
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setJsonDraft(serialized);
      setJsonStatus({
        tone: "good",
        message: "JSON refreshed below.",
      });
    }
  };

  const handleDownloadJson = () => {
    const serialized = serializeMemoryLabConfig(config);
    const blob = new Blob([serialized], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `openmemory-lab-${config.preset}.json`;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  const handleApplyJson = () => {
    try {
      onImportJson(jsonDraft);
      setJsonStatus({
        tone: "good",
        message: "Applied validated config.",
      });
    } catch (caught) {
      setJsonStatus({
        tone: "error",
        message:
          caught instanceof Error ? caught.message : "Invalid Memory Lab JSON.",
      });
    }
  };

  return (
    <section aria-label="Memory Lab" className="grid min-w-0 gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 className="m-0 text-base font-semibold tracking-tight text-foreground">
            Memory Lab
          </h2>
          <InfoTooltip
            content="Pick a preset or tune retrieval, temporal, and Brain parameters. Changes apply live."
            label="About Memory Lab"
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="outline">
            {config.preset === "custom"
              ? "Custom"
              : MEMORY_LAB_PRESETS[config.preset].label}
          </Badge>
          <Button onClick={onReset} size="sm" type="button" variant="outline">
            <RotateCcw aria-hidden="true" className="h-3.5 w-3.5" />
            Reset defaults
          </Button>
        </div>
      </div>

      <div
        aria-label="Memory pipeline presets"
        className="grid min-w-0 grid-cols-1 gap-2.5 sm:grid-cols-2 xl:grid-cols-4"
      >
        {MEMORY_LAB_PRESET_LIST.map((preset) => {
          const isActive = config.preset === preset.id;
          return (
            <Tooltip key={preset.id}>
              <TooltipTrigger asChild>
                <button
                  aria-pressed={isActive}
                  className={
                    isActive
                      ? "flex min-w-0 cursor-pointer flex-col justify-between gap-2.5 rounded-xl border border-primary bg-muted/60 p-3.5 text-left ring-1 ring-primary transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      : "flex min-w-0 cursor-pointer flex-col justify-between gap-2.5 rounded-xl border border-border bg-card p-3.5 text-left transition-colors hover:border-foreground/30 hover:bg-muted/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  }
                  onClick={() => onSelectPreset(preset.id)}
                  type="button"
                >
                  <div className="flex items-center justify-between gap-2">
                    <strong className="truncate text-sm font-semibold text-foreground">
                      {preset.label}
                    </strong>
                    <Badge variant={isActive ? "default" : "secondary"}>
                      {isActive
                        ? "Active"
                        : preset.config.visualization.defaultRenderer.toUpperCase()}
                    </Badge>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    <Badge className="tabular-nums" variant="outline">
                      {preset.config.retrieval.hopDepth}-hop
                    </Badge>
                    <Badge className="tabular-nums" variant="outline">
                      Top {preset.config.retrieval.resultLimit}
                    </Badge>
                    <Badge variant="outline">
                      {preset.config.retrieval.aiRerank
                        ? "AI rerank"
                        : "Deterministic"}
                    </Badge>
                  </div>
                </button>
              </TooltipTrigger>
              <TooltipContent>{preset.description}</TooltipContent>
            </Tooltip>
          );
        })}
      </div>

      <div className="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-2">
        <SectionCard
          action={<Badge variant="secondary">Live</Badge>}
          title={
            <span className="inline-flex items-center gap-1.5">
              <span>Capture &amp; Types</span>
              <InfoTooltip
                content="Enabled memory schemas and quick-capture defaults."
                label="Capture stage info"
              />
            </span>
          }
        >
          <div className="flex min-w-0 flex-col gap-3.5">
            <div
              aria-label="Enabled memory types"
              className="flex flex-wrap gap-1.5"
              role="group"
            >
              {ALL_LAB_MEMORY_TYPES.map((item) => {
                const enabled = config.capture.enabledTypes.includes(item.id);
                return (
                  <button
                    aria-pressed={enabled}
                    className={
                      enabled
                        ? "inline-flex cursor-pointer items-center pointer-coarse:min-h-10 rounded-full border border-primary bg-primary px-3 py-1 text-xs font-medium text-primary-foreground transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        : "inline-flex cursor-pointer items-center pointer-coarse:min-h-10 rounded-full border border-border bg-background px-3 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    }
                    key={item.id}
                    onClick={() => toggleMemoryType(item.id)}
                    type="button"
                  >
                    {item.label}
                  </button>
                );
              })}
            </div>
            <Separator />
            <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="grid min-w-0 gap-1.5">
                <Label htmlFor="labDefaultType">Default capture type</Label>
                <NativeSelect
                  id="labDefaultType"
                  onChange={(event) =>
                    onUpdateConfig((prev) => ({
                      ...prev,
                      capture: {
                        ...prev.capture,
                        defaultType: event.target.value as CapturableMemoryType,
                      },
                    }))
                  }
                  value={config.capture.defaultType}
                >
                  {CAPTURABLE_TYPES.map((typeOption) => (
                    <option key={typeOption} value={typeOption}>
                      {typeOption}
                    </option>
                  ))}
                </NativeSelect>
              </div>
              <div className="grid min-w-0 gap-1.5">
                <Label htmlFor="labDefaultTags">Default capture tags</Label>
                <Input
                  id="labDefaultTags"
                  onChange={(event) => {
                    const nextDraft = event.target.value;
                    setDefaultTagsDraft(nextDraft);
                    onUpdateConfig((prev) => ({
                      ...prev,
                      capture: {
                        ...prev.capture,
                        defaultTags: nextDraft
                          .split(",")
                          .map((tag) => tag.trim().slice(0, 60))
                          .filter(Boolean)
                          .slice(0, 20),
                      },
                    }));
                  }}
                  placeholder="architecture, research"
                  value={defaultTagsDraft}
                />
              </div>
            </div>
          </div>
        </SectionCard>

        <SectionCard
          action={<Badge variant="secondary">Bi-Temporal</Badge>}
          title={
            <span className="inline-flex items-center gap-1.5">
              <span>Evolution &amp; Temporality</span>
              <InfoTooltip
                content="Control timeline scrubbing, historical versions, and decay curve."
                label="Evolution stage info"
              />
            </span>
          }
        >
          <div className="flex min-w-0 flex-col gap-3.5">
            <LabSwitchRow
              ariaLabel="Enable bi-temporal time-travel scrubber"
              checked={config.evolution.timeTravelEnabled}
              hint="Timeline playback inside the Brain visualizer."
              label="Time-travel scrubber"
              onCheckedChange={(checked) =>
                onUpdateConfig((prev) => ({
                  ...prev,
                  evolution: {
                    ...prev.evolution,
                    timeTravelEnabled: checked,
                  },
                }))
              }
            />
            <LabSwitchRow
              ariaLabel="Show superseded and historical nodes"
              checked={config.evolution.showSuperseded}
              hint="Include versioned history in Brain and recall."
              label="Include historical nodes"
              onCheckedChange={(checked) =>
                onUpdateConfig((prev) => ({
                  ...prev,
                  evolution: {
                    ...prev.evolution,
                    showSuperseded: checked,
                  },
                }))
              }
            />
            <Separator />
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-foreground">
                Decay Curve
              </span>
              <Badge variant="outline">Phase 2 preview</Badge>
            </div>
            <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="grid min-w-0 gap-1.5">
                <Label htmlFor="labDecayModel">Decay model</Label>
                <NativeSelect
                  id="labDecayModel"
                  onChange={(event) =>
                    onUpdateConfig((prev) => ({
                      ...prev,
                      evolution: {
                        ...prev.evolution,
                        decayModel: event.target.value as DecayModel,
                      },
                    }))
                  }
                  value={config.evolution.decayModel}
                >
                  <option value="fademem">FadeMem exponential</option>
                  <option value="act_r">ACT-R activation</option>
                  <option value="none">None (pinned)</option>
                </NativeSelect>
              </div>
              <Slider
                disabled={config.evolution.decayModel === "none"}
                id="labDecayHalfLife"
                label="Decay half-life"
                max={365}
                min={7}
                onValueChange={(value) =>
                  onUpdateConfig((prev) => ({
                    ...prev,
                    evolution: {
                      ...prev.evolution,
                      decayHalfLifeDays: value,
                    },
                  }))
                }
                step={1}
                value={config.evolution.decayHalfLifeDays}
                valueLabel={`${config.evolution.decayHalfLifeDays}d`}
              />
            </div>
          </div>
        </SectionCard>

        <SectionCard
          action={<Badge variant="secondary">Live Recall</Badge>}
          title={
            <span className="inline-flex items-center gap-1.5">
              <span>Recall &amp; Retrieval</span>
              <InfoTooltip
                content="Balance semantic, lexical BM25, and graph traversal scoring."
                label="Retrieval stage info"
              />
            </span>
          }
        >
          <div className="flex min-w-0 flex-col gap-3.5">
            <div className="grid gap-1.5">
              <div
                aria-label="Normalized retrieval mix"
                className="flex h-1.5 w-full overflow-hidden rounded-full bg-muted"
              >
                <div
                  className="bg-zinc-900 dark:bg-zinc-100"
                  style={{ width: `${weights.semanticPercent}%` }}
                  title={`Semantic ${weights.semanticPercent}%`}
                />
                <div
                  className="bg-zinc-500"
                  style={{ width: `${weights.keywordPercent}%` }}
                  title={`Keyword ${weights.keywordPercent}%`}
                />
                <div
                  className="bg-zinc-300 dark:bg-zinc-600"
                  style={{ width: `${weights.graphPercent}%` }}
                  title={`Graph ${weights.graphPercent}%`}
                />
              </div>
              <div className="flex flex-wrap items-center gap-3 text-[11px] text-muted-foreground tabular-nums">
                <span className="inline-flex items-center gap-1">
                  <i className="inline-block h-2 w-2 rounded-full bg-zinc-900 dark:bg-zinc-100" />
                  Semantic {weights.semanticPercent}%
                </span>
                <span className="inline-flex items-center gap-1">
                  <i className="inline-block h-2 w-2 rounded-full bg-zinc-500" />
                  Keyword {weights.keywordPercent}%
                </span>
                <span className="inline-flex items-center gap-1">
                  <i className="inline-block h-2 w-2 rounded-full bg-zinc-300 dark:bg-zinc-600" />
                  Graph {weights.graphPercent}%
                </span>
              </div>
            </div>
            <Slider
              id="labSemanticWeight"
              label="Semantic vector"
              max={1}
              min={0}
              onValueChange={(value) =>
                onUpdateConfig((prev) => ({
                  ...prev,
                  retrieval: {
                    ...prev.retrieval,
                    semanticWeight: Number(value.toFixed(2)),
                  },
                }))
              }
              step={0.05}
              value={config.retrieval.semanticWeight}
              valueLabel={`${weights.semanticPercent}%`}
            />
            <Slider
              id="labKeywordWeight"
              label="Keyword BM25"
              max={1}
              min={0}
              onValueChange={(value) =>
                onUpdateConfig((prev) => ({
                  ...prev,
                  retrieval: {
                    ...prev.retrieval,
                    keywordWeight: Number(value.toFixed(2)),
                  },
                }))
              }
              step={0.05}
              value={config.retrieval.keywordWeight}
              valueLabel={`${weights.keywordPercent}%`}
            />
            <Slider
              id="labGraphWeight"
              label="Graph traversal"
              max={1}
              min={0}
              onValueChange={(value) =>
                onUpdateConfig((prev) => ({
                  ...prev,
                  retrieval: {
                    ...prev.retrieval,
                    graphWeight: Number(value.toFixed(2)),
                  },
                }))
              }
              step={0.05}
              value={config.retrieval.graphWeight}
              valueLabel={`${weights.graphPercent}%`}
            />
            <Separator />
            <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
              <Slider
                id="labHopDepth"
                label="Graph hop depth"
                max={3}
                min={1}
                onValueChange={(value) =>
                  onUpdateConfig((prev) => ({
                    ...prev,
                    retrieval: {
                      ...prev.retrieval,
                      hopDepth: value,
                    },
                  }))
                }
                step={1}
                value={config.retrieval.hopDepth}
                valueLabel={`${config.retrieval.hopDepth} hop${config.retrieval.hopDepth === 1 ? "" : "s"}`}
              />
              <Slider
                id="labResultLimit"
                label="Result limit"
                max={30}
                min={5}
                onValueChange={(value) =>
                  onUpdateConfig((prev) => ({
                    ...prev,
                    retrieval: {
                      ...prev.retrieval,
                      resultLimit: value,
                    },
                  }))
                }
                step={1}
                value={config.retrieval.resultLimit}
                valueLabel={`${config.retrieval.resultLimit}`}
              />
            </div>
            <LabSwitchRow
              ariaLabel="Prefer AI semantic reranking"
              checked={config.retrieval.aiRerank}
              hint="Use Workers AI reranking when available on your tier."
              label="AI semantic reranking"
              onCheckedChange={(checked) =>
                onUpdateConfig((prev) => ({
                  ...prev,
                  retrieval: {
                    ...prev.retrieval,
                    aiRerank: checked,
                  },
                }))
              }
            />
          </div>
        </SectionCard>

        <SectionCard
          action={<Badge variant="secondary">Live Brain</Badge>}
          title={
            <span className="inline-flex items-center gap-1.5">
              <span>Brain Visualization</span>
              <InfoTooltip
                content="Control 2D Canvas and 3D WebGL renderer defaults, color encoding, and physics."
                label="Brain visualization info"
              />
            </span>
          }
        >
          <div className="flex min-w-0 flex-col gap-3.5">
            <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="grid min-w-0 gap-1.5">
                <Label htmlFor="labDefaultRenderer">Default renderer</Label>
                <NativeSelect
                  id="labDefaultRenderer"
                  onChange={(event) =>
                    onUpdateConfig((prev) => ({
                      ...prev,
                      visualization: {
                        ...prev.visualization,
                        defaultRenderer: event.target.value as BrainRenderer,
                      },
                    }))
                  }
                  value={config.visualization.defaultRenderer}
                >
                  <option value="2d">2D Canvas</option>
                  <option value="3d">3D Brain (WebGL)</option>
                </NativeSelect>
              </div>
              <div className="grid min-w-0 gap-1.5">
                <Label htmlFor="labColorBy">Color nodes by</Label>
                <NativeSelect
                  id="labColorBy"
                  onChange={(event) =>
                    onUpdateConfig((prev) => ({
                      ...prev,
                      visualization: {
                        ...prev.visualization,
                        colorBy: event.target.value as BrainColorBy,
                      },
                    }))
                  }
                  value={config.visualization.colorBy}
                >
                  <option value="type">Memory Type</option>
                  <option value="region">Brain Region</option>
                  <option value="lifecycle">Lifecycle</option>
                </NativeSelect>
              </div>
              <div className="grid min-w-0 gap-1.5">
                <Label htmlFor="labNodeSizing">Node sizing</Label>
                <NativeSelect
                  id="labNodeSizing"
                  onChange={(event) =>
                    onUpdateConfig((prev) => ({
                      ...prev,
                      visualization: {
                        ...prev.visualization,
                        nodeSizing: event.target.value as BrainNodeSizing,
                      },
                    }))
                  }
                  value={config.visualization.nodeSizing}
                >
                  <option value="degree">Graph degree</option>
                  <option value="recency">Recency</option>
                </NativeSelect>
              </div>
            </div>
            <div className="grid gap-2.5">
              <LabSwitchRow
                ariaLabel="Show edge labels"
                checked={config.visualization.showEdgeLabels}
                hint="Render relationship names on graph links."
                label="Edge labels"
                onCheckedChange={(checked) =>
                  onUpdateConfig((prev) => ({
                    ...prev,
                    visualization: {
                      ...prev.visualization,
                      showEdgeLabels: checked,
                    },
                  }))
                }
              />
              <LabSwitchRow
                ariaLabel="Enable link particle flow"
                checked={config.visualization.linkParticles}
                hint="Animate directional pulses along edges."
                label="Link particle flow"
                onCheckedChange={(checked) =>
                  onUpdateConfig((prev) => ({
                    ...prev,
                    visualization: {
                      ...prev.visualization,
                      linkParticles: checked,
                    },
                  }))
                }
              />
              <LabSwitchRow
                ariaLabel="Show orphan nodes"
                checked={config.visualization.showOrphans}
                hint="Keep unlinked memories visible in the graph."
                label="Show orphan nodes"
                onCheckedChange={(checked) =>
                  onUpdateConfig((prev) => ({
                    ...prev,
                    visualization: {
                      ...prev.visualization,
                      showOrphans: checked,
                    },
                  }))
                }
              />
            </div>
            <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
              <Slider
                id="labRepulsionStrength"
                label="Physics repulsion"
                max={400}
                min={30}
                onValueChange={(value) =>
                  onUpdateConfig((prev) => ({
                    ...prev,
                    visualization: {
                      ...prev.visualization,
                      repulsionStrength: value,
                    },
                  }))
                }
                step={10}
                value={config.visualization.repulsionStrength}
                valueLabel={`${config.visualization.repulsionStrength}`}
              />
              <Slider
                id="labLinkDistance"
                label="Link distance"
                max={200}
                min={30}
                onValueChange={(value) =>
                  onUpdateConfig((prev) => ({
                    ...prev,
                    visualization: {
                      ...prev.visualization,
                      linkDistance: value,
                    },
                  }))
                }
                step={5}
                value={config.visualization.linkDistance}
                valueLabel={`${config.visualization.linkDistance}px`}
              />
            </div>
          </div>
        </SectionCard>

        <SectionCard
          action={
            <Badge variant="outline">
              <Sparkles aria-hidden="true" className="mr-1 h-3 w-3" />
              Preview
            </Badge>
          }
          className="lg:col-span-2"
          title={
            <span className="inline-flex items-center gap-1.5">
              <span>Consolidation Policy</span>
              <InfoTooltip
                content="Background synthesis cadence and contradiction resolution policy saved with your config."
                label="Consolidation policy info"
              />
            </span>
          }
        >
          <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="grid min-w-0 gap-1.5">
              <Label htmlFor="labConsolidationCadence">Cadence</Label>
              <NativeSelect
                id="labConsolidationCadence"
                onChange={(event) =>
                  onUpdateConfig((prev) => ({
                    ...prev,
                    consolidation: {
                      ...prev.consolidation,
                      cadence: event.target.value as ConsolidationCadence,
                    },
                  }))
                }
                value={config.consolidation.cadence}
              >
                <option value="off">Off (manual)</option>
                <option value="daily">Daily</option>
                <option value="weekly">Weekly</option>
              </NativeSelect>
            </div>
            <div className="grid min-w-0 gap-1.5">
              <Label htmlFor="labContradictionPolicy">Contradictions</Label>
              <NativeSelect
                id="labContradictionPolicy"
                onChange={(event) =>
                  onUpdateConfig((prev) => ({
                    ...prev,
                    consolidation: {
                      ...prev.consolidation,
                      contradictionPolicy: event.target
                        .value as ContradictionPolicy,
                    },
                  }))
                }
                value={config.consolidation.contradictionPolicy}
              >
                <option value="supersede">Supersede older</option>
                <option value="flag">Flag for review</option>
                <option value="keep_both">Keep both</option>
              </NativeSelect>
            </div>
            <Slider
              id="labMinClusterSize"
              label="Min cluster size"
              max={10}
              min={2}
              onValueChange={(value) =>
                onUpdateConfig((prev) => ({
                  ...prev,
                  consolidation: {
                    ...prev.consolidation,
                    minClusterSize: value,
                  },
                }))
              }
              step={1}
              value={config.consolidation.minClusterSize}
              valueLabel={`${config.consolidation.minClusterSize} nodes`}
            />
          </div>
        </SectionCard>
      </div>

      <Collapsible
        className="overflow-hidden rounded-xl border border-border bg-card shadow-xs"
        onOpenChange={setJsonOpen}
        open={jsonOpen}
      >
        <CollapsibleTrigger asChild>
          <button
            className="flex min-h-11 w-full items-center justify-between gap-3 px-4 py-2.5 text-left text-sm font-medium text-foreground transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            type="button"
          >
            <span>Import / export JSON config</span>
            <ChevronDown
              aria-hidden="true"
              className={
                jsonOpen
                  ? "h-4 w-4 shrink-0 rotate-180 text-muted-foreground transition-transform"
                  : "h-4 w-4 shrink-0 text-muted-foreground transition-transform"
              }
            />
          </button>
        </CollapsibleTrigger>
        <CollapsibleContent className="border-t border-border p-4">
          <div className="flex min-w-0 flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <Button
                onClick={() => void handleCopyJson()}
                size="sm"
                type="button"
                variant="outline"
              >
                {copied ? (
                  <Check aria-hidden="true" className="h-3.5 w-3.5" />
                ) : (
                  <Copy aria-hidden="true" className="h-3.5 w-3.5" />
                )}
                {copied ? "Copied" : "Copy JSON"}
              </Button>
              <Button
                onClick={handleDownloadJson}
                size="sm"
                type="button"
                variant="outline"
              >
                <Download aria-hidden="true" className="h-3.5 w-3.5" />
                Export JSON
              </Button>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="memoryLabJson">Memory Lab JSON schema</Label>
              <Textarea
                className="min-h-40 font-mono text-xs"
                id="memoryLabJson"
                onChange={(event) => setJsonDraft(event.target.value)}
                value={jsonDraft}
              />
            </div>
            <div className="flex flex-wrap items-center gap-2.5">
              <Button onClick={handleApplyJson} size="sm" type="button">
                <Upload aria-hidden="true" className="h-3.5 w-3.5" />
                Apply JSON config
              </Button>
              {jsonStatus ? (
                <span
                  className={
                    jsonStatus.tone === "error"
                      ? "text-xs font-medium text-red-600 dark:text-red-400"
                      : "text-xs font-medium text-emerald-700 dark:text-emerald-400"
                  }
                >
                  {jsonStatus.message}
                </span>
              ) : null}
            </div>
          </div>
        </CollapsibleContent>
      </Collapsible>
    </section>
  );
}

function LabSwitchRow({
  ariaLabel,
  checked,
  hint,
  label,
  onCheckedChange,
}: Readonly<{
  ariaLabel: string;
  checked: boolean;
  hint: string;
  label: string;
  onCheckedChange: (checked: boolean) => void;
}>) {
  return (
    <div className="flex items-center justify-between gap-3">
      <div className="flex min-w-0 items-center gap-1.5">
        <strong className="text-xs font-medium text-foreground">{label}</strong>
        <InfoTooltip content={hint} label={label} />
      </div>
      <Switch
        aria-label={ariaLabel}
        checked={checked}
        onCheckedChange={onCheckedChange}
      />
    </div>
  );
}
