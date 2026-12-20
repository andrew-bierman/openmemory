import type { MemoryLabConfig, NamedMemoryLabPresetId } from "@openmemory/core";
import { Card } from "@openmemory/ui";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { isMemoryLabPresetId } from "../../lib/memory-lab-preset";
import { MemoryLabPanel } from "../../memory-lab";
import { useMemoryLabConfig } from "../../memory-lab-store";

/**
 * Applies a `/lab/$preset` deep link once per slug after the stored config
 * has loaded, so later manual edits on the same URL are not overwritten.
 */
function useApplyPresetFromUrl(preset: NamedMemoryLabPresetId | undefined) {
  const { config, hasLoaded, selectPreset } = useMemoryLabConfig();
  const appliedSlug = useRef<string | null>(null);
  useEffect(() => {
    if (!hasLoaded || !preset || appliedSlug.current === preset) {
      return;
    }
    appliedSlug.current = preset;
    if (config.preset !== preset) {
      selectPreset(preset);
    }
  }, [config.preset, hasLoaded, preset, selectPreset]);
}

function useLabNavigation() {
  const navigate = useNavigate();
  return (preset: MemoryLabConfig["preset"]) => {
    if (isMemoryLabPresetId(preset)) {
      void navigate({
        params: { preset },
        replace: true,
        resetScroll: false,
        to: "/lab/$preset",
      });
      return;
    }
    void navigate({ replace: true, resetScroll: false, to: "/lab" });
  };
}

export function LabPage({
  preset,
}: Readonly<{ preset: NamedMemoryLabPresetId | undefined }>) {
  const memoryLab = useMemoryLabConfig();
  const syncUrl = useLabNavigation();
  useApplyPresetFromUrl(preset);

  return (
    <Card className="panel min-w-0 overflow-hidden p-4 sm:p-5">
      <MemoryLabPanel
        config={memoryLab.config}
        onImportJson={(rawJson) => {
          const parsed = memoryLab.importJson(rawJson);
          syncUrl(parsed.preset);
          return parsed;
        }}
        onReset={() => {
          memoryLab.resetConfig();
          syncUrl("balanced");
        }}
        onSelectPreset={(presetId) => {
          memoryLab.selectPreset(presetId);
          syncUrl(presetId);
        }}
        onUpdateConfig={(updater) => {
          memoryLab.updateConfig(updater);
          syncUrl("custom");
        }}
      />
    </Card>
  );
}
