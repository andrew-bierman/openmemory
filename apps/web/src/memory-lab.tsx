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
  NativeSelect,
  SectionCard,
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
  Upload,
} from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { ColabPatchCard } from "./features/lab/colab-patch-card";
import { ignoresHowWellMemoriesMatch } from "./features/memories/recall-model";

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

type LabSection =
  "capture" | "consolidation" | "evolution" | "retrieval" | "visualization";

type SetLab = <Section extends LabSection>(
  section: Section,
  patch: Partial<MemoryLabConfig[Section]>,
) => void;

type SettingsProps = Readonly<{ config: MemoryLabConfig; set: SetLab }>;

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
  const set: SetLab = (section, patch) =>
    onUpdateConfig((previous) => ({
      ...previous,
      [section]: { ...previous[section], ...patch },
    }));
  return (
    <section aria-label="Memory Lab" className="grid min-w-0 gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 className="m-0 text-base font-semibold tracking-tight text-foreground">
            Memory Lab
          </h2>
          <InfoTooltip
            content="Settings for this dashboard, saved in this browser. Each group says what uses it. Agents are not affected."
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
      <PresetGrid active={config.preset} onSelect={onSelectPreset} />
      <div className="grid min-w-0 grid-cols-1 items-start gap-4 lg:grid-cols-2">
        <RecallSettings config={config} set={set} />
        <RememberAndBrainSettings config={config} set={set} />
      </div>
      <UnusedSettings config={config} set={set} />
      <ColabPatchCard onImportConfigJson={onImportJson} />
      <JsonConfig config={config} onImportJson={onImportJson} />
    </section>
  );
}

function PresetGrid({
  active,
  onSelect,
}: Readonly<{
  active: MemoryLabConfig["preset"];
  onSelect: (presetId: NamedMemoryLabPresetId) => void;
}>) {
  return (
    <div
      aria-label="Memory pipeline presets"
      className="grid min-w-0 grid-cols-1 gap-2.5 sm:grid-cols-2 xl:grid-cols-4"
    >
      {MEMORY_LAB_PRESET_LIST.map((preset) => {
        const isActive = active === preset.id;
        return (
          <button
            aria-pressed={isActive}
            className={
              isActive
                ? "flex min-w-0 cursor-pointer flex-col justify-between gap-2.5 rounded-xl border border-primary bg-muted/60 p-3.5 text-left ring-1 ring-primary transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                : "flex min-w-0 cursor-pointer flex-col justify-between gap-2.5 rounded-xl border border-border bg-card p-3.5 text-left transition-colors hover:border-foreground/30 hover:bg-muted/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            }
            key={preset.id}
            onClick={() => onSelect(preset.id)}
            type="button"
          >
            <div className="flex w-full items-center justify-between gap-2">
              <strong className="truncate text-sm font-semibold text-foreground">
                {preset.label}
              </strong>
              {isActive ? <Badge>Active</Badge> : null}
            </div>
            <div className="flex flex-wrap gap-1.5">
              <Badge className="tabular-nums" variant="outline">
                Top {preset.config.retrieval.resultLimit}
              </Badge>
              <Badge variant="outline">
                {preset.config.evolution.showSuperseded
                  ? "With history"
                  : "Current only"}
              </Badge>
              <Badge variant="outline">
                {preset.config.visualization.defaultRenderer.toUpperCase()}{" "}
                Brain
              </Badge>
            </div>
          </button>
        );
      })}
    </div>
  );
}

function RecallSettings({ config, set }: SettingsProps) {
  return (
    <SectionCard title="Used by dashboard recall">
      <div className="flex min-w-0 flex-col gap-3.5">
        <Slider
          id="labResultLimit"
          label="Result limit"
          max={30}
          min={5}
          onValueChange={(resultLimit) => set("retrieval", { resultLimit })}
          step={1}
          value={config.retrieval.resultLimit}
          valueLabel={`${config.retrieval.resultLimit}`}
        />
        <LabSwitchRow
          ariaLabel="Show superseded and historical nodes"
          checked={config.evolution.showSuperseded}
          hint="Adds replaced memories to recall and to the Brain. A lens that hides what dreaming found redundant still leaves them out of recall."
          label="Include historical nodes"
          onCheckedChange={(showSuperseded) =>
            set("evolution", { showSuperseded })
          }
        />
        <Separator />
        <RankingSettings config={config} set={set} />
        <Separator />
        <DecaySettings config={config} set={set} />
      </div>
    </SectionCard>
  );
}

const WEIGHTS = [
  ["labSemanticWeight", "Semantic vector", "semanticWeight"],
  ["labKeywordWeight", "Keyword BM25", "keywordWeight"],
  ["labGraphWeight", "Graph traversal", "graphWeight"],
] as const;

function RankingSettings({ config, set }: SettingsProps) {
  const { retrieval } = config;
  return (
    <SettingGroup
      hint="Semantic and keyword count relative to each other. Graph counts up to 0.30; a higher value ranks the same."
      title="Ranking"
    >
      {WEIGHTS.map(([id, label, key]) => (
        <Slider
          id={id}
          key={id}
          label={label}
          max={1}
          min={0}
          onValueChange={(value) =>
            set("retrieval", { [key]: Number(value.toFixed(2)) })
          }
          step={0.05}
          value={retrieval[key]}
          valueLabel={retrieval[key].toFixed(2)}
        />
      ))}
      {ignoresHowWellMemoriesMatch(retrieval) ? (
        <p
          className="m-0 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200"
          role="status"
        >
          With semantic and keyword both at 0, every match scores 0 and recall
          lists the last updated first. Raise one of them.
        </p>
      ) : null}
      <Slider
        id="labHopDepth"
        label="Graph hop depth"
        max={3}
        min={1}
        onValueChange={(hopDepth) => set("retrieval", { hopDepth })}
        step={1}
        value={retrieval.hopDepth}
        valueLabel={`${retrieval.hopDepth} hop${retrieval.hopDepth === 1 ? "" : "s"}`}
      />
    </SettingGroup>
  );
}

function DecaySettings({ config, set }: SettingsProps) {
  const { decayHalfLifeDays, decayModel } = config.evolution;
  return (
    <SettingGroup title="Decay">
      <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor="labDecayModel">Decay model</Label>
          <NativeSelect
            id="labDecayModel"
            onChange={(event) =>
              set("evolution", {
                decayModel: event.target.value as DecayModel,
              })
            }
            value={decayModel}
          >
            <option value="fademem">FadeMem exponential</option>
            <option value="act_r">ACT-R activation</option>
            <option value="none">None (pinned)</option>
          </NativeSelect>
        </div>
        <Slider
          disabled={decayModel === "none"}
          id="labDecayHalfLife"
          label="Decay half-life"
          max={365}
          min={7}
          onValueChange={(value) =>
            set("evolution", { decayHalfLifeDays: value })
          }
          step={1}
          value={decayHalfLifeDays}
          valueLabel={`${decayHalfLifeDays}d`}
        />
      </div>
    </SettingGroup>
  );
}

function RememberAndBrainSettings({ config, set }: SettingsProps) {
  const { visualization } = config;
  return (
    <SectionCard title="Used by Remember and Brain">
      <div className="flex min-w-0 flex-col gap-3.5">
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor="labDefaultType">Default capture type</Label>
          <NativeSelect
            id="labDefaultType"
            onChange={(event) =>
              set("capture", {
                defaultType: event.target.value as CapturableMemoryType,
              })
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
        <Separator />
        <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="grid min-w-0 gap-1.5">
            <Label htmlFor="labDefaultRenderer">Default renderer</Label>
            <NativeSelect
              id="labDefaultRenderer"
              onChange={(event) =>
                set("visualization", {
                  defaultRenderer: event.target.value as BrainRenderer,
                })
              }
              value={visualization.defaultRenderer}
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
                set("visualization", {
                  colorBy: event.target.value as BrainColorBy,
                })
              }
              value={visualization.colorBy}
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
                set("visualization", {
                  nodeSizing: event.target.value as BrainNodeSizing,
                })
              }
              value={visualization.nodeSizing}
            >
              <option value="degree">Graph degree</option>
              <option value="recency">Recency</option>
            </NativeSelect>
          </div>
        </div>
        <div className="grid gap-2.5">
          <LabSwitchRow
            ariaLabel="Enable bi-temporal time-travel scrubber"
            checked={config.evolution.timeTravelEnabled}
            hint="Timeline playback inside the Brain."
            label="Time-travel scrubber"
            onCheckedChange={(timeTravelEnabled) =>
              set("evolution", { timeTravelEnabled })
            }
          />
          <LabSwitchRow
            ariaLabel="Show edge labels"
            checked={visualization.showEdgeLabels}
            hint="Relationship names on graph links."
            label="Edge labels"
            onCheckedChange={(showEdgeLabels) =>
              set("visualization", { showEdgeLabels })
            }
          />
          <LabSwitchRow
            ariaLabel="Enable link particle flow"
            checked={visualization.linkParticles}
            hint="Pulses that move along the links."
            label="Link particle flow"
            onCheckedChange={(linkParticles) =>
              set("visualization", { linkParticles })
            }
          />
          <LabSwitchRow
            ariaLabel="Show orphan nodes"
            checked={visualization.showOrphans}
            hint="Keep unlinked memories visible in the graph."
            label="Show orphan nodes"
            onCheckedChange={(showOrphans) =>
              set("visualization", { showOrphans })
            }
          />
        </div>
        <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
          <Slider
            id="labRepulsionStrength"
            label="Physics repulsion"
            max={400}
            min={30}
            onValueChange={(repulsionStrength) =>
              set("visualization", { repulsionStrength })
            }
            step={10}
            value={visualization.repulsionStrength}
            valueLabel={`${visualization.repulsionStrength}`}
          />
          <Slider
            id="labLinkDistance"
            label="Link distance"
            max={200}
            min={30}
            onValueChange={(linkDistance) =>
              set("visualization", { linkDistance })
            }
            step={5}
            value={visualization.linkDistance}
            valueLabel={`${visualization.linkDistance}px`}
          />
        </div>
      </div>
    </SectionCard>
  );
}

/** Saved and exported, but read by nothing. Closed so nobody tunes in vain. */
function UnusedSettings({ config, set }: SettingsProps) {
  const [open, setOpen] = useState(false);
  return (
    <Collapsible
      className="overflow-hidden rounded-xl border border-border bg-card shadow-xs"
      data-testid="lab-unused"
      onOpenChange={setOpen}
      open={open}
    >
      <DisclosureButton open={open}>Saved, not used yet</DisclosureButton>
      <CollapsibleContent
        className="grid min-w-0 gap-4 border-t border-border p-4 data-[state=closed]:hidden"
        // Kept in the page so the saved values can be read while it is closed.
        forceMount
      >
        <p className="m-0 text-xs text-muted-foreground">
          These stay in your saved settings and in the JSON, but nothing reads
          them yet. Changing one has no effect.
        </p>
        <div className="grid min-w-0 grid-cols-1 items-start gap-x-8 gap-y-5 lg:grid-cols-2">
          <UnusedCapture config={config} set={set} />
          <div className="grid min-w-0 gap-5">
            <UnusedReranking config={config} set={set} />
            <UnusedConsolidation config={config} set={set} />
          </div>
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

function UnusedReranking({ config, set }: SettingsProps) {
  return (
    <SettingGroup title="Reranking">
      <LabSwitchRow
        ariaLabel="Prefer AI semantic reranking"
        checked={config.retrieval.aiRerank}
        hint="Your plan decides whether recall reranks with AI, not this switch."
        label="AI semantic reranking"
        onCheckedChange={(aiRerank) => set("retrieval", { aiRerank })}
      />
    </SettingGroup>
  );
}

function UnusedCapture({ config, set }: SettingsProps) {
  const { enabledTypes } = config.capture;
  const toggle = (type: LabMemoryType) => {
    const next = enabledTypes.includes(type)
      ? enabledTypes.filter((item) => item !== type)
      : [...enabledTypes, type];
    if (next.length > 0) {
      set("capture", { enabledTypes: next });
    }
  };
  return (
    <SettingGroup title="Capture">
      <div
        aria-label="Enabled memory types"
        className="flex flex-wrap gap-1.5"
        role="group"
      >
        {ALL_LAB_MEMORY_TYPES.map((item) => {
          const enabled = enabledTypes.includes(item.id);
          return (
            <button
              aria-pressed={enabled}
              className={
                enabled
                  ? "inline-flex cursor-pointer items-center pointer-coarse:min-h-10 rounded-full border border-primary bg-primary px-3 py-1 text-xs font-medium text-primary-foreground transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  : "inline-flex cursor-pointer items-center pointer-coarse:min-h-10 rounded-full border border-border bg-background px-3 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              }
              key={item.id}
              onClick={() => toggle(item.id)}
              type="button"
            >
              {item.label}
            </button>
          );
        })}
      </div>
      <DefaultTags
        onChange={(defaultTags) => set("capture", { defaultTags })}
        value={config.capture.defaultTags}
      />
    </SettingGroup>
  );
}

const parseDefaultTags = (draft: string) =>
  draft
    .split(",")
    .map((tag) => tag.trim().slice(0, 60))
    .filter(Boolean)
    .slice(0, 20);

function DefaultTags({
  onChange,
  value,
}: Readonly<{ onChange: (tags: string[]) => void; value: string[] }>) {
  const saved = value.join(", ");
  const [draft, setDraft] = useState(saved);
  // The draft keeps a comma just typed; anything else follows what is saved.
  const shown = parseDefaultTags(draft).join(", ") === saved ? draft : saved;
  return (
    <div className="grid min-w-0 gap-1.5">
      <Label htmlFor="labDefaultTags">Default capture tags</Label>
      <Input
        id="labDefaultTags"
        onChange={(event) => {
          setDraft(event.target.value);
          onChange(parseDefaultTags(event.target.value));
        }}
        placeholder="architecture, research"
        value={shown}
      />
    </div>
  );
}

function UnusedConsolidation({ config, set }: SettingsProps) {
  const { cadence, contradictionPolicy, minClusterSize } = config.consolidation;
  return (
    <SettingGroup title="Consolidation">
      <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor="labConsolidationCadence">Cadence</Label>
          <NativeSelect
            id="labConsolidationCadence"
            onChange={(event) =>
              set("consolidation", {
                cadence: event.target.value as ConsolidationCadence,
              })
            }
            value={cadence}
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
              set("consolidation", {
                contradictionPolicy: event.target.value as ContradictionPolicy,
              })
            }
            value={contradictionPolicy}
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
            set("consolidation", { minClusterSize: value })
          }
          step={1}
          value={minClusterSize}
          valueLabel={`${minClusterSize} nodes`}
        />
      </div>
    </SettingGroup>
  );
}

function SettingGroup({
  children,
  hint,
  title,
}: Readonly<{ children: ReactNode; hint?: string; title: string }>) {
  return (
    <section aria-label={title} className="grid min-w-0 gap-3">
      <div className="flex items-center gap-1.5">
        <h3 className="m-0 text-xs font-semibold text-foreground">{title}</h3>
        {hint ? <InfoTooltip content={hint} label={`About ${title}`} /> : null}
      </div>
      {children}
    </section>
  );
}

function DisclosureButton({
  children,
  open,
}: Readonly<{ children: ReactNode; open: boolean }>) {
  return (
    <CollapsibleTrigger asChild>
      <button
        className="flex min-h-11 w-full cursor-pointer items-center justify-between gap-3 border-0 bg-transparent px-4 py-2.5 text-left text-sm font-medium text-foreground transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        type="button"
      >
        <span>{children}</span>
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
  );
}

function downloadConfig(config: MemoryLabConfig) {
  const blob = new Blob([serializeMemoryLabConfig(config)], {
    type: "application/json",
  });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `openmemory-lab-${config.preset}.json`;
  anchor.click();
  URL.revokeObjectURL(url);
}

function JsonConfig({
  config,
  onImportJson,
}: Readonly<{
  config: MemoryLabConfig;
  onImportJson: (rawJson: string) => MemoryLabConfig;
}>) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [draft, setDraft] = useState<{ from: string; text: string } | null>(
    null,
  );
  const [status, setStatus] = useState<{
    tone: "good" | "error";
    message: string;
  } | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    },
    [],
  );
  // Serializing on every slider drag is wasted work while the JSON panel is
  // collapsed, so only do it when the panel can actually show it.
  const saved = useMemo(
    () => (open ? serializeMemoryLabConfig(config) : ""),
    [config, open],
  );
  // An edit belongs to the settings it started from; new ones replace it for
  // good, so returning to the old settings does not bring it back.
  if (open && draft && draft.from !== saved) {
    setDraft(null);
  }
  const text = draft?.from === saved ? draft.text : saved;

  const handleCopyJson = async () => {
    try {
      await navigator.clipboard.writeText(saved);
      setCopied(true);
      setStatus({ tone: "good", message: "Copied JSON config." });
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        setCopied(false);
      }, 1800);
    } catch {
      setDraft(null);
      setStatus({ tone: "good", message: "JSON refreshed below." });
    }
  };

  const handleApplyJson = () => {
    try {
      onImportJson(text);
      setStatus({ tone: "good", message: "Applied validated config." });
    } catch (caught) {
      setStatus({
        tone: "error",
        message:
          caught instanceof Error ? caught.message : "Invalid Memory Lab JSON.",
      });
    }
  };

  return (
    <Collapsible
      className="overflow-hidden rounded-xl border border-border bg-card shadow-xs"
      onOpenChange={setOpen}
      open={open}
    >
      <DisclosureButton open={open}>
        Import / export JSON config
      </DisclosureButton>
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
              onClick={() => downloadConfig(config)}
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
              onChange={(event) =>
                setDraft({ from: saved, text: event.target.value })
              }
              value={text}
            />
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <Button onClick={handleApplyJson} size="sm" type="button">
              <Upload aria-hidden="true" className="h-3.5 w-3.5" />
              Apply JSON config
            </Button>
            {status ? (
              <span
                className={
                  status.tone === "error"
                    ? "text-xs font-medium text-red-600 dark:text-red-400"
                    : "text-xs font-medium text-emerald-700 dark:text-emerald-400"
                }
              >
                {status.message}
              </span>
            ) : null}
          </div>
        </div>
      </CollapsibleContent>
    </Collapsible>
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
