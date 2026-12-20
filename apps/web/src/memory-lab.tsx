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
  Input,
  Label,
  SectionCard,
  Select,
  Separator,
  Slider,
  Switch,
  Textarea,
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
  preview?: boolean;
}> = [
  { id: "fact", label: "Fact" },
  { id: "preference", label: "Preference" },
  { id: "decision", label: "Decision" },
  { id: "episode", label: "Episode" },
  { id: "insight", label: "Insight" },
  { id: "profile", label: "Profile" },
  { id: "procedure", label: "Procedure", preview: true },
];

const CAPTURABLE_TYPES: CapturableMemoryType[] = [
  "fact",
  "preference",
  "decision",
  "episode",
  "insight",
  "profile",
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
        message: "Copied JSON config to clipboard.",
      });
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setJsonDraft(serialized);
      setJsonStatus({
        tone: "good",
        message: "JSON refreshed below for manual copy.",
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
        message: "Applied validated Memory Lab configuration.",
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
    <section aria-label="Memory Lab" className="memory-lab-stack">
      <div className="panel-title">
        <h2>Memory Lab</h2>
        <div className="row">
          <Badge variant="outline">
            {config.preset === "custom"
              ? "Custom profile"
              : MEMORY_LAB_PRESETS[config.preset].label}
          </Badge>
          <Button onClick={onReset} size="sm" type="button" variant="outline">
            <RotateCcw aria-hidden="true" />
            Reset defaults
          </Button>
        </div>
      </div>

      <p className="muted">
        Pick a preset or tune retrieval and Brain settings. Changes apply live.
      </p>

      <div
        aria-label="Memory pipeline presets"
        className="memory-lab-preset-grid"
      >
        {MEMORY_LAB_PRESET_LIST.map((preset) => {
          const isActive = config.preset === preset.id;
          return (
            <button
              aria-pressed={isActive}
              className={
                isActive ? "lab-preset-card active" : "lab-preset-card"
              }
              key={preset.id}
              onClick={() => onSelectPreset(preset.id)}
              type="button"
            >
              <div className="lab-preset-header">
                <strong>{preset.label}</strong>
                <Badge variant={isActive ? "default" : "secondary"}>
                  {isActive
                    ? "Active"
                    : preset.config.visualization.defaultRenderer.toUpperCase()}
                </Badge>
              </div>
              <p>{preset.description}</p>
              <div className="lab-preset-meta">
                <span>{preset.config.retrieval.hopDepth}-hop</span>
                <span>Top {preset.config.retrieval.resultLimit}</span>
                <span>
                  {preset.config.retrieval.aiRerank
                    ? "AI rerank"
                    : "Deterministic"}
                </span>
              </div>
            </button>
          );
        })}
      </div>

      <div className="memory-lab-stages">
        <SectionCard
          action={<Badge variant="secondary">Stage 1 · Live</Badge>}
          description="Configure enabled memory schemas and sidebar capture defaults."
          title="Capture & Types"
        >
          <div className="stack">
            <div
              className="lab-type-pills"
              role="group"
              aria-label="Enabled memory types"
            >
              {ALL_LAB_MEMORY_TYPES.map((item) => {
                const enabled = config.capture.enabledTypes.includes(item.id);
                return (
                  <button
                    aria-pressed={enabled}
                    className={
                      enabled ? "lab-type-pill active" : "lab-type-pill"
                    }
                    key={item.id}
                    onClick={() => toggleMemoryType(item.id)}
                    type="button"
                  >
                    <span>{item.label}</span>
                    {item.preview ? (
                      <Badge variant="outline">Preview</Badge>
                    ) : null}
                  </button>
                );
              })}
            </div>
            <Separator />
            <div className="lab-two-col">
              <div className="field">
                <Label htmlFor="labDefaultType">Default capture type</Label>
                <Select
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
                </Select>
              </div>
              <div className="field">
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
          action={<Badge variant="secondary">Stage 2 · Bi-Temporal</Badge>}
          description="Control temporal graph scrubbing, historical versions, and memory decay."
          title="Evolution & Temporality"
        >
          <div className="stack">
            <div className="lab-switch-row">
              <div>
                <strong>Bi-temporal time-travel scrubber</strong>
                <p className="muted">
                  Enable timeline playback inside the Knowledge Map.
                </p>
              </div>
              <Switch
                aria-label="Enable bi-temporal time-travel scrubber"
                checked={config.evolution.timeTravelEnabled}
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
            </div>
            <div className="lab-switch-row">
              <div>
                <strong>Include superseded & historical nodes</strong>
                <p className="muted">
                  Show versioned history in the Brain visualizer and recall
                  context.
                </p>
              </div>
              <Switch
                aria-label="Show superseded and historical nodes"
                checked={config.evolution.showSuperseded}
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
            </div>
            <Separator />
            <div className="lab-preview-header">
              <span>Decay Curve Model</span>
              <Badge variant="outline">Phase 2 preview</Badge>
            </div>
            <div className="lab-two-col">
              <div className="field">
                <Label htmlFor="labDecayModel">Decay model</Label>
                <Select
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
                  <option value="act_r">ACT-R base-level activation</option>
                  <option value="none">None (pin all memories)</option>
                </Select>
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
          action={<Badge variant="secondary">Stage 3 · Live Recall</Badge>}
          description="Balance hybrid semantic, lexical, and graph expansion retrieval signals."
          title="Recall & Retrieval"
        >
          <div className="stack">
            <div
              className="lab-weight-bar"
              aria-label="Normalized retrieval mix"
            >
              <div
                className="weight-semantic"
                style={{ width: `${weights.semanticPercent}%` }}
                title={`Semantic ${weights.semanticPercent}%`}
              />
              <div
                className="weight-keyword"
                style={{ width: `${weights.keywordPercent}%` }}
                title={`Keyword ${weights.keywordPercent}%`}
              />
              <div
                className="weight-graph"
                style={{ width: `${weights.graphPercent}%` }}
                title={`Graph ${weights.graphPercent}%`}
              />
            </div>
            <Slider
              id="labSemanticWeight"
              label="Semantic vector weight"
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
              valueLabel={`${weights.semanticPercent}% (${config.retrieval.semanticWeight.toFixed(2)})`}
            />
            <Slider
              id="labKeywordWeight"
              label="Keyword BM25 weight"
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
              valueLabel={`${weights.keywordPercent}% (${config.retrieval.keywordWeight.toFixed(2)})`}
            />
            <Slider
              id="labGraphWeight"
              label="Graph traversal weight"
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
              valueLabel={`${weights.graphPercent}% (${config.retrieval.graphWeight.toFixed(2)})`}
            />
            <Separator />
            <div className="lab-two-col">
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
                label="Recall result limit"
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
                valueLabel={`${config.retrieval.resultLimit} memories`}
              />
            </div>
            <div className="lab-switch-row">
              <div>
                <strong>AI semantic reranking</strong>
                <p className="muted">
                  Prefer Workers AI reranking when available on your plan.
                </p>
              </div>
              <Switch
                aria-label="Prefer AI semantic reranking"
                checked={config.retrieval.aiRerank}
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
          </div>
        </SectionCard>

        <SectionCard
          action={<Badge variant="secondary">Stage 4 · Live Brain</Badge>}
          description="Drive the 2D Canvas and 3D WebGL Brain visualizer layout, color encoding, and forces."
          title="Brain Visualization"
        >
          <div className="stack">
            <div className="lab-three-col">
              <div className="field">
                <Label htmlFor="labDefaultRenderer">Default renderer</Label>
                <Select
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
                </Select>
              </div>
              <div className="field">
                <Label htmlFor="labColorBy">Color nodes by</Label>
                <Select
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
                  <option value="region">
                    Brain Region (Episodic / Semantic / Procedural)
                  </option>
                  <option value="lifecycle">Lifecycle Status</option>
                </Select>
              </div>
              <div className="field">
                <Label htmlFor="labNodeSizing">Node sizing</Label>
                <Select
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
                </Select>
              </div>
            </div>
            <div className="lab-switch-grid">
              <div className="lab-switch-row">
                <div>
                  <strong>Edge labels</strong>
                  <p className="muted">Render relationship names on links.</p>
                </div>
                <Switch
                  aria-label="Show edge labels"
                  checked={config.visualization.showEdgeLabels}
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
              </div>
              <div className="lab-switch-row">
                <div>
                  <strong>Link particle flow</strong>
                  <p className="muted">Animate directional signal pulses.</p>
                </div>
                <Switch
                  aria-label="Enable link particle flow"
                  checked={config.visualization.linkParticles}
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
              </div>
              <div className="lab-switch-row">
                <div>
                  <strong>Show orphan nodes</strong>
                  <p className="muted">Keep unlinked memories visible.</p>
                </div>
                <Switch
                  aria-label="Show orphan nodes"
                  checked={config.visualization.showOrphans}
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
            </div>
            <div className="lab-two-col">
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
              Pro / Phase 2 preview
            </Badge>
          }
          description="Background consolidation ('dreaming') cadence and contradiction resolution policy. Saved with your config schema for upcoming worker execution."
          title='Consolidation ("Dreaming") Policy'
        >
          <div className="lab-three-col">
            <div className="field">
              <Label htmlFor="labConsolidationCadence">
                Background cadence
              </Label>
              <Select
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
                <option value="off">Off (manual only)</option>
                <option value="daily">Daily sleep cycle</option>
                <option value="weekly">Weekly deep synthesis</option>
              </Select>
            </div>
            <div className="field">
              <Label htmlFor="labContradictionPolicy">
                Contradiction policy
              </Label>
              <Select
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
                <option value="supersede">Supersede older claim</option>
                <option value="flag">Flag for review</option>
                <option value="keep_both">Keep both versions</option>
              </Select>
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
        className="overflow-hidden rounded-xl border border-zinc-200/90 bg-white shadow-xs"
        onOpenChange={setJsonOpen}
        open={jsonOpen}
      >
        <CollapsibleTrigger asChild>
          <button
            className="flex min-h-11 w-full items-center justify-between gap-3 px-4 py-2.5 text-left text-sm font-medium text-zinc-950 transition-colors hover:bg-zinc-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-950"
            type="button"
          >
            <span>Import / export JSON config</span>
            <ChevronDown
              aria-hidden="true"
              className={
                jsonOpen
                  ? "h-4 w-4 shrink-0 rotate-180 text-zinc-600 transition-transform"
                  : "h-4 w-4 shrink-0 text-zinc-600 transition-transform"
              }
            />
          </button>
        </CollapsibleTrigger>
        <CollapsibleContent className="border-t border-zinc-200 p-4">
          <div className="stack">
            <div className="row">
              <Button
                onClick={() => void handleCopyJson()}
                size="sm"
                type="button"
                variant="outline"
              >
                {copied ? (
                  <Check aria-hidden="true" />
                ) : (
                  <Copy aria-hidden="true" />
                )}
                {copied ? "Copied" : "Copy JSON"}
              </Button>
              <Button
                onClick={handleDownloadJson}
                size="sm"
                type="button"
                variant="outline"
              >
                <Download aria-hidden="true" />
                Export JSON
              </Button>
            </div>
            <div className="field">
              <Label htmlFor="memoryLabJson">Memory Lab JSON schema</Label>
              <Textarea
                className="font-mono text-xs min-h-40"
                id="memoryLabJson"
                onChange={(event) => setJsonDraft(event.target.value)}
                value={jsonDraft}
              />
            </div>
            <div className="row">
              <Button onClick={handleApplyJson} size="sm" type="button">
                <Upload aria-hidden="true" />
                Apply JSON config
              </Button>
              {jsonStatus ? (
                <span
                  className={
                    jsonStatus.tone === "error"
                      ? "text-xs font-medium text-red-600"
                      : "text-xs font-medium text-emerald-700"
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
