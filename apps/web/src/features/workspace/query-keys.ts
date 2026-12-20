import type {
  createOpenMemoryClient,
  DreamRun,
  GraphEdge,
  GraphRelationshipDefinition,
  Memory,
  OAuthClientRegistration,
  OAuthConnection,
} from "@openmemory/client";

export type OpenMemoryApi = ReturnType<typeof createOpenMemoryClient>;
export type QueryScope = readonly [{ readonly dashboardScope: string }];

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
  context: (
    scope: QueryScope,
    recallQuery: string | undefined,
    limit: number,
    includeHistorical: boolean,
  ) =>
    [
      "openmemory",
      "context",
      recallQuery,
      limit,
      includeHistorical,
      ...scope,
    ] as const,
  dreamRuns: (scope: QueryScope) =>
    ["openmemory", "dream-runs", ...scope] as const,
  graphEdges: (scope: QueryScope) =>
    ["openmemory", "graph-edges", ...scope] as const,
  graphRelationships: (scope: QueryScope) =>
    ["openmemory", "graph-relationships", ...scope] as const,
  graphStats: (scope: QueryScope) =>
    ["openmemory", "graph-stats", ...scope] as const,
  memories: (scope: QueryScope) =>
    ["openmemory", "memories", ...scope] as const,
  memory: (scope: QueryScope, memoryId: string | undefined) =>
    ["openmemory", "memory", memoryId, ...scope] as const,
  neighbors: (scope: QueryScope, memoryId: string | undefined) =>
    ["openmemory", "neighbors", memoryId, ...scope] as const,
  oauthClients: (scope: QueryScope) =>
    ["openmemory", "oauth-clients", ...scope] as const,
  oauthConnections: (scope: QueryScope) =>
    ["openmemory", "oauth-connections", ...scope] as const,
  profile: (scope: QueryScope) => ["openmemory", "profile", ...scope] as const,
  readiness: (scope: QueryScope) =>
    ["openmemory", "readiness", ...scope] as const,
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
  "dream-runs",
] as const;
export const OAUTH_PREFIXES = [
  "oauth-connections",
  "oauth-clients",
  "account",
] as const;
export const ACCOUNT_PREFIXES = ["account", "session"] as const;
