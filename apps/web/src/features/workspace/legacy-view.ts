import { parseFilterParam, parseTextParam } from "../memories/memories-search";

/** `?view=` values used before the dashboard moved to real path routes. */
export const LEGACY_VIEWS = [
  "recall",
  "graph",
  "ingest",
  "lab",
  "mcp",
  "operations",
  "admin",
] as const;
export type LegacyView = (typeof LEGACY_VIEWS)[number];

export type LegacySearch = {
  graphRelationship?: string;
  graphSearch?: string;
  graphType?: string;
  memoryId?: string;
  view?: LegacyView;
};

function parseLegacyView(value: unknown): LegacyView | undefined {
  return LEGACY_VIEWS.find((view) => view === value);
}

export function validateLegacySearch(
  search: Record<string, unknown>,
): LegacySearch {
  return {
    graphRelationship: parseFilterParam(search.graphRelationship),
    graphSearch: parseTextParam(search.graphSearch),
    graphType: parseFilterParam(search.graphType),
    memoryId: parseTextParam(search.memoryId),
    view: parseLegacyView(search.view),
  };
}
