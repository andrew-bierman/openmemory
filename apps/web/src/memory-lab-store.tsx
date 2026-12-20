import {
  DEFAULT_MEMORY_LAB_CONFIG,
  getMemoryLabPreset,
  importMemoryLabConfigJson,
  MEMORY_LAB_PRESET_LIST,
  MEMORY_LAB_PRESETS,
  MEMORY_LAB_STORAGE_KEY,
  type MemoryLabConfig,
  type NamedMemoryLabPresetId,
  parseMemoryLabConfig,
} from "@openmemory/core";
import { Select } from "@openmemory/ui";
import { SlidersHorizontal } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

export function useMemoryLabConfig() {
  const [config, setConfig] = useState<MemoryLabConfig>(
    DEFAULT_MEMORY_LAB_CONFIG,
  );
  const [hasLoaded, setHasLoaded] = useState(false);

  useEffect(() => {
    try {
      const stored = window.localStorage.getItem(MEMORY_LAB_STORAGE_KEY);
      if (stored) {
        const parsed = parseMemoryLabConfig(JSON.parse(stored));
        setConfig(parsed);
      }
    } catch {
      setConfig(DEFAULT_MEMORY_LAB_CONFIG);
    } finally {
      setHasLoaded(true);
    }
  }, []);

  useEffect(() => {
    if (!hasLoaded) {
      return;
    }

    try {
      window.localStorage.setItem(
        MEMORY_LAB_STORAGE_KEY,
        JSON.stringify(config),
      );
    } catch {
      // Ignore storage quota / private mode failures.
    }
  }, [config, hasLoaded]);

  const selectPreset = useCallback((presetId: NamedMemoryLabPresetId) => {
    setConfig(getMemoryLabPreset(presetId));
  }, []);

  const updateConfig = useCallback(
    (updater: (previous: MemoryLabConfig) => MemoryLabConfig) => {
      setConfig((previous) => {
        try {
          const next = updater(previous);
          return parseMemoryLabConfig({
            ...next,
            preset: "custom",
          });
        } catch {
          return previous;
        }
      });
    },
    [],
  );

  const resetConfig = useCallback(() => {
    setConfig(getMemoryLabPreset("balanced"));
  }, []);

  const importJson = useCallback((rawJson: string) => {
    const parsed = importMemoryLabConfigJson(rawJson);
    setConfig(parsed);
    return parsed;
  }, []);

  return {
    config,
    hasLoaded,
    importJson,
    resetConfig,
    selectPreset,
    updateConfig,
  };
}

export function MemoryPresetPill({
  config,
  onOpenLab,
  onSelectPreset,
}: Readonly<{
  config: MemoryLabConfig;
  onOpenLab: () => void;
  onSelectPreset: (presetId: NamedMemoryLabPresetId) => void;
}>) {
  return (
    <div
      className="hidden min-w-0 items-center gap-1 sm:inline-flex"
      aria-label="Active memory preset"
    >
      <Select
        aria-label="Quick memory preset switcher"
        className="h-8 w-auto min-w-[112px] max-w-[148px] border-border bg-background px-2.5 text-xs font-medium text-foreground"
        onChange={(event) => {
          const value = event.target.value;
          if (value in MEMORY_LAB_PRESETS) {
            onSelectPreset(value as NamedMemoryLabPresetId);
          }
        }}
        value={config.preset}
      >
        {config.preset === "custom" ? (
          <option disabled value="custom">
            Custom
          </option>
        ) : null}
        {MEMORY_LAB_PRESET_LIST.map((preset) => (
          <option key={preset.id} value={preset.id}>
            {preset.shortLabel}
          </option>
        ))}
      </Select>
      <button
        aria-label="Configure memory preset in Memory Lab"
        className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-border bg-background text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        onClick={onOpenLab}
        title="Configure in Memory Lab"
        type="button"
      >
        <SlidersHorizontal aria-hidden="true" className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
