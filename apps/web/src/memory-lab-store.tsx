import {
  applyMemoryLabConfigPatch,
  DEFAULT_MEMORY_LAB_CONFIG,
  getMemoryLabPreset,
  importMemoryLabConfigJson,
  MEMORY_LAB_PRESET_LIST,
  MEMORY_LAB_STORAGE_KEY,
  type MemoryLabConfig,
  type NamedMemoryLabPresetId,
  parseMemoryLabConfig,
} from "@openmemory/core";
import {
  Button,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@openmemory/ui";
import { SlidersHorizontal } from "lucide-react";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useMemo,
  useSyncExternalStore,
} from "react";
import { subscribeToStoredKey, writeStoredString } from "./lib/stored-value";
import { isMemoryLabPresetId } from "./lib/memory-lab-preset";
import { safeStringStorage } from "./lib/storage";

type MemoryLabStore = {
  config: MemoryLabConfig;
  hasLoaded: boolean;
  applyConfigPatch: (patch: unknown) => MemoryLabConfig;
  importJson: (rawJson: string) => MemoryLabConfig;
  resetConfig: () => void;
  selectPreset: (presetId: NamedMemoryLabPresetId) => void;
  updateConfig: (
    updater: (previous: MemoryLabConfig) => MemoryLabConfig,
  ) => void;
};

let cachedRaw: string | null | undefined;
let cachedConfig: MemoryLabConfig = DEFAULT_MEMORY_LAB_CONFIG;

function readStoredConfig(): MemoryLabConfig {
  const raw = safeStringStorage.getItem(MEMORY_LAB_STORAGE_KEY);
  if (raw === cachedRaw) {
    return cachedConfig;
  }
  cachedRaw = raw;
  try {
    cachedConfig = raw
      ? parseMemoryLabConfig(JSON.parse(raw))
      : DEFAULT_MEMORY_LAB_CONFIG;
  } catch {
    cachedConfig = DEFAULT_MEMORY_LAB_CONFIG;
  }
  return cachedConfig;
}

function writeStoredConfig(config: MemoryLabConfig) {
  writeStoredString(MEMORY_LAB_STORAGE_KEY, JSON.stringify(config));
}

const subscribeToConfig = (onChange: () => void) =>
  subscribeToStoredKey(MEMORY_LAB_STORAGE_KEY, onChange);
const getServerConfig = () => null;

const MemoryLabContext = createContext<MemoryLabStore | null>(null);

/** One Memory Lab config shared by the header preset pill and `/lab`. */
export function MemoryLabProvider({
  children,
}: Readonly<{ children: ReactNode }>) {
  const snapshot = useSyncExternalStore(
    subscribeToConfig,
    readStoredConfig,
    getServerConfig,
  );
  const selectPreset = useCallback((presetId: NamedMemoryLabPresetId) => {
    writeStoredConfig(getMemoryLabPreset(presetId));
  }, []);
  const updateConfig = useCallback(
    (updater: (previous: MemoryLabConfig) => MemoryLabConfig) => {
      try {
        const next = updater(readStoredConfig());
        writeStoredConfig(parseMemoryLabConfig({ ...next, preset: "custom" }));
      } catch {
        // Keep the previous config when the update does not validate.
      }
    },
    [],
  );
  const resetConfig = useCallback(() => {
    writeStoredConfig(getMemoryLabPreset("balanced"));
  }, []);
  const applyConfigPatch = useCallback((patch: unknown) => {
    const next = applyMemoryLabConfigPatch(readStoredConfig(), patch);
    writeStoredConfig(next);
    return next;
  }, []);
  const importJson = useCallback((rawJson: string) => {
    const parsed = importMemoryLabConfigJson(rawJson);
    writeStoredConfig(parsed);
    return parsed;
  }, []);
  const value = useMemo(
    () => ({
      applyConfigPatch,
      config: snapshot ?? DEFAULT_MEMORY_LAB_CONFIG,
      hasLoaded: snapshot !== null,
      importJson,
      resetConfig,
      selectPreset,
      updateConfig,
    }),
    [
      applyConfigPatch,
      importJson,
      resetConfig,
      selectPreset,
      snapshot,
      updateConfig,
    ],
  );
  return (
    <MemoryLabContext.Provider value={value}>
      {children}
    </MemoryLabContext.Provider>
  );
}

export function useMemoryLabConfig(): MemoryLabStore {
  const store = useContext(MemoryLabContext);
  if (!store) {
    throw new Error(
      "useMemoryLabConfig must be used inside MemoryLabProvider.",
    );
  }
  return store;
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
      aria-label="Active memory preset"
      className="hidden min-w-0 items-center gap-1 md:inline-flex"
      role="group"
    >
      <Select
        onValueChange={(value) => {
          if (isMemoryLabPresetId(value)) {
            onSelectPreset(value);
          }
        }}
        value={config.preset}
      >
        <SelectTrigger
          aria-label="Quick memory preset switcher"
          className="w-auto min-w-[112px] max-w-[160px] text-xs font-medium"
          size="sm"
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent align="end">
          {config.preset === "custom" ? (
            <SelectItem disabled value="custom">
              Custom
            </SelectItem>
          ) : null}
          {MEMORY_LAB_PRESET_LIST.map((preset) => (
            <SelectItem key={preset.id} value={preset.id}>
              {preset.shortLabel}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            aria-label="Configure memory preset in Memory Lab"
            className="size-8"
            onClick={onOpenLab}
            size="icon"
            type="button"
            variant="ghost"
          >
            <SlidersHorizontal aria-hidden="true" className="size-3.5" />
          </Button>
        </TooltipTrigger>
        <TooltipContent>Tune in Memory Lab</TooltipContent>
      </Tooltip>
    </div>
  );
}
