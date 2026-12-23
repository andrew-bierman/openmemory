import type { ExecutionContext } from "@cloudflare/workers-types";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  ContextSchema,
  MemoryTypeSchema,
  SANDBOX_HEADER,
  SANDBOX_QUERY_PARAM,
} from "@openmemory/core";
import { createMcpHandler } from "agents/mcp";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { verifyJwsAccessToken } from "better-auth/oauth2";
import type { JSONWebKeySet, JWTPayload } from "jose";
import { z } from "zod";
import {
  constantTimeEqual,
  getGraph,
  isLocalDevelopmentRequest,
  resolveAuth,
  resolveTenant,
} from "./auth";
import { resolveAuthBaseUrl } from "./better-auth";
import { authUser, jwks, oauthClient, oauthConsent } from "./db/schema";
import type { Env } from "./env";
import { formatProceduresMarkdown } from "./frontier-ranking";
import { RouteError } from "./graph-import";
import { getRequiredMcpScopesForRequest } from "./mcp-scopes";
import type { MemoryGraph } from "./memory-graph";
import {
  createAndIndexMemory,
  forgetAndDeindexMemory,
} from "./memory-lifecycle";
import { isAllowedAuthUser } from "./passwordless";
import {
  enforceDailyQuota,
  enforceTenantRateLimit,
  getPlanLimits,
  PlanQuotaError,
  planErrorPayload,
  planRateLimitHeaders,
  resolveTenantPlan,
} from "./plans";
import { buildRecallContext } from "./recall";
import {
  createManualSnapshot,
  resolveSandboxTarget,
  toPublicSnapshot,
} from "./snapshots";
import { loggableErrorMessage } from "./service-errors";
import { resolveResourceBaseUrl } from "./utils";
import { listWorkspaces } from "./workspace-access";
import { listSharedMemories, readSharedMemory } from "./workspace-sharing";

export const MCP_SERVER_VERSION = "0.3.0";

export function createOpenMemoryMcpHandler() {
  const handler = createAuthenticatedMcpHandler();
  return async (request: Request, env: Env, ctx: ExecutionContext) => {
    const response = await handler(request, env, ctx);
    const headers = new Headers(response.headers);
    headers.set("cache-control", "private, no-store");
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  };
}

function createAuthenticatedMcpHandler(): (
  request: Request,
  env: Env,
  ctx: ExecutionContext,
) => Promise<Response> {
  return async (request: Request, env: Env, ctx: ExecutionContext) => {
    const authorization = request.headers.get("authorization");
    const localApiKey =
      Boolean(env.OPENMEMORY_API_TOKEN && authorization) &&
      (await constantTimeEqual(
        authorization ?? "",
        `Bearer ${env.OPENMEMORY_API_TOKEN}`,
      ));
    if (
      !isLocalDevelopmentRequest(request) ||
      (authorization && !localApiKey)
    ) {
      const authBaseURL = resolveAuthBaseUrl(env, request);
      const resourceBaseURL = resolveResourceBaseUrl(authBaseURL);
      const jwt = await verifyMcpBearerToken(
        request,
        env,
        authBaseURL,
        resourceBaseURL,
      );
      if ("response" in jwt) {
        return (
          jwt.response ??
          mcpUnauthorized(resourceBaseURL, "invalid access token")
        );
      }

      const tenantId = getTenantFromJwt(jwt.payload);
      if (!tenantId) {
        return json(
          {
            error: "missing_oauth_subject",
            message: "OAuth token did not include a subject tenant.",
          },
          401,
        );
      }

      return handleMcpRequest(withTenantHeader(request, tenantId), env, ctx, {
        allowHeaderTenant: true,
        authenticatedUserId: jwt.payload.sub,
      });
    }

    return handleMcpRequest(request, env, ctx, {
      allowHeaderTenant: true,
    });
  };
}

async function handleMcpRequest(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  options: { allowHeaderTenant: boolean; authenticatedUserId?: string } = {
    allowHeaderTenant: false,
  },
): Promise<Response> {
  const auth = options.authenticatedUserId
    ? { ok: true as const }
    : await resolveAuth(env, request.headers);
  if (!auth.ok) {
    return json({ error: auth.error, message: auth.message }, 401);
  }

  const tenant = resolveTenant(request.headers, options);
  if ("error" in tenant) {
    return json(tenant, 401);
  }

  type McpGraph = Pick<
    MemoryGraph,
    | "checkRateLimit"
    | "consumeDailyQuota"
    | "consumeWriteQuota"
    | "createMemory"
    | "createMemoryWithQuota"
    | "forgetMemory"
    | "getIngestionGeneration"
    | "getProfile"
    | "linkRelatedMemories"
    | "listMemories"
    | "listProcedures"
    | "search"
  >;
  const parentGraph = getGraph(env, tenant.tenantId);
  let graph = parentGraph as unknown as McpGraph;
  // Agents can be pointed at a sandbox with `/mcp?sandbox=<id>` or the
  // x-openmemory-sandbox header. The id resolves only against the
  // authenticated tenant's own sandbox registry.
  const rawSandbox =
    request.headers.get(SANDBOX_HEADER) ??
    new URL(request.url).searchParams.get(SANDBOX_QUERY_PARAM);
  let effectiveTenantId = tenant.tenantId;
  let sandboxId: string | undefined;
  if (rawSandbox !== null) {
    const target = await resolveSandboxTarget(
      env,
      parentGraph,
      tenant.tenantId,
      rawSandbox,
    );
    if (!target.ok) {
      return json(
        {
          error: target.error,
          message:
            "The sandbox must belong to the authenticated tenant. List sandboxes with GET /v1/sandboxes.",
        },
        target.error === "sandbox_not_found" ? 404 : 400,
      );
    }
    graph = target.graph as unknown as McpGraph;
    effectiveTenantId = target.tenantId;
    sandboxId = target.sandbox.id;
  }
  const plan = await resolveTenantPlan(env, {
    userId: options.authenticatedUserId,
    isLocalHeader: !options.authenticatedUserId,
  });
  const limits = getPlanLimits(plan);
  const rateLimitGraph = parentGraph as unknown as McpGraph;
  if (typeof rateLimitGraph.checkRateLimit === "function") {
    try {
      await enforceTenantRateLimit(env, request, rateLimitGraph, plan, limits);
    } catch (error) {
      if (error instanceof PlanQuotaError) {
        return json(
          planErrorPayload(env, error),
          error.status,
          planRateLimitHeaders(error),
        );
      }
      throw error;
    }
  }
  const server = new McpServer({
    name: "openmemory",
    version: MCP_SERVER_VERSION,
  });

  const workspaceId = z.string().min(1).max(128);
  const page = {
    limit: z.number().int().min(1).max(25).optional(),
    cursor: z.string().max(1024).optional(),
  };
  async function sharedResult(read: (actorId: string) => Promise<unknown>) {
    if (!options.authenticatedUserId)
      return {
        ...textTool("Shared memories require OAuth authorization."),
        isError: true,
      };
    try {
      const result = await read(options.authenticatedUserId);
      if (!result)
        return { ...textTool("Shared memory unavailable."), isError: true };
      return textTool(JSON.stringify(result));
    } catch (error) {
      console.error(
        JSON.stringify({
          event: "openmemory.mcp_shared_tool_error",
          message: error instanceof Error ? error.message : "unknown_error",
        }),
      );
      return { ...textTool("Shared memory unavailable."), isError: true };
    }
  }
  server.tool(
    "shared_workspaces",
    "Discover accepted workspaces for shared-memory tools. Returns workspace IDs, names, and your roles.",
    {},
    async () =>
      sharedResult(async (actorId) =>
        (await listWorkspaces(env, actorId)).map(({ id, name, role }) => ({
          id,
          name,
          role,
        })),
      ),
  );
  server.tool(
    "shared_list",
    "List explicitly shared read-only memories in an accepted workspace. Personal memories are excluded.",
    { workspaceId, ...page },
    async ({ workspaceId, ...input }) =>
      sharedResult((actorId) =>
        listSharedMemories(env, actorId, workspaceId, input),
      ),
  );
  server.tool(
    "shared_read",
    "Read a currently authorized shared memory by share ID.",
    { workspaceId, shareId: z.string().min(1).max(128) },
    async ({ workspaceId, shareId }) =>
      sharedResult((actorId) =>
        readSharedMemory(env, actorId, workspaceId, shareId),
      ),
  );
  server.tool(
    "shared_search",
    "Search explicitly shared memories using page-local lexical matching. Follow nextCursor for more results.",
    { workspaceId, q: z.string().min(1).max(500), ...page },
    async ({ workspaceId, ...input }) =>
      sharedResult((actorId) =>
        listSharedMemories(env, actorId, workspaceId, input),
      ),
  );

  async function snapshotResult(run: () => Promise<unknown>) {
    if (sandboxId) {
      return {
        ...textTool(
          "Snapshots are managed on the parent memory graph. Reconnect without the sandbox parameter.",
        ),
        isError: true,
      };
    }
    try {
      return textTool(JSON.stringify(await run()));
    } catch (error) {
      if (error instanceof PlanQuotaError) {
        return {
          ...textTool(planErrorPayload(env, error).message),
          isError: true,
        };
      }
      if (error instanceof RouteError) {
        return { ...textTool(error.message), isError: true };
      }
      throw error;
    }
  }
  server.tool(
    "snapshot_list",
    "List saved snapshots of this memory graph (manual and automatic safety snapshots). Restore from the dashboard or POST /v1/snapshots/:id/restore.",
    {},
    async () =>
      snapshotResult(async () =>
        (await parentGraph.listSnapshots()).map(toPublicSnapshot),
      ),
  );
  server.tool(
    "snapshot_create",
    "Save a named snapshot of the whole memory graph before experimenting. Counts against the plan snapshot limit and daily export quota.",
    { label: z.string().trim().min(1).max(120).optional() },
    async ({ label }) =>
      snapshotResult(() =>
        createManualSnapshot({
          env,
          tenantId: tenant.tenantId,
          graph: parentGraph,
          plan,
          limits,
          label,
          beforeWrite: () =>
            enforceDailyQuota(parentGraph, plan, limits, "exports", 1),
        }),
      ),
  );

  server.tool(
    "remember",
    "Store a durable memory for this tenant.",
    {
      content: z.string().min(1),
      tags: z.array(z.string()).optional(),
      type: MemoryTypeSchema.optional(),
      metadata: z.record(z.unknown()).optional(),
    },
    async ({ content, tags = [], type = "fact", metadata = {} }) => {
      try {
        const { memory } = await createAndIndexMemory({
          env,
          tenantId: effectiveTenantId,
          graph,
          input: {
            content,
            source: "mcp",
            tags,
            metadata,
            type,
          },
          plan,
          limits,
        });
        return textTool(`Stored ${memory.id}: ${memory.content}`);
      } catch (error) {
        if (error instanceof PlanQuotaError) {
          return {
            ...textTool(planErrorPayload(env, error).message),
            isError: true,
          };
        }
        throw error;
      }
    },
  );

  server.tool(
    "recall",
    "Recall memories and assembled profile context. Each recalled memory shows its id in brackets, for use with forget.",
    {
      query: z.string().min(1),
      limit: z.number().int().min(1).max(30).optional(),
      includeHistorical: z.boolean().optional(),
      asOf: z.string().datetime().optional(),
    },
    async ({ query, limit = 8, includeHistorical = false, asOf }) => {
      try {
        if (typeof graph.consumeDailyQuota === "function") {
          await enforceDailyQuota(graph, plan, limits, "recalls", 1);
        }
      } catch (error) {
        if (error instanceof PlanQuotaError) {
          return {
            ...textTool(planErrorPayload(env, error).message),
            isError: true,
          };
        }
        throw error;
      }
      const context = await buildRecallContext(
        env,
        effectiveTenantId,
        graph,
        ContextSchema.parse({
          q: query,
          limit,
          includeProfile: true,
          includeHistorical,
          ...(asOf ? { asOf } : {}),
        }),
        {
          allowAiRerank: limits.allowAiRerank,
          maxPlugins: limits.maxPlugins,
        },
      );

      return textTool(context.context || "No matching memories found.");
    },
  );

  server.tool(
    "forget",
    "Soft-forget a memory by ID (the bracketed id shown by recall, or returned by remember).",
    {
      id: z.string().min(1),
      reason: z.string().optional(),
    },
    async ({ id, reason }) => {
      const memory = await forgetAndDeindexMemory({
        env,
        tenantId: effectiveTenantId,
        graph,
        memoryId: id,
        input: { reason },
      });

      return textTool(memory ? `Forgot ${memory.id}` : "Memory not found.");
    },
  );

  server.tool(
    "profile",
    "Return stable and current profile context.",
    {},
    async () => {
      const profile = await graph.getProfile();
      return textTool(profile.summary);
    },
  );

  server.registerResource(
    "profile",
    "openmemory://profile",
    {
      title: "OpenMemory Profile",
      description: "Stable and current profile context for this tenant.",
      mimeType: "text/markdown",
      annotations: {
        audience: ["assistant"],
        priority: 0.9,
      },
    },
    async (uri) => {
      const profile = await graph.getProfile();
      return textResource(uri, profile.summary);
    },
  );

  server.registerResource(
    "recent",
    "openmemory://recent",
    {
      title: "Recent OpenMemory Memories",
      description: "Recent active memories for this tenant.",
      mimeType: "application/json",
      annotations: {
        audience: ["assistant"],
        priority: 0.7,
      },
    },
    async (uri) => {
      const memories = await graph.listMemories(10, false);
      return textResource(
        uri,
        JSON.stringify(
          memories.map((memory) => ({
            id: memory.id,
            content: memory.content,
            tags: memory.tags,
            type: memory.type,
            updatedAt: memory.updatedAt,
          })),
          null,
          2,
        ),
        "application/json",
      );
    },
  );

  server.registerResource(
    "procedures",
    "openmemory://procedures",
    {
      title: "OpenMemory Procedures",
      description:
        "Active procedural memories (playbooks, checklists, and workflows) formatted for session-start injection.",
      mimeType: "text/markdown",
      annotations: {
        audience: ["assistant"],
        priority: 0.85,
      },
    },
    async (uri) => {
      const procedures =
        typeof graph.listProcedures === "function"
          ? await graph.listProcedures(25)
          : (await graph.listMemories(50, false)).filter(
              (memory) => memory.type === "procedure",
            );
      return textResource(uri, formatProceduresMarkdown(procedures));
    },
  );

  server.registerPrompt(
    "context",
    {
      title: "OpenMemory Context",
      description:
        "Inject profile and relevant memory context into an AI conversation.",
      argsSchema: {
        query: z
          .string()
          .min(1)
          .optional()
          .describe(
            "Optional task or question to recall targeted context for.",
          ),
        limit: z
          .string()
          .optional()
          .describe("Maximum recalled memories to include, from 1 to 30."),
        asOf: z
          .string()
          .datetime()
          .optional()
          .describe(
            "Optional ISO-8601 timestamp to reconstruct memory state as of that point in time.",
          ),
      },
    },
    async ({ query = "current user context", limit, asOf }) => {
      const parsedLimit = normalizePromptLimit(limit);
      try {
        if (typeof graph.consumeDailyQuota === "function") {
          await enforceDailyQuota(graph, plan, limits, "recalls", 1);
        }
      } catch (error) {
        if (error instanceof PlanQuotaError) {
          return {
            description: "OpenMemory plan quota reached.",
            messages: [
              {
                role: "user" as const,
                content: {
                  type: "text" as const,
                  text: planErrorPayload(env, error).message,
                },
              },
            ],
          };
        }
        throw error;
      }
      const context = await buildRecallContext(
        env,
        effectiveTenantId,
        graph,
        ContextSchema.parse({
          q: query,
          limit: parsedLimit,
          includeProfile: true,
          includeHistorical: false,
          ...(asOf ? { asOf } : {}),
        }),
        {
          allowAiRerank: limits.allowAiRerank,
          maxPlugins: limits.maxPlugins,
        },
      );

      return {
        description: "Profile plus relevant OpenMemory recall context.",
        messages: [
          {
            role: "user" as const,
            content: {
              type: "text" as const,
              text:
                context.context ||
                "No matching OpenMemory context is available yet.",
            },
          },
        ],
      };
    },
  );

  const response = await createMcpHandler(server, {
    route: "/mcp",
    enableJsonResponse: true,
  })(request, env, ctx);
  return response ?? json({ error: "mcp_no_response" }, 500);
}

async function verifyMcpBearerToken(
  request: Request,
  env: Env,
  authBaseURL: string,
  resourceBaseURL: string,
) {
  const issuer = resolveIssuer(authBaseURL);
  const authorization = request.headers.get("authorization") ?? "";
  if (!authorization.startsWith("Bearer ")) {
    return {
      response: mcpUnauthorized(
        resourceBaseURL,
        authorization ? "invalid access token" : "missing authorization header",
      ),
    };
  }
  const accessToken = authorization.slice("Bearer ".length).trim();
  if (!accessToken) {
    return {
      response: mcpUnauthorized(resourceBaseURL, "invalid access token"),
    };
  }

  // A failed key or grant lookup says nothing about the token. Answering 401
  // would make clients drop a valid connection and start OAuth again.
  let dependencyFailed = false;
  const lookup = async <T>(run: () => Promise<T>) => {
    try {
      return await run();
    } catch (error) {
      dependencyFailed = true;
      throw error;
    }
  };

  try {
    const payload = await verifyJwsAccessToken(accessToken, {
      jwksFetch: () => lookup(() => readJwks(env, issuer)),
      verifyOptions: {
        issuer,
        audience: `${resourceBaseURL}/mcp`,
      },
    });
    // JWT access tokens are stateless in Better Auth. Signature validation alone
    // cannot observe a disconnected client or deleted account.
    if (!(await lookup(() => hasCurrentMcpGrant(env, payload)))) {
      return {
        response: mcpUnauthorized(resourceBaseURL, "inactive OAuth grant"),
      };
    }
    const scopes = new Set(String(payload.scope ?? "").split(" "));
    const requiredScopes = await getRequiredMcpScopesForRequest(
      request.clone(),
    );
    const missingScope = [...requiredScopes].find(
      (scope) => !scopes.has(scope),
    );
    if (missingScope) {
      return {
        response: json(
          {
            error: "invalid_scope",
            required_scope: missingScope,
          },
          403,
        ),
      };
    }
    return { payload };
  } catch (error) {
    console.error(
      JSON.stringify({
        event: "openmemory.mcp_token_verify_error",
        message: loggableErrorMessage(error),
      }),
    );
    if (dependencyFailed) {
      return {
        response: json(
          {
            error: "auth_unavailable",
            message: "Authorization could not be checked. Try again shortly.",
          },
          503,
          { "retry-after": "5" },
        ),
      };
    }
    return {
      response: mcpUnauthorized(resourceBaseURL, "invalid access token"),
    };
  }
}

async function hasCurrentMcpGrant(env: Env, payload: JWTPayload) {
  if (
    !env.AUTH_DB ||
    typeof payload.sub !== "string" ||
    typeof payload.azp !== "string" ||
    typeof payload.grantId !== "string" ||
    typeof payload.grantVersion !== "string" ||
    !payload.grantVersion ||
    typeof payload.iat !== "number" ||
    !Number.isFinite(payload.iat) ||
    (payload.tenantId !== undefined && payload.tenantId !== payload.sub)
  ) {
    return false;
  }

  if (!(await isAllowedAuthUser(env, payload.sub))) return false;

  // Check the consenting user, not the client owner: public OAuth clients can
  // legitimately be used by multiple users. Do not cache this revocation check.
  const [grant] = await drizzle(env.AUTH_DB)
    .select({
      id: oauthConsent.id,
      grantVersion: oauthConsent.grantVersion,
      disabled: oauthClient.disabled,
      scopes: oauthConsent.scopes,
      createdAt: oauthConsent.createdAt,
    })
    .from(oauthConsent)
    .innerJoin(oauthClient, eq(oauthClient.clientId, oauthConsent.clientId))
    .innerJoin(authUser, eq(authUser.id, oauthConsent.userId))
    .where(
      and(
        eq(oauthConsent.userId, payload.sub),
        eq(oauthConsent.clientId, payload.azp),
      ),
    )
    .limit(1);
  if (
    !grant ||
    grant.disabled ||
    grant.id !== payload.grantId ||
    grant.grantVersion !== payload.grantVersion ||
    grant.createdAt.getTime() / 1000 > payload.iat
  ) {
    return false;
  }

  let grantedScopes: unknown;
  try {
    grantedScopes = JSON.parse(grant.scopes);
  } catch {
    grantedScopes = grant.scopes.split(/\s+/);
  }
  if (!Array.isArray(grantedScopes)) return false;
  const scopes = new Set(grantedScopes);
  return String(payload.scope ?? "")
    .split(/\s+/)
    .filter(Boolean)
    .every((scope) => scopes.has(scope));
}

async function readJwks(env: Env, issuer: string): Promise<JSONWebKeySet> {
  if (!env.AUTH_DB) {
    const response = await fetch(`${issuer}/jwks`, {
      headers: { accept: "application/json" },
    });
    if (!response.ok) {
      throw new Error(`JWKS fetch failed with ${response.status}`);
    }
    return (await response.json()) as JSONWebKeySet;
  }

  const results = await drizzle(env.AUTH_DB)
    .select({ id: jwks.id, publicKey: jwks.publicKey })
    .from(jwks);

  return {
    keys: results.map((row) => ({
      ...JSON.parse(row.publicKey),
      alg: "EdDSA",
      kid: row.id,
    })),
  };
}

function mcpUnauthorized(resourceBaseURL: string, message: string) {
  return new Response(message, {
    status: 401,
    headers: {
      "www-authenticate": `Bearer resource_metadata="${resourceBaseURL}/.well-known/oauth-protected-resource/mcp"`,
    },
  });
}

function resolveIssuer(authBaseURL: string) {
  return authBaseURL.endsWith("/api/auth")
    ? authBaseURL
    : `${authBaseURL}/api/auth`;
}

function textTool(text: string) {
  return {
    content: [
      {
        type: "text" as const,
        text,
      },
    ],
  };
}

function textResource(uri: URL, text: string, mimeType = "text/markdown") {
  return {
    contents: [
      {
        uri: uri.toString(),
        mimeType,
        text,
      },
    ],
  };
}

function normalizePromptLimit(value: string | undefined) {
  if (!value) {
    return 8;
  }

  const parsed = Number(value);
  return Number.isFinite(parsed)
    ? Math.max(1, Math.min(Math.trunc(parsed), 30))
    : 8;
}

function json(
  data: unknown,
  status: number,
  extraHeaders: Record<string, string> = {},
) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json", ...extraHeaders },
  });
}

function getTenantFromJwt(jwt: { sub?: unknown; tenantId?: unknown }) {
  if (typeof jwt.tenantId === "string" && jwt.tenantId.length > 0) {
    return jwt.tenantId;
  }

  return typeof jwt.sub === "string" && jwt.sub.length > 0
    ? jwt.sub
    : undefined;
}

function withTenantHeader(request: Request, tenantId: string) {
  const headers = new Headers(request.headers);
  headers.set("x-openmemory-user-id", tenantId);
  return new Request(request, { headers });
}
