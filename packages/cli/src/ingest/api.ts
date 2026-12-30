import {
  CliError,
  type MemoryItem,
  type MemoryType,
  type Runtime,
  type SourceItem,
  type TokenProvider,
} from "../types";
import {
  errorText,
  printable,
  RejectedError,
  StopError,
  UncertainError,
} from "./errors";
import { interrupt } from "./signals";

/*
 * Ambiguous failures
 *
 * No POST is idempotent server-side, and the API stores a memory before it
 * indexes and links it. So a lost connection, a timeout, any 5xx except 503, or
 * a success reply without usable ids may all mean "stored". Such a POST is
 * never sent again: it throws UncertainError, the run counts it as failed and
 * says so, and the ledger gets `<key> ?`. Later runs skip that item and repeat
 * the notice until the person deletes the line to allow another upload.
 *
 * Everything that proves nothing was stored is safe to retry: a connection that
 * was never made, 401, 429, and 503 (raised by auth, plan lookup and
 * maintenance mode, all before the write). GET and DELETE are idempotent and
 * are retried in every case.
 */

export type Api = {
  /** Returns the ids of the memories it created. */
  createMemory(item: MemoryItem): Promise<string[]>;
  createSource(item: SourceItem): Promise<string[]>;
  forget(id: string, reason?: string): Promise<"forgotten" | "missing">;
  /** POST /v1/memories/forget. Atomically snapshots and forgets up to 500 ids. */
  bulkForget(ids: string[], reason?: string): Promise<BulkForgetResponse>;
  /** POST /v1/memories/:id/feedback. Updates MemRL utilityQ and accessCount. */
  reinforce(
    id: string,
    input: { helpful: boolean; weight?: number },
  ): Promise<ReinforcedMemory | "missing">;
  /** POST /v1/graph/edges/bulk. Adds up to 100 edges in one transaction. */
  addGraphEdgesBulk(
    edges: BulkGraphEdgeInput[],
  ): Promise<{ added: number; skippedMissing: number }>;
  /** POST /v1/memories. Returns the stored memory. */
  remember(input: RememberInput): Promise<StoredMemory>;
  /** POST /v1/recall. Returns the ranked results. */
  recall(input: RecallInput): Promise<RecalledMemory[]>;
  /** POST /v1/context. Returns profile + recalled memories + assembled context. */
  context(input: ContextInput): Promise<ContextResponse>;
  /** GET /v1/profile. Returns stable/dynamic profile summary. */
  profile(options?: { lens?: string; asOf?: string }): Promise<ProfileResponse>;
  /** GET /v1/memories/:id. Returns a full memory record. */
  getMemory(id: string): Promise<MemoryDetail | "missing">;
  /** GET /v1/memories/:id/history. Returns revision history for a memory. */
  getMemoryHistory(
    id: string,
    limit?: number,
  ): Promise<MemoryHistoryResponse | "missing">;
  /** GET /v1/graph/:id/neighbors?format=page. Returns one-hop incident edges. */
  getNeighbors(id: string, limit?: number): Promise<NeighborsPage>;
  /** POST /v1/graph/edges. Links two memories with a typed relationship. */
  createEdge(input: CreateEdgeInput): Promise<GraphEdgeRecord | "missing">;
  /** GET /v1/lenses. Lists configured lenses. */
  listLenses(): Promise<LensRecord[]>;
  /** PUT /v1/lenses/:lensId. Creates or updates a lens. */
  saveLens(lensId: string, input: SaveLensInput): Promise<LensRecord>;
  /** DELETE /v1/lenses/:lensId. Deletes a lens. */
  deleteLens(lensId: string): Promise<"deleted" | "missing">;
  /** POST /v1/lenses/:lensId/memories. Assigns include/exclude/clear verdicts. */
  assignLens(
    lensId: string,
    input: LensAssignmentInput,
  ): Promise<Record<string, unknown>>;
  /** POST /v1/lenses/preview. Previews which memories match lens rules without saving. */
  previewLens(input: LensPreviewInput): Promise<LensPreviewResponse>;
  /** GET /v1/lenses/:lensId/hidden. Lists memories hidden by a consolidated lens. */
  getLensHidden(lensId: string): Promise<LensHiddenResponse | "missing">;
  /** GET /v1/plugins. Lists tenant plugins and plan caps. */
  listPlugins(): Promise<PluginsListResponse>;
  /** POST /v1/plugins. Registers a webhook or dynamic_worker plugin. */
  createPlugin(input: CreatePluginInput): Promise<PluginCreatedRecord>;
  /** PATCH /v1/plugins/:pluginId. Updates a plugin or rotates its signing secret. */
  updatePlugin(
    pluginId: string,
    input: UpdatePluginInput,
  ): Promise<PluginCreatedRecord | "missing">;
  /** DELETE /v1/plugins/:pluginId. Removes a plugin. */
  deletePlugin(pluginId: string): Promise<"deleted" | "missing">;
  /** POST /v1/plugins/:pluginId/test. Dry-run invokes a plugin with a sample payload. */
  testPlugin(
    pluginId: string,
    input?: TestPluginInput,
  ): Promise<PluginTestResult | "missing">;
  /** GET /v1/memories (keyset-paginated). Lists memories matching filters. */
  listMemories(input?: ListMemoriesInput): Promise<MemoriesPage>;
  /** PATCH /v1/memories/:id. Creates a superseding/extending/derived revision. */
  updateMemory(
    id: string,
    input: UpdateMemoryInput,
  ): Promise<MemoryDetail | "missing">;
  /** GET /v1/snapshots. Lists manual and automatic safety snapshots. */
  listSnapshots(): Promise<SnapshotsListResponse>;
  /** POST /v1/snapshots. Creates a named manual safety snapshot. */
  createSnapshot(label?: string): Promise<SnapshotRecord>;
  /** POST /v1/snapshots/:id/restore. Previews or restores a snapshot. */
  restoreSnapshot(
    snapshotId: string,
    input: RestoreSnapshotInput,
  ): Promise<Record<string, unknown> | "missing">;
  /** DELETE /v1/snapshots/:id. Removes a snapshot record and R2 object. */
  deleteSnapshot(snapshotId: string): Promise<"deleted" | "missing">;
  /** GET /v1/sandboxes. Lists active sandboxes and plan limits. */
  listSandboxes(): Promise<SandboxesListResponse>;
  /** POST /v1/sandboxes. Forks the current tenant graph into a sandbox. */
  createSandbox(name: string): Promise<SandboxRecord>;
  /** POST /v1/sandboxes/:id/promote. Previews or merges a sandbox back into parent. */
  promoteSandbox(
    sandboxId: string,
    input?: PromoteSandboxInput,
  ): Promise<Record<string, unknown> | "missing">;
  /** DELETE /v1/sandboxes/:id. Purges and deletes a sandbox. */
  deleteSandbox(sandboxId: string): Promise<Record<string, unknown> | "missing">;
  /** POST /v1/index/repair. Re-indexes live memories and purges stale vectors. */
  repairIndex(): Promise<RepairIndexResponse>;
  /** POST /v1/exports. Runs a native or Gemini tenant export. */
  exportGraph(options?: { profile?: "gemini" }): Promise<ExportGraphResponse>;
  /** GET /v1/graph/stats. Returns graph-level memory and edge statistics. */
  graphStats(): Promise<GraphStatsResponse>;
  readiness(): Promise<unknown>;
  /** Proposes changes inside `lens`, or over everything. Applies nothing. */
  analyzeDream(input: DreamAnalyzeInput): Promise<DreamRun>;
  listDreams(options: { lens?: string; limit?: number }): Promise<DreamRun[]>;
  getDream(runId: string): Promise<DreamRun>;
  applyDream(runId: string, proposalIds?: string[]): Promise<DreamApplied>;
  revertDream(runId: string): Promise<DreamReverted>;
};

/** The body of POST /v1/memories, as the CLI sends it. */
export type RememberInput = {
  content: string;
  type?: MemoryType;
  tags?: string[];
  confidence?: number;
  importance?: number;
  validFrom?: string;
  validUntil?: string;
};

export type SearchTuningInput = {
  semanticWeight?: number;
  keywordWeight?: number;
  graphWeight?: number;
  hopDepth?: number;
  decayModel?: "fademem" | "act_r" | "none";
  decayHalfLifeDays?: number;
};

/** The body of POST /v1/recall. */
export type RecallInput = {
  q: string;
  limit?: number;
  tags?: string[];
  includeHistorical?: boolean;
  asOf?: string;
  lens?: string;
  explain?: boolean;
  tuning?: SearchTuningInput;
};

/** The body of POST /v1/context. */
export type ContextInput = {
  q: string;
  limit?: number;
  includeProfile?: boolean;
  includeHistorical?: boolean;
  asOf?: string;
  lens?: string;
  explain?: boolean;
  tuning?: SearchTuningInput;
};

export type ProfileResponse = {
  summary: string;
  stable?: unknown[];
  dynamic?: unknown[];
  generatedAt?: string;
};

export type ContextResponse = {
  query: string;
  profile?: ProfileResponse;
  memories: RecalledMemory[];
  context: string;
  rerank?: {
    attempted: boolean;
    applied: boolean;
    model?: string;
    candidateCount: number;
    reason?: string;
  };
};

export type MemoryDetail = StoredMemory & {
  source?: string;
  conversationId?: string;
  tags?: string[];
  metadata?: Record<string, unknown>;
  status?: string;
  isLatest?: boolean;
  confidence?: number;
  importance?: number;
  validFrom?: string;
  validUntil?: string;
  supersededAt?: string;
  supersedesId?: string;
  accessCount?: number;
  lastAccessedAt?: string;
  utilityQ?: number;
  entityIds?: string[];
  forgottenAt?: string;
  forgetReason?: string;
  createdAt?: string;
  updatedAt?: string;
};

export type GraphEdgeRecord = {
  sourceId: string;
  targetId: string;
  relationship: string;
  weight: number;
  metadata?: Record<string, unknown>;
  validFrom?: string;
  validUntil?: string;
  createdAt?: string;
  updatedAt?: string;
};

export type CreateEdgeInput = {
  sourceId: string;
  targetId: string;
  relationship: string;
  weight?: number;
  validFrom?: string;
  validUntil?: string;
};

export type NeighborsPage = {
  items: GraphEdgeRecord[];
  truncated: boolean;
};

export type GraphRevisionRecord = {
  id: number;
  kind: "memory" | "edge";
  cause: string;
  refId?: string;
  archivedAt: string;
  record: Record<string, unknown>;
};

export type MemoryHistoryResponse = {
  current: MemoryDetail;
  raw: MemoryDetail;
  revisions: GraphRevisionRecord[];
  truncated: boolean;
};

export type LensRecord = {
  id: string;
  name: string;
  description?: string;
  match?: string;
  consolidated?: boolean;
  includeTags?: string[];
  excludeTags?: string[];
  types?: string[];
  createdAt?: string;
  updatedAt?: string;
};

export type SaveLensInput = {
  name?: string;
  description?: string;
  match?: "any" | "assigned";
  includeTags?: string[];
  excludeTags?: string[];
  types?: MemoryType[];
  consolidated?: boolean;
};

export type LensAssignmentInput = {
  include?: string[];
  exclude?: string[];
  clear?: string[];
};

export type LensPreviewInput = SaveLensInput & {
  id?: string;
};

export type LensPreviewResponse = {
  total: number;
  sample: MemoryDetail[];
};

export type LensHiddenItem = {
  memory: MemoryDetail;
  standIn: MemoryDetail;
  reason: string;
};

export type LensHiddenResponse = {
  items: LensHiddenItem[];
  truncated: boolean;
};

export type PluginHook = "on_remember" | "on_recall" | "on_dream";
export type PluginRuntime = "webhook" | "dynamic_worker";

export type PluginRecord = {
  id: string;
  name: string;
  description?: string;
  runtime: PluginRuntime;
  endpointUrl?: string;
  workerScript?: string;
  hooks: PluginHook[];
  enabled: boolean;
  hasSigningSecret: boolean;
  secretHint?: string;
  timeoutMs: number;
  lastInvokedAt?: string;
  lastStatus?: string;
  lastError?: string;
  failureCount: number;
  sdkVersion?: string;
  createdAt?: string;
  updatedAt?: string;
};

export type PluginCreatedRecord = PluginRecord & {
  signingSecret?: string;
};

export type PluginsListResponse = {
  sdkVersion?: string;
  plan?: string;
  limit?: number;
  dynamicWorkerDispatcher?: boolean;
  workerScriptPrefix?: string;
  plugins: PluginRecord[];
};

export type CreatePluginInput = {
  name: string;
  description?: string;
  runtime: PluginRuntime;
  endpointUrl?: string;
  workerScript?: string;
  hooks: PluginHook[];
  enabled?: boolean;
  timeoutMs?: number;
  signingSecret?: string;
};

export type UpdatePluginInput = {
  name?: string;
  description?: string | null;
  runtime?: PluginRuntime;
  endpointUrl?: string | null;
  workerScript?: string | null;
  hooks?: PluginHook[];
  enabled?: boolean;
  timeoutMs?: number;
  signingSecret?: string;
  rotateSigningSecret?: boolean;
};

export type TestPluginInput = {
  hook?: PluginHook;
  sample?: Record<string, unknown>;
};

export type PluginTestResult = {
  ok: boolean;
  pluginId: string;
  hook: string;
  status: string;
  latencyMs: number;
  httpStatus?: number;
  output: unknown;
  truncated?: boolean;
  error: string | null;
};

export type MemoryListStatus =
  | "active"
  | "superseded"
  | "archived"
  | "forgotten"
  | "historical"
  | "all";

export type MemoryListSort = "updated" | "created" | "type" | "signals";
export type MemoryListOrder = "asc" | "desc";

export type ListMemoriesInput = {
  limit?: number;
  status?: MemoryListStatus;
  type?: MemoryType;
  tag?: string;
  lens?: string;
  q?: string;
  sort?: MemoryListSort;
  order?: MemoryListOrder;
  cursor?: string;
};

export type MemoriesPage = {
  items: MemoryDetail[];
  nextCursor?: string;
  totalEstimate?: number;
};

export type UpdateMemoryInput = {
  content: string;
  relationship?: "updates" | "extends" | "derives";
  tags?: string[];
  confidence?: number;
  importance?: number;
  validFrom?: string;
  validUntil?: string;
};

export type SnapshotRecord = {
  id: string;
  label?: string;
  reason?: string;
  memoryCount?: number;
  edgeCount?: number;
  bytes?: number;
  createdAt?: string;
};

export type SnapshotsListResponse = {
  snapshots: SnapshotRecord[];
  limits?: {
    maxSnapshots?: number;
    autoSnapshotRetention?: number;
  };
  usage?: {
    manual?: number;
    auto?: number;
  };
  storageConfigured?: boolean;
};

export type RestoreSnapshotInput = {
  confirmTenantId: string;
  preview?: boolean;
  mode?: "replace" | "merge";
  conflictPolicy?: "skip" | "overwrite" | "semantic_merge";
};

export type SandboxRecord = {
  id: string;
  name: string;
  tenantId?: string;
  forkedAt?: string;
  seededMemoryCount?: number;
  seededEdgeCount?: number;
  createdAt?: string;
};

export type SandboxesListResponse = {
  sandboxes: SandboxRecord[];
  limits?: { maxSandboxes?: number };
};

export type PromoteSandboxInput = {
  preview?: boolean;
  conflictPolicy?: "skip" | "overwrite" | "semantic_merge";
};

export type BulkForgetResponse = {
  forgotten: string[];
  alreadyForgotten: string[];
  notFound: string[];
  safetySnapshot?: {
    status?: string;
    snapshotId?: string;
    reason?: string;
  };
};

export type RepairIndexResponse = {
  attempted: number;
  expectedVectors: number;
  indexed: number;
  failed: number;
  skipped: number;
  purgeableMemories: number;
  vectorizeConfigured: boolean;
  staleVectors?: { attempted?: number; deleted?: number };
  semanticIndex?: { status?: string; repairRecommended?: boolean };
  errorSample?: Array<{ vectorId?: string; error?: string }>;
};

export type ExportGraphResponse = {
  key: string;
  bytes: number;
  memoryCount: number;
  edgeCount: number;
  writtenToR2: boolean;
  profile?: string;
  omittedCount?: number;
  archive?: string;
  text?: string;
};

export type GraphStatsResponse = {
  totalMemories: number;
  activeMemories: number;
  historicalMemories: number;
  forgottenMemories: number;
  totalEdges: number;
  relationshipCount: number;
  relationshipDistribution?: {
    relationship: string;
    label?: string;
    category?: string;
    count: number;
    averageWeight?: number;
  }[];
  graphDensity: number;
  entityCount: number;
  tagCount: number;
  generatedAt?: string;
};

/** The parts of a stored memory the CLI reads. */
export type StoredMemory = { id: string; content: string; type?: string };
export type BulkGraphEdgeInput = {
  sourceId: string;
  targetId: string;
  relationship: string;
  weight?: number;
  metadata?: Record<string, unknown>;
};
export type ReinforcedMemory = StoredMemory & {
  utilityQ?: number;
  accessCount?: number;
};
export type RecalledMemory = StoredMemory & {
  tags?: string[];
  score?: number;
  reason?: string;
  validFrom?: string;
  validUntil?: string;
  breakdown?: {
    vector: number;
    bm25: number;
    ppr: number;
    utilityQ: number;
  };
};

export type DreamAnalyzeInput = {
  lens?: string;
  maxProposals?: number;
  useAi?: boolean;
};

/** The parts of a dream run the CLI reads. */
export type DreamRun = {
  id: string;
  status: string;
  lens?: string;
  nonDestructive: boolean;
  analyzedMemoryCount: number;
  createdAt: string;
  proposals: { id: string; kind: string; status: string; summary: string }[];
};
export type DreamApplied = {
  run: DreamRun;
  appliedProposalIds: string[];
  createdMemoryIds: string[];
};
export type DreamReverted = {
  run: DreamRun;
  revertedProposalIds: string[];
  deletedMemoryIds: string[];
};

const MAX_ATTEMPTS = 6;
const MAX_WAIT_MS = 120_000;
/** Waits are sliced so a stop or an interrupt ends them early. */
const WAIT_SLICE_MS = 1_000;
/** A source is chunked and indexed before the server answers. */
const WRITE_TIMEOUT_MS = 120_000;
const TIMEOUT_MS = 30_000;

/** Failures from before any request byte left, whatever the method. */
const NEVER_SENT =
  /ECONNREFUSED|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|ConnectionRefused|FailedToOpenSocket|CERT|SELF_SIGNED|UNABLE_TO_/i;

const MEMORY_ID = /^\w[\w.:-]{0,199}$/;

type Reply = {
  status: number;
  /** The body when it is an object, otherwise empty. */
  data: Record<string, unknown>;
  body: unknown;
};

const asObject = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

const text = (value: unknown) => (typeof value === "string" ? value : "");

function neverSent(error: unknown) {
  const { code, message } = asObject(error) as {
    code?: unknown;
    message?: unknown;
  };
  return NEVER_SENT.test(`${code ?? ""} ${message ?? ""}`);
}

function parseJson(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
}

const isText = (value: unknown) => typeof value === "string";
const isIdList = (value: unknown) =>
  Array.isArray(value) && value.every(isText);

/** Refuses a reply this version cannot read, such as one from an older server. */
function asDreamRun(value: unknown): DreamRun {
  const run = asObject(value);
  if (
    !isText(run.id) ||
    !isText(run.status) ||
    !isText(run.createdAt) ||
    typeof run.analyzedMemoryCount !== "number" ||
    (run.lens !== undefined && !isText(run.lens)) ||
    typeof run.nonDestructive !== "boolean" ||
    !Array.isArray(run.proposals) ||
    !run.proposals.every((proposal) => {
      const fields = asObject(proposal);
      return ["id", "kind", "status", "summary"].every((field) =>
        isText(fields[field]),
      );
    })
  ) {
    throw new CliError(
      "The server does not support openmemory dream. Update the server first.",
    );
  }
  return run as DreamRun;
}

/** The write already went out, so an unreadable reply leaves the outcome unknown. */
function unreadable(action: string): never {
  throw new CliError(
    `The reply to dream ${action} could not be read, so it is unknown whether the server applied it. Check the run in the dashboard before trying again.`,
  );
}

function describe({ status, data }: Reply) {
  const message = text(data.message) || text(data.error);
  const url = text(data.limitRequestUrl);
  return printable(
    [
      message ? `${message} (HTTP ${status})` : `HTTP ${status}`,
      url && !message.includes(url) ? `Request a higher limit: ${url}` : "",
    ]
      .filter(Boolean)
      .join(" "),
  );
}

/**
 * `plan_rate_limited` and `rate_limited` are per-minute throttles. The plan's
 * daily and total caps are also 429, but waiting a minute does not help.
 */
function isExhaustedQuota({ data }: Reply) {
  return text(data.error).endsWith("_limit_exceeded") || Boolean(data.resetAt);
}

function retryDelay(
  runtime: Runtime,
  headers: Headers,
  data: Record<string, unknown>,
  attempt: number,
) {
  const header = headers.get("retry-after")?.trim();
  let wait = Number.NaN;
  if (header) {
    wait = /^\d+$/.test(header)
      ? Number(header) * 1_000
      : Date.parse(header) - runtime.now();
  }
  if (Number.isNaN(wait) && typeof data.retryAfterSeconds === "number") {
    wait = data.retryAfterSeconds * 1_000;
  }
  if (Number.isNaN(wait)) wait = backoff(attempt);
  return Math.min(Math.max(wait, WAIT_SLICE_MS), MAX_WAIT_MS);
}

const backoff = (attempt: number) =>
  Math.min(1_000 * 2 ** (attempt - 1), 30_000);

export function createApi(runtime: Runtime, token: TokenProvider): Api {
  const baseUrl = runtime.baseUrl.replace(/\/+$/, "");
  let refresh: { rejected: string; next: Promise<string> } | undefined;
  /** Ends the waits of parallel requests once one of them hits a quota. */
  let lastStop: StopError | undefined;
  let announcedUntil = 0;

  async function getToken(options?: { rejected: string }) {
    try {
      return await token(options);
    } catch (error) {
      if (error instanceof CliError) throw error;
      throw new CliError(`Could not get an access token: ${errorText(error)}`);
    }
  }

  /** Parallel requests refused with the same token share one refresh. */
  function refreshToken(rejected: string) {
    if (refresh?.rejected !== rejected) {
      refresh = { rejected, next: getToken({ rejected }) };
    }
    return refresh.next;
  }

  function stop(message: string): never {
    lastStop = new StopError(message);
    throw lastStop;
  }

  async function wait(ms: number, why: string) {
    const now = runtime.now();
    if (now >= announcedUntil) {
      announcedUntil = now + ms;
      runtime.err(`${why}; retrying in ${Math.ceil(ms / 1_000)}s`);
    }
    const before = lastStop;
    for (let left = ms; left > 0; left -= WAIT_SLICE_MS) {
      if (interrupt.requested) throw new StopError("Interrupted.");
      await runtime.sleep(Math.min(left, WAIT_SLICE_MS));
      if (lastStop && lastStop !== before) throw lastStop;
    }
  }

  async function request(
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
    path: string,
    body?: unknown,
    options?: { allowNotFound?: boolean },
  ): Promise<Reply> {
    const idempotent = method !== "POST" && method !== "PATCH";
    let refreshed: string | undefined;

    for (let attempt = 1; ; attempt++) {
      const last = attempt >= MAX_ATTEMPTS;
      const bearer = refreshed ?? (await getToken());
      let response: Response;
      try {
        response = await runtime.fetch(`${baseUrl}${path}`, {
          method,
          // A redirect target must never see the bearer token.
          redirect: "manual",
          headers: {
            accept: "application/json",
            authorization: `Bearer ${bearer}`,
            ...(runtime.sandboxId
              ? { "x-openmemory-sandbox": runtime.sandboxId }
              : {}),
            ...(body === undefined
              ? {}
              : { "content-type": "application/json" }),
          },
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: AbortSignal.timeout(
            idempotent ? TIMEOUT_MS : WRITE_TIMEOUT_MS,
          ),
        });
      } catch (error) {
        if (!idempotent && !neverSent(error)) {
          throw new UncertainError(`no reply (${errorText(error)})`);
        }
        if (last) stop(`Cannot reach ${baseUrl}: ${errorText(error)}`);
        await wait(backoff(attempt), `Cannot reach ${baseUrl}`);
        continue;
      }

      const { status } = response;
      // The status alone settles most cases, so a body cut short is not an
      // error here. A success without its ids is caught by the caller.
      const parsed = parseJson(await response.text().catch(() => ""));
      const reply = { status, data: asObject(parsed), body: parsed };

      if (response.ok) return reply;
      if (status >= 300 && status < 400) {
        throw new CliError(
          `${baseUrl} redirects to ${printable(response.headers.get("location") ?? "another address")}. Use the final address as the server URL.`,
        );
      }
      if (status === 401) {
        if (refreshed !== undefined) {
          throw new CliError(
            `The server refused the access token: ${describe(reply)}. Log in again.`,
          );
        }
        refreshed = await refreshToken(bearer);
        continue;
      }
      if (status === 403) {
        const scope = text(reply.data.required_scope);
        throw new CliError(
          scope
            ? `The access token lacks the ${printable(scope)} scope. Log in again.`
            : `The server refused access: ${describe(reply)}`,
        );
      }
      if (status === 429 && isExhaustedQuota(reply)) {
        const resetAt = printable(text(reply.data.resetAt));
        const reset =
          resetAt && !text(reply.data.message).includes(resetAt)
            ? ` Resets at ${resetAt}.`
            : "";
        stop(`${describe(reply)}${reset}`);
      }
      if (status === 429 || status === 503) {
        if (last) stop(`The server is still busy: ${describe(reply)}`);
        await wait(
          retryDelay(runtime, response.headers, reply.data, attempt),
          status === 429 ? "Rate limited" : "Server unavailable",
        );
        continue;
      }
      if (status >= 500) {
        if (!idempotent) throw new UncertainError(describe(reply));
        if (last) throw new RejectedError(describe(reply));
        await wait(backoff(attempt), `Server error ${status}`);
        continue;
      }
      if (
        (idempotent || method === "PATCH" || options?.allowNotFound) &&
        status === 404 &&
        reply.data.error === "not_found"
      ) {
        return reply;
      }
      if (status === 404 && reply.data.error === "memory_not_found") {
        return reply;
      }
      if (status === 404 && reply.data.error === "lens_not_found") {
        throw new CliError(describe(reply));
      }
      if (status === 404 || status === 405) {
        throw new CliError(
          `No OpenMemory API at ${baseUrl}: ${describe(reply)}`,
        );
      }
      throw new RejectedError(describe(reply));
    }
  }

  async function create(path: string, body: unknown, multiple: boolean) {
    const reply = await request("POST", path, body);
    const records = multiple ? reply.data.memories : [reply.data];
    const ids = Array.isArray(records)
      ? records.map((record) => asObject(record).id)
      : [];
    if (
      !ids.length ||
      !ids.every((id) => typeof id === "string" && MEMORY_ID.test(id))
    ) {
      throw new UncertainError(
        `the reply had no memory id (HTTP ${reply.status})`,
      );
    }
    return ids as string[];
  }

  function dreamPath(runId: string, action = "") {
    // "." and ".." survive encoding and would address another route.
    if (!MEMORY_ID.test(runId)) {
      throw new CliError(`Not a dream run id: ${printable(runId, 80)}`, 2);
    }
    return `/v1/dream/runs/${encodeURIComponent(runId)}${action}`;
  }

  return {
    async analyzeDream(input) {
      const reply = await request("POST", "/v1/dream/analyze", {
        ...input,
        nonDestructive: true,
      });
      const run = asDreamRun(reply.body);
      if (!run.nonDestructive || run.lens !== input.lens) {
        throw new CliError(
          "The server ignored the requested scope. Nothing was applied.",
        );
      }
      return run;
    },
    async listDreams({ lens, limit }) {
      const query = new URLSearchParams();
      if (lens !== undefined) query.set("lens", lens);
      if (limit !== undefined) query.set("limit", String(limit));
      const reply = await request("GET", `/v1/dream/runs?${query}`);
      if (!Array.isArray(reply.body)) {
        throw new CliError(
          `Unexpected reply from ${baseUrl}/v1/dream/runs (HTTP ${reply.status}). Update the CLI or the server.`,
        );
      }
      return reply.body.map(asDreamRun);
    },
    async getDream(runId) {
      const reply = await request("GET", dreamPath(runId));
      if (reply.status === 404) {
        throw new CliError(`No dream run ${printable(runId, 80)}.`);
      }
      return asDreamRun(reply.body);
    },
    async applyDream(runId, proposalIds) {
      const path = dreamPath(runId, "/apply");
      const reply = await request("POST", path, { proposalIds });
      if (
        !isIdList(reply.data.appliedProposalIds) ||
        !isIdList(reply.data.createdMemoryIds)
      )
        unreadable("apply");
      return reply.data as DreamApplied;
    },
    async revertDream(runId) {
      const reply = await request("POST", dreamPath(runId, "/revert"), {});
      if (
        !isIdList(reply.data.revertedProposalIds) ||
        !isIdList(reply.data.deletedMemoryIds)
      )
        unreadable("revert");
      return reply.data as DreamReverted;
    },
    createMemory: ({ content, type, tags, metadata }) =>
      create(
        "/v1/memories",
        { content, type, tags, metadata, source: "cli" },
        false,
      ),
    createSource: ({ title, content, tags, metadata }) =>
      create(
        "/v1/sources",
        { title, content, tags, metadata, source: "cli" },
        true,
      ),
    async remember(input) {
      const reply = await request("POST", "/v1/memories", {
        ...input,
        source: "cli",
      });
      const id = reply.data.id;
      if (typeof id !== "string" || !MEMORY_ID.test(id)) {
        throw new UncertainError(
          `the reply had no memory id (HTTP ${reply.status})`,
        );
      }
      return reply.data as StoredMemory;
    },
    async recall(input) {
      const reply = await request("POST", "/v1/recall", input);
      if (
        !Array.isArray(reply.body) ||
        !reply.body.every((record) => {
          const row = asObject(record);
          return (
            record !== null &&
            typeof record === "object" &&
            !Array.isArray(record) &&
            isText(row.id) &&
            MEMORY_ID.test(row.id) &&
            isText(row.content)
          );
        })
      ) {
        throw new CliError(
          `Unexpected reply from ${baseUrl}/v1/recall (HTTP ${reply.status}). Update the CLI or the server.`,
        );
      }
      return reply.body as RecalledMemory[];
    },
    async context(input) {
      const reply = await request("POST", "/v1/context", input);
      if (
        !isText(reply.data.query) ||
        !isText(reply.data.context) ||
        !Array.isArray(reply.data.memories)
      ) {
        throw new CliError(
          `Unexpected reply from ${baseUrl}/v1/context (HTTP ${reply.status}). Update the CLI or the server.`,
        );
      }
      return reply.data as ContextResponse;
    },
    async profile(options) {
      const query = new URLSearchParams();
      if (options?.lens !== undefined) query.set("lens", options.lens);
      if (options?.asOf !== undefined) query.set("asOf", options.asOf);
      const suffix = query.size ? `?${query}` : "";
      const reply = await request("GET", `/v1/profile${suffix}`);
      if (!isText(reply.data.summary)) {
        throw new CliError(
          `Unexpected reply from ${baseUrl}/v1/profile (HTTP ${reply.status}). Update the CLI or the server.`,
        );
      }
      return reply.data as ProfileResponse;
    },
    async getMemory(id) {
      if (!MEMORY_ID.test(id)) {
        throw new RejectedError(`not a memory id: ${printable(id, 80)}`);
      }
      const reply = await request(
        "GET",
        `/v1/memories/${encodeURIComponent(id)}`,
      );
      if (reply.status === 404) {
        return "missing";
      }
      if (!isText(reply.data.id) || !isText(reply.data.content)) {
        throw new CliError(
          `Unexpected reply from ${baseUrl}/v1/memories/${printable(id, 80)} (HTTP ${reply.status}).`,
        );
      }
      return reply.data as MemoryDetail;
    },
    async getMemoryHistory(id, limit) {
      if (!MEMORY_ID.test(id)) {
        throw new RejectedError(`not a memory id: ${printable(id, 80)}`);
      }
      const query = new URLSearchParams();
      if (limit !== undefined) query.set("limit", String(limit));
      const suffix = query.size ? `?${query}` : "";
      const reply = await request(
        "GET",
        `/v1/memories/${encodeURIComponent(id)}/history${suffix}`,
      );
      if (reply.status === 404) {
        return "missing";
      }
      if (!Array.isArray(reply.data.revisions)) {
        throw new CliError(
          `Unexpected reply from ${baseUrl}/v1/memories/${printable(id, 80)}/history (HTTP ${reply.status}).`,
        );
      }
      return reply.data as MemoryHistoryResponse;
    },
    async getNeighbors(id, limit) {
      if (!MEMORY_ID.test(id)) {
        throw new RejectedError(`not a memory id: ${printable(id, 80)}`);
      }
      const query = new URLSearchParams({ format: "page" });
      if (limit !== undefined) query.set("limit", String(limit));
      const reply = await request(
        "GET",
        `/v1/graph/${encodeURIComponent(id)}/neighbors?${query}`,
      );
      if (Array.isArray(reply.body)) {
        return { items: reply.body as GraphEdgeRecord[], truncated: false };
      }
      if (!Array.isArray(reply.data.items)) {
        throw new CliError(
          `Unexpected reply from ${baseUrl}/v1/graph/${printable(id, 80)}/neighbors (HTTP ${reply.status}).`,
        );
      }
      return {
        items: reply.data.items as GraphEdgeRecord[],
        truncated: Boolean(reply.data.truncated),
      };
    },
    async createEdge(input) {
      if (!MEMORY_ID.test(input.sourceId)) {
        throw new RejectedError(
          `not a memory id: ${printable(input.sourceId, 80)}`,
        );
      }
      if (!MEMORY_ID.test(input.targetId)) {
        throw new RejectedError(
          `not a memory id: ${printable(input.targetId, 80)}`,
        );
      }
      const reply = await request("POST", "/v1/graph/edges", input);
      if (reply.status === 404) {
        return "missing";
      }
      if (
        !isText(reply.data.sourceId) ||
        !isText(reply.data.targetId) ||
        !isText(reply.data.relationship)
      ) {
        throw new UncertainError(
          `the reply had no graph edge (HTTP ${reply.status})`,
        );
      }
      return reply.data as GraphEdgeRecord;
    },
    async listLenses() {
      const reply = await request("GET", "/v1/lenses");
      if (!Array.isArray(reply.data.lenses)) {
        throw new CliError(
          `Unexpected reply from ${baseUrl}/v1/lenses (HTTP ${reply.status}). Update the CLI or the server.`,
        );
      }
      return reply.data.lenses as LensRecord[];
    },
    async saveLens(lensId, input) {
      const reply = await request(
        "PUT",
        `/v1/lenses/${encodeURIComponent(lensId)}`,
        input,
      );
      if (!isText(reply.data.id)) {
        throw new CliError(
          `Unexpected reply from ${baseUrl}/v1/lenses/${printable(lensId, 80)} (HTTP ${reply.status}).`,
        );
      }
      return reply.data as LensRecord;
    },
    async deleteLens(lensId) {
      try {
        await request("DELETE", `/v1/lenses/${encodeURIComponent(lensId)}`);
        return "deleted";
      } catch (error) {
        if (error instanceof CliError && /lens_not_found|No lens/i.test(error.message)) {
          return "missing";
        }
        throw error;
      }
    },
    async assignLens(lensId, input) {
      for (const id of [
        ...(input.include ?? []),
        ...(input.exclude ?? []),
        ...(input.clear ?? []),
      ]) {
        if (!MEMORY_ID.test(id)) {
          throw new RejectedError(`not a memory id: ${printable(id, 80)}`);
        }
      }
      const reply = await request(
        "POST",
        `/v1/lenses/${encodeURIComponent(lensId)}/memories`,
        input,
      );
      return reply.data;
    },
    async previewLens(input) {
      const reply = await request("POST", "/v1/lenses/preview", input);
      if (
        typeof reply.data.total !== "number" ||
        !Array.isArray(reply.data.sample)
      ) {
        throw new CliError(
          `Unexpected reply from ${baseUrl}/v1/lenses/preview (HTTP ${reply.status}). Update the CLI or the server.`,
        );
      }
      return {
        total: reply.data.total,
        sample: reply.data.sample as MemoryDetail[],
      };
    },
    async getLensHidden(lensId) {
      try {
        const reply = await request(
          "GET",
          `/v1/lenses/${encodeURIComponent(lensId)}/hidden`,
        );
        if (!Array.isArray(reply.data.items)) {
          throw new CliError(
            `Unexpected reply from ${baseUrl}/v1/lenses/${printable(lensId, 80)}/hidden (HTTP ${reply.status}). Update the CLI or the server.`,
          );
        }
        return {
          items: reply.data.items as LensHiddenItem[],
          truncated: Boolean(reply.data.truncated),
        };
      } catch (error) {
        if (
          error instanceof CliError &&
          /lens_not_found|No lens/i.test(error.message)
        ) {
          return "missing";
        }
        throw error;
      }
    },
    async listPlugins() {
      const reply = await request("GET", "/v1/plugins");
      if (!Array.isArray(reply.data.plugins)) {
        throw new CliError(
          `Unexpected reply from ${baseUrl}/v1/plugins (HTTP ${reply.status}). Update the CLI or the server.`,
        );
      }
      return reply.data as PluginsListResponse;
    },
    async createPlugin(input) {
      const reply = await request("POST", "/v1/plugins", input);
      if (!isText(reply.data.id)) {
        throw new UncertainError(
          `the reply had no plugin id (HTTP ${reply.status})`,
        );
      }
      return reply.data as PluginCreatedRecord;
    },
    async updatePlugin(pluginId, input) {
      if (!MEMORY_ID.test(pluginId)) {
        throw new RejectedError(`not a plugin id: ${printable(pluginId, 80)}`);
      }
      const reply = await request(
        "PATCH",
        `/v1/plugins/${encodeURIComponent(pluginId)}`,
        input,
        { allowNotFound: true },
      );
      if (reply.status === 404) return "missing";
      if (!isText(reply.data.id)) {
        throw new UncertainError(
          `the reply had no plugin id (HTTP ${reply.status})`,
        );
      }
      return reply.data as PluginCreatedRecord;
    },
    async deletePlugin(pluginId) {
      if (!MEMORY_ID.test(pluginId)) {
        throw new RejectedError(`not a plugin id: ${printable(pluginId, 80)}`);
      }
      const reply = await request(
        "DELETE",
        `/v1/plugins/${encodeURIComponent(pluginId)}`,
      );
      return reply.status === 404 ? "missing" : "deleted";
    },
    async testPlugin(pluginId, input = {}) {
      if (!MEMORY_ID.test(pluginId)) {
        throw new RejectedError(`not a plugin id: ${printable(pluginId, 80)}`);
      }
      const reply = await request(
        "POST",
        `/v1/plugins/${encodeURIComponent(pluginId)}/test`,
        input,
        { allowNotFound: true },
      );
      if (reply.status === 404) return "missing";
      if (!isText(reply.data.status)) {
        throw new CliError(
          `Unexpected reply from ${baseUrl}/v1/plugins/${printable(pluginId, 80)}/test (HTTP ${reply.status}).`,
        );
      }
      return reply.data as PluginTestResult;
    },
    async listMemories(input = {}) {
      const query = new URLSearchParams();
      query.set("status", input.status ?? "active");
      if (input.limit !== undefined) query.set("limit", String(input.limit));
      if (input.type !== undefined) query.set("type", input.type);
      if (input.tag !== undefined) query.set("tag", input.tag);
      if (input.lens !== undefined) query.set("lens", input.lens);
      if (input.q !== undefined) query.set("q", input.q);
      if (input.sort !== undefined) query.set("sort", input.sort);
      if (input.order !== undefined) query.set("order", input.order);
      if (input.cursor !== undefined) query.set("cursor", input.cursor);
      const reply = await request("GET", `/v1/memories?${query}`);
      if (!Array.isArray(reply.data.items)) {
        throw new CliError(
          `Unexpected reply from ${baseUrl}/v1/memories (HTTP ${reply.status}). Update the CLI or the server.`,
        );
      }
      return {
        items: reply.data.items as MemoryDetail[],
        ...(isText(reply.data.nextCursor)
          ? { nextCursor: reply.data.nextCursor }
          : {}),
        ...(typeof reply.data.totalEstimate === "number"
          ? { totalEstimate: reply.data.totalEstimate }
          : {}),
      };
    },
    async updateMemory(id, input) {
      if (!MEMORY_ID.test(id)) {
        throw new RejectedError(`not a memory id: ${printable(id, 80)}`);
      }
      const reply = await request(
        "PATCH",
        `/v1/memories/${encodeURIComponent(id)}`,
        { ...input, source: "cli" },
      );
      if (reply.status === 404) {
        return "missing";
      }
      if (!isText(reply.data.id) || !MEMORY_ID.test(reply.data.id)) {
        throw new UncertainError(
          `the reply had no memory id (HTTP ${reply.status})`,
        );
      }
      return reply.data as MemoryDetail;
    },
    async listSnapshots() {
      const reply = await request("GET", "/v1/snapshots");
      if (!Array.isArray(reply.data.snapshots)) {
        throw new CliError(
          `Unexpected reply from ${baseUrl}/v1/snapshots (HTTP ${reply.status}). Update the CLI or the server.`,
        );
      }
      return reply.data as SnapshotsListResponse;
    },
    async createSnapshot(label) {
      const reply = await request(
        "POST",
        "/v1/snapshots",
        label ? { label } : {},
      );
      if (!isText(reply.data.id)) {
        throw new UncertainError(
          `the reply had no snapshot id (HTTP ${reply.status})`,
        );
      }
      return reply.data as SnapshotRecord;
    },
    async restoreSnapshot(snapshotId, input) {
      if (!MEMORY_ID.test(snapshotId)) {
        throw new RejectedError(
          `not a snapshot id: ${printable(snapshotId, 80)}`,
        );
      }
      const reply = await request(
        "POST",
        `/v1/snapshots/${encodeURIComponent(snapshotId)}/restore`,
        input,
        { allowNotFound: true },
      );
      if (reply.status === 404) return "missing";
      return reply.data;
    },
    async deleteSnapshot(snapshotId) {
      if (!MEMORY_ID.test(snapshotId)) {
        throw new RejectedError(
          `not a snapshot id: ${printable(snapshotId, 80)}`,
        );
      }
      const reply = await request(
        "DELETE",
        `/v1/snapshots/${encodeURIComponent(snapshotId)}`,
      );
      return reply.status === 404 ? "missing" : "deleted";
    },
    async listSandboxes() {
      const reply = await request("GET", "/v1/sandboxes");
      if (!Array.isArray(reply.data.sandboxes)) {
        throw new CliError(
          `Unexpected reply from ${baseUrl}/v1/sandboxes (HTTP ${reply.status}). Update the CLI or the server.`,
        );
      }
      return reply.data as SandboxesListResponse;
    },
    async createSandbox(name) {
      const reply = await request("POST", "/v1/sandboxes", { name });
      if (!isText(reply.data.id)) {
        throw new UncertainError(
          `the reply had no sandbox id (HTTP ${reply.status})`,
        );
      }
      return reply.data as SandboxRecord;
    },
    async promoteSandbox(sandboxId, input = {}) {
      if (!MEMORY_ID.test(sandboxId)) {
        throw new RejectedError(
          `not a sandbox id: ${printable(sandboxId, 80)}`,
        );
      }
      const reply = await request(
        "POST",
        `/v1/sandboxes/${encodeURIComponent(sandboxId)}/promote`,
        input,
        { allowNotFound: true },
      );
      if (reply.status === 404) return "missing";
      return reply.data;
    },
    async deleteSandbox(sandboxId) {
      if (!MEMORY_ID.test(sandboxId)) {
        throw new RejectedError(
          `not a sandbox id: ${printable(sandboxId, 80)}`,
        );
      }
      const reply = await request(
        "DELETE",
        `/v1/sandboxes/${encodeURIComponent(sandboxId)}`,
      );
      if (reply.status === 404) return "missing";
      return reply.data;
    },
    async repairIndex() {
      const reply = await request("POST", "/v1/index/repair", {});
      if (
        typeof reply.data.attempted !== "number" ||
        typeof reply.data.indexed !== "number"
      ) {
        throw new CliError(
          `Unexpected reply from ${baseUrl}/v1/index/repair (HTTP ${reply.status}). Update the CLI or the server.`,
        );
      }
      return reply.data as RepairIndexResponse;
    },
    async exportGraph(options) {
      const suffix = options?.profile
        ? `?profile=${encodeURIComponent(options.profile)}`
        : "";
      const reply = await request("POST", `/v1/exports${suffix}`);
      if (
        !isText(reply.data.key) ||
        typeof reply.data.memoryCount !== "number"
      ) {
        throw new CliError(
          `Unexpected reply from ${baseUrl}/v1/exports (HTTP ${reply.status}). Update the CLI or the server.`,
        );
      }
      return reply.data as ExportGraphResponse;
    },
    async graphStats() {
      const reply = await request("GET", "/v1/graph/stats");
      if (
        typeof reply.data.totalMemories !== "number" ||
        typeof reply.data.totalEdges !== "number"
      ) {
        throw new CliError(
          `Unexpected reply from ${baseUrl}/v1/graph/stats (HTTP ${reply.status}). Update the CLI or the server.`,
        );
      }
      return reply.data as GraphStatsResponse;
    },
    async forget(id, reason) {
      // "." and ".." survive encoding and would address another route.
      if (!MEMORY_ID.test(id)) {
        throw new RejectedError(`not a memory id: ${printable(id, 80)}`);
      }
      const reply = await request(
        "DELETE",
        `/v1/memories/${encodeURIComponent(id)}`,
        reason === undefined
          ? undefined
          : { reason: reason.slice(0, 500) || "undo import" },
      );
      return reply.status === 404 ? "missing" : "forgotten";
    },
    async bulkForget(ids, reason) {
      for (const id of ids) {
        if (!MEMORY_ID.test(id)) {
          throw new RejectedError(`not a memory id: ${printable(id, 80)}`);
        }
      }
      const reply = await request("POST", "/v1/memories/forget", {
        ids,
        ...(reason !== undefined ? { reason: reason.slice(0, 500) } : {}),
      });
      if (
        !isIdList(reply.data.forgotten) ||
        !isIdList(reply.data.alreadyForgotten) ||
        !isIdList(reply.data.notFound)
      ) {
        throw new CliError(
          `Unexpected reply from ${baseUrl}/v1/memories/forget (HTTP ${reply.status}). Update the CLI or the server.`,
        );
      }
      return reply.data as BulkForgetResponse;
    },
    async reinforce(id, input) {
      if (!MEMORY_ID.test(id)) {
        throw new RejectedError(`not a memory id: ${printable(id, 80)}`);
      }
      const reply = await request(
        "POST",
        `/v1/memories/${encodeURIComponent(id)}/feedback`,
        input,
        { allowNotFound: true },
      );
      if (reply.status === 404) {
        return "missing";
      }
      return reply.data as ReinforcedMemory;
    },
    async addGraphEdgesBulk(edges) {
      const reply = await request("POST", "/v1/graph/edges/bulk", { edges });
      const body = asObject(reply.body);
      const added = Array.isArray(body?.added) ? body.added.length : 0;
      const skippedMissing =
        typeof body?.skippedMissing === "number" ? body.skippedMissing : 0;
      return { added, skippedMissing };
    },
    async readiness() {
      const reply = await request("GET", "/v1/readiness");
      if (reply.status === 404) {
        throw new CliError(`No OpenMemory API at ${baseUrl}`);
      }
      return reply.data;
    },
  };
}
