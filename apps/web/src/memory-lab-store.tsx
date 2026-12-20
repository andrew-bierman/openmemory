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
  const presetLabel =
    config.preset === "custom"
      ? "Custom"
      : MEMORY_LAB_PRESETS[config.preset].shortLabel;

  return (
    <div className="preset-pill" aria-label="Active memory preset">
      <div className="preset-pill-top">
        <span>Memory preset</span>
        <button className="preset-lab-link" onClick={onOpenLab} type="button">
          Configure
        </button>
      </div>
      <div className="preset-pill-row">
        <strong>{presetLabel}</strong>
        <Select
          aria-label="Quick memory preset switcher"
          className="h-7 w-auto min-w-[126px] text-xs"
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
      </div>
    </div>
  );
}
