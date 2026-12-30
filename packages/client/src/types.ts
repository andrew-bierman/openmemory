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
  /** The older version this memory replaced. */
  supersedesId?: string;
  importance?: number;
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

/**
 * A new version of a memory. Whatever is left out comes from the memory being
 * updated, except `source`, and for `updates` the validity window: that starts
 * now and has no end unless set here.
 */
export type UpdateMemoryInput = {
  content: string;
  /**
   * `updates` (default) replaces the memory. `extends` and `derives` keep it
   * and link the new one to it.
   */
  relationship?: "updates" | "extends" | "derives";
  source?: string;
  /** Replaces the tags; leave out to keep them. */
  tags?: string[];
  /** Merged into the current metadata. */
  metadata?: Record<string, unknown>;
  confidence?: number;
  importance?: number;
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
  /** Optional bounded retry policy for idempotent GET/HEAD requests. */
  retry?: RetryOptions;
};

export type RetryOptions = {
  /** Maximum retries for idempotent GET/HEAD requests on 429/502/503/504 or network errors (default 0, capped at 5). */
  maxRetries?: number;
  /** Initial exponential backoff delay in ms (default 200). */
  baseDelayMs?: number;
  /** Upper bound for retry and Retry-After delays in ms (default 5000). */
  maxDelayMs?: number;
};

export type BatchOptions = RequestOptions & {
  /** Maximum concurrent in-flight requests (default 6, clamped to 1..16). */
  concurrency?: number;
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

