import { treaty } from "@elysia/eden";
import {
  extractApiErrorDetails,
  formatEdenError,
  isAsyncIterable,
  OpenMemoryApiError,
} from "./errors";
import { createRetryingFetch, mapBoundedConcurrency } from "./transport";
import {
  SANDBOX_HEADER,
  type Memory,
  type Profile,
  type ContextResult,
  type SearchTuning,
  type SearchResult,
  type GraphEdge,
  type BulkGraphEdgesResult,
  type GraphRelationshipDefinition,
  type GraphStats,
  type OAuthConnection,
  type OAuthClientRegistration,
  type CreateOAuthClientInput,
  type Account,
  type WorkspaceMember,
  type TeamWorkspace,
  type TeamMember,
  type TeamInvitation,
  type SharedMemory,
  type SharedMemoryPage,
  type SessionUser,
  type OperatorSession,
  type OperatorTenantQuery,
  type OperatorTenantPage,
  type OperatorPlanUpdateInput,
  type OperatorPlanUpdateResult,
  type OperatorTenantUsage,
  type OperatorAuditPage,
  type GraphExportResult,
  type GraphImportResult,
  type GraphImportPreviewResult,
  type IndexRepairResult,
  type TenantPurgeResult,
  type AccountDeletionResult,
  type ReadinessSnapshot,
  type CreateMemoryInput,
  type UpdateMemoryInput,
  type BulkForgetInput,
  type BulkForgetResult,
  type MemoryFeedbackInput,
  type SearchOptions,
  type IngestResult,
  type SourceIngestInput,
  type ConversationIngestInput,
  type SourceIngestResult,
  type DreamRun,
  type MemoryHistory,
  type LensInput,
  type Lens,
  type LensAssignmentInput,
  type LensPreviewInput,
  type LensPreview,
  type LensHidden,
  type LensGraph,
  type DreamAnalyzeInput,
  type DreamApplyInput,
  type DreamApplyResult,
  type DreamRevertResult,
  type PluginWithSecret,
  type PluginList,
  type CreatePluginInput,
  type UpdatePluginInput,
  type TestPluginInput,
  type PluginTestResult,
  type PluginDeleteResult,
  type Snapshot,
  type SnapshotList,
  type RestoreSnapshotInput,
  type SnapshotRestorePreview,
  type SnapshotRestoreResult,
  type SandboxList,
  type CreatedSandbox,
  type SandboxDeleteResult,
  type PromoteSandboxInput,
  type SandboxPromotePreview,
  type SandboxPromoteResult,
  type OpenMemoryClientOptions,
  type BatchOptions,
  type MemoryPageQuery,
  type MemoryPage,
  type GraphEdgePageQuery,
  type GraphEdgePage,
  type GraphNeighborPage,
  type RequestOptions,
} from "./types";

export { isOpenMemoryApiError, OpenMemoryApiError } from "./errors";
export * from "./types";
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

export function createOpenMemoryClient(
  baseUrl: string,
  options: OpenMemoryClientOptions,
) {
  const requestHeaders = {
    ...(options.tenantId ? { "x-openmemory-user-id": options.tenantId } : {}),
    ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
    ...(options.sandbox ? { [SANDBOX_HEADER]: options.sandbox } : {}),
  };
  const baseCredentialedFetch = Object.assign(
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
  const credentialedFetch = createRetryingFetch(
    baseCredentialedFetch,
    options.retry,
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
    batchCreateMemories: (
      inputs: readonly CreateMemoryInput[],
      batchOptions?: BatchOptions,
    ) =>
      mapBoundedConcurrency(
        inputs,
        batchOptions?.concurrency,
        (input) =>
          unwrap<Memory>(
            client.v1.memories.post(input, edenOptions(batchOptions)),
          ),
        batchOptions?.signal,
      ),
    /**
     * Stores a new version and resolves with it. The result has a new id; the
     * memory `id` names stays readable, as `superseded` when it was replaced.
     */
    updateMemory: (
      id: string,
      input: UpdateMemoryInput,
      requestOptions?: RequestOptions,
    ) =>
      unwrap<Memory>(
        client.v1
          .memories(idParam(id))
          .patch(input, edenOptions(requestOptions)),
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
    batchGetMemories: (
      ids: readonly string[],
      batchOptions?: BatchOptions,
    ) =>
      mapBoundedConcurrency(
        ids,
        batchOptions?.concurrency,
        (id) =>
          unwrap<Memory>(
            client.v1.memories(idParam(id)).get(edenOptions(batchOptions)),
          ),
        batchOptions?.signal,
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
          buildSearchBody(q, searchOptions),
          edenOptions(searchOptions),
        ),
      ),
    recall: (q: string, searchOptions?: SearchOptions & RequestOptions) =>
      unwrap<SearchResult[]>(
        client.v1.recall.post(
          buildSearchBody(q, searchOptions),
          edenOptions(searchOptions),
        ),
      ),
  };
}

function buildSearchBody(q: string, searchOptions?: SearchOptions) {
  return {
    q,
    limit: searchOptions?.limit ?? 8,
    ...(searchOptions?.tags !== undefined ? { tags: searchOptions.tags } : {}),
    ...(searchOptions?.includeHistorical !== undefined
      ? { includeHistorical: searchOptions.includeHistorical }
      : {}),
    ...(searchOptions?.includeForgotten !== undefined
      ? { includeForgotten: searchOptions.includeForgotten }
      : {}),
    ...(searchOptions?.asOf !== undefined ? { asOf: searchOptions.asOf } : {}),
    ...(searchOptions?.lens !== undefined ? { lens: searchOptions.lens } : {}),
    ...(searchOptions?.explain !== undefined
      ? { explain: searchOptions.explain }
      : {}),
    ...(searchOptions?.tuning !== undefined
      ? { tuning: searchOptions.tuning }
      : {}),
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
      patch(input: UpdateMemoryInput, options?: EdenRequestOptions): EdenResult;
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
