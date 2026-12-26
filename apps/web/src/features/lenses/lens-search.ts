import { LENS_QUERY_PARAM, LensIdSchema } from "@openmemory/core";

/** Search param that reads every workspace route through one lens. */
export const LENS_SEARCH_KEY = LENS_QUERY_PARAM;

export type LensSearch = {
  lens?: string;
};

/**
 * Accepts only well-formed lens ids. The router reads an unquoted `?lens=2026`
 * as a number and `?lens=true` as a boolean; both are valid ids.
 */
export function parseLensParam(value: unknown): string | undefined {
  const id =
    typeof value === "number" || typeof value === "boolean"
      ? String(value)
      : value;
  const parsed = LensIdSchema.safeParse(id);
  return parsed.success ? parsed.data : undefined;
}

export function validateLensSearch(
  search: Record<string, unknown>,
): LensSearch {
  const lens = parseLensParam(search[LENS_SEARCH_KEY]);
  return lens ? { lens } : {};
}
