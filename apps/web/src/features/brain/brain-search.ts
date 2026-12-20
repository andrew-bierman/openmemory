import { parseFilterParam, parseTextParam } from "../memories/memories-search";

export type BrainSearch = {
  graphRelationship?: string;
  graphSearch?: string;
  graphType?: string;
};

export function validateBrainSearch(
  search: Record<string, unknown>,
): BrainSearch {
  return {
    graphRelationship: parseFilterParam(search.graphRelationship),
    graphSearch: parseTextParam(search.graphSearch),
    graphType: parseFilterParam(search.graphType),
  };
}
