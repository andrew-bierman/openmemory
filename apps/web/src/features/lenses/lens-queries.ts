import type { Lens } from "@openmemory/client";
import { useQuery } from "@tanstack/react-query";
import { LIVE_QUERY } from "../workspace/live-queries";
import { workspaceKeys } from "../workspace/query-keys";
import { useWorkspace } from "../workspace/workspace-context";

export const EMPTY_LENSES: Lens[] = [];

/** The most memories the API draws for one lens. */
const LENS_GRAPH_LIMIT = 500;

/** The saved lenses of the active graph. */
export function useLensesQuery() {
  const { api, canQueryTenant, queryScope } = useWorkspace();
  return useQuery({
    ...LIVE_QUERY,
    enabled: canQueryTenant,
    queryKey: workspaceKeys.lenses(queryScope),
    queryFn: async ({ signal }) => (await api.listLenses({ signal })).lenses,
  });
}

/**
 * The lens named in the URL, `null` until the list has loaded. `missing` is
 * true once the list loaded without it (deleted, or a stale link).
 */
export function useActiveLens() {
  const { lensId } = useWorkspace();
  const query = useLensesQuery();
  const lens = lensId
    ? (query.data?.find((item) => item.id === lensId) ?? null)
    : null;
  return {
    lens,
    lensId,
    isPending: lensId !== null && query.isPending,
    missing: lensId !== null && query.isSuccess && !lens,
  };
}

/** What the active lens shows, as a graph. */
export function useLensGraphQuery() {
  const { api, canQueryTenant, lensId, readScope } = useWorkspace();
  return useQuery({
    ...LIVE_QUERY,
    enabled: canQueryTenant && lensId !== null,
    queryKey: workspaceKeys.lensGraph(readScope),
    queryFn: ({ signal }) =>
      api.getLensGraph(lensId ?? "", { limit: LENS_GRAPH_LIMIT }, { signal }),
  });
}
