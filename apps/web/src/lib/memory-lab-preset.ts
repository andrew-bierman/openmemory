import {
  MEMORY_LAB_PRESETS,
  type NamedMemoryLabPresetId,
} from "@openmemory/core";

export function isMemoryLabPresetId(
  value: string,
): value is NamedMemoryLabPresetId {
  return Object.hasOwn(MEMORY_LAB_PRESETS, value);
}
