const DECIMAL_NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;

export function clampPagination(
  value: number,
  fallback: number,
  min: number,
  max: number,
) {
  const boundedFallback = Number.isFinite(fallback)
    ? Math.max(min, Math.min(Math.trunc(fallback), max))
    : min;
  const normalized = Number.isFinite(value)
    ? Math.trunc(value)
    : boundedFallback;
  return Math.max(min, Math.min(normalized, max));
}

export function parsePaginationParam(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
) {
  const defaulted = () => clampPagination(fallback, fallback, min, max);
  if (typeof value !== "string" || value.trim() === "") {
    return defaulted();
  }
  const trimmed = value.trim();
  const parsed = Number(trimmed);
  if (Number.isNaN(parsed)) {
    return defaulted();
  }
  if (!Number.isFinite(parsed)) {
    // A decimal literal that overflows to Infinity still names an out-of-range
    // value: clamp it to the bound instead of silently resetting to the default.
    if (!DECIMAL_NUMBER.test(trimmed)) {
      return defaulted();
    }
    return parsed > 0 ? max : min;
  }
  return clampPagination(parsed, fallback, min, max);
}

export function memoryVisibilityWhere(
  includeHistorical: boolean,
  alias?: string,
) {
  const prefix = alias ? `${alias}.` : "";
  return includeHistorical
    ? `${prefix}status != 'forgotten'`
    : `${prefix}status = 'active' and ${prefix}is_latest = 1`;
}
