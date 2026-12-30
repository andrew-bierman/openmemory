import { z } from "zod";

export const normalizeTenantId = (value: string) =>
  value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "-")
    .slice(0, 120);

export const PLAN_LIMITS = {
  free: {
    maxMemories: 250,
    maxMemoryChars: 8_000,
    maxSourceChars: 32_000,
    dailyWrites: 50,
    dailyRecalls: 100,
    dailyExports: 3,
    requestsPerMinute: 60,
    maxOAuthClients: 3,
    maxWorkspaceMembers: 3,
    maxPlugins: 2,
    maxSnapshots: 3,
    autoSnapshotRetention: 3,
    maxSandboxes: 1,
    allowAiRerank: false,
    allowAsyncIngestion: false,
  },
  pro: {
    maxMemories: 25_000,
    maxMemoryChars: 200_000,
    maxSourceChars: 500_000,
    dailyWrites: 5_000,
    dailyRecalls: 10_000,
    dailyExports: 100,
    requestsPerMinute: 600,
    maxOAuthClients: 50,
    maxWorkspaceMembers: 50,
    maxPlugins: 20,
    maxSnapshots: 50,
    autoSnapshotRetention: 20,
    maxSandboxes: 10,
    allowAiRerank: true,
    allowAsyncIngestion: true,
  },
} as const;

export type OpenMemoryPlan = keyof typeof PLAN_LIMITS;

/**
 * Snapshots are full graph exports stored in R2. `manual` snapshots count
 * against `maxSnapshots`; `auto` safety snapshots taken before destructive
 * operations are pruned oldest-first beyond `autoSnapshotRetention`.
 */
export const SNAPSHOT_REASONS = ["manual", "auto"] as const;
export type SnapshotReason = (typeof SNAPSHOT_REASONS)[number];

export const SnapshotCreateSchema = z.object({
  label: z.string().trim().min(1).max(120).optional(),
});

export const SnapshotRestoreSchema = z.object({
  confirmTenantId: z.string().min(1).max(256),
  preview: z.boolean().default(false),
  mode: z.enum(["replace", "merge"]).default("replace"),
  conflictPolicy: z
    .enum(["skip", "overwrite", "semantic_merge"])
    .default("skip"),
});

export const SandboxCreateSchema = z.object({
  name: z.string().trim().min(1).max(80),
});

export const SandboxPromoteSchema = z.object({
  preview: z.boolean().default(false),
  conflictPolicy: z
    .enum(["skip", "overwrite", "semantic_merge"])
    .default("skip"),
});

/** Header that routes a tenant API request to one of the caller's sandboxes. */
export const SANDBOX_HEADER = "x-openmemory-sandbox";
/** Query parameter equivalent of {@link SANDBOX_HEADER} for MCP URLs. */
export const SANDBOX_QUERY_PARAM = "sandbox";

const SANDBOX_ID_PATTERN = /^[a-z0-9]{12}$/;
/**
 * `~` never survives {@link normalizeTenantId}, so a derived sandbox tenant id
 * can never collide with a real user or header tenant id.
 */
const SANDBOX_TENANT_SEPARATOR = "~sbx-";

export const createSnapshotId = () => `snap_${crypto.randomUUID()}`;
export const isValidSnapshotId = (value: string) =>
  /^snap_[0-9a-f-]{36}$/.test(value);

export const createSandboxId = () =>
  crypto.randomUUID().replace(/-/g, "").slice(0, 12);

export const isValidSandboxId = (value: string) =>
  SANDBOX_ID_PATTERN.test(value);

export const sandboxTenantId = (parentTenantId: string, sandboxId: string) =>
  `${parentTenantId}${SANDBOX_TENANT_SEPARATOR}${sandboxId}`;

export const isSandboxTenantId = (tenantId: string) =>
  tenantId.includes(SANDBOX_TENANT_SEPARATOR);

export type PlanLimits = (typeof PLAN_LIMITS)[OpenMemoryPlan];

export type PlanUsageSnapshot = {
  activeMemories: number;
  dailyWrites: number;
  dailyRecalls: number;
  dailyExports: number;
  oauthClients?: number;
  workspaceMembers?: number;
  dayUtc: string;
  resetsAt: string;
};

/** Sort keys accepted by the paginated `GET /v1/memories` listing. */
export const MEMORY_LIST_SORTS = [
  "updated",
  "created",
  "signals",
  "type",
] as const;
export type MemoryListSort = (typeof MEMORY_LIST_SORTS)[number];

/**
 * Status filters for the paginated memory listing. `historical` is every
 * memory except forgotten ones (the legacy `includeHistorical=true` set);
 * `all` includes forgotten memories too.
 */
export const MEMORY_LIST_STATUSES = [
  "active",
  "superseded",
  "archived",
  "forgotten",
  "historical",
  "all",
] as const;
export type MemoryListStatus = (typeof MEMORY_LIST_STATUSES)[number];

export const MEMORY_LIST_ORDERS = ["asc", "desc"] as const;
export type MemoryListOrder = (typeof MEMORY_LIST_ORDERS)[number];

export const MEMORY_PAGE_DEFAULT_LIMIT = 50;
export const MEMORY_PAGE_MAX_LIMIT = 200;
export const MEMORY_SEARCH_MAX_CHARS = 500;
export const GRAPH_EDGE_PAGE_DEFAULT_LIMIT = 1000;
export const GRAPH_EDGE_PAGE_MAX_LIMIT = 5000;
export const GRAPH_NEIGHBOR_DEFAULT_LIMIT = 100;
export const GRAPH_NEIGHBOR_MAX_LIMIT = 500;
