import { treaty } from "@elysia/eden";

export type Memory = {
  id: string;
  content: string;
  tags: string[];
  entityIds: string[];
  type: string;
  status: string;
  isLatest: boolean;
  validFrom?: string;
  validUntil?: string;
  supersededAt?: string;
  accessCount?: number;
  lastAccessedAt?: string;
  utilityQ?: number;
  createdAt: string;
  updatedAt: string;
};

export type Profile = {
  summary: string;
};

export type ContextResult = {
  context: string;
  memories: SearchResult[];
  /** Whether AI reordered the memories. Older servers leave it out. */
  rerank?: {
    applied: boolean;
    attempted: boolean;
    candidateCount: number;
    model?: string;
    reason?: string;
  };
};

export type SearchTuning = {
  semanticWeight?: number;
  keywordWeight?: number;
  graphWeight?: number;
  hopDepth?: number;
  decayModel?: "fademem" | "act_r" | "none";
  decayHalfLifeDays?: number;
};

export type SearchBreakdown = {
  vector: number;
  bm25: number;
  ppr: number;
  directRelevance: number;
  relevance: number;
  freshness: number;
  activation: number;
  utilityQ: number;
  prior: number;
};

export type SearchResult = Memory & {
  reason: "semantic" | "keyword" | "graph";
  score: number;
  breakdown?: SearchBreakdown;
};

export type GraphEdge = {
  sourceId: string;
  targetId: string;
  relationship: string;
  weight: number;
  metadata: Record<string, unknown>;
  createdAt?: string;
  updatedAt?: string;
};

export type BulkGraphEdgesResult = {
  added: GraphEdge[];
  skippedMissing: number;
};

export type GraphRelationshipDefinition = {
  relationship: string;
  category: string;
  direction: "forward" | "reverse" | "bidirectional";
  label: string;
  defaultWeight: number;
  description: string;
};

export type GraphStats = {
  totalMemories: number;
  activeMemories: number;
  historicalMemories: number;
  forgottenMemories: number;
  totalEdges: number;
  relationshipCount: number;
  relationshipDistribution: Array<{
    relationship: string;
    label: string;
    category: string;
    count: number;
    averageWeight: number;
  }>;
  graphDensity: number;
  entityCount: number;
  tagCount: number;
  generatedAt: string;
};

export type OAuthConnection = {
  clientId: string;
  name: string;
  scopes: string[];
  redirectUris: string[];
  disabled: boolean;
  createdAt?: string;
  updatedAt?: string;
};

export type OAuthClientRegistration = {
  clientId: string;
  name: string;
  redirectUris: string[];
  tokenEndpointAuthMethod: string;
  grantTypes: string[];
  responseTypes: string[];
  scopes: string[];
  public: boolean;
  disabled: boolean;
  requirePKCE: boolean;
  createdAt?: string;
  updatedAt?: string;
};

export type CreateOAuthClientInput = {
  name?: string;
  redirectUris: string[];
  scopes?: string[];
};

export type OpenMemoryPlan = "free" | "pro";

export type PlanLimits = {
  maxMemories: number;
  maxMemoryChars: number;
  maxSourceChars: number;
  dailyWrites: number;
  dailyRecalls: number;
  dailyExports: number;
  requestsPerMinute: number;
  maxOAuthClients: number;
  maxWorkspaceMembers: number;
  maxPlugins?: number;
  maxSnapshots?: number;
  autoSnapshotRetention?: number;
  maxSandboxes?: number;
  allowAiRerank: boolean;
  allowAsyncIngestion: boolean;
};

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

export type Account = {
  user: {
    id: string;
    email: string;
    name: string;
  };
  workspace: {
    id: string;
    name: string;
    plan?: OpenMemoryPlan;
    tenantId: string;
    ownerUserId: string;
    createdAt: string;
    updatedAt: string;
  };
  plan?: OpenMemoryPlan;
  limits?: PlanLimits;
  usage?: PlanUsageSnapshot;
  limitRequestUrl?: string;
  members: WorkspaceMember[];
};

export type WorkspaceMember = {
  id: string;
  email: string;
  role: "owner" | "admin" | "member";
  status: "active" | "invited";
  userId?: string;
  createdAt: string;
  updatedAt: string;
};

export type TeamWorkspace = {
  id: string;
  name: string;
  ownerUserId: string;
  memberId: string;
  role: "owner" | "admin" | "member";
};
export type TeamMember = {
  id: string;
  userId: string | null;
  name: string | null;
  email?: string;
  role: "owner" | "admin" | "member";
  status: string;
  acceptedAt: number | null;
};
export type TeamInvitation = {
  invitationId: string;
  token: string;
  expiresAt: string;
};
export type SharedMemory = {
  shareId: string;
  workspaceId: string;
  ownerUserId: string;
  memoryId: string;
  content: string;
  type: string;
  tags: string[];
};
export type SharedMemoryPage = {
  items: SharedMemory[];
  nextCursor?: string;
  ranking: "page-local";
};

export type SessionUser = {
  id: string;
  email: string;
  name?: string;
  image?: string | null;
};

export type OperatorAuthMethod =
  "cloudflare_access" | "operator_secret" | "local_dev";
export type OperatorSession = {
  actorEmail: string;
  authMethod: OperatorAuthMethod;
  configuredMethods: { cloudflareAccess: boolean; operatorSecret: boolean };
};
export type OperatorTenant = {
  workspaceId: string;
  workspaceName: string;
  ownerUserId: string;
  ownerEmail: string;
  ownerName: string;
  ownerImage: string | null;
  /** Plan stored on the workspace row. */
  plan: OpenMemoryPlan;
  /** Stored plan combined with the OPENMEMORY_PRO_EMAILS allowlist. */
  effectivePlan: OpenMemoryPlan;
  proViaAllowlist: boolean;
  memberCount: number;
  createdAt: string | null;
  updatedAt: string | null;
};
export type OperatorTenantQuery = {
  q?: string;
  /** Filters on the effective plan. */
  plan?: OpenMemoryPlan;
  limit?: number;
  offset?: number;
};
export type OperatorTenantPage = {
  tenants: OperatorTenant[];
  total: number;
  limit: number;
  offset: number;
};
export type OperatorPlanUpdateInput = {
  plan: OpenMemoryPlan;
  reason?: string;
};
export type OperatorPlanUpdateResult = {
  ok: true;
  workspaceId: string;
  previousPlan: OpenMemoryPlan;
  plan: OpenMemoryPlan;
  effectivePlan: OpenMemoryPlan;
  proViaAllowlist: boolean;
  changed: boolean;
  updatedAt: string | null;
};
export type OperatorQuotaMetric =
  "activeMemories" | "dailyWrites" | "dailyRecalls" | "dailyExports";
export type OperatorQuotaUsage = {
  used: number;
  limit: number;
  /** `used / limit`, rounded to three decimals. */
  ratio: number;
  exceeded: boolean;
};
export type OperatorTenantUsage = {
  workspaceId: string;
  tenantId: string;
  plan: OpenMemoryPlan;
  effectivePlan: OpenMemoryPlan;
  proViaAllowlist: boolean;
  /** Usage against the effective plan's limits. */
  quota: Record<OperatorQuotaMetric, OperatorQuotaUsage>;
  overQuota: OperatorQuotaMetric[];
  dayUtc: string;
  resetsAt: string;
  /** Vectorize drift, checked on a sample of at most 25 ids per side. */
  semanticIndex: {
    status: "current" | "needs_repair" | "unchecked" | "unconfigured";
    configured: boolean;
    expectedVectors: number;
    staleVectorCandidates: number;
    checkedVectorSample: number;
    missingVectors: number;
    staleVectors: number;
    repairRecommended: boolean;
  };
};
export type OperatorAuditEntry = {
  id: string;
  workspaceId: string;
  workspaceName: string | null;
  subjectUserId: string | null;
  action: string;
  fromPlan: OpenMemoryPlan | null;
  toPlan: OpenMemoryPlan | null;
  actorEmail: string | null;
  reason: string | null;
  createdAt: string | null;
};
export type OperatorAuditPage = {
  entries: OperatorAuditEntry[];
  limit: number;
};

export type GraphExportResult = {
  key: string;
  bytes: number;
  memoryCount: number;
  edgeCount: number;
  writtenToR2: boolean;
};

export type GraphImportResult = {
  tenantId: string;
  mode: "replace" | "merge";
  version: 1;
  memoriesImported: number;
  edgesImported: number;
  activeMemoriesIndexed: number;
  memoriesSkipped?: number;
  memoriesOverwritten?: number;
  memoriesMerged?: number;
  merged?: {
    memoriesSkipped: number;
    memoriesOverwritten: number;
    memoriesMerged?: number;
  };
  replaced?: {
    memoriesDeleted: number;
    edgesDeleted: number;
    tagsDeleted: number;
    entitiesDeleted: number;
    ingestionJobsDeleted: number;
    vectorIndex: {
      attempted: number;
      deleted: number;
      vectorizeConfigured: boolean;
    };
    purgedAt: string;
  };
  importedAt: string;
};

export type GraphImportPreviewResult = {
  tenantId: string;
  mode: "replace" | "merge";
  conflictPolicy: "skip" | "overwrite" | "semantic_merge";
  version: 1;
  previewedAt: string;
  incoming: {
    memories: number;
    edges: number;
  };
  existing: {
    memories: number;
    edges: number;
    tags: number;
    entities: number;
    ingestionJobs: number;
  };
  impact: {
    memoriesImported: number;
    memoriesSkipped: number;
    memoriesOverwritten?: number;
    memoriesMerged?: number;
    edgesImported: number;
    wouldDelete: {
      memories: number;
      edges: number;
      tags: number;
      entities: number;
      ingestionJobs: number;
    };
    wouldReplace: boolean;
  };
  conflicts: {
    duplicateMemoryIds: string[];
    duplicateMemoryIdsTruncated: boolean;
    changedMemoryIds: string[];
    changedMemoryIdsTruncated: boolean;
    unchangedMemoryIds: string[];
    unchangedMemoryIdsTruncated: boolean;
    fieldConflicts: Array<{
      id: string;
      fields: string[];
    }>;
    fieldConflictsTruncated: boolean;
  };
  candidates: {
    newMemoryIds: string[];
    newMemoryIdsTruncated: boolean;
  };
};

export type IndexRepairResult = {
  attempted: number;
  expectedVectors: number;
  indexed?: number;
  failed?: number;
  skipped?: number;
  errorSample?: Array<{ vectorId: string; error: string }>;
  purgeableMemories: number;
  semanticIndex: SemanticIndexDiagnostic;
  staleVectors: {
    attempted: number;
    deleted: number;
    vectorizeConfigured: boolean;
  };
  tenantId: string;
  vectorizeConfigured: boolean;
};

export type SemanticIndexDiagnostic = {
  configured: boolean;
  workersAiConfigured: boolean;
  vectorizeConfigured: boolean;
  expectedVectors: number;
  staleVectorCandidates: number;
  checkedVectorSample: number;
  missingVectorSample: string[];
  staleVectorSample: string[];
  repairRecommended: boolean;
  status: "current" | "needs_repair" | "unchecked" | "unconfigured";
};

export type RerankReadiness = {
  configured: boolean;
  workersAiConfigured: boolean;
  model?: string;
  timeoutMs: number;
  status: "enabled" | "disabled" | "misconfigured";
};

export type TenantExportCleanupResult = {
  r2Configured: boolean;
  prefix: string;
  attempted: number;
  deleted: number;
  failed: number;
  error?: string;
};

export type TenantPurgeResult = {
  tenantId: string;
  memoriesDeleted: number;
  edgesDeleted: number;
  tagsDeleted: number;
  entitiesDeleted: number;
  ingestionJobsDeleted: number;
  vectorIndex: {
    attempted: number;
    deleted: number;
    vectorizeConfigured: boolean;
  };
  exports: TenantExportCleanupResult;
  purgedAt: string;
};

export type AccountDeletionResult = {
  userId: string;
  email: string;
  tenantId: string;
  controlPlane: {
    oauthAccessTokensDeleted: number;
    oauthRefreshTokensDeleted: number;
    oauthConsentsDeleted: number;
    oauthClientsDeleted: number;
    sessionsDeleted: number;
    authAccountsDeleted: number;
    ownedWorkspacesDeleted: number;
    workspaceMembershipsDeleted: number;
    userDeleted: boolean;
  };
  graph: {
    memoriesDeleted: number;
    edgesDeleted: number;
    tagsDeleted: number;
    entitiesDeleted: number;
    ingestionJobsDeleted: number;
    vectorIndex: {
      attempted: number;
      deleted: number;
      vectorizeConfigured: boolean;
    };
    exports: TenantExportCleanupResult;
    purgedAt: string;
  };
  deletedAt: string;
};

export type ReadinessSnapshot = {
  service: "openmemory-api";
  generatedAt: string;
  tenant: {
    id: string;
    source: "session" | "oauth-bearer" | "local-header";
    localDevelopment: boolean;
  };
  graph: {
    activeMemories: number;
    totalMemories: number;
    totalEdges: number;
    relationshipTypes: number;
    graphDensity: number;
    entityCount: number;
    tagCount: number;
  };
  relationships: {
    catalogSize: number;
    top: GraphStats["relationshipDistribution"];
  };
  bindings: Record<
    | "authDb"
    | "durableObjects"
    | "vectorize"
    | "workersAi"
    | "r2Exports"
    | "analytics"
    | "memoryExtractionQueue"
    | "memoryExtractionWorkflow"
    | "sourceIngestionQueue"
    | "sourceIngestionWorkflow",
    boolean
  >;
  auth: {
    mode: "session" | "oauth-bearer" | "local-development-header";
    betterAuthUrl: string;
    socialProviders: Record<
      "github" | "google",
      {
        configured: boolean;
        hasClientId: boolean;
        hasClientSecret: boolean;
        status: "ready" | "missing" | "partial";
      }
    >;
  };
  mcp: {
    endpoint: string;
    authorizationServer: string;
    protectedResource: string;
    tools: Array<
      | "remember"
      | "recall"
      | "profile"
      | "forget"
      | "shared_workspaces"
      | "shared_list"
      | "shared_read"
      | "shared_search"
    >;
  };
  rateLimit: {
    enabled: boolean;
    limitPerMinute: number;
  };
  plan?: OpenMemoryPlan;
  limits?: PlanLimits;
  usage?: PlanUsageSnapshot;
  limitRequestUrl?: string;
  exports: {
    r2Configured: boolean;
  };
  semanticIndex: SemanticIndexDiagnostic;
  rerank: RerankReadiness;
  warnings: string[];
};

export type CreateMemoryInput = {
  content: string;
  tags?: string[];
  type?: string;
  source?: string;
  validFrom?: string;
  validUntil?: string;
};

export type BulkForgetInput = {
  ids: string[];
  reason?: string;
};

export type BulkForgetResult = {
  forgotten: string[];
  alreadyForgotten: string[];
  notFound: string[];
  vectorIndex: {
    attempted: number;
    deleted: number;
    vectorizeConfigured: boolean;
  };
  safetySnapshot: SafetySnapshotOutcome;
};

export type MemoryFeedbackInput = {
  helpful: boolean;
  weight?: number;
};

export type SearchOptions = {
  limit?: number;
  tags?: string[];
  includeHistorical?: boolean;
  includeForgotten?: boolean;
  asOf?: string;
  /** Read through a lens; see `saveLens`. */
  lens?: string;
  explain?: boolean;
  tuning?: SearchTuning;
};

export type IngestResult = {
  memory: Memory;
  edges: GraphEdge[];
};

export type SourceIngestInput = CreateMemoryInput & {
  conversationId?: string;
  title?: string;
  metadata?: Record<string, unknown>;
  chunkSize?: number;
  overlap?: number;
};

export type ConversationMessageInput = {
  role: "system" | "developer" | "user" | "assistant" | "tool";
  content: string;
  name?: string;
  timestamp?: string;
};

export type ConversationIngestInput = {
  conversationId: string;
  source?: string;
  title?: string;
  tags?: string[];
  metadata?: Record<string, unknown>;
  messages: ConversationMessageInput[];
  chunkSize?: number;
  overlap?: number;
};

export type SourceIngestResult = {
  sourceId: string;
  chunkCount: number;
  memories: Memory[];
  edges: GraphEdge[];
};

export type DreamProposalKind =
  | "link_memories"
  | "merge_duplicate"
  | "supersede_outdated"
  | "distill_procedure";

export type DreamProposalStatus =
  "pending" | "applied" | "rejected" | "reverted";

export type DreamRunStatus =
  "pending" | "applied" | "partial" | "rejected" | "reverted";

export type DreamProposalOrigin = "deterministic" | "workers_ai";

type DreamProposalBase = {
  id: string;
  runId: string;
  status: DreamProposalStatus;
  origin: DreamProposalOrigin;
  confidence: number;
  summary: string;
  rollback?: Record<string, unknown>;
  createdAt: string;
  appliedAt?: string;
  revertedAt?: string;
};

export type DreamProposal =
  | (DreamProposalBase & {
      kind: "link_memories";
      payload: {
        sourceId: string;
        targetId: string;
        relationship: string;
        weight: number;
        rationale: string;
      };
    })
  | (DreamProposalBase & {
      kind: "merge_duplicate";
      payload: {
        keepId: string;
        duplicateId: string;
        mergedTags: string[];
        mergedEntityIds: string[];
        similarity?: number;
        rationale: string;
      };
    })
  | (DreamProposalBase & {
      kind: "supersede_outdated";
      payload: {
        newerId: string;
        outdatedId: string;
        rationale: string;
      };
    })
  | (DreamProposalBase & {
      kind: "distill_procedure";
      payload: {
        sourceIds: string[];
        content: string;
        tags: string[];
        importance: number;
        confidence: number;
        rationale: string;
      };
    });

export type DreamRun = {
  id: string;
  status: DreamRunStatus;
  useAi: boolean;
  aiUsed: boolean;
  aiModel?: string;
  aiFallbackReason?: string;
  /** The lens the run read, and the only one its results show in. */
  lens?: string;
  /** Applying it only adds edges and distilled memories. */
  nonDestructive?: boolean;
  analyzedMemoryCount: number;
  proposals: DreamProposal[];
  summary: {
    total: number;
    pending: number;
    applied: number;
    rejected: number;
    reverted: number;
  };
  createdAt: string;
  appliedAt?: string;
  revertedAt?: string;
};

export type GraphRevision = {
  id: number;
  cause:
    | "supersede"
    | "edge_update"
    | "import_overwrite"
    | "import_semantic_merge"
    | "import_edge"
    | "dream_apply"
    | "dream_revert";
  /** The dream proposal or newer memory that caused the change. */
  refId?: string;
  archivedAt: string;
} & ({ kind: "memory"; record: Memory } | { kind: "edge"; record: GraphEdge });

export type MemoryHistory = {
  /** The row recall reads now. */
  current: Memory;
  /** The record as first stored, without tags added by background extraction. */
  raw: Memory;
  revisions: GraphRevision[];
  truncated: boolean;
};

export type LensInput = {
  name?: string;
  description?: string;
  /** `any` (default): the rules select. `assigned`: only assigned memories. */
  match?: "any" | "assigned";
  includeTags?: string[];
  excludeTags?: string[];
  types?: Memory["type"][];
  /** Hide memories that dreaming found redundant. */
  consolidated?: boolean;
};

export type Lens = LensInput & {
  id: string;
  createdAt: string;
  updatedAt: string;
};

export type LensAssignmentInput = {
  include?: string[];
  exclude?: string[];
  clear?: string[];
};

export type LensPreviewInput = LensInput & {
  /** The saved lens these rules edit, so that its assignments count. */
  id?: string;
};

export type LensPreview = {
  /** Active memories the lens would show. */
  total: number;
  /** Up to ten of them, last updated first. */
  sample: Memory[];
};

export type LensHidden = {
  items: Array<{
    memory: Memory;
    /** The memory the lens shows instead. */
    standIn: Memory;
    reason: "duplicate" | "outdated" | "distilled";
  }>;
  truncated: boolean;
};

export type LensGraph = {
  lens: Lens;
  memories: Memory[];
  edges: GraphEdge[];
  truncated: boolean;
};

export type DreamAnalyzeInput = {
  useAi?: boolean;
  maxMemories?: number;
  maxProposals?: number;
  /** Read and link only the memories of this lens. Always non-destructive. */
  lens?: string;
  /** Leave every stored memory as it is. Default `true` with a lens. */
  nonDestructive?: boolean;
};

export type DreamApplyInput = {
  proposalIds?: string[];
};

export type DreamApplyResult = {
  run: DreamRun;
  appliedProposalIds: string[];
  createdMemoryIds: string[];
  supersededMemoryIds: string[];
  updatedMemoryIds: string[];
};

export type DreamRevertResult = {
  run: DreamRun;
  revertedProposalIds: string[];
  restoredMemoryIds: string[];
  deletedMemoryIds: string[];
  updatedMemoryIds: string[];
};

export type PluginHook = "on_remember" | "on_recall" | "on_dream";
export type PluginRuntime = "webhook" | "dynamic_worker";
export type PluginOutcomeStatus =
  "ok" | "error" | "timeout" | "invalid_output" | "blocked" | "unconfigured";

/** Plugin as returned by the API. The signing secret is never included. */
export type Plugin = {
  id: string;
  name: string;
  description?: string;
  runtime: PluginRuntime;
  endpointUrl?: string;
  workerScript?: string;
  hooks: PluginHook[];
  enabled: boolean;
  hasSigningSecret: boolean;
  /** Last four characters of the signing secret. */
  secretHint?: string;
  timeoutMs: number;
  lastInvokedAt?: string;
  lastStatus?: PluginOutcomeStatus;
  lastError?: string;
  /** Consecutive failures; past 10 the plugin is auto-disabled. */
  failureCount: number;
  sdkVersion: string;
  createdAt: string;
  updatedAt: string;
};

/** Returned by create/update; `signingSecret` appears only when generated. */
export type PluginWithSecret = Plugin & { signingSecret?: string };

export type PluginList = {
  sdkVersion: string;
  plan: OpenMemoryPlan;
  limit: number;
  dynamicWorkerDispatcher: boolean;
  /**
   * Tenant-scoped prefix for `dynamic_worker` scripts. Upload the Worker as
   * `${workerScriptPrefix}${workerScript}`.
   */
  workerScriptPrefix?: string;
  plugins: Plugin[];
};

export type CreatePluginInput = {
  name: string;
  description?: string;
  runtime: PluginRuntime;
  /** Required for `webhook`; must be a public `https:` URL. */
  endpointUrl?: string;
  /**
   * Required for `dynamic_worker`: 1-40 lowercase letters, digits, `-` or
   * `_`. Dispatched as `${PluginList.workerScriptPrefix}${workerScript}`.
   */
  workerScript?: string;
  hooks: PluginHook[];
  enabled?: boolean;
  /** 100-3000 ms; defaults to 2000. */
  timeoutMs?: number;
  /** Bring your own secret (>= 32 chars); otherwise one is generated once. */
  signingSecret?: string;
};

export type UpdatePluginInput = {
  name?: string;
  description?: string | null;
  runtime?: PluginRuntime;
  endpointUrl?: string | null;
  workerScript?: string | null;
  hooks?: PluginHook[];
  /** `true` re-enables a plugin (also after the circuit breaker opens) and resets `failureCount`. */
  enabled?: boolean;
  timeoutMs?: number;
  signingSecret?: string;
  /** Generate a new secret; it is returned once in the response. */
  rotateSigningSecret?: boolean;
};

export type TestPluginInput = {
  hook?: PluginHook;
  /** Optional overrides, e.g. `{ content, tags }` or `{ query }`. */
  sample?: Record<string, unknown>;
};

export type PluginTestResult = {
  ok: boolean;
  pluginId: string;
  hook: PluginHook;
  status: PluginOutcomeStatus;
  latencyMs: number;
  httpStatus?: number;
  output: Record<string, unknown> | null;
  truncated?: boolean;
  error: string | null;
};

export type PluginDeleteResult = { deleted: true; id: string };

export type SnapshotReason = "manual" | "auto";

export type Snapshot = {
  id: string;
  label: string | null;
  reason: SnapshotReason;
  /** Operation that triggered an automatic snapshot, e.g. `import_replace`. */
  trigger: string | null;
  memoryCount: number;
  edgeCount: number;
  bytes: number;
  createdAt: string;
};

export type SnapshotList = {
  snapshots: Snapshot[];
  limits: { maxSnapshots: number; autoSnapshotRetention: number };
  usage: { manual: number; auto: number };
  storageConfigured: boolean;
};

/** Outcome of the automatic snapshot taken before a destructive operation. */
export type SafetySnapshotOutcome =
  | { status: "created" | "reused"; snapshotId: string; createdAt: string }
  | {
      status: "skipped";
      reason: "sandbox" | "empty_graph" | "nothing_to_forget";
    }
  | {
      status: "failed";
      warning:
        | "snapshot_storage_unavailable"
        | "snapshot_write_failed"
        | "snapshot_timeout"
        | "snapshot_not_restorable";
    };

/**
 * Plugin changes made (or planned) by a replace restore. `null` for merge
 * restores and for snapshots taken before plugin config was recorded.
 */
export type SnapshotPluginRestorePlan = {
  restored: string[];
  /** Plugins registered after the snapshot; disabled, not deleted. */
  disabled: string[];
  unchanged: string[];
  /** Deleted since the snapshot; not recreated because secrets are gone. */
  pluginsNotRestored: Array<{ id: string; name: string }>;
} | null;

/**
 * Lenses a replace restore adds back because they no longer exist. Lenses that
 * do exist are left alone. Both lists are empty for a merge restore.
 */
export type SnapshotLensRestorePlan = {
  lensesRestored: Array<{ id: string; name: string }>;
  /** Left out because the account is at the lens limit. */
  lensesNotRestored: Array<{ id: string; name: string }>;
};

export type GraphImportConflictPolicy = "skip" | "overwrite" | "semantic_merge";

export type RestoreSnapshotInput = {
  confirmTenantId: string;
  /** Return the import preview without changing the graph. */
  preview?: boolean;
  mode?: "replace" | "merge";
  conflictPolicy?: GraphImportConflictPolicy;
};

export type SnapshotRestorePreview = GraphImportPreviewResult &
  SnapshotLensRestorePlan & {
    snapshot: Snapshot;
    preview: true;
    plugins: SnapshotPluginRestorePlan;
    pluginsNotRestored: Array<{ id: string; name: string }>;
  };

export type SnapshotRestoreResult = GraphImportResult &
  SnapshotLensRestorePlan & {
    snapshot: Snapshot;
    safetySnapshot?: SafetySnapshotOutcome;
    plugins: SnapshotPluginRestorePlan;
    pluginsNotRestored: Array<{ id: string; name: string }>;
  };

export type Sandbox = {
  id: string;
  name: string;
  /** Derived tenant id that owns the sandbox graph. */
  tenantId: string;
  seededMemoryCount: number;
  seededEdgeCount: number;
  /** Parent graph `exportedAt` the sandbox was seeded from; promote sends only later changes. */
  forkedAt: string | null;
  createdAt: string;
};

export type SandboxList = {
  sandboxes: Sandbox[];
  limits: { maxSandboxes: number };
};

export type CreatedSandbox = Sandbox & {
  semanticIndex: {
    indexed: number;
    pending: number;
    /** Present when `pending > 0`: run index repair with the sandbox header. */
    repair?: {
      method: "POST";
      path: "/v1/index/repair";
      headers: Record<string, string>;
    };
  };
};

export type SandboxDeleteResult = {
  deleted: true;
  id: string;
  memoriesDeleted: number;
  edgesDeleted: number;
};

export type PromoteSandboxInput = {
  preview?: boolean;
  conflictPolicy?: GraphImportConflictPolicy;
};

export type SandboxPromotePreview = Omit<
  GraphImportPreviewResult,
  "tenantId"
> & {
  sandbox: Sandbox;
  preview: true;
};

export type SandboxPromoteResult = GraphImportResult & {
  sandbox: Sandbox;
  safetySnapshot: SafetySnapshotOutcome;
};

export type OpenMemoryClientOptions = {
  tenantId?: string;
  token?: string;
  fetch?: typeof fetch;
  credentials?: RequestCredentials;
  /** Break-glass operator secret sent only on `/v1/operator/*` requests. */
  operatorSecret?: string;
  /**
   * Sandbox id from `createSandbox`. Every tenant memory request then reads
   * and writes that sandbox instead of the main graph.
   */
  sandbox?: string;
};

/** Header that routes tenant requests to a sandbox. */
export const SANDBOX_HEADER = "x-openmemory-sandbox";

/** Per-call options for read requests; `signal` cancels the underlying fetch. */
export type MemoryListSort = "updated" | "created" | "signals" | "type";
/**
 * `historical` = every memory except forgotten ones (the legacy
 * `includeHistorical=true` set). `all` also includes forgotten memories.
 */
export type MemoryListStatus =
  "active" | "superseded" | "archived" | "forgotten" | "historical" | "all";

export type MemoryPageQuery = {
  /** Opaque cursor from the previous page's `nextCursor`. */
  cursor?: string;
  /** Page size; default 50, values above 200 are clamped to 200. */
  limit?: number;
  /** Case-insensitive substring search over content, tags and title. */
  q?: string;
  /** One of the core memory types, e.g. `fact` or `decision`. */
  type?: string;
  /** Defaults to `active`. */
  status?: MemoryListStatus;
  /** Defaults to `updated`. */
  sort?: MemoryListSort;
  /** Defaults to `desc`. */
  order?: "asc" | "desc";
  /** Exact tag match. */
  tag?: string;
  /** List only what this lens shows; see `saveLens`. */
  lens?: string;
};

export type MemoryPage = {
  items: Memory[];
  /** Pass back as `cursor` for the next page; `null` on the last page. */
  nextCursor: string | null;
  /**
   * Matching memory count, returned on the first page only. Counting stops
   * at 10,000; `totalIsLowerBound` is true when there are more.
   */
  totalEstimate?: number;
  totalIsLowerBound?: boolean;
};

export type GraphEdgePageQuery = {
  cursor?: string;
  /** Page size; default 1000, values above 5000 are clamped. */
  limit?: number;
  includeHistorical?: boolean;
};

export type GraphEdgePage = {
  items: GraphEdge[];
  nextCursor: string | null;
  /** First page only; capped at 10,000 like {@link MemoryPage}. */
  totalEstimate?: number;
  totalIsLowerBound?: boolean;
};

export type GraphNeighborPage = {
  items: GraphEdge[];
  /** True when the memory has more edges than `limit`. */
  truncated: boolean;
};

export type RequestOptions = {
  signal?: AbortSignal;
};

type EdenRequestOptions = {
  query?: Record<string, string>;
  fetch?: RequestInit;
};

/** Eden puts path params in the URL as they are, and imported ids can hold any character. */
function pathParam<K extends string>(name: K, value: string) {
  return { [name]: encodeURIComponent(value) } as Record<K, string>;
}

function idParam(id: string) {
  return pathParam("id", id);
}

function edenOptions(
  requestOptions?: RequestOptions,
  query?: Record<string, string>,
): EdenRequestOptions | undefined {
  const signal = requestOptions?.signal;
  if (!signal && !query) {
    return undefined;
  }
  return {
    ...(query ? { query } : {}),
    ...(signal ? { fetch: { signal } } : {}),
  };
}

export class OpenMemoryApiError extends Error {
  public readonly code?: string;
  public readonly limitRequestUrl?: string;

  constructor(
    message: string,
    public readonly status: number,
    details?: { code?: string; limitRequestUrl?: string },
  ) {
    super(message);
    this.code = details?.code;
    this.limitRequestUrl = details?.limitRequestUrl;
  }
}

export function createOpenMemoryClient(
  baseUrl: string,
  options: OpenMemoryClientOptions,
) {
  const requestHeaders = {
    ...(options.tenantId ? { "x-openmemory-user-id": options.tenantId } : {}),
    ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
    ...(options.sandbox ? { [SANDBOX_HEADER]: options.sandbox } : {}),
  };
  const credentialedFetch = Object.assign(
    (
      input: Parameters<typeof fetch>[0],
      init?: Parameters<typeof fetch>[1],
    ) => {
      const fetcher = options.fetch ?? fetch;
      return fetcher(input, {
        ...init,
        credentials: options.credentials ?? "include",
      });
    },
    { preconnect: fetch.preconnect },
  );
  const client = treaty(baseUrl, {
    fetcher: credentialedFetch,
    headers: requestHeaders,
    parseDate: false,
  }) as unknown as EdenClient;

  async function teamRequest<T>(
    path: string,
    method = "GET",
    body?: unknown,
    extraHeaders: Record<string, string> = {},
    requestOptions?: RequestOptions,
  ): Promise<T> {
    const hasBody = body !== undefined;
    const headers = {
      ...(hasBody ? { "content-type": "application/json" } : {}),
      ...extraHeaders,
    };
    const response = await credentialedFetch(new URL(path, baseUrl), {
      method,
      ...(Object.keys(headers).length ? { headers } : {}),
      cache: "no-store",
      ...(hasBody ? { body: JSON.stringify(body) } : {}),
      ...(requestOptions?.signal ? { signal: requestOptions.signal } : {}),
    });
    const rawText = await response.text();
    let data: unknown;
    let parsedJson = false;
    if (rawText.trim().length > 0) {
      try {
        data = JSON.parse(rawText);
        parsedJson = true;
      } catch {
        data = undefined;
      }
    }
    if (!response.ok) {
      const details = extractApiErrorDetails(data);
      const fallbackMessage =
        typeof data === "object" &&
        data !== null &&
        "error" in data &&
        typeof data.error === "string"
          ? data.error
          : `Team request failed (${response.status})`;
      throw new OpenMemoryApiError(
        details.message ?? fallbackMessage,
        response.status,
        details,
      );
    }
    if (!parsedJson) {
      if (rawText.trim().length === 0) {
        return undefined as T;
      }
      throw new OpenMemoryApiError(
        `Unexpected non-JSON response (${response.status})`,
        response.status,
      );
    }
    return data as T;
  }
  const operatorHeaders: Record<string, string> = options.operatorSecret
    ? { "x-openmemory-operator-secret": options.operatorSecret }
    : {};
  const operatorRequest = <T>(
    path: string,
    method = "GET",
    body?: unknown,
    requestOptions?: RequestOptions,
  ) => teamRequest<T>(path, method, body, operatorHeaders, requestOptions);
  const pluginPath = (pluginId?: string) =>
    pluginId ? `/v1/plugins/${encodeURIComponent(pluginId)}` : "/v1/plugins";
  const pluginRequest = <T>(
    path: string,
    method = "GET",
    body?: unknown,
    requestOptions?: RequestOptions,
  ) => teamRequest<T>(path, method, body, requestHeaders, requestOptions);
  // Snapshot and sandbox management always targets the parent graph, so the
  // sandbox header is left off these requests.
  const { [SANDBOX_HEADER]: _sandboxHeader, ...parentHeaders } =
    requestHeaders as Record<string, string>;
  const parentRequest = <T>(
    path: string,
    method = "GET",
    body?: unknown,
    requestOptions?: RequestOptions,
  ) => teamRequest<T>(path, method, body, parentHeaders, requestOptions);
  const snapshotPath = (snapshotId?: string) =>
    snapshotId
      ? `/v1/snapshots/${encodeURIComponent(snapshotId)}`
      : "/v1/snapshots";
  const sandboxPath = (sandboxId?: string) =>
    sandboxId
      ? `/v1/sandboxes/${encodeURIComponent(sandboxId)}`
      : "/v1/sandboxes";
  const teamGet = <T>(path: string, requestOptions?: RequestOptions) =>
    teamRequest<T>(path, "GET", undefined, {}, requestOptions);
  const teamPath = (workspaceId: string) =>
    `/v1/workspaces/${encodeURIComponent(workspaceId)}`;
  const pageQuery = (input: { limit?: number; cursor?: string } = {}) => {
    const params = new URLSearchParams();
    if (input.limit !== undefined) params.set("limit", String(input.limit));
    if (input.cursor) params.set("cursor", input.cursor);
    return params.size ? `?${params}` : "";
  };
  const listMemories = (
    limit?: number,
    options?:
      | boolean
      | ({ includeHistorical?: boolean; offset?: number } & RequestOptions),
  ) => {
    const normalizedOptions =
      typeof options === "boolean" ? { includeHistorical: options } : options;
    const includeHistorical = normalizedOptions?.includeHistorical ?? true;
    const query: Record<string, string> = {
      includeHistorical: String(includeHistorical),
    };
    if (limit !== undefined) {
      query.limit = String(limit);
    }
    if (normalizedOptions?.offset !== undefined) {
      query.offset = String(normalizedOptions.offset);
    }
    return unwrap<Memory[]>(
      client.v1.memories.get(edenOptions(normalizedOptions, query)),
    );
  };
  const listMemoriesPage = async (
    input: MemoryPageQuery = {},
    requestOptions?: RequestOptions,
  ): Promise<MemoryPage> => {
    const query: Record<string, string> = { format: "page" };
    for (const key of [
      "cursor",
      "q",
      "type",
      "status",
      "sort",
      "order",
      "tag",
    ] as const) {
      const value = input[key];
      if (value !== undefined && value !== "") query[key] = value;
    }
    // Sent even when blank: leaving it out would list every memory.
    if (input.lens !== undefined) query.lens = input.lens;
    if (input.limit !== undefined) query.limit = String(input.limit);
    const data = await unwrap<MemoryPage | Memory[]>(
      client.v1.memories.get(edenOptions(requestOptions, query)),
    );
    // A server without cursor support answers with the legacy array.
    return Array.isArray(data) ? { items: data, nextCursor: null } : data;
  };
  /** Yields every page for a query, following `nextCursor` until the end. */
  async function* iterateMemoryPages(
    input: Omit<MemoryPageQuery, "cursor"> = {},
    requestOptions?: RequestOptions,
  ): AsyncGenerator<MemoryPage> {
    let cursor: string | undefined;
    const seenCursors = new Set<string>();
    while (true) {
      const page = await listMemoriesPage({ ...input, cursor }, requestOptions);
      yield page;
      if (!page.nextCursor || seenCursors.has(page.nextCursor)) return;
      seenCursors.add(page.nextCursor);
      cursor = page.nextCursor;
    }
  }
  /** Yields every memory matching a query, one page at a time. */
  async function* iterateMemories(
    input: Omit<MemoryPageQuery, "cursor"> = {},
    requestOptions?: RequestOptions,
  ): AsyncGenerator<Memory> {
    for await (const page of iterateMemoryPages(input, requestOptions)) {
      yield* page.items;
    }
  }
  /**
   * Loads every memory (newest first). Prefer {@link listMemoriesPage} for
   * UI tables; this follows cursors to the end with no page cap.
   */
  const listAllMemories = async (
    options?: {
      includeHistorical?: boolean;
      pageSize?: number;
    } & RequestOptions,
  ): Promise<Memory[]> => {
    const rawPageSize = options?.pageSize;
    const pageSize =
      typeof rawPageSize === "number" && Number.isFinite(rawPageSize)
        ? Math.max(1, Math.min(Math.trunc(rawPageSize), 200))
        : 200;
    const includeHistorical = options?.includeHistorical ?? true;
    const all: Memory[] = [];
    const seen = new Set<string>();
    for await (const memory of iterateMemories(
      {
        limit: pageSize,
        sort: "created",
        order: "desc",
        status: includeHistorical ? "historical" : "active",
      },
      options,
    )) {
      if (!seen.has(memory.id)) {
        seen.add(memory.id);
        all.push(memory);
      }
    }
    return all;
  };
  const listGraphEdges = (
    options?: {
      limit?: number;
      offset?: number;
      includeHistorical?: boolean;
    } & RequestOptions,
  ) => {
    const query: Record<string, string> = {};
    if (options?.limit !== undefined) {
      query.limit = String(options.limit);
    }
    if (options?.offset !== undefined) {
      query.offset = String(options.offset);
    }
    if (options?.includeHistorical !== undefined) {
      query.includeHistorical = String(options.includeHistorical);
    }
    return unwrap<GraphEdge[]>(
      client.v1.graph.edges.get(
        edenOptions(options, Object.keys(query).length > 0 ? query : undefined),
      ),
    );
  };
  const listGraphEdgesPage = async (
    input: GraphEdgePageQuery = {},
    requestOptions?: RequestOptions,
  ): Promise<GraphEdgePage> => {
    const query: Record<string, string> = { format: "page" };
    if (input.cursor) query.cursor = input.cursor;
    if (input.limit !== undefined) query.limit = String(input.limit);
    if (input.includeHistorical !== undefined) {
      query.includeHistorical = String(input.includeHistorical);
    }
    const data = await unwrap<GraphEdgePage | GraphEdge[]>(
      client.v1.graph.edges.get(edenOptions(requestOptions, query)),
    );
    return Array.isArray(data) ? { items: data, nextCursor: null } : data;
  };
  /** Yields every visible graph edge, following `nextCursor` to the end. */
  async function* iterateGraphEdges(
    input: Omit<GraphEdgePageQuery, "cursor"> = {},
    requestOptions?: RequestOptions,
  ): AsyncGenerator<GraphEdge> {
    let cursor: string | undefined;
    const seenCursors = new Set<string>();
    while (true) {
      const page = await listGraphEdgesPage(
        { ...input, cursor },
        requestOptions,
      );
      yield* page.items;
      if (!page.nextCursor || seenCursors.has(page.nextCursor)) return;
      seenCursors.add(page.nextCursor);
      cursor = page.nextCursor;
    }
  }
  /**
   * Loads every visible edge with no page cap, sorted strongest first
   * (weight desc, newest first, then key) like the legacy listing.
   */
  const listAllGraphEdges = async (
    options?: {
      includeHistorical?: boolean;
      pageSize?: number;
    } & RequestOptions,
  ): Promise<GraphEdge[]> => {
    const rawPageSize = options?.pageSize;
    const pageSize =
      typeof rawPageSize === "number" && Number.isFinite(rawPageSize)
        ? Math.max(1, Math.min(Math.trunc(rawPageSize), 5000))
        : 1000;
    const includeHistorical = options?.includeHistorical ?? true;
    const all: GraphEdge[] = [];
    const seen = new Set<string>();
    for await (const edge of iterateGraphEdges(
      { limit: pageSize, includeHistorical },
      options,
    )) {
      const key = `${edge.sourceId}:${edge.relationship}:${edge.targetId}`;
      if (!seen.has(key)) {
        seen.add(key);
        all.push(edge);
      }
    }
    return all.sort(compareEdgesByStrength);
  };
  const getSession = async (
    requestOptions?: RequestOptions,
  ): Promise<SessionUser | null> => {
    const response = await credentialedFetch(
      new URL("/api/auth/get-session", baseUrl),
      {
        cache: "no-store",
        ...(requestOptions?.signal ? { signal: requestOptions.signal } : {}),
      },
    );
    if (!response.ok) {
      return null;
    }
    const data = (await response.json().catch(() => null)) as {
      user?: SessionUser;
    } | null;
    return data?.user ?? null;
  };
  return {
    eden: client,
    getSession,
    getOperatorSession: (requestOptions?: RequestOptions) =>
      operatorRequest<OperatorSession>(
        "/v1/operator/me",
        "GET",
        undefined,
        requestOptions,
      ),
    listOperatorTenants: (
      input: OperatorTenantQuery = {},
      requestOptions?: RequestOptions,
    ) => {
      const params = new URLSearchParams();
      if (input.q) params.set("q", input.q);
      if (input.plan) params.set("plan", input.plan);
      if (input.limit !== undefined) params.set("limit", String(input.limit));
      if (input.offset !== undefined)
        params.set("offset", String(input.offset));
      return operatorRequest<OperatorTenantPage>(
        `/v1/operator/tenants${params.size ? `?${params}` : ""}`,
        "GET",
        undefined,
        requestOptions,
      );
    },
    updateOperatorTenantPlan: (
      workspaceId: string,
      input: OperatorPlanUpdateInput,
    ) =>
      operatorRequest<OperatorPlanUpdateResult>(
        `/v1/operator/tenants/${encodeURIComponent(workspaceId)}/plan`,
        "PATCH",
        input,
      ),
    getOperatorTenantUsage: (
      workspaceId: string,
      requestOptions?: RequestOptions,
    ) =>
      operatorRequest<OperatorTenantUsage>(
        `/v1/operator/tenants/${encodeURIComponent(workspaceId)}/usage`,
        "GET",
        undefined,
        requestOptions,
      ),
    listOperatorAudit: (
      input: { limit?: number } = {},
      requestOptions?: RequestOptions,
    ) =>
      operatorRequest<OperatorAuditPage>(
        `/v1/operator/audit${input.limit !== undefined ? `?limit=${input.limit}` : ""}`,
        "GET",
        undefined,
        requestOptions,
      ),
    listWorkspaces: (requestOptions?: RequestOptions) =>
      teamGet<TeamWorkspace[]>("/v1/workspaces", requestOptions),
    /** Alias of {@link listWorkspaces}: teams the signed-in user belongs to. */
    listTeams: (requestOptions?: RequestOptions) =>
      teamGet<TeamWorkspace[]>("/v1/workspaces", requestOptions),
    listTeamMembers: (workspaceId: string, requestOptions?: RequestOptions) =>
      teamGet<TeamMember[]>(`${teamPath(workspaceId)}/members`, requestOptions),
    inviteTeamMember: (
      workspaceId: string,
      input: { email: string; role: "admin" | "member" },
    ) =>
      teamRequest<TeamInvitation>(
        `${teamPath(workspaceId)}/invitations`,
        "POST",
        input,
      ),
    acceptTeamInvitation: (invitationId: string, token: string) =>
      teamRequest<{ workspaceId: string; memberId: string }>(
        `/v1/workspace-invitations/${encodeURIComponent(invitationId)}/accept`,
        "POST",
        { token },
      ),
    revokeTeamInvitation: (workspaceId: string, invitationId: string) =>
      teamRequest<{ revoked: true }>(
        `${teamPath(workspaceId)}/invitations/${encodeURIComponent(invitationId)}`,
        "DELETE",
      ),
    setTeamMemberRole: (
      workspaceId: string,
      memberId: string,
      role: "admin" | "member",
    ) =>
      teamRequest<{ updated: true }>(
        `${teamPath(workspaceId)}/members/${encodeURIComponent(memberId)}`,
        "PATCH",
        { role },
      ),
    removeTeamMember: (workspaceId: string, memberId: string) =>
      teamRequest<{ removed: true }>(
        `${teamPath(workspaceId)}/members/${encodeURIComponent(memberId)}`,
        "DELETE",
      ),
    deleteWorkspace: (workspaceId: string, confirmName: string) =>
      teamRequest<{ deleted: true }>(teamPath(workspaceId), "DELETE", {
        confirmWorkspaceId: workspaceId,
        confirmName,
      }),
    shareMemory: (
      workspaceId: string,
      input: { memoryId: string; requestId: string },
    ) =>
      teamRequest<SharedMemory>(
        `${teamPath(workspaceId)}/shares`,
        "POST",
        input,
      ),
    revokeSharedMemory: (workspaceId: string, shareId: string) =>
      teamRequest<{ revoked: true }>(
        `${teamPath(workspaceId)}/shares/${encodeURIComponent(shareId)}`,
        "DELETE",
      ),
    listSharedMemories: (
      workspaceId: string,
      input: { limit?: number; cursor?: string } = {},
      requestOptions?: RequestOptions,
    ) =>
      teamGet<SharedMemoryPage>(
        `${teamPath(workspaceId)}/shares${pageQuery(input)}`,
        requestOptions,
      ),
    readSharedMemory: (
      workspaceId: string,
      shareId: string,
      requestOptions?: RequestOptions,
    ) =>
      teamGet<SharedMemory>(
        `${teamPath(workspaceId)}/shares/${encodeURIComponent(shareId)}`,
        requestOptions,
      ),
    searchSharedMemories: (
      workspaceId: string,
      input: { q: string; limit?: number; cursor?: string },
      requestOptions?: RequestOptions,
    ) =>
      teamRequest<SharedMemoryPage>(
        `${teamPath(workspaceId)}/search`,
        "POST",
        input,
        {},
        requestOptions,
      ),
    createMemory: (input: CreateMemoryInput, requestOptions?: RequestOptions) =>
      unwrap<Memory>(
        client.v1.memories.post(input, edenOptions(requestOptions)),
      ),
    forgetMemory: (id: string, requestOptions?: RequestOptions) =>
      unwrap<Memory>(
        client.v1
          .memories(idParam(id))
          .delete({ reason: "web" }, edenOptions(requestOptions)),
      ),
    /**
     * Forgets up to 1,000 memories at once, after one safety snapshot. Nothing
     * is forgotten when that snapshot cannot be taken (503).
     */
    forgetMemories: (input: BulkForgetInput, requestOptions?: RequestOptions) =>
      unwrap<BulkForgetResult>(
        client.v1.memories.forget.post(input, edenOptions(requestOptions)),
      ),
    feedbackMemory: (
      id: string,
      input: MemoryFeedbackInput,
      requestOptions?: RequestOptions,
    ) =>
      unwrap<Memory>(
        client.v1
          .memories(idParam(id))
          .feedback.post(input, edenOptions(requestOptions)),
      ),
    reinforceMemory: (
      id: string,
      input: MemoryFeedbackInput,
      requestOptions?: RequestOptions,
    ) =>
      unwrap<Memory>(
        client.v1
          .memories(idParam(id))
          .feedback.post(input, edenOptions(requestOptions)),
      ),
    getMemory: (id: string, requestOptions?: RequestOptions) =>
      unwrap<Memory>(
        client.v1.memories(idParam(id)).get(edenOptions(requestOptions)),
      ),
    /**
     * The current memory, the record as first stored, and the archived states
     * of it and its edges, oldest first (default 50, max 200, newest kept).
     */
    getMemoryHistory: (
      id: string,
      input: { limit?: number } = {},
      requestOptions?: RequestOptions,
    ) =>
      unwrap<MemoryHistory>(
        client.v1
          .memories(idParam(id))
          .history.get(
            edenOptions(
              requestOptions,
              input.limit === undefined ? {} : { limit: String(input.limit) },
            ),
          ),
      ),
    listLenses: (requestOptions?: RequestOptions) =>
      unwrap<{ lenses: Lens[] }>(
        client.v1.lenses.get(edenOptions(requestOptions)),
      ),
    /** Creates or replaces a lens: a saved view that never changes memories. */
    saveLens: (
      id: string,
      input: LensInput,
      requestOptions?: RequestOptions,
    ) =>
      unwrap<Lens>(
        client.v1.lenses(idParam(id)).put(input, edenOptions(requestOptions)),
      ),
    deleteLens: (id: string, requestOptions?: RequestOptions) =>
      unwrap<{ deleted: string }>(
        client.v1
          .lenses(idParam(id))
          .delete(undefined, edenOptions(requestOptions)),
      ),
    assignLensMemories: (
      id: string,
      input: LensAssignmentInput,
      requestOptions?: RequestOptions,
    ) =>
      unwrap<{ lensId: string; notFound: string[] }>(
        client.v1
          .lenses(idParam(id))
          .memories.post(input, edenOptions(requestOptions)),
      ),
    /** What a lens with these rules would show. Saves nothing. */
    previewLens: (input: LensPreviewInput, requestOptions?: RequestOptions) =>
      unwrap<LensPreview>(
        client.v1.lenses.preview.post(input, edenOptions(requestOptions)),
      ),
    /** What a consolidated lens leaves out, and what stands in for it. */
    getLensHidden: (id: string, requestOptions?: RequestOptions) =>
      unwrap<LensHidden>(
        client.v1.lenses(idParam(id)).hidden.get(edenOptions(requestOptions)),
      ),
    getLensGraph: (
      id: string,
      input: { limit?: number } = {},
      requestOptions?: RequestOptions,
    ) =>
      unwrap<LensGraph>(
        client.v1
          .lenses(idParam(id))
          .graph.get(
            edenOptions(
              requestOptions,
              input.limit === undefined ? {} : { limit: String(input.limit) },
            ),
          ),
      ),
    getNeighbors: (id: string, requestOptions?: RequestOptions) =>
      unwrap<GraphEdge[]>(
        client.v1.graph(idParam(id)).neighbors.get(edenOptions(requestOptions)),
      ),
    /**
     * One-hop edges with an explicit cap (default 100, max 500) and a
     * `truncated` flag when the memory has more.
     */
    getNeighborsPage: (
      id: string,
      input: { limit?: number } = {},
      requestOptions?: RequestOptions,
    ) =>
      unwrap<GraphNeighborPage>(
        client.v1.graph(idParam(id)).neighbors.get(
          edenOptions(requestOptions, {
            format: "page",
            ...(input.limit !== undefined
              ? { limit: String(input.limit) }
              : {}),
          }),
        ),
      ),
    /** Alias of {@link getNeighbors}. */
    getGraphNeighbors: (id: string, requestOptions?: RequestOptions) =>
      unwrap<GraphEdge[]>(
        client.v1.graph(idParam(id)).neighbors.get(edenOptions(requestOptions)),
      ),
    listGraphEdges,
    listGraphEdgesPage,
    iterateGraphEdges,
    listAllGraphEdges,
    getGraphStats: (requestOptions?: RequestOptions) =>
      unwrap<GraphStats>(
        client.v1.graph.stats.get(edenOptions(requestOptions)),
      ),
    /** Alias of {@link getGraphStats}. */
    getStats: (requestOptions?: RequestOptions) =>
      unwrap<GraphStats>(
        client.v1.graph.stats.get(edenOptions(requestOptions)),
      ),
    getGraphRelationships: (requestOptions?: RequestOptions) =>
      unwrap<GraphRelationshipDefinition[]>(
        client.v1.graph.relationships.get(edenOptions(requestOptions)),
      ),
    analyzeDream: (input?: DreamAnalyzeInput) =>
      unwrap<DreamRun>(client.v1.dream.analyze.post(input ?? {})),
    /** Newest first. With `lens`, only the runs made inside it. */
    listDreamRuns: (
      limit?: number,
      requestOptions?: RequestOptions & { lens?: string },
    ) => {
      const query = {
        ...(limit !== undefined ? { limit: String(limit) } : {}),
        ...(requestOptions?.lens !== undefined
          ? { lens: requestOptions.lens }
          : {}),
      };
      return unwrap<DreamRun[]>(
        client.v1.dream.runs.get(
          edenOptions(
            requestOptions,
            Object.keys(query).length > 0 ? query : undefined,
          ),
        ),
      );
    },
    getDreamRun: (runId: string, requestOptions?: RequestOptions) =>
      unwrap<DreamRun>(
        client.v1.dream
          .runs(pathParam("runId", runId))
          .get(edenOptions(requestOptions)),
      ),
    applyDreamRun: (runId: string, input?: DreamApplyInput) =>
      unwrap<DreamApplyResult>(
        client.v1.dream.runs(pathParam("runId", runId)).apply.post(input ?? {}),
      ),
    revertDreamRun: (runId: string) =>
      unwrap<DreamRevertResult>(
        client.v1.dream.runs(pathParam("runId", runId)).revert.post(),
      ),
    listPlugins: (requestOptions?: RequestOptions) =>
      pluginRequest<PluginList>(pluginPath(), "GET", undefined, requestOptions),
    createPlugin: (input: CreatePluginInput, requestOptions?: RequestOptions) =>
      pluginRequest<PluginWithSecret>(
        pluginPath(),
        "POST",
        input,
        requestOptions,
      ),
    updatePlugin: (
      pluginId: string,
      patch: UpdatePluginInput,
      requestOptions?: RequestOptions,
    ) =>
      pluginRequest<PluginWithSecret>(
        pluginPath(pluginId),
        "PATCH",
        patch,
        requestOptions,
      ),
    deletePlugin: (pluginId: string, requestOptions?: RequestOptions) =>
      pluginRequest<PluginDeleteResult>(
        pluginPath(pluginId),
        "DELETE",
        undefined,
        requestOptions,
      ),
    testPlugin: (
      pluginId: string,
      input?: TestPluginInput,
      requestOptions?: RequestOptions,
    ) =>
      pluginRequest<PluginTestResult>(
        `${pluginPath(pluginId)}/test`,
        "POST",
        input ?? {},
        requestOptions,
      ),
    listSnapshots: (requestOptions?: RequestOptions) =>
      parentRequest<SnapshotList>(
        snapshotPath(),
        "GET",
        undefined,
        requestOptions,
      ),
    createSnapshot: (
      input: { label?: string } = {},
      requestOptions?: RequestOptions,
    ) => parentRequest<Snapshot>(snapshotPath(), "POST", input, requestOptions),
    restoreSnapshot: ((
      snapshotId: string,
      input: RestoreSnapshotInput,
      requestOptions?: RequestOptions,
    ) =>
      parentRequest(
        `${snapshotPath(snapshotId)}/restore`,
        "POST",
        input,
        requestOptions,
      )) as {
      (
        snapshotId: string,
        input: RestoreSnapshotInput & { preview: true },
        requestOptions?: RequestOptions,
      ): Promise<SnapshotRestorePreview>;
      (
        snapshotId: string,
        input: RestoreSnapshotInput & { preview?: false },
        requestOptions?: RequestOptions,
      ): Promise<SnapshotRestoreResult>;
    },
    deleteSnapshot: (snapshotId: string, requestOptions?: RequestOptions) =>
      parentRequest<{ deleted: true; id: string }>(
        snapshotPath(snapshotId),
        "DELETE",
        undefined,
        requestOptions,
      ),
    listSandboxes: (requestOptions?: RequestOptions) =>
      parentRequest<SandboxList>(
        sandboxPath(),
        "GET",
        undefined,
        requestOptions,
      ),
    createSandbox: (input: { name: string }, requestOptions?: RequestOptions) =>
      parentRequest<CreatedSandbox>(
        sandboxPath(),
        "POST",
        input,
        requestOptions,
      ),
    deleteSandbox: (sandboxId: string, requestOptions?: RequestOptions) =>
      parentRequest<SandboxDeleteResult>(
        sandboxPath(sandboxId),
        "DELETE",
        undefined,
        requestOptions,
      ),
    promoteSandbox: ((
      sandboxId: string,
      input: PromoteSandboxInput = {},
      requestOptions?: RequestOptions,
    ) =>
      parentRequest(
        `${sandboxPath(sandboxId)}/promote`,
        "POST",
        input,
        requestOptions,
      )) as {
      (
        sandboxId: string,
        input: PromoteSandboxInput & { preview: true },
        requestOptions?: RequestOptions,
      ): Promise<SandboxPromotePreview>;
      (
        sandboxId: string,
        input?: PromoteSandboxInput & { preview?: false },
        requestOptions?: RequestOptions,
      ): Promise<SandboxPromoteResult>;
    },
    getAccount: (requestOptions?: RequestOptions) =>
      unwrap<Account>(client.v1.account.get(edenOptions(requestOptions))),
    deleteAccount: (input: { confirmEmail: string; confirmTenantId: string }) =>
      unwrap<AccountDeletionResult>(client.v1.account.delete(input)),
    getReadiness: (requestOptions?: RequestOptions) =>
      unwrap<ReadinessSnapshot>(
        client.v1.readiness.get(edenOptions(requestOptions)),
      ),
    updateAccountProfile: (name: string) =>
      unwrap<Account>(client.v1.account.profile.patch({ name })),
    renameWorkspace: (name: string) =>
      unwrap<Account>(client.v1.account.workspace.patch({ name })),
    inviteWorkspaceMember: (input: {
      email: string;
      role?: "admin" | "member";
    }) =>
      teamRequest<WorkspaceMember & TeamInvitation>(
        "/v1/account/members",
        "POST",
        input,
      ),
    removeWorkspaceMember: (memberId: string) =>
      unwrap<Account>(
        client.v1.account.members(pathParam("memberId", memberId)).delete(),
      ),
    listOAuthConnections: (requestOptions?: RequestOptions) =>
      unwrap<OAuthConnection[]>(
        client.v1.oauth.connections.get(edenOptions(requestOptions)),
      ),
    revokeOAuthConnection: (clientId: string) =>
      unwrap<{ clientId: string; revoked: boolean }>(
        client.v1.oauth.connections(pathParam("clientId", clientId)).delete(),
      ),
    listOAuthClients: (requestOptions?: RequestOptions) =>
      unwrap<OAuthClientRegistration[]>(
        client.v1.oauth.clients.get(edenOptions(requestOptions)),
      ),
    createOAuthClient: (input: CreateOAuthClientInput) =>
      unwrap<OAuthClientRegistration>(client.v1.oauth.clients.post(input)),
    deleteOAuthClient: (clientId: string) =>
      unwrap<{ clientId: string; disabled: boolean; revoked: boolean }>(
        client.v1.oauth.clients(pathParam("clientId", clientId)).delete(),
      ),
    exportGraph: () => unwrap<GraphExportResult>(client.v1.exports.post()),
    importGraph: (input: {
      confirmTenantId: string;
      export: unknown;
      mode?: "replace" | "merge";
      conflictPolicy?: "skip" | "overwrite" | "semantic_merge";
    }) =>
      unwrap<GraphImportResult>(
        client.v1.imports.post({
          ...input,
          mode: input.mode ?? "replace",
          conflictPolicy: input.conflictPolicy ?? "skip",
        }),
      ),
    previewGraphImport: (input: {
      confirmTenantId: string;
      export: unknown;
      mode?: "replace" | "merge";
      conflictPolicy?: "skip" | "overwrite" | "semantic_merge";
    }) =>
      unwrap<GraphImportPreviewResult>(
        client.v1.imports.preview.post({
          ...input,
          mode: input.mode ?? "replace",
          conflictPolicy: input.conflictPolicy ?? "skip",
        }),
      ),
    repairIndex: () => unwrap<IndexRepairResult>(client.v1.index.repair.post()),
    purgeTenantData: (confirmTenantId: string) =>
      unwrap<TenantPurgeResult>(client.v1.tenant.delete({ confirmTenantId })),
    ingest: (input: CreateMemoryInput) =>
      unwrap<IngestResult>(client.v1.ingest.post(input)),
    ingestSource: (input: SourceIngestInput) =>
      unwrap<SourceIngestResult>(client.v1.sources.post(input)),
    ingestConversation: (input: ConversationIngestInput) =>
      unwrap<SourceIngestResult>(client.v1.conversations.post(input)),
    getContext: (
      q: string,
      contextOptions?: {
        limit?: number;
        includeProfile?: boolean;
        includeHistorical?: boolean;
        asOf?: string;
        lens?: string;
        explain?: boolean;
        tuning?: SearchTuning;
      } & RequestOptions,
    ) =>
      unwrap<ContextResult>(
        client.v1.context.post(
          {
            q,
            limit: contextOptions?.limit ?? 8,
            includeProfile: contextOptions?.includeProfile ?? true,
            ...(contextOptions?.includeHistorical !== undefined
              ? { includeHistorical: contextOptions.includeHistorical }
              : {}),
            ...(contextOptions?.asOf !== undefined
              ? { asOf: contextOptions.asOf }
              : {}),
            ...(contextOptions?.lens !== undefined
              ? { lens: contextOptions.lens }
              : {}),
            ...(contextOptions?.explain !== undefined
              ? { explain: contextOptions.explain }
              : {}),
            ...(contextOptions?.tuning !== undefined
              ? { tuning: contextOptions.tuning }
              : {}),
          },
          edenOptions(contextOptions),
        ),
      ),
    addGraphEdgesBulk: (
      edges: Array<{
        sourceId: string;
        targetId: string;
        relationship: string;
        weight?: number;
        metadata?: Record<string, unknown>;
      }>,
      requestOptions?: RequestOptions,
    ) =>
      unwrap<BulkGraphEdgesResult>(
        client.v1.graph.edges.bulk.post({ edges }, edenOptions(requestOptions)),
      ),
    getProfile: (requestOptions?: RequestOptions & { lens?: string }) =>
      unwrap<Profile>(
        client.v1.profile.get(
          edenOptions(
            requestOptions,
            requestOptions?.lens === undefined
              ? undefined
              : { lens: requestOptions.lens },
          ),
        ),
      ),
    listMemories,
    listMemoriesPage,
    iterateMemoryPages,
    iterateMemories,
    listAllMemories,
    search: (q: string, searchOptions?: SearchOptions & RequestOptions) =>
      unwrap<SearchResult[]>(
        client.v1.search.post(
          {
            q,
            limit: searchOptions?.limit ?? 8,
            ...(searchOptions?.tags !== undefined
              ? { tags: searchOptions.tags }
              : {}),
            ...(searchOptions?.includeHistorical !== undefined
              ? { includeHistorical: searchOptions.includeHistorical }
              : {}),
            ...(searchOptions?.includeForgotten !== undefined
              ? { includeForgotten: searchOptions.includeForgotten }
              : {}),
            ...(searchOptions?.asOf !== undefined
              ? { asOf: searchOptions.asOf }
              : {}),
            ...(searchOptions?.lens !== undefined
              ? { lens: searchOptions.lens }
              : {}),
            ...(searchOptions?.explain !== undefined
              ? { explain: searchOptions.explain }
              : {}),
            ...(searchOptions?.tuning !== undefined
              ? { tuning: searchOptions.tuning }
              : {}),
          },
          edenOptions(searchOptions),
        ),
      ),
    recall: (q: string, searchOptions?: SearchOptions & RequestOptions) =>
      unwrap<SearchResult[]>(
        client.v1.recall.post(
          {
            q,
            limit: searchOptions?.limit ?? 8,
            ...(searchOptions?.tags !== undefined
              ? { tags: searchOptions.tags }
              : {}),
            ...(searchOptions?.includeHistorical !== undefined
              ? { includeHistorical: searchOptions.includeHistorical }
              : {}),
            ...(searchOptions?.includeForgotten !== undefined
              ? { includeForgotten: searchOptions.includeForgotten }
              : {}),
            ...(searchOptions?.asOf !== undefined
              ? { asOf: searchOptions.asOf }
              : {}),
            ...(searchOptions?.lens !== undefined
              ? { lens: searchOptions.lens }
              : {}),
            ...(searchOptions?.explain !== undefined
              ? { explain: searchOptions.explain }
              : {}),
            ...(searchOptions?.tuning !== undefined
              ? { tuning: searchOptions.tuning }
              : {}),
          },
          edenOptions(searchOptions),
        ),
      ),
  };
}

type EdenResult = Promise<{
  data?: unknown;
  error?: unknown;
  response?: Response;
  status?: number;
}>;

type EdenClient = {
  v1: {
    memories: {
      get(input?: EdenRequestOptions): EdenResult;
      post(input: CreateMemoryInput, options?: EdenRequestOptions): EdenResult;
      forget: {
        post(input: BulkForgetInput, options?: EdenRequestOptions): EdenResult;
      };
    } & ((params: { id: string }) => {
      get(options?: EdenRequestOptions): EdenResult;
      delete(
        input?: { reason?: string },
        options?: EdenRequestOptions,
      ): EdenResult;
      history: {
        get(options?: EdenRequestOptions): EdenResult;
      };
      feedback: {
        post(
          input: MemoryFeedbackInput,
          options?: EdenRequestOptions,
        ): EdenResult;
      };
    });
    ingest: {
      post(input: CreateMemoryInput): EdenResult;
    };
    sources: {
      post(input: SourceIngestInput): EdenResult;
    };
    conversations: {
      post(input: ConversationIngestInput): EdenResult;
    };
    context: {
      post(
        input: {
          q: string;
          limit?: number;
          includeProfile?: boolean;
          includeHistorical?: boolean;
          asOf?: string;
          lens?: string;
        },
        options?: EdenRequestOptions,
      ): EdenResult;
    };
    profile: {
      get(options?: EdenRequestOptions): EdenResult;
    };
    account: {
      get(options?: EdenRequestOptions): EdenResult;
      delete(input: {
        confirmEmail: string;
        confirmTenantId: string;
      }): EdenResult;
      profile: {
        patch(input: { name: string }): EdenResult;
      };
      workspace: {
        patch(input: { name: string }): EdenResult;
      };
      members: {
        post(input: { email: string; role?: "admin" | "member" }): EdenResult;
      } & ((params: { memberId: string }) => {
        delete(): EdenResult;
      });
    };
    readiness: {
      get(options?: EdenRequestOptions): EdenResult;
    };
    tenant: {
      delete(input: { confirmTenantId: string }): EdenResult;
    };
    oauth: {
      clients: {
        get(options?: EdenRequestOptions): EdenResult;
        post(input: CreateOAuthClientInput): EdenResult;
      } & ((params: { clientId: string }) => {
        delete(): EdenResult;
      });
      connections: {
        get(options?: EdenRequestOptions): EdenResult;
      } & ((params: { clientId: string }) => {
        delete(): EdenResult;
      });
    };
    exports: {
      post(): EdenResult;
    };
    imports: {
      preview: {
        post(input: {
          confirmTenantId: string;
          mode: "replace" | "merge";
          conflictPolicy?: "skip" | "overwrite" | "semantic_merge";
          export: unknown;
        }): EdenResult;
      };
      post(input: {
        confirmTenantId: string;
        mode: "replace" | "merge";
        conflictPolicy?: "skip" | "overwrite" | "semantic_merge";
        export: unknown;
      }): EdenResult;
    };
    index: {
      repair: {
        post(): EdenResult;
      };
    };
    search: {
      post(
        input: {
          q: string;
          limit?: number;
          tags?: string[];
          includeHistorical?: boolean;
          includeForgotten?: boolean;
          asOf?: string;
          lens?: string;
        },
        options?: EdenRequestOptions,
      ): EdenResult;
    };
    recall: {
      post(
        input: {
          q: string;
          limit?: number;
          tags?: string[];
          includeHistorical?: boolean;
          includeForgotten?: boolean;
          asOf?: string;
          lens?: string;
        },
        options?: EdenRequestOptions,
      ): EdenResult;
    };
    lenses: {
      get(options?: EdenRequestOptions): EdenResult;
      preview: {
        post(input: LensPreviewInput, options?: EdenRequestOptions): EdenResult;
      };
    } & ((params: { id: string }) => {
      put(input: LensInput, options?: EdenRequestOptions): EdenResult;
      delete(input?: undefined, options?: EdenRequestOptions): EdenResult;
      memories: {
        post(
          input: LensAssignmentInput,
          options?: EdenRequestOptions,
        ): EdenResult;
      };
      hidden: { get(options?: EdenRequestOptions): EdenResult };
      graph: { get(options?: EdenRequestOptions): EdenResult };
    });
    graph: ((params: { id: string }) => {
      neighbors: {
        get(options?: EdenRequestOptions): EdenResult;
      };
    }) & {
      stats: {
        get(options?: EdenRequestOptions): EdenResult;
      };
      relationships: {
        get(options?: EdenRequestOptions): EdenResult;
      };
      edges: {
        get(input?: EdenRequestOptions): EdenResult;
        post(input: GraphEdge): EdenResult;
        bulk: {
          post(
            input: {
              edges: Array<{
                sourceId: string;
                targetId: string;
                relationship: string;
                weight?: number;
                metadata?: Record<string, unknown>;
              }>;
            },
            options?: EdenRequestOptions,
          ): EdenResult;
        };
      };
    };
    dream: {
      analyze: {
        post(input?: DreamAnalyzeInput): EdenResult;
      };
      runs: {
        get(input?: { query?: Record<string, string> }): EdenResult;
      } & ((params: { runId: string }) => {
        get(input?: EdenRequestOptions): EdenResult;
        apply: {
          post(input?: DreamApplyInput): EdenResult;
        };
        revert: {
          post(): EdenResult;
        };
      });
    };
  };
};

function compareEdgesByStrength(left: GraphEdge, right: GraphEdge) {
  return (
    (right.weight ?? 0) - (left.weight ?? 0) ||
    (right.createdAt ?? "").localeCompare(left.createdAt ?? "") ||
    left.sourceId.localeCompare(right.sourceId) ||
    left.relationship.localeCompare(right.relationship) ||
    left.targetId.localeCompare(right.targetId)
  );
}

async function unwrap<T>(resultPromise: EdenResult) {
  const result = await resultPromise;
  // Eden hands over any reply that is not JSON as text or a stream. No route
  // answers so; a proxy or a wrong URL does.
  const isText =
    typeof result.data === "string" || isAsyncIterable(result.data);
  if (result.error || result.data === undefined || isText) {
    const details = extractApiErrorDetails(result.error);
    throw new OpenMemoryApiError(
      details.message ??
        details.code ??
        (isText
          ? "OpenMemory API returned a response that is not JSON."
          : formatEdenError(result.error, result.status)),
      result.status ?? result.response?.status ?? 500,
      details,
    );
  }

  return result.data as T;
}

function isAsyncIterable(value: unknown) {
  return (
    typeof value === "object" && value !== null && Symbol.asyncIterator in value
  );
}

function extractApiErrorDetails(error: unknown): {
  code?: string;
  limitRequestUrl?: string;
  message?: string;
} {
  if (!error || typeof error !== "object") {
    return {};
  }
  const record = error as Record<string, unknown>;
  const payload =
    record.value && typeof record.value === "object"
      ? (record.value as Record<string, unknown>)
      : record;
  return {
    code: typeof payload.error === "string" ? payload.error : undefined,
    limitRequestUrl:
      typeof payload.limitRequestUrl === "string"
        ? payload.limitRequestUrl
        : undefined,
    message: typeof payload.message === "string" ? payload.message : undefined,
  };
}

function formatEdenError(error: unknown, status?: number) {
  if (!error) {
    return "OpenMemory API returned an empty response.";
  }

  if (typeof error === "string") {
    return error;
  }

  if (error instanceof Error) {
    // Eden's message is the reply body as a string, which says nothing when
    // the body is an object or a stream.
    return "value" in error && typeof error.value === "object"
      ? `OpenMemory API request failed (${status ?? "no status"}).`
      : error.message;
  }

  try {
    return JSON.stringify(error);
  } catch {
    return "OpenMemory API request failed.";
  }
}
