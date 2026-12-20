export function clampPagination(
  value: number,
  fallback: number,
  min: number,
  max: number,
) {
  const normalized = Number.isFinite(value) ? Math.trunc(value) : fallback;
  return Math.max(min, Math.min(normalized, max));
}

export function parsePaginationParam(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
) {
  if (typeof value !== "string" || value.trim() === "") {
    return fallback;
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    return fallback;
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
