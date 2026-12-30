import type {
  createOpenMemoryClient,
  DreamRun,
  GraphEdge,
  GraphRelationshipDefinition,
  Memory,
  MemoryListStatus,
  MemoryPageQuery,
  OAuthClientRegistration,
  OAuthConnection,
  SearchTuning,
} from "@openmemory/client";

export type OpenMemoryApi = ReturnType<typeof createOpenMemoryClient>;
/**
 * Identity plus the active sandbox (`null` for Main). Every tenant query key
 * ends with it, so Main and sandbox caches never mix.
 */
export type QueryScope = readonly [
  { readonly dashboardScope: string; readonly sandbox: string | null },
];

/**
 * {@link QueryScope} plus the active lens (`null` for all memories). Reads that
 * go through a lens end with it, so two lenses never share a cache entry.
 */
export type ReadScope = readonly [
  QueryScope[0] & { readonly lens: string | null },
];

/**
 * True when a query key ends with `scope`. Placeholder data may only carry
 * over within one identity + sandbox, never across a sign-in or a switch, and
 * for a read scope never from another lens. A scope without a lens matches the
 * reads of every lens in that graph.
 */
export function isKeyInScope(
  key: readonly unknown[],
  scope: QueryScope | ReadScope,
) {
  const last = key.at(-1);
  if (typeof last !== "object" || last === null) {
    return false;
  }
  const [current] = scope;
  return (
    "dashboardScope" in last &&
    "sandbox" in last &&
    last.dashboardScope === current.dashboardScope &&
    last.sandbox === current.sandbox &&
    (!("lens" in current) || ("lens" in last && last.lens === current.lens))
  );
}

// Module-level fallbacks keep `query.data ?? EMPTY_*` referentially stable, so
// memos that depend on them do not recompute on every render.
export const EMPTY_MEMORIES: Memory[] = [];
export const EMPTY_GRAPH_EDGES: GraphEdge[] = [];
export const EMPTY_RELATIONSHIPS: GraphRelationshipDefinition[] = [];
export const EMPTY_OAUTH_CONNECTIONS: OAuthConnection[] = [];
export const EMPTY_OAUTH_CLIENTS: OAuthClientRegistration[] = [];
export const EMPTY_DREAM_RUNS: DreamRun[] = [];

export const sessionQueryKey = (apiBaseUrl: string) =>
  ["openmemory", "session", apiBaseUrl] as const;

export const workspaceKeys = {
  account: (scope: QueryScope) => ["openmemory", "account", ...scope] as const,
  /** Everything one metered recall sends. Keys hash `tuning` by value. */
  context: (
    scope: ReadScope,
    recallQuery: string | undefined,
    limit: number,
    includeHistorical: boolean,
    tuning: SearchTuning,
    asOf?: string,
  ) =>
    [
      "openmemory",
      "context",
      recallQuery,
      limit,
      includeHistorical,
      tuning,
      asOf ?? "",
      ...scope,
    ] as const,
  /** The newest `limit` runs, all of them or those made inside `lens`. */
  dreamRuns: (scope: QueryScope, lens: string | null, limit: number) =>
    ["openmemory", "dream-runs", lens, limit, ...scope] as const,
  /** Cursor pages of every visible edge (`useInfiniteQuery`). */
  graphEdgePages: (scope: QueryScope) =>
    ["openmemory", "graph-edges", "pages", ...scope] as const,
  graphRelationships: (scope: QueryScope) =>
    ["openmemory", "graph-relationships", ...scope] as const,
  graphStats: (scope: QueryScope) =>
    ["openmemory", "graph-stats", ...scope] as const,
  /** The saved lenses themselves; the same whichever lens is active. */
  lenses: (scope: QueryScope) => ["openmemory", "lenses", ...scope] as const,
  /** What unsaved `rules` (JSON) would show, with the hand picks of `lensId`. */
  lensPreview: (scope: QueryScope, lensId: string | undefined, rules: string) =>
    ["openmemory", "lens-preview", lensId, rules, ...scope] as const,
  lensHidden: (scope: ReadScope) =>
    ["openmemory", "lens-hidden", ...scope] as const,
  lensGraph: (scope: ReadScope) =>
    ["openmemory", "lens-graph", ...scope] as const,
  /**
   * Cursor pages for one server query (filters + sort, no cursor). Sits under
   * the `memories` prefix so memory mutations invalidate every list.
   */
  memoryPages: (scope: ReadScope, query: Omit<MemoryPageQuery, "cursor">) =>
    ["openmemory", "memories", "pages", query, ...scope] as const,
  /** `totalEstimate` per memory type, from `limit=1` pages. */
  memoryTypeCounts: (scope: QueryScope, status: MemoryListStatus) =>
    ["openmemory", "memories", "type-counts", status, ...scope] as const,
  /** Every forgotten memory id in the active graph (sandbox promote). */
  forgottenMemoryIds: (scope: QueryScope) =>
    ["openmemory", "memories", "forgotten-ids", ...scope] as const,
  /** Memories created since `sinceDay` (YYYY-MM-DD), newest first. */
  recentMemories: (scope: QueryScope, sinceDay: string) =>
    ["openmemory", "memories", "recent", sinceDay, ...scope] as const,
  memory: (scope: QueryScope, memoryId: string | undefined) =>
    ["openmemory", "memory", memoryId, ...scope] as const,
  neighbors: (scope: QueryScope, memoryId: string | undefined) =>
    ["openmemory", "neighbors", memoryId, ...scope] as const,
  oauthClients: (scope: QueryScope) =>
    ["openmemory", "oauth-clients", ...scope] as const,
  oauthConnections: (scope: QueryScope) =>
    ["openmemory", "oauth-connections", ...scope] as const,
  profile: (scope: ReadScope) => ["openmemory", "profile", ...scope] as const,
  readiness: (scope: QueryScope) =>
    ["openmemory", "readiness", ...scope] as const,
  // Snapshot and sandbox management always targets Main: pass `mainScope`.
  sandboxes: (scope: QueryScope) =>
    ["openmemory", "sandboxes", ...scope] as const,
  snapshots: (scope: QueryScope) =>
    ["openmemory", "snapshots", ...scope] as const,
  promotePreview: (
    scope: QueryScope,
    sandboxId: string,
    conflictPolicy: string,
  ) =>
    [
      "openmemory",
      "promote-preview",
      sandboxId,
      conflictPolicy,
      ...scope,
    ] as const,
  restorePreview: (scope: QueryScope, snapshotId: string) =>
    ["openmemory", "restore-preview", snapshotId, ...scope] as const,
};

/** Query-key prefixes grouped by the data a mutation can change. */
export const MEMORY_GRAPH_PREFIXES = [
  "account",
  "memories",
  "profile",
  "graph-stats",
  "graph-edges",
  "graph-relationships",
  "memory",
  "neighbors",
  "readiness",
  "context",
  "lenses",
  "lens-graph",
  "lens-hidden",
  "lens-preview",
  "dream-runs",
  "promote-preview",
  "restore-preview",
] as const;
/** The lenses themselves, and what is worked out from all of them. */
export const LENS_PREFIXES = [
  "lenses",
  "lens-preview",
  "restore-preview",
] as const;
/** Snapshot history and the sandbox registry. */
export const HISTORY_PREFIXES = [
  "snapshots",
  "sandboxes",
  "restore-preview",
] as const;
export const OAUTH_PREFIXES = [
  "oauth-connections",
  "oauth-clients",
  "account",
] as const;
export const ACCOUNT_PREFIXES = ["account", "session"] as const;
