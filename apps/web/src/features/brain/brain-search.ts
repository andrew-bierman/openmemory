import { parseFilterParam, parseTextParam } from "../memories/memories-search";

/** `graphLimit` value meaning "no render cap, load every page". */
export const GRAPH_NODE_CAP_ALL = "all";
export type GraphNodeCapParam = number | typeof GRAPH_NODE_CAP_ALL;

/**
 * Default render cap for the force graph. The Brain streams memory pages
 * until this many are loaded; users raise it (or pick "all") explicitly.
 * It bounds browser layout work, not the API: pages stay small (200 rows).
 */
export const DEFAULT_GRAPH_NODE_CAP = 5000;
export const GRAPH_NODE_CAP_OPTIONS: readonly GraphNodeCapParam[] = [
  250,
  500,
  1000,
  2500,
  5000,
  10_000,
  GRAPH_NODE_CAP_ALL,
];

export type BrainSearch = {
  graphLimit?: GraphNodeCapParam;
  graphRelationship?: string;
  graphSearch?: string;
  graphType?: string;
};

/** Positive integer or `"all"`; the default cap is left out of the URL. */
export function parseGraphLimitParam(
  value: unknown,
): GraphNodeCapParam | undefined {
  if (value === GRAPH_NODE_CAP_ALL) {
    return GRAPH_NODE_CAP_ALL;
  }
  const numeric =
    typeof value === "number"
      ? value
      : typeof value === "string" && /^\d+$/.test(value.trim())
        ? Number(value.trim())
        : Number.NaN;
  if (!Number.isSafeInteger(numeric) || numeric < 1) {
    return undefined;
  }
  return numeric === DEFAULT_GRAPH_NODE_CAP ? undefined : numeric;
}

/** The numeric render cap for a search (`Infinity` for "all"). */
export function resolveGraphNodeCap(limit: GraphNodeCapParam | undefined) {
  if (limit === GRAPH_NODE_CAP_ALL) {
    return Number.POSITIVE_INFINITY;
  }
  return limit ?? DEFAULT_GRAPH_NODE_CAP;
}

export function validateBrainSearch(
  search: Record<string, unknown>,
): BrainSearch {
  return {
    graphLimit: parseGraphLimitParam(search.graphLimit),
    graphRelationship: parseFilterParam(search.graphRelationship),
    graphSearch: parseTextParam(search.graphSearch),
    graphType: parseFilterParam(search.graphType),
  };
}
