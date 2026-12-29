import {
  WorkflowEntrypoint,
  type WorkflowEvent,
  type WorkflowStep,
  env as workerEnv,
} from "cloudflare:workers";
import {
  BulkGraphEdgesSchema,
  ContextSchema,
  createSourceId,
  DreamAnalyzeRequestSchema,
  DreamApplyRequestSchema,
  type DreamRun,
  GraphEdgeSchema,
  GraphExportPayloadSchema,
  IngestConversationSchema,
  IngestSourceSchema,
  MemoryFeedbackSchema,
  normalizeTenantId,
  SANDBOX_HEADER,
  SandboxCreateSchema,
  SandboxPromoteSchema,
  SearchSchema,
  SnapshotCreateSchema,
  SnapshotRestoreSchema,
  UpdateMemorySchema,
  LensAssignmentSchema,
  LensIdSchema,
  LensInputSchema,
  LensPreviewSchema,
  MAX_LENSES,
} from "@openmemory/core";
import { Elysia, t } from "elysia";
import { CloudflareAdapter } from "elysia/adapter/cloudflare-worker";
import { ZodError } from "zod";
import {
  deleteAccountControlPlane,
  getAccount,
  inviteWorkspaceMember,
  removeWorkspaceMember,
  renameWorkspace,
  updateAccountProfile,
} from "./account";
import { runScheduledHealthMonitor } from "./alerting";
import { corsHeaders } from "./cors";
import {
  type BearerTenant,
  getGraph,
  type HeaderSource,
  insufficientScopeChallenge,
  isLocalDevelopmentRequest,
  resolveAuth,
  resolveBearerTenant,
  resolveSessionTenant,
  resolveTenant,
} from "./auth";
import { parseWorkGeneration, workflowInstanceId } from "./background-work";
import {
  handleOpenMemoryAuthRequest,
  isAuthRoute,
  resolveOpenMemorySession,
} from "./better-auth";
import { checkDeepReadiness } from "./deep-readiness";
import {
  applyAndIndexDreamRun,
  revertAndIndexDreamRun,
} from "./dream-lifecycle";
import { analyzeDreamGraph } from "./dreaming";
import type { Env } from "./env";
import { deleteTenantExports, tenantExportPrefix } from "./export-storage";
import {
  executeGraphImport,
  prepareGraphImport,
  previewGraphImport,
  RouteError,
} from "./graph-import";
import {
  enqueueSavedMemoryExtraction,
  MEMORY_EXTRACTION_QUEUE_NAME,
  type MemoryExtractionMessage,
  parseMemoryExtractionMessage,
  processMemoryExtractionMessage,
} from "./extraction-worker";
import { GeminiProfileError } from "./gemini/contract";
import {
  buildGeminiExport,
  encodeBase64,
  resolveGeminiImport,
} from "./gemini/profile";
import { createOpenMemoryMcpHandler } from "./mcp";
import { MemoryGraph } from "./memory-graph";
import {
  createAndIndexMemory,
  forgetAndDeindexMemories,
  forgetAndDeindexMemory,
} from "./memory-lifecycle";
import { enrichMemoryInput } from "./memory-signals";
import {
  createOAuthClient,
  disableOAuthClient,
  listOAuthClients,
  listOAuthConnections,
  revokeOAuthConnection,
} from "./oauth-connections";
import { writeErrorAnalytics, writeRequestAnalytics } from "./observability";
import { handleOperatorRequest, isOperatorRoute } from "./operator-admin";
import {
  checkGlobalRateLimit,
  checkOAuthRegistrationRateLimit,
  checkRateLimit,
  jsonResponse,
  logRequest,
  RATE_LIMIT_DISABLED,
  type RateLimitResult,
} from "./operational-controls";
import {
  parseEdgePageQuery,
  parseMemoryPageQuery,
  parseNeighborLimit,
  type RawQuery,
  wantsEdgePage,
  wantsMemoryPage,
} from "./memory-pagination";
import { parsePaginationParam } from "./pagination";
import {
  createPluginForTenant,
  invalidatePluginCache,
  listPluginsForTenant,
  stripPluginEnrichment,
  testPluginForTenant,
  updatePluginForTenant,
} from "./plugins";
import {
  assertAsyncIngestionAllowed,
  assertDreamAiAllowed,
  assertMemoryContentLength,
  assertSourceContentLength,
  enforceDailyQuota,
  enforceTenantRateLimit,
  enforceWriteQuota,
  formatLimitMessage,
  getPlanLimits,
  PlanQuotaError,
  planErrorPayload,
  planRateLimitHeaders,
  resolveTenantPlan,
  throwWriteQuotaFailure,
} from "./plans";
import { getReadinessSnapshot } from "./readiness";
import {
  createManualSnapshot,
  createSandbox,
  deleteSandbox,
  deleteSnapshot,
  deleteTenantSnapshotsAndSandboxes,
  listSandboxes,
  promoteSandbox,
  readGraphExport,
  resolveSandboxTarget,
  restoreSnapshot,
  type SafetySnapshotOutcome,
  safetySnapshotHeaders,
  shouldSnapshotDreamApply,
  takeSafetySnapshot,
  toPublicSnapshot,
} from "./snapshots";
import { resolveOAuthResource } from "./oauth-access-token";
import { buildRecallContext, searchMemories } from "./recall";
import {
  deleteTenantVectors,
  getSemanticIndexDiagnostic,
  indexMemory,
} from "./semantic-index";
import {
  chunkConversationMessages,
  chunkSourceContent,
  enqueueSourceIngestion,
  getGraphForTenant,
  type IngestionQueueMessage,
  indexMemoryWithGeneration,
  ingestConversationTranscript,
  ingestSourceDocument,
  processSourceIngestionMessage,
  SOURCE_INGESTION_QUEUE_NAME,
} from "./source-ingestion";
import {
  assertWorkspaceRequestOrigin,
  WorkspaceAccessError,
} from "./workspace-access";
import { handleWorkspaceRequest, isWorkspaceRoute } from "./workspace-routes";
import {
  loggableErrorMessage,
  ServiceUnavailableError,
} from "./service-errors";
import { isRecord, mapBoundedConcurrency } from "./utils";
import {
  classifyV1BearerAccess,
  requiredV1BearerScopes,
} from "./v1-bearer-access";
import { isWebPageRequest, renderWebPage } from "./web-ssr";

export { MemoryGraph };

export class SourceIngestionWorkflow extends WorkflowEntrypoint<
  Env,
  IngestionQueueMessage
> {
  async run(
    event: Readonly<WorkflowEvent<IngestionQueueMessage>>,
    step: WorkflowStep,
  ) {
    return step.do(
      "ingest source document",
      { retries: { limit: 3, delay: "10 seconds", backoff: "exponential" } },
      async () => {
        const result = await processSourceIngestionMessage(
          this.env,
          event.payload,
        );
        return {
          sourceId: result.sourceId,
          chunkCount: result.chunkCount,
          memoryIds: result.memories.map((memory) => memory.id),
          edgeCount: result.edges.length,
        };
      },
    );
  }
}

export class MemoryExtractionWorkflow extends WorkflowEntrypoint<
  Env,
  MemoryExtractionMessage
> {
  async run(
    event: Readonly<WorkflowEvent<MemoryExtractionMessage>>,
    step: WorkflowStep,
  ) {
    return step.do(
      "extract memory entities and relationships",
      { retries: { limit: 3, delay: "10 seconds", backoff: "exponential" } },
      async () => processMemoryExtractionMessage(this.env, event.payload),
    );
  }
}

const requestEnvs = new WeakMap<Request, Env>();

function getRequestEnv(request: Request): Env {
  return requestEnvs.get(request) ?? (workerEnv as unknown as Env);
}

const memoryBody = t.Object({
  content: t.String({ minLength: 1, maxLength: 200_000 }),
  source: t.Optional(t.String({ minLength: 1, maxLength: 120 })),
  conversationId: t.Optional(t.String({ minLength: 1, maxLength: 200 })),
  tags: t.Optional(
    t.Array(t.String({ minLength: 1, maxLength: 80 }), { maxItems: 50 }),
  ),
  metadata: t.Optional(t.Record(t.String(), t.Unknown())),
  type: t.Optional(
    t.Union([
      t.Literal("fact"),
      t.Literal("preference"),
      t.Literal("decision"),
      t.Literal("episode"),
      t.Literal("insight"),
      t.Literal("profile"),
      t.Literal("procedure"),
    ]),
  ),
  confidence: t.Optional(t.Number({ minimum: 0, maximum: 1 })),
  importance: t.Optional(t.Number({ minimum: 0, maximum: 1 })),
  validFrom: t.Optional(t.String()),
  validUntil: t.Optional(t.String()),
  entityIds: t.Optional(
    t.Array(t.String({ minLength: 1, maxLength: 160 }), { maxItems: 50 }),
  ),
});

const searchBody = t.Object({
  q: t.String({ minLength: 1, maxLength: 4_000 }),
  limit: t.Optional(t.Number({ minimum: 1, maximum: 50 })),
  tags: t.Optional(
    t.Array(t.String({ minLength: 1, maxLength: 80 }), { maxItems: 50 }),
  ),
  includeHistorical: t.Optional(t.Boolean()),
  includeForgotten: t.Optional(t.Boolean()),
  asOf: t.Optional(t.String()),
  lens: t.Optional(t.String({ minLength: 1, maxLength: 64 })),
});

const updateBody = t.Object({
  content: t.String({ minLength: 1, maxLength: 200_000 }),
  relationship: t.Optional(
    t.Union([t.Literal("updates"), t.Literal("extends"), t.Literal("derives")]),
  ),
  source: t.Optional(t.String({ minLength: 1, maxLength: 120 })),
  tags: t.Optional(
    t.Array(t.String({ minLength: 1, maxLength: 80 }), { maxItems: 50 }),
  ),
  metadata: t.Optional(t.Record(t.String(), t.Unknown())),
  confidence: t.Optional(t.Number({ minimum: 0, maximum: 1 })),
  importance: t.Optional(t.Number({ minimum: 0, maximum: 1 })),
  validFrom: t.Optional(t.String()),
  validUntil: t.Optional(t.String()),
});

const forgetBody = t.Object({
  reason: t.Optional(t.String({ minLength: 1, maxLength: 500 })),
});

const bulkForgetBody = t.Object({
  ids: t.Array(t.String({ minLength: 1, maxLength: 200 }), {
    minItems: 1,
    maxItems: 1_000,
  }),
  reason: forgetBody.properties.reason,
});

const feedbackBody = t.Object({
  helpful: t.Boolean(),
  weight: t.Optional(t.Number({ minimum: 0.05, maximum: 1 })),
});

const tenantPurgeBody = t.Object({
  confirmTenantId: t.String({ minLength: 1, maxLength: 200 }),
});

const accountDeletionBody = t.Object({
  confirmEmail: t.String({ minLength: 3, maxLength: 320 }),
  confirmTenantId: t.String({ minLength: 1, maxLength: 200 }),
});

const graphImportBody = t.Object({
  confirmTenantId: t.String({ minLength: 1, maxLength: 200 }),
  mode: t.Union([t.Literal("replace"), t.Literal("merge")]),
  conflictPolicy: t.Optional(
    t.Union([
      t.Literal("skip"),
      t.Literal("overwrite"),
      t.Literal("semantic_merge"),
    ]),
  ),
  /** Omit for a native OpenMemory graph export. */
  profile: t.Optional(t.Literal("gemini")),
  export: t.Unknown(),
});

const conflictPolicyBody = t.Union([
  t.Literal("skip"),
  t.Literal("overwrite"),
  t.Literal("semantic_merge"),
]);

const snapshotCreateBody = t.Object({
  label: t.Optional(t.String({ minLength: 1, maxLength: 120 })),
});

const snapshotRestoreBody = t.Object({
  confirmTenantId: t.String({ minLength: 1, maxLength: 200 }),
  preview: t.Optional(t.Boolean()),
  mode: t.Optional(t.Union([t.Literal("replace"), t.Literal("merge")])),
  conflictPolicy: t.Optional(conflictPolicyBody),
});

const sandboxCreateBody = t.Object({
  name: t.String({ minLength: 1, maxLength: 80 }),
});

const sandboxPromoteBody = t.Object({
  preview: t.Optional(t.Boolean()),
  conflictPolicy: t.Optional(conflictPolicyBody),
});

const edgeBody = t.Object({
  sourceId: t.String({ minLength: 1 }),
  targetId: t.String({ minLength: 1 }),
  relationship: t.String({ minLength: 1, maxLength: 80 }),
  weight: t.Optional(t.Number({ minimum: 0, maximum: 1 })),
  metadata: t.Optional(t.Record(t.String(), t.Unknown())),
  validFrom: t.Optional(t.String()),
  validUntil: t.Optional(t.String()),
});

const contextBody = t.Object({
  q: t.String({ minLength: 1, maxLength: 4_000 }),
  limit: t.Optional(t.Number({ minimum: 1, maximum: 30 })),
  includeProfile: t.Optional(t.Boolean()),
  includeHistorical: t.Optional(t.Boolean()),
  asOf: t.Optional(t.String()),
  lens: t.Optional(t.String({ minLength: 1, maxLength: 64 })),
});

const sourceBody = t.Object({
  content: t.String({ minLength: 1, maxLength: 500_000 }),
  source: t.Optional(t.String({ minLength: 1, maxLength: 120 })),
  conversationId: t.Optional(t.String({ minLength: 1, maxLength: 200 })),
  title: t.Optional(t.String({ minLength: 1, maxLength: 200 })),
  tags: t.Optional(
    t.Array(t.String({ minLength: 1, maxLength: 80 }), { maxItems: 50 }),
  ),
  metadata: t.Optional(t.Record(t.String(), t.Unknown())),
  chunkSize: t.Optional(t.Number({ minimum: 400, maximum: 4_000 })),
  overlap: t.Optional(t.Number({ minimum: 0, maximum: 800 })),
});

const conversationMessageBody = t.Object({
  role: t.Union([
    t.Literal("system"),
    t.Literal("developer"),
    t.Literal("user"),
    t.Literal("assistant"),
    t.Literal("tool"),
  ]),
  content: t.String({ minLength: 1, maxLength: 200_000 }),
  name: t.Optional(t.String({ minLength: 1, maxLength: 120 })),
  timestamp: t.Optional(t.String()),
});

const conversationBody = t.Object({
  conversationId: t.String({ minLength: 1, maxLength: 200 }),
  source: t.Optional(t.String({ minLength: 1, maxLength: 120 })),
  title: t.Optional(t.String({ minLength: 1, maxLength: 200 })),
  tags: t.Optional(
    t.Array(t.String({ minLength: 1, maxLength: 80 }), { maxItems: 50 }),
  ),
  metadata: t.Optional(t.Record(t.String(), t.Unknown())),
  messages: t.Array(conversationMessageBody, {
    minItems: 1,
    maxItems: 1_000,
  }),
  chunkSize: t.Optional(t.Number({ minimum: 400, maximum: 4_000 })),
  overlap: t.Optional(t.Number({ minimum: 0, maximum: 800 })),
});

// Names are trimmed before they are stored, so a blank one would be empty.
const workspaceBody = t.Object({
  name: t.String({ minLength: 1, maxLength: 120, pattern: "\\S" }),
});

const accountProfileBody = t.Object({
  name: t.String({ minLength: 1, maxLength: 120, pattern: "\\S" }),
});

const workspaceMemberBody = t.Object({
  email: t.String({ minLength: 3, maxLength: 320 }),
  role: t.Optional(t.Union([t.Literal("admin"), t.Literal("member")])),
});

const dreamAnalyzeBody = t.Object({
  useAi: t.Optional(t.Boolean()),
  maxMemories: t.Optional(t.Number({ minimum: 2, maximum: 200 })),
  maxProposals: t.Optional(t.Number({ minimum: 1, maximum: 50 })),
  lens: t.Optional(t.String({ minLength: 1, maxLength: 64 })),
  nonDestructive: t.Optional(t.Boolean()),
});

const dreamApplyBody = t.Object({
  proposalIds: t.Optional(
    t.Array(t.String({ minLength: 1, maxLength: 200 }), { maxItems: 50 }),
  ),
});

const pluginHookSchema = t.Union([
  t.Literal("on_remember"),
  t.Literal("on_recall"),
  t.Literal("on_dream"),
]);

const pluginRuntimeSchema = t.Union([
  t.Literal("webhook"),
  t.Literal("dynamic_worker"),
]);

const pluginCreateBody = t.Object({
  name: t.String({ minLength: 1, maxLength: 80 }),
  description: t.Optional(t.String({ maxLength: 500 })),
  runtime: pluginRuntimeSchema,
  endpointUrl: t.Optional(t.String({ minLength: 1, maxLength: 2_048 })),
  workerScript: t.Optional(t.String({ minLength: 1, maxLength: 40 })),
  hooks: t.Array(pluginHookSchema, { minItems: 1, maxItems: 3 }),
  enabled: t.Optional(t.Boolean()),
  timeoutMs: t.Optional(t.Number({ minimum: 100, maximum: 3_000 })),
  signingSecret: t.Optional(t.String({ minLength: 32, maxLength: 256 })),
});

const pluginUpdateBody = t.Object({
  name: t.Optional(t.String({ minLength: 1, maxLength: 80 })),
  description: t.Optional(t.Union([t.String({ maxLength: 500 }), t.Null()])),
  runtime: t.Optional(pluginRuntimeSchema),
  endpointUrl: t.Optional(
    t.Union([t.String({ minLength: 1, maxLength: 2_048 }), t.Null()]),
  ),
  workerScript: t.Optional(
    t.Union([t.String({ minLength: 1, maxLength: 40 }), t.Null()]),
  ),
  hooks: t.Optional(t.Array(pluginHookSchema, { minItems: 1, maxItems: 3 })),
  enabled: t.Optional(t.Boolean()),
  timeoutMs: t.Optional(t.Number({ minimum: 100, maximum: 3_000 })),
  signingSecret: t.Optional(t.String({ minLength: 32, maxLength: 256 })),
  rotateSigningSecret: t.Optional(t.Boolean()),
});

const pluginTestBody = t.Object({
  hook: t.Optional(pluginHookSchema),
  sample: t.Optional(t.Record(t.String(), t.Unknown())),
});

type TenantContext = {
  tenant:
    | { tenantId: string; parentTenantId?: string; sandboxId?: string }
    | { error: string; message?: string }
    | { ok: false; error: "unauthorized"; message: string };
  graph: MemoryGraph | undefined;
  /** Parent tenant graph when the request targets a sandbox. */
  parentGraph?: MemoryGraph;
  /**
   * Graph that owns daily counters and the rate limit: the parent for sandbox
   * requests. The sandbox `graph` is already wrapped so its own quota calls
   * are charged here; only `maxMemories` is checked on the sandbox.
   */
  quotaGraph?: MemoryGraph;
  sandboxId?: string;
  sessionTenant: Awaited<ReturnType<typeof resolveSessionTenant>>;
  /**
   * Set when an OAuth access token is the identity. `sessionTenant` stays
   * undefined then, so the cookie CSRF checks do not apply to these calls.
   */
  bearerTenant?: BearerTenant;
  /** `WWW-Authenticate` value for a refused bearer token. */
  challenge?: string;
  plan: Awaited<ReturnType<typeof resolveTenantPlan>>;
  limits: ReturnType<typeof getPlanLimits>;
};

/** Cursor scope: the resolved tenant id, which differs inside a sandbox. */
function tenantScope(tenant: TenantContext["tenant"]) {
  return "tenantId" in tenant ? tenant.tenantId : "";
}

const tenantContexts = new WeakMap<Request, Promise<TenantContext>>();

/**
 * Resolved once per request: the auth hook and the route handler both need the
 * tenant, and each resolution costs two D1 queries plus a sandbox lookup.
 */
function withTenant(
  requestEnv: Env,
  request: Request,
  headers: HeaderSource,
): Promise<TenantContext> {
  let context = tenantContexts.get(request);
  if (!context) {
    context = resolveTenantContext(requestEnv, request, headers);
    tenantContexts.set(request, context);
  }
  return context;
}

async function resolveTenantContext(
  requestEnv: Env,
  request: Request,
  headers: HeaderSource,
): Promise<TenantContext> {
  const resolved = await resolveBaseTenant(requestEnv, request, headers);
  const base = { ...resolved, quotaGraph: resolved.graph };
  const rawSandbox = readHeader(headers, SANDBOX_HEADER);
  if (base.bearerTenant) {
    // Before the sandbox lookup: a token the route refuses never reaches the
    // tenant's Durable Object.
    assertBearerAccess(
      requestEnv,
      request,
      base.bearerTenant,
      rawSandbox !== undefined,
    );
  }
  if (rawSandbox === undefined || !base.graph || !("tenantId" in base.tenant)) {
    return base;
  }
  const target = await resolveSandboxTarget(
    requestEnv,
    base.graph,
    base.tenant.tenantId,
    rawSandbox,
  );
  if (!target.ok) {
    return {
      ...base,
      tenant: {
        error: target.error,
        message:
          "x-openmemory-sandbox must name a sandbox owned by the authenticated tenant.",
      },
      graph: undefined,
    };
  }
  return {
    ...base,
    tenant: {
      tenantId: target.tenantId,
      parentTenantId: base.tenant.tenantId,
      sandboxId: target.sandbox.id,
    },
    graph: target.graph,
    parentGraph: base.graph,
    quotaGraph: base.graph,
    sandboxId: target.sandbox.id,
  };
}

/** What an OAuth access token may do on this route; see v1-bearer-access. */
function assertBearerAccess(
  requestEnv: Env,
  request: Request,
  bearerTenant: BearerTenant,
  namesSandbox: boolean,
) {
  const requiredScopes = requiredV1BearerScopes(
    classifyV1BearerAccess(request.method, new URL(request.url).pathname),
  );
  if (!requiredScopes || namesSandbox) {
    throw new AuthGateError(errorStatus("session_required"), {
      error: "session_required" as const,
      message: requiredScopes
        ? "Sandboxes need a signed-in dashboard session. Drop the x-openmemory-sandbox header to use an OAuth access token."
        : "This route changes account-level data and needs a signed-in dashboard session. OAuth access tokens cannot call it.",
    });
  }
  const missingScope = requiredScopes.find(
    (scope) => !bearerTenant.scopes.has(scope),
  );
  if (missingScope) {
    throw new AuthGateError(
      errorStatus("invalid_scope"),
      {
        error: "invalid_scope" as const,
        required_scope: missingScope,
      },
      {
        "www-authenticate": insufficientScopeChallenge(
          resolveOAuthResource(requestEnv, request).resourceBaseURL,
          [...bearerTenant.scopes, ...requiredScopes],
        ),
      },
    );
  }
}

async function resolveBaseTenant(
  requestEnv: Env,
  request: Request,
  headers: HeaderSource,
): Promise<TenantContext> {
  // A verified token is the identity and, as on /mcp, passes the
  // OPENMEMORY_API_TOKEN gate. A refused one never falls back to the cookie.
  const bearer = await resolveBearerTenant(requestEnv, request, headers);
  if (bearer && !bearer.ok) {
    return {
      tenant: { error: bearer.error, message: bearer.message },
      graph: undefined,
      sessionTenant: undefined,
      challenge: bearer.challenge,
      plan: "free" as const,
      limits: getPlanLimits("free"),
    };
  }
  if (bearer) {
    const { bearerTenant } = bearer;
    const plan = await resolveTenantPlan(requestEnv, {
      userId: bearerTenant.userId,
      isLocalHeader: false,
    });
    return {
      tenant: { tenantId: bearerTenant.tenantId },
      graph: getGraph(requestEnv, bearerTenant.tenantId),
      sessionTenant: undefined,
      bearerTenant,
      plan,
      limits: getPlanLimits(plan),
    };
  }

  const auth = await resolveAuth(requestEnv, headers);
  if (!auth.ok) {
    return {
      tenant: auth,
      graph: undefined,
      sessionTenant: undefined,
      plan: "free" as const,
      limits: getPlanLimits("free"),
    };
  }

  const sessionTenant = await resolveSessionTenant(requestEnv, request);
  if (sessionTenant) {
    const plan = await resolveTenantPlan(requestEnv, {
      userId: sessionTenant.userId,
      email: sessionTenant.email,
      isLocalHeader: false,
    });
    return {
      tenant: sessionTenant,
      graph: getGraph(requestEnv, sessionTenant.tenantId),
      sessionTenant,
      plan,
      limits: getPlanLimits(plan),
    };
  }

  const tenant = resolveTenant(headers, {
    allowHeaderTenant: isLocalDevelopmentRequest(request),
  });
  if ("error" in tenant) {
    return {
      tenant,
      graph: undefined,
      sessionTenant: undefined,
      plan: "free" as const,
      limits: getPlanLimits("free"),
    };
  }

  const plan = await resolveTenantPlan(requestEnv, { isLocalHeader: true });
  return {
    tenant,
    graph: getGraph(requestEnv, tenant.tenantId),
    sessionTenant: undefined,
    plan,
    limits: getPlanLimits(plan),
  };
}

function readHeader(headers: HeaderSource, name: string) {
  if (headers instanceof Headers) return headers.get(name) ?? undefined;
  return headers[name] ?? headers[name.toLowerCase()];
}

function lensNotFound() {
  return new RouteError(
    404,
    "lens_not_found",
    "No lens has this id. List lenses with GET /v1/lenses.",
  );
}

/**
 * `memory:write` covers adding to the graph and undoing that. Only the
 * dashboard may apply or undo a run that retires or rewrites memories.
 */
function assertDreamRunAccess(
  { bearerTenant }: Pick<TenantContext, "bearerTenant">,
  run: Pick<DreamRun, "nonDestructive">,
) {
  if (!bearerTenant || run.nonDestructive) return;
  throw new RouteError(
    403,
    "session_required",
    "This dream run rewrites memories and needs a signed-in dashboard session. OAuth access tokens can only apply or revert non-destructive runs.",
  );
}

/** Refuses an unknown lens instead of reading the whole graph. */
async function requireLens(
  graph: Pick<MemoryGraph, "getLens">,
  lens: string | undefined,
) {
  if (lens !== undefined && !(await graph.getLens(lens))) throw lensNotFound();
}

/** Snapshot and sandbox management only runs against the parent tenant. */
function assertParentTenantContext(context: TenantContext) {
  if (context.sandboxId) {
    throw new RouteError(
      409,
      "sandbox_context_not_allowed",
      "Snapshot and sandbox management run on the parent tenant. Drop the x-openmemory-sandbox header.",
    );
  }
}

/** Accepts the raw tenant id (sandbox ids keep `~`) or its normalized form. */
function confirmsTenant(raw: string, tenantId: string) {
  return raw.trim() === tenantId || normalizeTenantId(raw) === tenantId;
}

/** Shared by import preview and import, so both resolve the same memories. */
async function resolveImportPayload(
  body: typeof graphImportBody.static,
  graph: Pick<MemoryGraph, "exportGraph">,
) {
  if (body.profile === "gemini") {
    if (body.mode !== "merge" || (body.conflictPolicy ?? "skip") !== "skip") {
      throw new GeminiProfileError(
        "gemini_import_unsupported_mode",
        'A Gemini import only supports mode "merge" with conflictPolicy "skip".',
      );
    }
    const { graphExport, summary } = await resolveGeminiImport({
      payload: body.export,
      loadExisting: async () => (await readGraphExport(graph)).memories,
      now: new Date().toISOString(),
    });
    return { graphExport, gemini: summary };
  }
  const graphExport = GraphExportPayloadSchema.safeParse(body.export);
  if (!graphExport.success) {
    throw new RouteError(
      400,
      "invalid_graph_export",
      "The import payload must be an OpenMemory graph export.",
    );
  }
  return { graphExport: graphExport.data, gemini: undefined };
}

function errorStatus(error: string) {
  if (error === "sandbox_not_found") return 404;
  if (error === "session_required" || error === "invalid_scope") return 403;
  return error === "missing_tenant" ||
    error === "unauthorized" ||
    error === "header_tenant_disabled"
    ? 401
    : 400;
}

function tenantError(
  tenant: Awaited<ReturnType<typeof withTenant>>["tenant"],
): string {
  return "error" in tenant && tenant.error ? tenant.error : "unauthorized";
}

const HTML_SECURITY_HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "content-security-policy":
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
  "x-frame-options": "DENY",
  "referrer-policy": "no-referrer",
  "cache-control": "no-store",
} as const;

class AuthGateError extends Error {
  constructor(
    readonly statusCode: number,
    readonly payload: unknown,
    readonly headers?: Record<string, string>,
  ) {
    super("auth_gate");
  }
}

/** Elysia's own request errors, which already map to 4xx responses. */
const FRAMEWORK_ERROR_CODES = new Set([
  "INVALID_COOKIE_SIGNATURE",
  "INVALID_FILE_TYPE",
  "NOT_FOUND",
  "PARSE",
  "VALIDATION",
]);

function reportRequestError(
  requestEnv: Env,
  request: Request,
  error: unknown,
  requestId?: string,
) {
  const event = "openmemory.request_error";
  const message = loggableErrorMessage(error);
  console.error(JSON.stringify({ event, requestId, message }));
  writeErrorAnalytics(requestEnv, { event, message, request });
}

export const app = new Elysia({ adapter: CloudflareAdapter })
  .derive(({ request }) => ({
    requestEnv: getRequestEnv(request),
  }))
  .onError(({ code, error, request, status }) => {
    if (error instanceof AuthGateError) {
      return error.headers
        ? jsonResponse(error.payload, {
            status: error.statusCode,
            headers: error.headers,
          })
        : status(error.statusCode, error.payload);
    }
    if (error instanceof WorkspaceAccessError) {
      return status(error.status, { error: error.error });
    }
    if (error instanceof RouteError) {
      if (error.cause) {
        reportRequestError(getRequestEnv(request), request, error.cause);
      }
      const { safetySnapshot } = error;
      const payload = {
        error: error.code,
        ...(error.message !== error.code ? { message: error.message } : {}),
      };
      if (!safetySnapshot) return status(error.status, payload);
      return jsonResponse(
        { ...payload, safetySnapshot },
        {
          status: error.status,
          headers: safetySnapshotHeaders(safetySnapshot),
        },
      );
    }
    if (error instanceof GeminiProfileError) {
      return status(error.code === "gemini_export_too_large" ? 409 : 400, {
        error: error.code,
        message: error.message,
      });
    }
    if (error instanceof PlanQuotaError) {
      return jsonResponse(planErrorPayload(getRequestEnv(request), error), {
        status: error.status,
        headers: planRateLimitHeaders(error),
      });
    }
    if (error instanceof ZodError) {
      return status(400, {
        error: "invalid_request" as const,
        issues: error.issues,
      });
    }
    if (error instanceof Error && !FRAMEWORK_ERROR_CODES.has(String(code))) {
      // Left alone, Elysia would send `error.message` to the client, and a
      // failed query's message holds its SQL and bound values.
      reportRequestError(getRequestEnv(request), request, error);
      const unavailable = error instanceof ServiceUnavailableError;
      return jsonResponse(
        {
          error: unavailable ? error.code : "internal_error",
          message: "OpenMemory could not complete the request.",
        },
        { status: unavailable ? error.status : 500 },
      );
    }
  })
  .onTransform(({ params, request, route }) => {
    // The router leaves an encoded "/" as it is, but ids can hold one.
    if (!params) return;
    const segments = new URL(request.url).pathname.split("/");
    for (const [index, name] of route.split("/").entries()) {
      const segment = segments[index];
      if (!name.startsWith(":") || !segment?.includes("%")) continue;
      try {
        (params as Record<string, string>)[name.slice(1)] =
          decodeURIComponent(segment);
      } catch {
        // Not valid encoding: no stored id matches what the router kept.
      }
    }
  })
  .onTransform(async ({ headers, request }) => {
    const requestEnv = getRequestEnv(request);
    const pathname = new URL(request.url).pathname;
    const normalizedPath = pathname.replace(/\/+$/, "") || "/";
    if (!normalizedPath.startsWith("/v1/")) return;
    if (
      normalizedPath === "/v1/account" ||
      normalizedPath.startsWith("/v1/account/") ||
      normalizedPath.startsWith("/v1/oauth/")
    ) {
      const session = await resolveOpenMemorySession(requestEnv, request);
      if (!session) {
        throw new AuthGateError(401, { error: "unauthorized" as const });
      }
      if (
        normalizedPath.startsWith("/v1/oauth/") &&
        request.method !== "GET" &&
        request.method !== "HEAD"
      ) {
        try {
          assertWorkspaceRequestOrigin(requestEnv, request);
        } catch (error) {
          if (
            normalizedPath === "/v1/oauth/clients" &&
            error instanceof WorkspaceAccessError &&
            error.error === "json_required"
          ) {
            throw new AuthGateError(415, {
              error: "unsupported_media_type" as const,
            });
          }
          throw error;
        }
      }
      const tenantId = normalizeTenantId(session.user.id);
      if (tenantId && requestEnv.MEMORY_GRAPHS) {
        const plan = await resolveTenantPlan(requestEnv, {
          userId: session.user.id,
          email: session.user.email,
          isLocalHeader: false,
        });
        await enforceTenantRateLimit(
          requestEnv,
          request,
          getGraph(requestEnv, tenantId),
          plan,
          getPlanLimits(plan),
        );
      }
      return;
    }
    const {
      tenant,
      graph,
      quotaGraph,
      sandboxId,
      sessionTenant,
      challenge,
      plan,
      limits,
    } = await withTenant(
      requestEnv,
      request,
      headers as Record<string, string | undefined>,
    );
    if (!graph) {
      throw new AuthGateError(
        errorStatus(tenantError(tenant)),
        tenant,
        challenge ? { "www-authenticate": challenge } : undefined,
      );
    }
    if (sandboxId && normalizedPath.startsWith("/v1/plugins")) {
      // Plugins would multiply maxPlugins and outbound webhooks per sandbox.
      throw new RouteError(
        409,
        "sandbox_not_supported",
        "Plugins are managed on the parent memory graph. Drop the x-openmemory-sandbox header.",
      );
    }
    if (
      sessionTenant &&
      request.method !== "GET" &&
      request.method !== "HEAD"
    ) {
      assertWorkspaceRequestOrigin(requestEnv, request, {
        requireJson:
          normalizedPath !== "/v1/exports" &&
          normalizedPath !== "/v1/index/repair" &&
          !/^\/v1\/dream\/runs\/[^/]+\/revert$/.test(normalizedPath),
      });
    }
    // Sandbox traffic shares the parent tenant's per-minute budget.
    await enforceTenantRateLimit(
      requestEnv,
      request,
      quotaGraph ?? graph,
      plan,
      limits,
    );
  })
  .get(
    "/login",
    () =>
      new Response(LOGIN_HTML, {
        headers: HTML_SECURITY_HEADERS,
      }),
  )
  .get(
    "/consent",
    () =>
      new Response(CONSENT_HTML, {
        headers: HTML_SECURITY_HEADERS,
      }),
  )
  .get(
    "/device",
    () =>
      new Response(DEVICE_HTML, {
        headers: HTML_SECURITY_HEADERS,
      }),
  )
  .get("/health", () => ({
    ok: true,
    service: "openmemory-api",
    features: ["graph-memory", "profile", "context", "mcp-json-rpc"],
  }))
  .get("/health/ready", async ({ requestEnv, status }) => {
    const ready = await checkDeepReadiness(requestEnv);
    return status(ready.status, ready.body);
  })
  .get("/v1/account", async ({ request, requestEnv, status }) => {
    const result = await getAccount(requestEnv, request);
    return status(result.status, result.body);
  })
  .delete(
    "/v1/account",
    async ({ body, request, requestEnv, status }) => {
      const session = await resolveOpenMemorySession(requestEnv, request);
      if (!session) {
        return status(401, { error: "unauthorized" as const });
      }
      if (!requestEnv.AUTH_DB) {
        return status(503, { error: "auth_db_unavailable" as const });
      }

      const tenantId = normalizeTenantId(session.user.id);
      if (
        !tenantId ||
        normalizeTenantId(body.confirmTenantId) !== tenantId ||
        body.confirmEmail.trim().toLowerCase() !==
          session.user.email.trim().toLowerCase()
      ) {
        return status(409, {
          error: "account_confirmation_mismatch" as const,
          message:
            "confirmEmail and confirmTenantId must match the authenticated account before deletion.",
        });
      }

      const graph = getGraph(requestEnv, tenantId);
      // Account deletion removes sandboxes and snapshots; tenant purge keeps them.
      const recovery = await deleteTenantSnapshotsAndSandboxes(
        requestEnv,
        graph,
        tenantId,
      );
      if (recovery.sandboxErrors > 0) {
        // Abort before touching the owner so no sandbox is orphaned; the
        // registry rows stay so a retry can finish the cleanup.
        return status(500, {
          error: "sandbox_cleanup_failed" as const,
          message:
            "Some sandboxes could not be deleted. Nothing else was deleted; retry account deletion.",
          sandboxErrors: recovery.sandboxErrors,
          sandboxesDeleted: recovery.sandboxesDeleted,
        });
      }
      const purged = await graph.purgeTenantData(true);
      const vectorIndex = await deleteTenantVectors(
        requestEnv,
        tenantId,
        purged.deletedMemoryIds,
        purged.purgedGeneration,
      );
      const exports = await deleteTenantExports(requestEnv, tenantId);
      const deleted = await deleteAccountControlPlane(requestEnv, request, {
        confirmEmail: body.confirmEmail,
        confirmTenantId: body.confirmTenantId,
        tenantId,
      });
      if (deleted.status !== 200) {
        return status(deleted.status, deleted.body);
      }

      return status(deleted.status, {
        ...deleted.body,
        graph: {
          memoriesDeleted: purged.memoriesDeleted,
          edgesDeleted: purged.edgesDeleted,
          tagsDeleted: purged.tagsDeleted,
          entitiesDeleted: purged.entitiesDeleted,
          ingestionJobsDeleted: purged.ingestionJobsDeleted,
          vectorIndex,
          exports,
          snapshots: recovery.snapshots,
          sandboxesDeleted: recovery.sandboxesDeleted,
          sandboxErrors: recovery.sandboxErrors,
          purgedAt: purged.purgedAt,
        },
      });
    },
    { body: accountDeletionBody },
  )
  .patch(
    "/v1/account/profile",
    async ({ body, request, requestEnv, status }) => {
      const result = await updateAccountProfile(requestEnv, request, body);
      return status(result.status, result.body);
    },
    { body: accountProfileBody },
  )
  .patch(
    "/v1/account/workspace",
    async ({ body, request, requestEnv, status }) => {
      const result = await renameWorkspace(requestEnv, request, body);
      return status(result.status, result.body);
    },
    { body: workspaceBody },
  )
  .post(
    "/v1/account/members",
    async ({ body, request, requestEnv, status }) => {
      const result = await inviteWorkspaceMember(requestEnv, request, body);
      return status(result.status, result.body);
    },
    { body: workspaceMemberBody },
  )
  .delete(
    "/v1/account/members/:memberId",
    async ({ params, request, requestEnv, status }) => {
      const result = await removeWorkspaceMember(
        requestEnv,
        request,
        params.memberId,
      );
      return status(result.status, result.body);
    },
  )
  .delete(
    "/v1/tenant",
    async ({ body, headers, request, requestEnv, set, status }) => {
      const context = await withTenant(requestEnv, request, headers);
      const { tenant, graph, limits } = context;
      if (!graph) {
        return status(errorStatus(tenantError(tenant)), tenant);
      }

      const tenantId = "tenantId" in tenant ? tenant.tenantId : "";
      if (body.confirmTenantId !== tenantId) {
        return status(409, {
          error: "tenant_confirmation_mismatch" as const,
          message:
            "confirmTenantId must match the resolved tenant before data is purged.",
        });
      }

      const safetySnapshot = await takeSafetySnapshot({
        env: requestEnv,
        tenantId,
        graph,
        limits,
        trigger: "tenant_purge",
        isSandbox: Boolean(context.sandboxId),
      });
      Object.assign(set.headers, safetySnapshotHeaders(safetySnapshot));
      const purged = await graph.purgeTenantData();
      const vectorIndex = await deleteTenantVectors(
        requestEnv,
        tenantId,
        purged.deletedMemoryIds,
        purged.purgedGeneration,
      );
      const exports = await deleteTenantExports(requestEnv, tenantId);

      return {
        tenantId,
        safetySnapshot,
        memoriesDeleted: purged.memoriesDeleted,
        edgesDeleted: purged.edgesDeleted,
        tagsDeleted: purged.tagsDeleted,
        entitiesDeleted: purged.entitiesDeleted,
        ingestionJobsDeleted: purged.ingestionJobsDeleted,
        vectorIndex,
        exports,
        purgedAt: purged.purgedAt,
      };
    },
    { body: tenantPurgeBody },
  )
  .post(
    "/v1/memories",
    async ({ body, headers, request, requestEnv, status }) => {
      const { tenant, graph, plan, limits } = await withTenant(
        requestEnv,
        request,
        headers,
      );
      if (!graph) {
        return status(errorStatus(tenantError(tenant)), tenant);
      }

      const tenantId = "tenantId" in tenant ? tenant.tenantId : "";
      // on_remember plugins run inside createAndIndexMemory and fail open.
      const { memory } = await createAndIndexMemory({
        env: requestEnv,
        tenantId,
        graph,
        input: {
          source: "api",
          tags: [],
          metadata: {},
          ...body,
        },
        plan,
        limits,
      });
      return status(201, memory);
    },
    { body: memoryBody },
  )
  .post(
    "/v1/ingest",
    async ({ body, headers, request, requestEnv, status }) => {
      const { tenant, graph, plan, limits } = await withTenant(
        requestEnv,
        request,
        headers,
      );
      if (!graph) {
        return status(errorStatus(tenantError(tenant)), tenant);
      }

      const tenantId = "tenantId" in tenant ? tenant.tenantId : "";
      const { memory, edges } = await createAndIndexMemory({
        env: requestEnv,
        tenantId,
        graph,
        input: {
          source: "ingest",
          tags: [],
          metadata: {},
          ...body,
        },
        plan,
        limits,
      });
      return status(201, { memory, edges });
    },
    { body: memoryBody },
  )
  .post(
    "/v1/sources",
    async ({ body, headers, request, requestEnv, status }) => {
      const { tenant, graph, plan, limits } = await withTenant(
        requestEnv,
        request,
        headers,
      );
      if (!graph) {
        return status(errorStatus(tenantError(tenant)), tenant);
      }

      const input = IngestSourceSchema.parse({
        source: "document",
        tags: [],
        metadata: {},
        ...body,
      });
      assertSourceContentLength(plan, limits, input.content.length);
      const chunks = chunkSourceContent(input.content, {
        chunkSize: input.chunkSize,
        overlap: input.overlap,
      });
      if (chunks.length === 0) {
        return status(400, {
          error: "empty_source" as const,
          message: "Source content must contain non-whitespace text.",
        });
      }
      for (const chunk of chunks) {
        assertMemoryContentLength(plan, limits, chunk.content);
      }
      await enforceWriteQuota(graph, plan, limits, {
        memoryDelta: chunks.length,
        writeCost: Math.max(1, chunks.length),
      });
      const sourceId = createSourceId();
      const tenantId = "tenantId" in tenant ? tenant.tenantId : "";
      return status(
        201,
        await ingestSourceDocument({
          env: requestEnv,
          graph,
          input,
          sourceId,
          tenantId,
          extractionReason: "source",
        }),
      );
    },
    { body: sourceBody },
  )
  .post(
    "/v1/sources/async",
    async ({ body, headers, request, requestEnv, status }) => {
      const { tenant, graph, plan, limits } = await withTenant(
        requestEnv,
        request,
        headers,
      );
      if (!graph) {
        return status(errorStatus(tenantError(tenant)), tenant);
      }
      assertAsyncIngestionAllowed(plan, limits);
      if (!requestEnv.SOURCE_INGESTION_QUEUE) {
        return status(503, {
          error: "source_ingestion_queue_unavailable" as const,
        });
      }

      const input = IngestSourceSchema.parse({
        source: "document",
        tags: [],
        metadata: {},
        ...body,
      });
      assertSourceContentLength(plan, limits, input.content.length);
      const chunks = chunkSourceContent(input.content, {
        chunkSize: input.chunkSize,
        overlap: input.overlap,
      });
      if (chunks.length === 0) {
        return status(400, {
          error: "empty_source" as const,
          message: "Source content must contain non-whitespace text.",
        });
      }
      for (const chunk of chunks) {
        assertMemoryContentLength(plan, limits, chunk.content);
      }
      await enforceWriteQuota(graph, plan, limits, {
        memoryDelta: chunks.length,
        writeCost: Math.max(1, chunks.length),
      });
      const sourceId = createSourceId();
      const tenantId = "tenantId" in tenant ? tenant.tenantId : "";
      const job = await graph.createIngestionJob({
        sourceId,
        input,
        metadata: {
          strategy: "queue-workflow-source-ingestion-v1",
          queue:
            requestEnv.SOURCE_INGESTION_QUEUE_NAME ??
            SOURCE_INGESTION_QUEUE_NAME,
        },
      });
      await enqueueSourceIngestion(requestEnv.SOURCE_INGESTION_QUEUE, graph, {
        version: 1,
        sourceId,
        tenantId,
        requestedAt: job.createdAt,
        generation: job.generation,
      });

      return status(202, job);
    },
    { body: sourceBody },
  )
  .post(
    "/v1/conversations",
    async ({ body, headers, request, requestEnv, status }) => {
      const { tenant, graph, plan, limits } = await withTenant(
        requestEnv,
        request,
        headers,
      );
      if (!graph) {
        return status(errorStatus(tenantError(tenant)), tenant);
      }

      const input = IngestConversationSchema.parse({
        source: "conversation",
        tags: [],
        metadata: {},
        ...body,
      });
      const chunks = chunkConversationMessages(input.messages, {
        chunkSize: input.chunkSize,
        overlap: input.overlap,
      });
      if (chunks.length === 0) {
        return status(400, {
          error: "empty_conversation" as const,
          message: "Conversation messages must contain non-whitespace text.",
        });
      }
      const totalChars = input.messages.reduce(
        (sum, message) => sum + message.content.length,
        0,
      );
      assertSourceContentLength(plan, limits, totalChars);
      for (const chunk of chunks) {
        assertMemoryContentLength(plan, limits, chunk.content);
      }
      await enforceWriteQuota(graph, plan, limits, {
        memoryDelta: chunks.length,
        writeCost: Math.max(1, chunks.length),
      });
      const sourceId = createSourceId();
      const tenantId = "tenantId" in tenant ? tenant.tenantId : "";
      return status(
        201,
        await ingestConversationTranscript({
          env: requestEnv,
          graph,
          input,
          sourceId,
          tenantId,
          extractionReason: "source",
        }),
      );
    },
    { body: conversationBody },
  )
  .post(
    "/v1/conversations/async",
    async ({ body, headers, request, requestEnv, status }) => {
      const { tenant, graph, plan, limits } = await withTenant(
        requestEnv,
        request,
        headers,
      );
      if (!graph) {
        return status(errorStatus(tenantError(tenant)), tenant);
      }
      assertAsyncIngestionAllowed(plan, limits);
      if (!requestEnv.SOURCE_INGESTION_QUEUE) {
        return status(503, {
          error: "source_ingestion_queue_unavailable" as const,
        });
      }

      const input = IngestConversationSchema.parse({
        source: "conversation",
        tags: [],
        metadata: {},
        ...body,
      });
      const chunks = chunkConversationMessages(input.messages, {
        chunkSize: input.chunkSize,
        overlap: input.overlap,
      });
      if (chunks.length === 0) {
        return status(400, {
          error: "empty_conversation" as const,
          message: "Conversation messages must contain non-whitespace text.",
        });
      }
      const totalChars = input.messages.reduce(
        (sum, message) => sum + message.content.length,
        0,
      );
      assertSourceContentLength(plan, limits, totalChars);
      for (const chunk of chunks) {
        assertMemoryContentLength(plan, limits, chunk.content);
      }
      await enforceWriteQuota(graph, plan, limits, {
        memoryDelta: chunks.length,
        writeCost: Math.max(1, chunks.length),
      });
      const sourceId = createSourceId();
      const tenantId = "tenantId" in tenant ? tenant.tenantId : "";
      const job = await graph.createIngestionJob({
        sourceId,
        input,
        metadata: {
          kind: "conversation",
          conversationId: input.conversationId,
          strategy: "queue-workflow-conversation-ingestion-v1",
          queue:
            requestEnv.SOURCE_INGESTION_QUEUE_NAME ??
            SOURCE_INGESTION_QUEUE_NAME,
        },
      });
      await enqueueSourceIngestion(requestEnv.SOURCE_INGESTION_QUEUE, graph, {
        kind: "conversation",
        version: 1,
        sourceId,
        tenantId,
        requestedAt: job.createdAt,
        generation: job.generation,
      });

      return status(202, job);
    },
    { body: conversationBody },
  )
  .get(
    "/v1/sources/:sourceId",
    async ({ headers, params, request, requestEnv, status }) => {
      const { tenant, graph } = await withTenant(requestEnv, request, headers);
      if (!graph) {
        return status(errorStatus(tenantError(tenant)), tenant);
      }

      const job = await graph.getIngestionJob(params.sourceId);
      if (!job) {
        return status(404, { error: "not_found" as const });
      }
      return job;
    },
  )
  .get(
    "/v1/memories",
    async ({ headers, query, request, requestEnv, set, status }) => {
      const { tenant, graph } = await withTenant(requestEnv, request, headers);
      if (!graph) {
        return status(errorStatus(tenantError(tenant)), tenant);
      }

      const rawQuery = query as RawQuery;
      if (wantsMemoryPage(rawQuery)) {
        const parsed = parseMemoryPageQuery(rawQuery, tenantScope(tenant));
        if (!parsed.ok) {
          return status(400, parsed.error);
        }
        await requireLens(graph, parsed.value.lens);
        return graph.listMemoriesPage(parsed.value);
      }

      // Legacy shape: a bare array with offset paging and count headers.
      const limit = parsePaginationParam(query.limit, 200, 1, 1000);
      const offset = parsePaginationParam(
        query.offset,
        0,
        0,
        Number.MAX_SAFE_INTEGER,
      );
      const includeHistorical = query.includeHistorical === "true";
      const [memories, total] = await Promise.all([
        graph.listMemories(limit, includeHistorical, offset),
        graph.countMemories(includeHistorical),
      ]);
      set.headers["x-total-count"] = String(total);
      set.headers["x-has-more"] = String(offset + memories.length < total);
      return memories;
    },
  )
  // Registered ahead of the `/v1/memories/:id` routes so the static path is
  // never read as a memory id.
  .post(
    "/v1/memories/forget",
    async ({ body, headers, request, requestEnv, set, status }) => {
      const context = await withTenant(requestEnv, request, headers);
      const { tenant, graph, limits } = context;
      if (!graph) {
        return status(errorStatus(tenantError(tenant)), tenant);
      }

      const tenantId = "tenantId" in tenant ? tenant.tenantId : "";
      const ids = [...new Set(body.ids)];
      // A request that would forget nothing (a retry, or only unknown ids)
      // takes no snapshot and writes nothing. Snapshots here are never
      // debounced, so repeats would otherwise push the snapshot that holds
      // the real undo out of the retention window.
      const preview = await graph.classifyMemoriesForForget(ids);
      if (preview.live.length === 0) {
        return {
          forgotten: [],
          alreadyForgotten: preview.alreadyForgotten,
          notFound: preview.notFound,
          vectorIndex: await deleteTenantVectors(requestEnv, tenantId, []),
          safetySnapshot: {
            status: "skipped" as const,
            reason: "nothing_to_forget" as const,
          },
        };
      }
      const safetySnapshot = await takeSafetySnapshot({
        env: requestEnv,
        tenantId,
        graph,
        limits,
        trigger: "bulk_forget",
        isSandbox: Boolean(context.sandboxId),
      });
      // Fails closed, unlike the other destructive routes: single forget is
      // still available, so refusing here never locks anyone out of managing
      // their data, and a bulk forget with no snapshot has no undo.
      if (safetySnapshot.status === "failed") {
        throw new RouteError(
          503,
          safetySnapshot.warning,
          "Nothing was forgotten: the safety snapshot could not be taken. Forgetting a single memory is still available.",
          safetySnapshot,
        );
      }
      Object.assign(set.headers, safetySnapshotHeaders(safetySnapshot));
      const result = await forgetAndDeindexMemories({
        env: requestEnv,
        tenantId,
        graph,
        memoryIds: ids,
        input: { reason: body.reason },
      });

      return {
        forgotten: result.forgotten,
        alreadyForgotten: result.alreadyForgotten,
        notFound: result.notFound,
        vectorIndex: result.vectorIndex,
        safetySnapshot,
      };
    },
    { body: bulkForgetBody },
  )
  .get(
    "/v1/memories/:id",
    async ({ headers, params, request, requestEnv, status }) => {
      const { tenant, graph } = await withTenant(requestEnv, request, headers);
      if (!graph) {
        return status(errorStatus(tenantError(tenant)), tenant);
      }

      const memory = await graph.getMemory(params.id);
      if (!memory) {
        return status(404, { error: "not_found" as const });
      }

      return memory;
    },
  )
  .get(
    "/v1/memories/:id/history",
    async ({ headers, params, query, request, requestEnv, status }) => {
      const { tenant, graph } = await withTenant(requestEnv, request, headers);
      if (!graph) {
        return status(errorStatus(tenantError(tenant)), tenant);
      }

      const history = await graph.getMemoryHistory(
        params.id,
        parsePaginationParam(query.limit, 50, 1, 200),
      );
      if (!history) {
        return status(404, { error: "not_found" as const });
      }
      return history;
    },
  )
  .patch(
    "/v1/memories/:id",
    async ({ body, headers, params, request, requestEnv, status }) => {
      const { tenant, graph, plan, limits } = await withTenant(
        requestEnv,
        request,
        headers,
      );
      if (!graph) {
        return status(errorStatus(tenantError(tenant)), tenant);
      }

      const parsed = UpdateMemorySchema.parse(
        enrichMemoryInput(stripPluginEnrichment({ metadata: {}, ...body }), {
          preserveOmittedTags: true,
        }),
      );
      assertMemoryContentLength(plan, limits, parsed.content);

      const generation = await graph.getIngestionGeneration();
      const updated = await graph.updateMemoryWithQuota(
        params.id,
        parsed,
        generation,
        {
          maxMemories: limits.maxMemories,
          dailyWrites: limits.dailyWrites,
        },
      );
      if (!updated.ok) {
        throwWriteQuotaFailure(plan, updated.quota);
      }
      const memory = updated.memory;
      if (!memory) {
        return status(404, { error: "not_found" as const });
      }
      const tenantId = "tenantId" in tenant ? tenant.tenantId : "";
      if (parsed.relationship === "updates") {
        await deleteTenantVectors(
          requestEnv,
          tenantId,
          [params.id],
          generation,
        );
      }
      await indexMemoryWithGeneration(
        requestEnv,
        tenantId,
        graph,
        memory,
        generation,
      );
      await graph.linkRelatedMemories(memory.id, generation);
      await enqueueSavedMemoryExtraction(requestEnv, {
        memoryId: memory.id,
        generation,
        reason: "update",
        tenantId,
      });
      return memory;
    },
    { body: updateBody },
  )
  .delete(
    "/v1/memories/:id",
    async ({ body, headers, params, request, requestEnv, status }) => {
      const { tenant, graph } = await withTenant(requestEnv, request, headers);
      if (!graph) {
        return status(errorStatus(tenantError(tenant)), tenant);
      }

      const tenantId = "tenantId" in tenant ? tenant.tenantId : "";
      const memory = await forgetAndDeindexMemory({
        env: requestEnv,
        tenantId,
        graph,
        memoryId: params.id,
        input: body ?? {},
      });
      if (!memory) {
        return status(404, { error: "not_found" as const });
      }
      return memory;
    },
    { body: t.Optional(forgetBody) },
  )
  .post(
    "/v1/memories/:id/feedback",
    async ({ body, headers, params, request, requestEnv, status }) => {
      const { tenant, graph, plan, limits } = await withTenant(
        requestEnv,
        request,
        headers,
      );
      if (!graph) {
        return status(errorStatus(tenantError(tenant)), tenant);
      }

      const parsed = MemoryFeedbackSchema.parse(body);
      const reinforced = await graph.reinforceMemoryWithQuota(
        params.id,
        parsed,
        {
          maxMemories: limits.maxMemories,
          dailyWrites: limits.dailyWrites,
        },
      );
      if (!reinforced.ok) {
        throwWriteQuotaFailure(plan, reinforced.quota);
      }
      if (!reinforced.memory) {
        return status(404, { error: "not_found" as const });
      }
      return reinforced.memory;
    },
    { body: feedbackBody },
  )
  .post(
    "/v1/search",
    async ({ body, headers, request, requestEnv, status }) => {
      const { tenant, graph, plan, limits } = await withTenant(
        requestEnv,
        request,
        headers,
      );
      if (!graph) {
        return status(errorStatus(tenantError(tenant)), tenant);
      }

      const parsedSearch = SearchSchema.parse({
        limit: 10,
        tags: [],
        ...body,
      });
      await requireLens(graph, parsedSearch.lens);
      await enforceDailyQuota(graph, plan, limits, "recalls", 1);

      // on_recall plugins run inside searchMemories and fail open.
      return searchMemories(
        requestEnv,
        "tenantId" in tenant ? tenant.tenantId : "",
        graph,
        parsedSearch,
        {
          allowAiRerank: limits.allowAiRerank,
          maxPlugins: limits.maxPlugins,
        },
      );
    },
    { body: searchBody },
  )
  .post(
    "/v1/recall",
    async ({ body, headers, request, requestEnv, status }) => {
      const { tenant, graph, plan, limits } = await withTenant(
        requestEnv,
        request,
        headers,
      );
      if (!graph) {
        return status(errorStatus(tenantError(tenant)), tenant);
      }

      const parsedSearch = SearchSchema.parse({
        limit: 10,
        tags: [],
        ...body,
      });
      await requireLens(graph, parsedSearch.lens);
      await enforceDailyQuota(graph, plan, limits, "recalls", 1);

      // on_recall plugins run inside searchMemories and fail open.
      return searchMemories(
        requestEnv,
        "tenantId" in tenant ? tenant.tenantId : "",
        graph,
        parsedSearch,
        {
          allowAiRerank: limits.allowAiRerank,
          maxPlugins: limits.maxPlugins,
        },
      );
    },
    { body: searchBody },
  )
  .post(
    "/v1/context",
    async ({ body, headers, request, requestEnv, status }) => {
      const { tenant, graph, plan, limits } = await withTenant(
        requestEnv,
        request,
        headers,
      );
      if (!graph) {
        return status(errorStatus(tenantError(tenant)), tenant);
      }

      const parsedContext = ContextSchema.parse(body);
      await requireLens(graph, parsedContext.lens);
      await enforceDailyQuota(graph, plan, limits, "recalls", 1);

      return buildRecallContext(
        requestEnv,
        "tenantId" in tenant ? tenant.tenantId : "",
        graph,
        parsedContext,
        {
          allowAiRerank: limits.allowAiRerank,
          maxPlugins: limits.maxPlugins,
        },
      );
    },
    { body: contextBody },
  )
  .get(
    "/v1/profile",
    async ({ headers, query, request, requestEnv, status }) => {
      const { tenant, graph } = await withTenant(requestEnv, request, headers);
      if (!graph) {
        return status(errorStatus(tenantError(tenant)), tenant);
      }

      await requireLens(graph, query.lens);
      return graph.getProfile(undefined, query.lens);
    },
  )
  .get("/v1/lenses", async ({ headers, request, requestEnv, status }) => {
    const { tenant, graph } = await withTenant(requestEnv, request, headers);
    if (!graph) {
      return status(errorStatus(tenantError(tenant)), tenant);
    }

    return { lenses: await graph.listLenses() };
  })
  .put(
    "/v1/lenses/:lensId",
    async ({ body, headers, params, request, requestEnv, status }) => {
      const { tenant, graph } = await withTenant(requestEnv, request, headers);
      if (!graph) {
        return status(errorStatus(tenantError(tenant)), tenant);
      }

      const lens = await graph.saveLens(
        LensIdSchema.parse(params.lensId),
        LensInputSchema.strict().parse(body ?? {}),
      );
      if (!lens) {
        throw new RouteError(
          409,
          "lens_limit_reached",
          `An account can have at most ${MAX_LENSES} lenses.`,
        );
      }
      return lens;
    },
  )
  .delete(
    "/v1/lenses/:lensId",
    async ({ headers, params, request, requestEnv, status }) => {
      const { tenant, graph } = await withTenant(requestEnv, request, headers);
      if (!graph) {
        return status(errorStatus(tenantError(tenant)), tenant);
      }

      if (!(await graph.deleteLens(params.lensId))) {
        throw lensNotFound();
      }
      return { deleted: params.lensId };
    },
  )
  .post(
    "/v1/lenses/:lensId/memories",
    async ({ body, headers, params, request, requestEnv, status }) => {
      const { tenant, graph } = await withTenant(requestEnv, request, headers);
      if (!graph) {
        return status(errorStatus(tenantError(tenant)), tenant);
      }

      const result = await graph.assignLens(
        params.lensId,
        LensAssignmentSchema.strict().parse(body ?? {}),
      );
      if (!result) throw lensNotFound();
      return result;
    },
  )
  .post(
    "/v1/lenses/preview",
    async ({ body, headers, request, requestEnv, status }) => {
      const { tenant, graph } = await withTenant(requestEnv, request, headers);
      if (!graph) {
        return status(errorStatus(tenantError(tenant)), tenant);
      }

      return graph.previewLens(LensPreviewSchema.strict().parse(body ?? {}));
    },
  )
  .get(
    "/v1/lenses/:lensId/hidden",
    async ({ headers, params, request, requestEnv, status }) => {
      const { tenant, graph } = await withTenant(requestEnv, request, headers);
      if (!graph) {
        return status(errorStatus(tenantError(tenant)), tenant);
      }

      const hidden = await graph.getLensHidden(params.lensId);
      if (!hidden) throw lensNotFound();
      return hidden;
    },
  )
  .get(
    "/v1/lenses/:lensId/graph",
    async ({ headers, params, query, request, requestEnv, status }) => {
      const { tenant, graph } = await withTenant(requestEnv, request, headers);
      if (!graph) {
        return status(errorStatus(tenantError(tenant)), tenant);
      }

      const view = await graph.getLensGraph(
        params.lensId,
        parsePaginationParam(query.limit, 200, 1, 500),
      );
      if (!view) throw lensNotFound();
      return view;
    },
  )
  .get("/v1/readiness", async ({ headers, request, requestEnv, status }) => {
    const { tenant, graph, sessionTenant, bearerTenant } = await withTenant(
      requestEnv,
      request,
      headers,
    );
    if (!graph) {
      return status(errorStatus(tenantError(tenant)), tenant);
    }

    const tenantId = "tenantId" in tenant ? tenant.tenantId : "";
    return getReadinessSnapshot({
      env: requestEnv,
      graph,
      request,
      sessionTenant,
      bearerTenant,
      tenantId,
    });
  })
  .get("/v1/oauth/connections", async ({ request, requestEnv, status }) => {
    const result = await listOAuthConnections(requestEnv, request);
    return status(result.status, result.body);
  })
  .get("/v1/oauth/clients", async ({ request, requestEnv, status }) => {
    const result = await listOAuthClients(requestEnv, request);
    return status(result.status, result.body);
  })
  .post(
    "/v1/oauth/clients",
    async ({ request, requestEnv, status }) => {
      const result = await createOAuthClient(requestEnv, request);
      return status(result.status, result.body);
    },
    { parse: "none" },
  )
  .delete(
    "/v1/oauth/clients/:clientId",
    async ({ params, request, requestEnv, status }) => {
      const result = await disableOAuthClient(
        requestEnv,
        request,
        params.clientId,
      );
      return status(result.status, result.body);
    },
  )
  .delete(
    "/v1/oauth/connections/:clientId",
    async ({ params, request, requestEnv, status }) => {
      const result = await revokeOAuthConnection(
        requestEnv,
        request,
        params.clientId,
      );
      return status(result.status, result.body);
    },
  )
  .post("/v1/exports", async ({ headers, request, requestEnv, status }) => {
    const { tenant, graph, plan, limits } = await withTenant(
      requestEnv,
      request,
      headers,
    );
    if (!graph) {
      return status(errorStatus(tenantError(tenant)), tenant);
    }

    const profile = new URL(request.url).searchParams.get("profile");
    if (profile !== null && profile !== "gemini") {
      throw new RouteError(
        400,
        "invalid_export_profile",
        'The export profile must be "gemini", or omitted for a native export.',
      );
    }

    await enforceDailyQuota(graph, plan, limits, "exports", 1);

    const tenantId = "tenantId" in tenant ? tenant.tenantId : "unknown";
    const graphExport = await readGraphExport(graph);
    if (profile === "gemini") {
      const gemini = await buildGeminiExport(graphExport);
      const key = `${tenantExportPrefix(tenantId)}${graphExport.exportedAt.replace(/[:.]/g, "-")}-gemini.zip`;
      if (requestEnv.MEMORY_EXPORTS) {
        await requestEnv.MEMORY_EXPORTS.put(key, gemini.archive, {
          httpMetadata: { contentType: "application/zip" },
          customMetadata: {
            tenantId,
            exportedAt: graphExport.exportedAt,
            version: String(graphExport.version),
            profile,
          },
        });
      }
      return status(201, {
        key,
        bytes: gemini.archive.byteLength,
        memoryCount: gemini.memoryCount,
        edgeCount: 0,
        writtenToR2: Boolean(requestEnv.MEMORY_EXPORTS),
        profile,
        omittedCount: gemini.omittedCount,
        archive: encodeBase64(gemini.archive),
        text: gemini.text,
      });
    }

    const body = JSON.stringify(graphExport);
    const key = `${tenantExportPrefix(tenantId)}${graphExport.exportedAt.replace(/[:.]/g, "-")}.json`;

    if (requestEnv.MEMORY_EXPORTS) {
      await requestEnv.MEMORY_EXPORTS.put(key, body, {
        httpMetadata: { contentType: "application/json" },
        customMetadata: {
          tenantId,
          exportedAt: graphExport.exportedAt,
          version: String(graphExport.version),
        },
      });
    }

    return status(201, {
      key,
      bytes: new TextEncoder().encode(body).byteLength,
      memoryCount: graphExport.memories.length,
      edgeCount: graphExport.edges.length,
      writtenToR2: Boolean(requestEnv.MEMORY_EXPORTS),
    });
  })
  .post(
    "/v1/imports/preview",
    async ({ body, headers, request, requestEnv, status }) => {
      const { tenant, graph } = await withTenant(requestEnv, request, headers);
      if (!graph) {
        return status(errorStatus(tenantError(tenant)), tenant);
      }

      const tenantId = "tenantId" in tenant ? tenant.tenantId : "";
      if (!confirmsTenant(body.confirmTenantId, tenantId)) {
        return status(409, {
          error: "tenant_confirmation_mismatch" as const,
          message:
            "confirmTenantId must match the resolved tenant before data is restored.",
        });
      }

      const { graphExport, gemini } = await resolveImportPayload(body, graph);
      const preview = await previewGraphImport({
        graph,
        graphExport,
        mode: body.mode,
        conflictPolicy: body.conflictPolicy ?? "skip",
      });
      return {
        tenantId,
        ...preview,
        ...(gemini ? { gemini } : {}),
      };
    },
    { body: graphImportBody },
  )
  .post(
    "/v1/imports",
    async ({ body, headers, request, requestEnv, set, status }) => {
      const context = await withTenant(requestEnv, request, headers);
      const { tenant, graph, plan, limits } = context;
      if (!graph) {
        return status(errorStatus(tenantError(tenant)), tenant);
      }

      const tenantId = "tenantId" in tenant ? tenant.tenantId : "";
      if (!confirmsTenant(body.confirmTenantId, tenantId)) {
        return status(409, {
          error: "tenant_confirmation_mismatch" as const,
          message:
            "confirmTenantId must match the resolved tenant before data is restored.",
        });
      }

      const { graphExport, gemini } = await resolveImportPayload(body, graph);
      const conflictPolicy = body.conflictPolicy ?? "skip";
      const importContext = {
        env: requestEnv,
        tenantId,
        graph,
        plan,
        limits,
        graphExport,
        mode: body.mode,
        conflictPolicy,
      };
      await prepareGraphImport(importContext);
      // Replace imports and overwriting merges change existing memories.
      const safetySnapshot =
        body.mode === "replace" || conflictPolicy !== "skip"
          ? await takeSafetySnapshot({
              env: requestEnv,
              tenantId,
              graph,
              limits,
              trigger: "import_replace",
              isSandbox: Boolean(context.sandboxId),
            })
          : undefined;
      const result = await executeGraphImport(importContext, safetySnapshot);
      if (safetySnapshot) {
        Object.assign(set.headers, safetySnapshotHeaders(safetySnapshot));
      }
      return status(201, {
        ...result,
        ...(safetySnapshot ? { safetySnapshot } : {}),
        ...(gemini ? { gemini } : {}),
      });
    },
    { body: graphImportBody },
  )
  .get("/v1/snapshots", async ({ headers, request, requestEnv, status }) => {
    const context = await withTenant(requestEnv, request, headers);
    const { tenant, graph, limits } = context;
    if (!graph) {
      return status(errorStatus(tenantError(tenant)), tenant);
    }
    assertParentTenantContext(context);
    const snapshots = (await graph.listSnapshots()).map(toPublicSnapshot);
    return {
      snapshots,
      limits: {
        maxSnapshots: limits.maxSnapshots,
        autoSnapshotRetention: limits.autoSnapshotRetention,
      },
      usage: {
        manual: snapshots.filter((row) => row.reason === "manual").length,
        auto: snapshots.filter((row) => row.reason === "auto").length,
      },
      storageConfigured: Boolean(requestEnv.MEMORY_EXPORTS),
    };
  })
  .post(
    "/v1/snapshots",
    async ({ body, headers, request, requestEnv, status }) => {
      const context = await withTenant(requestEnv, request, headers);
      const { tenant, graph, plan, limits } = context;
      if (!graph) {
        return status(errorStatus(tenantError(tenant)), tenant);
      }
      assertParentTenantContext(context);
      const parsed = SnapshotCreateSchema.parse(body ?? {});
      const snapshot = await createManualSnapshot({
        env: requestEnv,
        tenantId: "tenantId" in tenant ? tenant.tenantId : "",
        graph,
        plan,
        limits,
        label: parsed.label,
        beforeWrite: () => enforceDailyQuota(graph, plan, limits, "exports", 1),
      });
      return status(201, snapshot);
    },
    { body: t.Optional(snapshotCreateBody) },
  )
  .post(
    "/v1/snapshots/:snapshotId/restore",
    async ({ body, headers, params, request, requestEnv, set, status }) => {
      const context = await withTenant(requestEnv, request, headers);
      const { tenant, graph, plan, limits } = context;
      if (!graph) {
        return status(errorStatus(tenantError(tenant)), tenant);
      }
      assertParentTenantContext(context);
      const tenantId = "tenantId" in tenant ? tenant.tenantId : "";
      const parsed = SnapshotRestoreSchema.parse(body);
      if (!confirmsTenant(parsed.confirmTenantId, tenantId)) {
        return status(409, {
          error: "tenant_confirmation_mismatch" as const,
          message:
            "confirmTenantId must match the resolved tenant before data is restored.",
        });
      }
      const restored = await restoreSnapshot({
        env: requestEnv,
        tenantId,
        graph,
        plan,
        limits,
        snapshotId: params.snapshotId,
        preview: parsed.preview,
        mode: parsed.mode,
        conflictPolicy: parsed.conflictPolicy,
      });
      if (restored.kind === "preview") return restored.body;
      if (restored.safetySnapshot) {
        Object.assign(
          set.headers,
          safetySnapshotHeaders(restored.safetySnapshot),
        );
      }
      return status(201, restored.body);
    },
    { body: snapshotRestoreBody },
  )
  .delete(
    "/v1/snapshots/:snapshotId",
    async ({ headers, params, request, requestEnv, status }) => {
      const context = await withTenant(requestEnv, request, headers);
      const { tenant, graph } = context;
      if (!graph) {
        return status(errorStatus(tenantError(tenant)), tenant);
      }
      assertParentTenantContext(context);
      return deleteSnapshot(requestEnv, graph, params.snapshotId);
    },
  )
  .get("/v1/sandboxes", async ({ headers, request, requestEnv, status }) => {
    const context = await withTenant(requestEnv, request, headers);
    const { tenant, graph, limits } = context;
    if (!graph) {
      return status(errorStatus(tenantError(tenant)), tenant);
    }
    assertParentTenantContext(context);
    return {
      sandboxes: await listSandboxes(
        graph,
        "tenantId" in tenant ? tenant.tenantId : "",
      ),
      limits: { maxSandboxes: limits.maxSandboxes },
    };
  })
  .post(
    "/v1/sandboxes",
    async ({ body, headers, request, requestEnv, status }) => {
      const context = await withTenant(requestEnv, request, headers);
      const { tenant, graph, plan, limits } = context;
      if (!graph) {
        return status(errorStatus(tenantError(tenant)), tenant);
      }
      assertParentTenantContext(context);
      const parsed = SandboxCreateSchema.parse(body);
      const sandbox = await createSandbox({
        env: requestEnv,
        tenantId: "tenantId" in tenant ? tenant.tenantId : "",
        graph,
        plan,
        limits,
        name: parsed.name,
        // Seeding copies and re-embeds the graph, so it spends an export.
        beforeSeed: () => enforceDailyQuota(graph, plan, limits, "exports", 1),
      });
      return status(201, sandbox);
    },
    { body: sandboxCreateBody },
  )
  .delete(
    "/v1/sandboxes/:sandboxId",
    async ({ headers, params, request, requestEnv, status }) => {
      const context = await withTenant(requestEnv, request, headers);
      const { tenant, graph } = context;
      if (!graph) {
        return status(errorStatus(tenantError(tenant)), tenant);
      }
      assertParentTenantContext(context);
      return deleteSandbox({
        env: requestEnv,
        tenantId: "tenantId" in tenant ? tenant.tenantId : "",
        graph,
        sandboxId: params.sandboxId,
      });
    },
  )
  .post(
    "/v1/sandboxes/:sandboxId/promote",
    async ({ body, headers, params, request, requestEnv, set, status }) => {
      const context = await withTenant(requestEnv, request, headers);
      const { tenant, graph, plan, limits } = context;
      if (!graph) {
        return status(errorStatus(tenantError(tenant)), tenant);
      }
      assertParentTenantContext(context);
      const parsed = SandboxPromoteSchema.parse(body ?? {});
      const promoted = await promoteSandbox({
        env: requestEnv,
        tenantId: "tenantId" in tenant ? tenant.tenantId : "",
        graph,
        plan,
        limits,
        sandboxId: params.sandboxId,
        preview: parsed.preview,
        conflictPolicy: parsed.conflictPolicy,
      });
      if (promoted.kind === "preview") return promoted.body;
      Object.assign(
        set.headers,
        safetySnapshotHeaders(promoted.safetySnapshot),
      );
      return status(201, promoted.body);
    },
    { body: t.Optional(sandboxPromoteBody) },
  )
  .post(
    "/v1/index/repair",
    async ({ headers, request, requestEnv, status }) => {
      const { tenant, graph, plan, limits } = await withTenant(
        requestEnv,
        request,
        headers,
      );
      if (!graph) {
        return status(errorStatus(tenantError(tenant)), tenant);
      }

      const tenantId = "tenantId" in tenant ? tenant.tenantId : "unknown";
      const [repairGeneration, before] = await Promise.all([
        graph.getIngestionGeneration(),
        graph.getIndexInventory(),
      ]);
      await enforceWriteQuota(graph, plan, limits, {
        memoryDelta: 0,
        writeCost: Math.max(1, before.indexableMemories),
      });
      const [staleVectors, memories] = await Promise.all([
        deleteTenantVectors(
          requestEnv,
          tenantId,
          before.purgeableMemoryIds,
          repairGeneration,
        ),
        graph.listIndexableMemories(),
      ]);
      const indexResults = await mapBoundedConcurrency(
        memories,
        6,
        (memory) => indexMemory(requestEnv, tenantId, memory),
      );
      const after = await getSemanticIndexDiagnostic(
        requestEnv,
        tenantId,
        before,
      );
      const indexErrors = indexResults
        .filter((result) => result.error)
        .map((result) => ({
          vectorId: result.vectorId,
          error: result.error,
        }))
        .slice(0, 5);

      return status(202, {
        attempted: memories.length,
        expectedVectors: before.indexableMemories,
        indexed: indexResults.filter((result) => result.indexed).length,
        failed: indexResults.filter(
          (result) => result.attempted && !result.indexed,
        ).length,
        skipped: indexResults.filter((result) => !result.attempted).length,
        errorSample: indexErrors,
        purgeableMemories: before.purgeableMemories,
        staleVectors,
        tenantId,
        vectorizeConfigured: Boolean(
          requestEnv.AI && requestEnv.MEMORY_VECTORS,
        ),
        semanticIndex: after,
      });
    },
  )
  .get(
    "/v1/graph/edges",
    async ({ headers, query, request, requestEnv, set, status }) => {
      const { tenant, graph } = await withTenant(requestEnv, request, headers);
      if (!graph) {
        return status(errorStatus(tenantError(tenant)), tenant);
      }

      const rawQuery = query as RawQuery;
      if (wantsEdgePage(rawQuery)) {
        const parsed = parseEdgePageQuery(rawQuery, tenantScope(tenant));
        if (!parsed.ok) {
          return status(400, parsed.error);
        }
        return graph.listEdgesPage(parsed.value);
      }

      const limit = parsePaginationParam(query.limit, 1000, 1, 5000);
      const offset = parsePaginationParam(
        query.offset,
        0,
        0,
        Number.MAX_SAFE_INTEGER,
      );
      const includeHistorical = query.includeHistorical === "true";
      const [edges, total] = await Promise.all([
        graph.listEdges(limit, offset, includeHistorical),
        graph.countEdges(includeHistorical),
      ]);
      set.headers["x-total-count"] = String(total);
      set.headers["x-has-more"] = String(offset + edges.length < total);
      return edges;
    },
  )
  .post(
    "/v1/graph/edges",
    async ({ body, headers, request, requestEnv, status }) => {
      const { tenant, graph, plan, limits } = await withTenant(
        requestEnv,
        request,
        headers,
      );
      if (!graph) {
        return status(errorStatus(tenantError(tenant)), tenant);
      }

      const parsedEdge = GraphEdgeSchema.safeParse(body);
      if (!parsedEdge.success) {
        return status(422, {
          error: "invalid_graph_edge" as const,
          issues: parsedEdge.error.issues,
        });
      }
      assertMemoryContentLength(
        plan,
        limits,
        JSON.stringify(parsedEdge.data.metadata ?? {}),
      );
      const added = await graph.addEdgeBetweenMemories(parsedEdge.data, {
        maxMemories: limits.maxMemories,
        dailyWrites: limits.dailyWrites,
      });
      if (!added.ok) {
        throwWriteQuotaFailure(plan, added.quota);
      }
      return added.edge
        ? status(201, added.edge)
        : status(404, {
            error: "memory_not_found" as const,
            message: "Both ends of an edge must be existing memories.",
          });
    },
    { body: edgeBody },
  )
  .post(
    "/v1/graph/edges/bulk",
    async ({ body, headers, request, requestEnv, status }) => {
      const { tenant, graph, plan, limits } = await withTenant(
        requestEnv,
        request,
        headers,
      );
      if (!graph) {
        return status(errorStatus(tenantError(tenant)), tenant);
      }

      const parsed = BulkGraphEdgesSchema.safeParse(body);
      if (!parsed.success) {
        return status(422, {
          error: "invalid_graph_edge" as const,
          issues: parsed.error.issues,
        });
      }
      for (const edge of parsed.data.edges) {
        assertMemoryContentLength(
          plan,
          limits,
          JSON.stringify(edge.metadata ?? {}),
        );
      }
      const result = await graph.addEdgesBetweenMemoriesBulk(parsed.data, {
        maxMemories: limits.maxMemories,
        dailyWrites: limits.dailyWrites,
      });
      if (!result.ok) {
        throwWriteQuotaFailure(plan, result.quota);
      }
      return status(201, {
        added: result.added,
        skippedMissing: result.skippedMissing,
      });
    },
  )
  .get("/v1/graph/stats", async ({ headers, request, requestEnv, status }) => {
    const { tenant, graph } = await withTenant(requestEnv, request, headers);
    if (!graph) {
      return status(errorStatus(tenantError(tenant)), tenant);
    }

    return graph.getStats();
  })
  .get(
    "/v1/graph/relationships",
    async ({ headers, request, requestEnv, status }) => {
      const { tenant, graph } = await withTenant(requestEnv, request, headers);
      if (!graph) {
        return status(errorStatus(tenantError(tenant)), tenant);
      }

      return graph.getRelationshipCatalog();
    },
  )
  .get(
    "/v1/graph/:id/neighbors",
    async ({ headers, params, query, request, requestEnv, set, status }) => {
      const { tenant, graph } = await withTenant(requestEnv, request, headers);
      if (!graph) {
        return status(errorStatus(tenantError(tenant)), tenant);
      }

      const rawQuery = query as RawQuery;
      const limit = parseNeighborLimit(rawQuery);
      if (!limit.ok) {
        return status(400, limit.error);
      }
      const page = await graph.getNeighborsPage(params.id, limit.value);
      set.headers["x-openmemory-truncated"] = String(page.truncated);
      return rawQuery.format === "page" ? page : page.items;
    },
  )
  .post(
    "/v1/dream/analyze",
    async ({ body, headers, request, requestEnv, status }) => {
      const { tenant, graph, plan, limits } = await withTenant(
        requestEnv,
        request,
        headers,
      );
      if (!graph) {
        return status(errorStatus(tenantError(tenant)), tenant);
      }

      const parsed = DreamAnalyzeRequestSchema.parse(body ?? {});
      if (parsed.useAi) {
        assertDreamAiAllowed(plan);
      }
      await requireLens(graph, parsed.lens);

      await enforceWriteQuota(graph, plan, limits, {
        memoryDelta: 0,
        writeCost: 1,
      });

      const run = await analyzeDreamGraph({
        env: requestEnv,
        graph,
        plan,
        request: parsed,
      });
      return status(201, run);
    },
    { body: t.Optional(dreamAnalyzeBody) },
  )
  .get(
    "/v1/dream/runs",
    async ({ headers, query, request, requestEnv, status }) => {
      const { tenant, graph } = await withTenant(requestEnv, request, headers);
      if (!graph) {
        return status(errorStatus(tenantError(tenant)), tenant);
      }

      const limit = parsePaginationParam(query.limit, 20, 1, 100);
      await requireLens(graph, query.lens);
      return graph.listDreamRuns(limit, query.lens);
    },
  )
  .get(
    "/v1/dream/runs/:runId",
    async ({ headers, params, request, requestEnv, status }) => {
      const { tenant, graph } = await withTenant(requestEnv, request, headers);
      if (!graph) {
        return status(errorStatus(tenantError(tenant)), tenant);
      }

      const run = await graph.getDreamRun(params.runId);
      return run ?? status(404, { error: "not_found" as const });
    },
  )
  .post(
    "/v1/dream/runs/:runId/apply",
    async ({ body, headers, params, request, requestEnv, set, status }) => {
      const context = await withTenant(requestEnv, request, headers);
      const { tenant, graph, plan, limits } = context;
      if (!graph) {
        return status(errorStatus(tenantError(tenant)), tenant);
      }

      const parsed = DreamApplyRequestSchema.parse(body ?? {});
      const existingRun = await graph.getDreamRun(params.runId);
      if (!existingRun) {
        return status(404, { error: "not_found" as const });
      }

      assertDreamRunAccess(context, existingRun);
      await requireLens(graph, existingRun.lens);

      const tenantId = "tenantId" in tenant ? tenant.tenantId : "";
      const taken: { safetySnapshot?: SafetySnapshotOutcome } = {};
      const applied = await applyAndIndexDreamRun({
        env: requestEnv,
        tenantId,
        graph,
        plan,
        limits,
        run: existingRun,
        proposalIds: parsed.proposalIds,
        beforeApply: async (proposals) => {
          if (
            existingRun.nonDestructive ||
            !shouldSnapshotDreamApply(proposals)
          ) {
            return;
          }
          taken.safetySnapshot = await takeSafetySnapshot({
            env: requestEnv,
            tenantId,
            graph,
            limits,
            trigger: "dream_apply",
            isSandbox: Boolean(context.sandboxId),
          });
          Object.assign(
            set.headers,
            safetySnapshotHeaders(taken.safetySnapshot),
          );
        },
      });
      if (!applied) {
        return status(404, { error: "not_found" as const });
      }

      return { ...applied, ...taken };
    },
    { body: t.Optional(dreamApplyBody) },
  )
  .post(
    "/v1/dream/runs/:runId/revert",
    async ({ headers, params, request, requestEnv, status }) => {
      const context = await withTenant(requestEnv, request, headers);
      const { tenant, graph, plan, limits } = context;
      if (!graph) {
        return status(errorStatus(tenantError(tenant)), tenant);
      }

      const existingRun = await graph.getDreamRun(params.runId);
      if (!existingRun) {
        return status(404, { error: "not_found" as const });
      }

      assertDreamRunAccess(context, existingRun);

      const reverted = await revertAndIndexDreamRun({
        env: requestEnv,
        tenantId: "tenantId" in tenant ? tenant.tenantId : "",
        graph,
        plan,
        limits,
        run: existingRun,
      });
      if (!reverted) {
        return status(404, { error: "not_found" as const });
      }

      return reverted;
    },
  )
  .get("/v1/plugins", async ({ headers, request, requestEnv, status }) => {
    const { tenant, graph, plan, limits } = await withTenant(
      requestEnv,
      request,
      headers,
    );
    if (!graph) {
      return status(errorStatus(tenantError(tenant)), tenant);
    }

    return listPluginsForTenant({
      env: requestEnv,
      graph,
      plan,
      limits,
      tenantId: "tenantId" in tenant ? tenant.tenantId : "",
    });
  })
  .post(
    "/v1/plugins",
    async ({ body, headers, request, requestEnv, status }) => {
      const { tenant, graph, plan, limits } = await withTenant(
        requestEnv,
        request,
        headers,
      );
      if (!graph) {
        return status(errorStatus(tenantError(tenant)), tenant);
      }

      const result = await createPluginForTenant(
        {
          env: requestEnv,
          graph,
          plan,
          limits,
          tenantId: "tenantId" in tenant ? tenant.tenantId : "",
        },
        body,
      );
      return status(result.status, result.body);
    },
    { body: pluginCreateBody },
  )
  .patch(
    "/v1/plugins/:pluginId",
    async ({ body, headers, params, request, requestEnv, status }) => {
      const { tenant, graph, plan, limits } = await withTenant(
        requestEnv,
        request,
        headers,
      );
      if (!graph) {
        return status(errorStatus(tenantError(tenant)), tenant);
      }

      const result = await updatePluginForTenant(
        {
          env: requestEnv,
          graph,
          plan,
          limits,
          tenantId: "tenantId" in tenant ? tenant.tenantId : "",
        },
        params.pluginId,
        body,
      );
      return status(result.status, result.body);
    },
    { body: pluginUpdateBody },
  )
  .delete(
    "/v1/plugins/:pluginId",
    async ({ headers, params, request, requestEnv, status }) => {
      const { tenant, graph } = await withTenant(requestEnv, request, headers);
      if (!graph) {
        return status(errorStatus(tenantError(tenant)), tenant);
      }

      const deleted = await graph.deletePlugin(params.pluginId);
      invalidatePluginCache("tenantId" in tenant ? tenant.tenantId : "");
      if (!deleted) {
        return status(404, { error: "not_found" as const });
      }
      return { deleted: true as const, id: params.pluginId };
    },
  )
  .post(
    "/v1/plugins/:pluginId/test",
    async ({ body, headers, params, request, requestEnv, status }) => {
      const { tenant, graph, plan, limits } = await withTenant(
        requestEnv,
        request,
        headers,
      );
      if (!graph) {
        return status(errorStatus(tenantError(tenant)), tenant);
      }

      const result = await testPluginForTenant(
        {
          env: requestEnv,
          graph,
          plan,
          limits,
          tenantId: "tenantId" in tenant ? tenant.tenantId : "",
        },
        params.pluginId,
        body,
      );
      return status(result.status, result.body);
    },
    { body: t.Optional(pluginTestBody) },
  );

export type App = typeof app;

const apiWorker = app.compile();
const mcpHandler = createOpenMemoryMcpHandler();

export default {
  fetch(request: Request, requestEnv: Env, ctx: ExecutionContext) {
    return handleWorkerFetch(request, requestEnv, ctx);
  },
  scheduled(
    _controller: ScheduledController,
    requestEnv: Env,
    ctx: ExecutionContext,
  ) {
    ctx.waitUntil(runScheduledHealthMonitor(requestEnv));
  },
  queue(batch: MessageBatch<unknown>, requestEnv: Env) {
    const extractionQueue =
      requestEnv.MEMORY_EXTRACTION_QUEUE_NAME ?? MEMORY_EXTRACTION_QUEUE_NAME;
    const sourceQueue =
      requestEnv.SOURCE_INGESTION_QUEUE_NAME ?? SOURCE_INGESTION_QUEUE_NAME;
    if (!extractionQueue || !sourceQueue || extractionQueue === sourceQueue) {
      throw new Error("Queue names must be nonempty and distinct.");
    }
    if (batch.queue === extractionQueue) {
      return handleMemoryExtractionQueue(batch, requestEnv);
    }
    if (batch.queue === sourceQueue) {
      return handleSourceIngestionQueue(batch, requestEnv);
    }
    // Reject misconfigured delivery so the queue's retry/DLQ policy applies.
    throw new Error("Unrecognized queue name.");
  },
} satisfies ExportedHandler<Env>;

export async function handleMemoryExtractionQueue(
  batch: MessageBatch<unknown>,
  requestEnv: Env,
) {
  await mapBoundedConcurrency(batch.messages, 4, async (message) => {
    try {
      const body = parseMemoryExtractionMessage(message.body);
      if (requestEnv.MEMORY_EXTRACTION_WORKFLOW) {
        await startMemoryExtractionWorkflow(requestEnv, body);
      } else {
        await processMemoryExtractionMessage(requestEnv, body);
      }
      message.ack();
    } catch (error) {
      console.error(
        JSON.stringify({
          event: "openmemory.memory_extraction_error",
          memoryId: isRecord(message.body) ? message.body.memoryId : undefined,
          message: error instanceof Error ? error.message : "unknown error",
        }),
      );
      writeErrorAnalytics(requestEnv, {
        event: "openmemory.memory_extraction_error",
        message: error instanceof Error ? error.message : "unknown error",
      });
      message.retry({ delaySeconds: Math.min(300, 10 * message.attempts) });
    }
  });
}

export async function handleSourceIngestionQueue(
  batch: MessageBatch<unknown>,
  requestEnv: Env,
) {
  await mapBoundedConcurrency(batch.messages, 4, async (message) => {
    try {
      const body = parseSourceIngestionMessage(message.body);
      if (requestEnv.SOURCE_INGESTION_WORKFLOW) {
        await startSourceIngestionWorkflow(requestEnv, body);
      } else {
        await processSourceIngestionMessage(requestEnv, body);
      }
      message.ack();
    } catch (error) {
      console.error(
        JSON.stringify({
          event: "openmemory.source_ingestion_error",
          sourceId: isRecord(message.body) ? message.body.sourceId : undefined,
          message: error instanceof Error ? error.message : "unknown error",
        }),
      );
      writeErrorAnalytics(requestEnv, {
        event: "openmemory.source_ingestion_error",
        message: error instanceof Error ? error.message : "unknown error",
      });
      message.retry({ delaySeconds: Math.min(300, 10 * message.attempts) });
    }
  });
}

async function startMemoryExtractionWorkflow(
  requestEnv: Env,
  message: MemoryExtractionMessage,
) {
  try {
    await requestEnv.MEMORY_EXTRACTION_WORKFLOW?.create({
      id: await workflowInstanceId(
        "extract",
        message.tenantId,
        message.memoryId,
        message.generation ?? 0,
      ),
      params: message,
      retention: {
        successRetention: "7 days",
        errorRetention: "14 days",
      },
    });
  } catch (error) {
    if (!String(error).toLowerCase().includes("already")) {
      throw error;
    }
  }
}

function parseSourceIngestionMessage(value: unknown): IngestionQueueMessage {
  if (!isRecord(value)) {
    throw new Error("Invalid source ingestion queue message.");
  }
  if (
    typeof value.sourceId !== "string" ||
    !value.sourceId ||
    typeof value.tenantId !== "string" ||
    !normalizeTenantId(value.tenantId)
  ) {
    throw new Error("Source ingestion identifiers are required.");
  }
  const generation = parseWorkGeneration(value.generation);
  if (value.kind === "conversation") {
    return {
      kind: "conversation",
      version: 1,
      sourceId: value.sourceId,
      tenantId: value.tenantId,
      generation,
      input:
        value.input === undefined
          ? undefined
          : IngestConversationSchema.parse(value.input),
      requestedAt:
        typeof value.requestedAt === "string"
          ? value.requestedAt
          : new Date().toISOString(),
    };
  }
  return {
    kind: "source",
    version: 1,
    sourceId: value.sourceId,
    tenantId: value.tenantId,
    generation,
    input:
      value.input === undefined
        ? undefined
        : IngestSourceSchema.parse(value.input),
    requestedAt:
      typeof value.requestedAt === "string"
        ? value.requestedAt
        : new Date().toISOString(),
  };
}

async function startSourceIngestionWorkflow(
  requestEnv: Env,
  message: IngestionQueueMessage,
) {
  const graph = getGraphForTenant(requestEnv, message.tenantId);
  const generation = message.generation ?? 0;
  if ((await graph.getIngestionGeneration()) !== generation) return;
  const job = await graph.getIngestionJob(message.sourceId);
  if (!job || job.status === "completed") return;
  // The workflow marks the job as processing itself. Doing it here would leave
  // it so for good when no workflow starts, or when one has already failed.
  try {
    await requestEnv.SOURCE_INGESTION_WORKFLOW?.create({
      id: await workflowInstanceId(
        "ingest",
        message.tenantId,
        message.sourceId,
        generation,
      ),
      params: message,
      retention: {
        successRetention: "7 days",
        errorRetention: "14 days",
      },
    });
  } catch (error) {
    if (!String(error).toLowerCase().includes("already")) {
      // A later delivery that does start the workflow restarts the job.
      await graph.failIngestionJob(
        message.sourceId,
        { message: "source_ingestion_workflow_unavailable" },
        generation,
      );
      throw error;
    }
  }
}

async function handleWorkerFetch(
  request: Request,
  requestEnv: Env,
  ctx: ExecutionContext,
) {
  const startedAt = Date.now();
  const requestId = crypto.randomUUID();
  // Declared before the `try` so a throwing limiter still gets CORS headers,
  // a request id and a log line.
  let rateLimited = false;
  let appliedRateLimit = RATE_LIMIT_DISABLED;
  let response: Response;

  try {
    const pathname = new URL(request.url).pathname;
    // Liveness answers from the isolate alone: it must not need a Durable
    // Object to report that the Worker is up.
    const isLivenessProbe =
      pathname === "/health" &&
      (request.method === "GET" || request.method === "HEAD");
    const rateLimit = isLivenessProbe
      ? checkRateLimit(request, requestEnv, startedAt)
      : await checkGlobalRateLimit(request, requestEnv, startedAt, requestId);
    appliedRateLimit = rateLimit;
    rateLimited = rateLimit.limited;
    // Unauthenticated client registration writes OAuth client rows, so it is
    // limited here, before Better Auth sees the request.
    const registrationRateLimit = await checkOAuthRegistrationRateLimit(
      request,
      requestEnv,
      startedAt,
      requestId,
    );
    if (registrationRateLimit?.limited) {
      appliedRateLimit = registrationRateLimit;
      rateLimited = true;
    }

    if (request.method === "OPTIONS") {
      response = new Response(null, { status: 204 });
    } else if (rateLimit.limited) {
      response = rateLimitedResponse(
        requestEnv,
        requestId,
        "Too many requests. Try again after the retry window.",
        rateLimit,
      );
    } else if (registrationRateLimit?.limited) {
      response = rateLimitedResponse(
        requestEnv,
        requestId,
        "Too many client registrations. Try again after the retry window.",
        registrationRateLimit,
      );
    } else if (isAuthRoute(pathname)) {
      response = await handleOpenMemoryAuthRequest(requestEnv, request);
    } else if (isOperatorRoute(pathname)) {
      response = await handleOperatorRequest(requestEnv, request);
    } else if (isWorkspaceRoute(pathname)) {
      response = await handleWorkspaceRequest(requestEnv, request);
    } else if (pathname === "/mcp") {
      response = await mcpHandler(request, requestEnv, ctx);
    } else if (isWebPageRequest(request, pathname)) {
      response = await renderWebPage(request, requestEnv);
    } else {
      if (pathname === "/v1/account" || pathname.startsWith("/v1/account/"))
        assertWorkspaceRequestOrigin(requestEnv, request);
      requestEnvs.set(request, requestEnv);
      try {
        response = await apiWorker.fetch(request);
      } finally {
        requestEnvs.delete(request);
      }
    }
  } catch (error) {
    const known =
      error instanceof WorkspaceAccessError
        ? { code: error.error, status: error.status }
        : error instanceof ServiceUnavailableError
          ? { code: error.code, status: error.status }
          : { code: "internal_error", status: 500 };
    response = jsonResponse(
      {
        error: known.code,
        message: "OpenMemory could not complete the request.",
        requestId,
      },
      { status: known.status },
    );
    reportRequestError(requestEnv, request, error, requestId);
  }

  const finalized = await withCors(response, request, requestEnv, {
    requestId,
    rateLimit: appliedRateLimit,
  });
  logRequest({
    durationMs: Date.now() - startedAt,
    rateLimited,
    request,
    requestId,
    response: finalized,
  });
  writeRequestAnalytics(requestEnv, {
    durationMs: Date.now() - startedAt,
    rateLimited,
    request,
    requestId,
    response: finalized,
  });

  return finalized;
}

function rateLimitedResponse(
  requestEnv: Env,
  requestId: string,
  message: string,
  rateLimit: RateLimitResult,
) {
  const formatted = formatLimitMessage(requestEnv, message);
  return jsonResponse(
    {
      error: "rate_limited",
      message: formatted.message,
      ...(formatted.limitRequestUrl
        ? { limitRequestUrl: formatted.limitRequestUrl }
        : {}),
      requestId,
      retryAfterSeconds: rateLimit.retryAfterSeconds,
    },
    { status: 429, headers: rateLimit.headers },
  );
}

async function withCors(
  response: Response | Promise<Response>,
  request: Request,
  requestEnv: Env,
  options: { requestId: string; rateLimit: RateLimitResult },
) {
  const resolved = await response;
  const headers = new Headers(resolved.headers);
  if (new URL(request.url).pathname.startsWith("/v1/account"))
    headers.set("cache-control", "private, no-store");

  headers.set("x-content-type-options", "nosniff");
  headers.set(
    "strict-transport-security",
    "max-age=31536000; includeSubDomains",
  );

  for (const [key, value] of corsHeaders(request, requestEnv)) {
    headers.set(key, value);
  }

  const hasTenantRateLimitHeaders =
    headers.get("x-ratelimit-scope") === "tenant";
  if (!hasTenantRateLimitHeaders) {
    for (const [key, value] of Object.entries(options.rateLimit.headers)) {
      if (options.rateLimit.enabled) {
        headers.set(key, value);
      }
    }
  }
  headers.set("x-openmemory-request-id", options.requestId);

  return new Response(resolved.body, {
    status: resolved.status,
    statusText: resolved.statusText,
    headers,
  });
}

const PAGE_STYLE = `
  :root { color-scheme: light dark; --bg:#ffffff; --panel:#ffffff; --ink:#09090b; --muted:#52525b; --line:#e4e4e7; --input:#d4d4d8; --primary:#18181b; --primary-fg:#fafafa; --secondary:#f4f4f5; --secondary-fg:#18181b; --danger-bg:#fef2f2; --danger-line:#fecaca; --danger:#991b1b; }
  @media (prefers-color-scheme: dark) {
    :root { --bg:#09090b; --panel:#111113; --ink:#fafafa; --muted:#a1a1aa; --line:#27272a; --input:#27272a; --primary:#fafafa; --primary-fg:#18181b; --secondary:#27272a; --secondary-fg:#fafafa; --danger-bg:#2a1215; --danger-line:#7f1d1d; --danger:#fecaca; }
  }
  * { box-sizing: border-box; }
  html, body { width:100%; max-width:100%; margin:0; overflow-x:clip; font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background:var(--bg); color:var(--ink); -webkit-font-smoothing: antialiased; }
  button, input { font: inherit; min-width:0; }
  header { min-height:56px; display:flex; align-items:center; justify-content:space-between; gap:12px; padding:0 20px; border-bottom:1px solid var(--line); background:var(--bg); }
  header a { color:var(--muted); font-size:13px; font-weight:500; text-decoration:none; padding:6px 10px; border-radius:6px; transition:color .15s, background .15s; }
  header a:hover { color:var(--ink); background:var(--secondary); }
  h1 { font-size:15px; font-weight:700; letter-spacing:-0.015em; line-height:1.2; margin:0; }
  h2 { font-size:20px; font-weight:650; letter-spacing:-0.02em; line-height:1.25; margin:0; }
  p { margin:0; font-size:13.5px; line-height:1.5; color:var(--muted); text-wrap:pretty; }
  main { min-height:calc(100dvh - 56px); display:flex; align-items:flex-start; justify-content:center; padding:clamp(24px, 9vh, 80px) 16px 40px; }
  label { display:block; font-size:13px; font-weight:500; color:var(--ink); margin-bottom:6px; }
  input { width:100%; height:38px; border:1px solid var(--input); border-radius:6px; padding:0 12px; background:var(--bg); color:var(--ink); font-size:14px; transition:border-color .15s, box-shadow .15s; }
  input:focus-visible { outline:none; border-color:var(--ink); box-shadow:0 0 0 2px color-mix(in srgb, var(--ink) 18%, transparent); }
  button { display:inline-flex; align-items:center; justify-content:center; gap:8px; width:100%; min-height:40px; border:1px solid transparent; border-radius:6px; background:var(--primary); color:var(--primary-fg); font-size:14px; font-weight:500; padding:0 14px; cursor:pointer; transition:opacity .15s, background .15s; }
  button:hover:not(:disabled) { opacity:.9; }
  button:focus-visible { outline:none; box-shadow:0 0 0 2px var(--bg), 0 0 0 4px var(--ink); }
  button.secondary { background:var(--bg); color:var(--ink); border-color:var(--line); }
  button.secondary:hover:not(:disabled) { opacity:1; background:var(--secondary); }
  button:disabled { cursor:not-allowed; opacity:.5; }
  .stack { display:flex; flex-direction:column; gap:14px; }
  .row { display:flex; gap:8px; align-items:center; }
  .panel { background:var(--panel); border:1px solid var(--line); border-radius:12px; padding:24px; box-shadow:0 1px 2px rgba(0, 0, 0, 0.04); }
  .meta { color:var(--muted); font-size:12.5px; display:flex; flex-wrap:wrap; gap:8px; }
  .auth-card { width:min(384px, 100%); }
  .divider { display:flex; align-items:center; gap:12px; color:var(--muted); font-size:12px; }
  .divider::before, .divider::after { content:""; flex:1; height:1px; background:var(--line); }
  .status-note { font-size:12.5px; color:var(--muted); }
  .error { border:1px solid var(--danger-line); border-radius:8px; background:var(--danger-bg); color:var(--danger); padding:10px 12px; font-size:13px; line-height:1.45; }
  .hidden, [hidden] { display:none !important; }
`;

const LOGIN_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>OpenMemory Login</title>
  <style>${PAGE_STYLE}</style>
</head>
<body>
  <header><h1>OpenMemory</h1><a href="/">Dashboard</a></header>
  <main>
    <div class="panel auth-card stack">
      <div class="stack" style="gap:4px">
        <h2>Sign in to OpenMemory</h2>
        <p>Sign in with GitHub or a one-time email&nbsp;code.</p>
      </div>
      <div id="error" role="alert" class="error hidden"></div>
      <div id="providers" class="stack" hidden></div>
      <div id="emailDivider" class="divider" hidden>Or continue with email</div>
      <p id="status" role="status" class="status-note">Checking sign-in availability…</p>
      <form id="authForm" class="stack">
        <div><label for="email">Email</label><input id="email" autocomplete="email" placeholder="you@example.com" required type="email" /></div>
        <button id="sendCode" disabled type="submit">Send sign-in code</button>
      </form>
      <form id="verifyForm" class="stack" hidden>
        <div><label for="otp">Email code</label><input id="otp" autocomplete="one-time-code" inputmode="numeric" pattern="\\s*(?:[0-9]\\s*){6}" placeholder="123456" maxlength="16" minlength="6" required /></div>
        <button id="verifyCode" disabled type="submit">Verify and sign in</button>
      </form>
    </div>
  </main>
  <script>
    const form = document.querySelector("#authForm");
    const verifyForm = document.querySelector("#verifyForm");
    const email = document.querySelector("#email");
    const otp = document.querySelector("#otp");
    const sendCode = document.querySelector("#sendCode");
    const verifyCode = document.querySelector("#verifyCode");
    const error = document.querySelector("#error");
    const status = document.querySelector("#status");
    const providers = document.querySelector("#providers");
    const emailDivider = document.querySelector("#emailDivider");
    let sentEmail = "";
    let emailEnabled = false;
    let busy = false;
    function nextURL() {
      try {
        const next = new URL(new URLSearchParams(location.search).get("redirect") || "/", location.origin);
        if (next.origin === location.origin && next.protocol === location.protocol && !next.username && !next.password) return next.href;
      } catch {}
      return location.origin + "/";
    }
    function showError(message) { error.textContent = message; error.classList.remove("hidden"); }
    // /api/auth/oauth2/authorize sends signed-out clients here with a signed query.
    // Handing it back with sign-in lets Better Auth resume the authorization.
    function pendingOAuth() {
      const query = new URLSearchParams(location.search);
      if (!query.has("sig") || !query.has("client_id")) return {};
      if (Number(query.get("exp")) * 1000 <= Date.now()) return {};
      return { oauth_query: location.search.slice(1) };
    }
    if (new URLSearchParams(location.search).has("sig") && !pendingOAuth().oauth_query) {
      showError("This connection request expired. Sign in, then start the connection again from your client.");
    }
    // Failed sign-ins and authorizations arrive as ?error=. Only fixed messages
    // are shown: the query string is not ours to repeat.
    const authError = new URLSearchParams(location.search).get("error");
    if (authError !== null) {
      const invalidClient = "This connection request is not valid. Start it again from your client.";
      const staleSignIn = "That sign-in attempt expired or could not be verified. Please try again.";
      showError(new Map([
        ["access_denied", "Sign-in was cancelled. Choose how to sign in to try again."],
        ["account_not_linked", "This email already has an account. Sign in with an email code instead."],
        ["signup_disabled", "New accounts are not open. Use an invited email address."],
        ["state_not_found", staleSignIn],
        ["state_mismatch", staleSignIn],
        ["state_invalid", staleSignIn],
        ["invalid_client", invalidClient],
        ["invalid_redirect", invalidClient],
        ["client_disabled", invalidClient],
      ]).get(authError) || "Sign-in could not be completed. Please try again.");
      // Drop the error so a retry, and any signed OAuth query, stay intact.
      const rest = new URLSearchParams(location.search);
      rest.delete("error");
      rest.delete("error_description");
      history.replaceState(null, "", location.pathname + (rest.size ? "?" + rest : ""));
    }
    function setBusy(value) {
      busy = value;
      sendCode.disabled = value || !emailEnabled;
      verifyCode.disabled = value || !emailEnabled || !sentEmail;
      email.disabled = value;
    }
    async function auth(path, body, fallbackMessage) {
      const response = await fetch(path, { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      let payload = null;
      try { payload = await response.json(); } catch {}
      if (!response.ok) {
        const message = typeof payload?.message === "string" && payload.message.trim() ? payload.message.trim() : fallbackMessage;
        throw new Error(message);
      }
      return payload;
    }
    form.onsubmit = async (event) => {
      event.preventDefault();
      if (busy || !emailEnabled) return;
      setBusy(true);
      error.classList.add("hidden");
      sentEmail = "";
      otp.value = "";
      verifyForm.hidden = true;
      try {
        const requestedEmail = email.value.trim();
        await auth(
          "/api/auth/email-otp/send-verification-otp",
          { email: requestedEmail, type: "sign-in" },
          "Unable to send a sign-in code. Please try again later.",
        );
        sentEmail = requestedEmail;
        status.textContent = "If this address is eligible, a sign-in code has been sent. Check your inbox.";
        verifyForm.hidden = false;
        sendCode.textContent = "Send another code";
        if (typeof otp.focus === "function") otp.focus();
      } catch (caught) {
        showError(
          caught instanceof Error && caught.message
            ? caught.message
            : "Unable to send a sign-in code. Please try again later.",
        );
      }
      finally { setBusy(false); }
    };
    email.oninput = () => { sentEmail = ""; otp.value = ""; verifyForm.hidden = true; setBusy(false); };
    verifyForm.onsubmit = async (event) => {
      event.preventDefault();
      if (busy || !emailEnabled || !sentEmail) return;
      setBusy(true);
      error.classList.add("hidden");
      try {
        const code = otp.value.replace(/\\s+/g, "");
        const pending = pendingOAuth();
        const result = await auth(
          "/api/auth/sign-in/email-otp",
          { email: sentEmail, otp: code, ...pending },
          "Sign-in could not be completed. Check your code or request another.",
        );
        otp.value = "";
        // With a pending authorization the server answers with where to go next:
        // consent, or the client's registered redirect URI.
        location.href = pending.oauth_query && result?.redirect ? result.url : nextURL();
      } catch (caught) {
        otp.value = "";
        showError(
          caught instanceof Error && caught.message
            ? caught.message
            : "Sign-in could not be completed. Check your code or request another.",
        );
      }
      finally { setBusy(false); }
    };
    async function loadCapabilities() {
      try {
        const response = await fetch("/api/auth/capabilities", { credentials: "include" });
        if (!response.ok) throw new Error();
        const capabilities = await response.json();
        emailEnabled = capabilities.emailOTP === true;
        const availableSocial = Array.isArray(capabilities.socialProviders)
          ? ["github", "google"].filter((provider) => capabilities.socialProviders.includes(provider))
          : [];
        const hasSocial = availableSocial.length > 0;
        providers.hidden = !hasSocial;
        form.hidden = !emailEnabled && hasSocial;
        if (emailDivider) emailDivider.hidden = !(hasSocial && emailEnabled);
        if (hasSocial && emailEnabled) sendCode.className = "secondary";
        setBusy(false);
        status.textContent = emailEnabled
          ? hasSocial
            ? ""
            : "Enter your email to receive a one-time sign-in code."
          : hasSocial
            ? "Sign in with your connected account above."
            : "Email sign-in is currently unavailable. Contact your administrator.";
        status.hidden = status.textContent === "";
        for (const provider of availableSocial) {
          const button = document.createElement("button");
          button.type = "button";
          button.className = provider === "github" ? "provider-github" : "secondary";
          button.textContent = provider === "google" ? "Continue with Google" : "Continue with GitHub";
          button.onclick = async () => {
            if (busy) return;
            setBusy(true);
            error.classList.add("hidden");
            try {
              const result = await auth(
                "/api/auth/sign-in/social",
                { provider, callbackURL: nextURL(), errorCallbackURL: location.origin + "/login" + location.search, ...pendingOAuth() },
                "Provider sign-in is currently unavailable. Please try again later.",
              );
              const target = new URL(result.url);
              if (target.protocol !== "https:") throw new Error();
              location.href = target.href;
            } catch (caught) {
              showError(
                caught instanceof Error && caught.message
                  ? caught.message
                  : "Provider sign-in is currently unavailable. Please try again later.",
              );
            }
            finally { setBusy(false); }
          };
          providers.appendChild(button);
        }
      } catch { status.textContent = "Sign-in is currently unavailable. Please try again later."; }
    }
    loadCapabilities();
  </script>
</body>
</html>`;

const CONSENT_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>OpenMemory Consent</title>
  <style>${PAGE_STYLE}</style>
</head>
<body>
  <header><h1>OpenMemory</h1></header>
  <main>
    <div class="panel auth-card">
      <div class="stack">
        <h2>Authorize client</h2>
        <p class="meta" id="clientSiteRow" style="overflow-wrap:anywhere;font-size:1.05rem" hidden>Identified by the website: <strong><bdi id="clientSite"></bdi></strong>. Anyone can publish a client at any address, so only allow it if you trust this site.</p>
        <p class="meta" style="overflow-wrap:anywhere">App name (chosen by the app, not verified): <strong><bdi id="clientName">Loading...</bdi></strong></p>
        <p class="meta" style="overflow-wrap:anywhere">Sends you back to: <strong><bdi id="redirectHost"></bdi></strong></p>
        <p class="meta" id="details"></p>
        <div id="error" class="error hidden"></div>
        <div class="row"><button id="approve">Allow</button><button id="deny" class="secondary">Deny</button></div>
      </div>
    </div>
  </main>
  <script>
    const params = new URLSearchParams(location.search);
    const scope = params.get("scope") || "";
    details.textContent = "Requested access: " + (scope || "default OpenMemory access");
    // Anyone can register a client, so both values are rendered as text only.
    // A client_id that is an https URL names the site the app's metadata came
    // from. The parsed hostname, not the raw string, is what the user sees.
    try {
      const site = new URL(params.get("client_id") || "");
      if (site.protocol === "https:") {
        clientSite.textContent = site.hostname;
        clientSiteRow.hidden = false;
      }
    } catch {}
    try {
      const target = new URL(params.get("redirect_uri"));
      redirectHost.textContent = target.host || target.protocol;
    } catch { redirectHost.textContent = "Unknown"; }
    async function loadClientName() {
      const clientId = params.get("client_id");
      if (!clientId) { clientName.textContent = "Unknown client"; return; }
      try {
        const response = await fetch("/api/auth/oauth2/public-client?client_id=" + encodeURIComponent(clientId), { credentials: "include" });
        const client = response.ok ? await response.json() : null;
        clientName.textContent = (client && client.client_name) || "Unnamed client " + clientId;
      } catch { clientName.textContent = "Unnamed client " + clientId; }
    }
    loadClientName();
    function showError(message) { error.textContent = message; error.classList.remove("hidden"); }
    async function consent(accept) {
      const response = await fetch("/api/auth/oauth2/consent", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify({ accept, scope, oauth_query: location.search.slice(1) }) });
      if (!response.ok) throw new Error(await response.text());
      const data = await response.json().catch(() => ({}));
      if (data && data.url) location.href = data.url;
      else if (data && data.redirectURL) location.href = data.redirectURL;
      else location.href = "/";
    }
    approve.onclick = () => consent(true).catch((caught) => showError(caught.message));
    deny.onclick = () => consent(false).catch((caught) => showError(caught.message));
  </script>
</body>
</html>`;

// RFC 8628 verification page. Opening it, or the link a device prints, never
// claims or approves a code: Continue looks the code up and Allow approves it.
const DEVICE_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>OpenMemory Device Sign-in</title>
  <style>${PAGE_STYLE}
  h2:focus { outline:none; }
  a { color:var(--ink); }
  ul { margin:0; padding-left:18px; font-size:13.5px; line-height:1.6; }
  .wrap { overflow-wrap:anywhere; }
  .code { font-family:ui-monospace, SFMono-Regular, Menlo, monospace; font-size:24px; font-weight:650; letter-spacing:0.06em; color:var(--ink); }
  .warning { border:1px solid var(--input); border-radius:8px; background:var(--secondary); color:var(--secondary-fg); padding:10px 12px; }
  </style>
</head>
<body>
  <header><h1>OpenMemory</h1><a href="/">Dashboard</a></header>
  <main>
    <div class="panel auth-card stack">
      <form id="codeStep" class="stack">
        <h2 id="codeTitle" tabindex="-1">Connect a device</h2>
        <p id="codeHelp">Enter the code shown on the device you want to connect.</p>
        <div><label for="userCode">Device code</label><input id="userCode" aria-describedby="codeHelp" autocapitalize="characters" autocomplete="off" maxlength="64" placeholder="ABCD-2345" required spellcheck="false" /></div>
        <p id="codeAccountRow" class="wrap" hidden>Signed in as <strong><bdi id="codeAccount"></bdi></strong>. <a id="switchAccount" href="/login">Use a different account</a></p>
        <button id="continue" type="submit">Continue</button>
      </form>
      <section id="reviewStep" class="stack" aria-labelledby="reviewTitle" hidden>
        <h2 id="reviewTitle" tabindex="-1">Allow this device?</h2>
        <div>
          <p>Allow only if this code matches the one on your own device:</p>
          <p id="reviewCode" class="code wrap"></p>
        </div>
        <p class="warning"><strong>Do not allow this if you did not start it yourself, or if someone sent you this link or code.</strong> They would get access to your memories.</p>
        <p id="clientSiteRow" class="wrap" hidden>Claims to be from the website <strong><bdi id="clientSite"></bdi></strong>. This is not verified: any device can claim it, even if you trust that site.</p>
        <p class="wrap">App name (chosen by the app, not verified): <strong><bdi id="clientName"></bdi></strong></p>
        <p class="wrap">Your account: <strong><bdi id="reviewAccount"></bdi></strong></p>
        <div>
          <p>This device will be able to:</p>
          <ul id="access"></ul>
          <p class="wrap status-note">Requested scopes: <bdi id="scopes"></bdi></p>
        </div>
        <div class="row"><button id="allow" type="button">Allow</button><button id="deny" type="button" class="secondary">Deny</button></div>
      </section>
      <section id="endStep" class="stack" aria-labelledby="endTitle" hidden>
        <h2 id="endTitle" tabindex="-1" aria-describedby="endText"></h2>
        <p id="endText"></p>
        <button id="restart" type="button" class="secondary">Enter another code</button>
      </section>
      <div id="error" role="alert" class="error hidden"></div>
      <p id="progress" role="status" class="status-note"></p>
    </div>
  </main>
  <script>
    const el = (id) => document.getElementById(id);
    const input = el("userCode");
    let reviewed = "";
    let busy = false;
    const NETWORK = "Could not reach OpenMemory. Check your connection and try again.";
    const UNAVAILABLE = "Something went wrong. Please try again in a minute.";
    const UNKNOWN = "That code was not recognized. Check it against your device, or start again there to get a new code.";
    const ENDINGS = {
      allowed: ["Device allowed", "Return to your device to finish. You can close this page."],
      denied: ["Request denied", "The device was not given access. You can close this page."],
      expired: ["This code has expired", "Start again on your device to get a new code."],
      used: ["This code was already used", "It has already been allowed or denied. If your device is still waiting, start again there to get a new code."],
      other: ["This code belongs to another account", "It was opened by someone signed in to a different account, so you cannot allow it here. If this is your device, start again there to get a new code."],
    };
    const ACCESS = new Map([
      ["openid", "Confirm who you are"],
      ["profile", "See your name and picture"],
      ["email", "See your email address"],
      ["offline_access", "Stay connected without asking you again"],
      ["memory:read", "Read your memories"],
      ["memory:write", "Add, change and forget your memories"],
      ["memory:shared:read", "Read memories shared with you in workspaces"],
    ]);
    const normalize = (value) => value.replace(/[^a-zA-Z0-9]/g, "").toUpperCase();
    const grouped = (code) => (code.match(/.{1,4}/g) || []).join("-");
    const loginURL = (code) =>
      "/login?redirect=" + encodeURIComponent("/device" + (code ? "?user_code=" + encodeURIComponent(code) : ""));

    // Only fixed messages are shown. Server and query text is never repeated.
    function showError(message) {
      el("error").textContent = message;
      el("error").classList.toggle("hidden", !message);
    }
    function setBusy(value, message) {
      busy = value;
      for (const id of ["continue", "allow", "deny"]) el(id).disabled = value;
      el("progress").textContent = value ? message : "";
    }
    function show(step) {
      showError("");
      for (const name of ["code", "review", "end"]) el(name + "Step").hidden = name !== step;
      el(step + "Title").focus();
    }
    function end(kind) {
      el("endTitle").textContent = ENDINGS[kind][0];
      el("endText").textContent = ENDINGS[kind][1];
      el("restart").hidden = kind === "allowed" || kind === "denied";
      show("end");
    }
    async function request(path, body) {
      const response = await fetch("/api/auth" + path, {
        credentials: "include",
        signal: AbortSignal.timeout(20000),
        ...(body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}),
      });
      const data = await response.json().catch(() => null);
      return { ok: response.ok, status: response.status, data, error: data && data.error };
    }
    // The signed-in account, or null when signed out. Throws when unknown, so
    // an outage is never mistaken for being signed out.
    async function currentAccount() {
      const session = await request("/get-session");
      if (session.status === 401) return null;
      if (!session.ok) throw new Error("unavailable");
      const user = session.data && session.data.user;
      return user ? user.email || user.name || "Unknown account" : null;
    }
    async function clientLabel(clientId) {
      try {
        const client = await request("/oauth2/public-client?client_id=" + encodeURIComponent(clientId));
        if (client.ok && client.data && client.data.client_name) return client.data.client_name;
      } catch {}
      return "Unnamed app " + clientId;
    }
    function describeAccess(scope) {
      const scopes = [...new Set(String(scope || "").split(" ").filter(Boolean))];
      const lines = scopes.map((name) => ACCESS.get(name) || "Other access: " + name);
      el("access").replaceChildren(...(lines.length ? lines : ["Nothing specific was requested"]).map((line) => {
        const item = document.createElement("li");
        item.className = "wrap";
        item.textContent = line;
        return item;
      }));
      el("scopes").textContent = scopes.join(" ") || "none";
    }
    function describeSite(clientId) {
      el("clientSiteRow").hidden = true;
      try {
        const site = new URL(clientId);
        if (site.protocol !== "https:") return;
        el("clientSite").textContent = site.hostname;
        el("clientSiteRow").hidden = false;
      } catch {}
    }
    async function lookUp(code) {
      const account = await currentAccount();
      if (!account) { location.href = loginURL(code); return; }
      const { ok, data, error } = await request("/device?user_code=" + encodeURIComponent(code));
      if (error === "expired_token") return end("expired");
      if (error === "invalid_request") { showError(UNKNOWN); input.focus(); return; }
      if (!ok || !data) return showError(UNAVAILABLE);
      if (data.status === "approved" || data.status === "denied") return end("used");
      if (data.status !== "pending") return showError(UNAVAILABLE);
      // Only the account that claimed the code is told which app is asking.
      if (!data.client_id) return end("other");
      const name = await clientLabel(data.client_id);
      reviewed = code;
      el("reviewCode").textContent = grouped(code);
      el("clientName").textContent = name;
      el("reviewAccount").textContent = account;
      describeSite(data.client_id);
      describeAccess(data.scope);
      show("review");
    }
    async function decide(accept) {
      const { ok, status, data, error } = await request(accept ? "/device/approve" : "/device/deny", { userCode: reviewed });
      if (ok && data && data.success === true) return end(accept ? "allowed" : "denied");
      if (status === 401) { location.href = loginURL(reviewed); return; }
      if (error === "expired_token") return end("expired");
      if (error === "access_denied") return end("other");
      // The code was known a moment ago, so it has been decided since.
      if (error === "invalid_request") return end("used");
      showError(UNAVAILABLE);
    }
    async function run(message, action) {
      if (busy) return;
      const focused = document.activeElement;
      setBusy(true, message);
      showError("");
      try { await action(); }
      catch (caught) { showError(caught instanceof Error && caught.message === "unavailable" ? UNAVAILABLE : NETWORK); }
      finally {
        setBusy(false);
        // Disabling the pressed button drops focus. Give it back on failure.
        if (focused && document.activeElement === document.body) focused.focus();
      }
    }
    el("codeStep").onsubmit = (event) => {
      event.preventDefault();
      const code = normalize(input.value);
      if (!code) { showError("Enter the code shown on your device."); input.focus(); return; }
      input.value = grouped(code);
      run("Checking the code…", () => lookUp(code));
    };
    el("allow").onclick = () => run("Allowing…", () => decide(true));
    el("deny").onclick = () => run("Denying…", () => decide(false));
    el("switchAccount").onclick = () => { el("switchAccount").href = loginURL(normalize(input.value)); };
    el("restart").onclick = () => { reviewed = ""; input.value = ""; show("code"); };

    const linked = normalize(new URLSearchParams(location.search).get("user_code") || "");
    input.value = grouped(linked);
    // Sign in first when a link brought a code. A failure here is reported when
    // the person presses Continue.
    currentAccount().then((account) => {
      if (account) {
        el("codeAccount").textContent = account;
        el("codeAccountRow").hidden = false;
      } else if (linked && !busy) location.replace(loginURL(linked));
    }).catch(() => {});
  </script>
</body>
</html>`;
