import { DEFAULT_MEMORY_STATUS } from "./memories-search";

/**
 * Toggles a memory-type filter chip from the analytics breakdown.
 * Clicking the active type clears the filter back to all types.
 */
export function toggleAnalyticsTypeFilter(
  currentType: string | undefined,
  clickedType: string,
): string | undefined {
  const normalized = clickedType.trim();
  if (!normalized || normalized === "all") {
    return undefined;
  }
  return currentType === normalized ? undefined : normalized;
}

/**
 * Toggles a lifecycle status bar from the analytics breakdown.
 * Clicking a non-default status selects it; clicking it again returns to the
 * default `active` view (omitted from the URL).
 */
export function toggleAnalyticsLifecycleFilter(
  currentStatus: string | undefined,
  clickedStatus: string,
): string | undefined {
  const effectiveCurrent = currentStatus ?? DEFAULT_MEMORY_STATUS;
  if (effectiveCurrent === clickedStatus) {
    return undefined;
  }
  return clickedStatus === DEFAULT_MEMORY_STATUS ? undefined : clickedStatus;
}

export function isAnalyticsTypeActive(
  activeType: string | undefined,
  label: string,
): boolean {
  return Boolean(activeType && activeType === label);
}

export function isAnalyticsLifecycleActive(
  activeStatus: string | undefined,
  label: string,
): boolean {
  return (activeStatus ?? DEFAULT_MEMORY_STATUS) === label;
}
