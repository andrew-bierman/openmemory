import {
  and,
  count,
  desc,
  eq,
  inArray,
  isNotNull,
  like,
  notInArray,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";
import { normalizeTenantId } from "@openmemory/core";
import { getGraph } from "./auth";
import {
  authUser,
  workspace,
  workspaceAudit,
  workspaceMember,
} from "./db/schema";
import type { Env } from "./env";
import {
  authenticateOperatorRequest,
  type OperatorAuthOptions,
  operatorConfiguredMethods,
  parseOperatorEmails,
} from "./operator-auth";
import { getPlanLimits, isProEmail } from "./plans";
import { getSemanticIndexDiagnostic } from "./semantic-index";

export {
  authenticateOperatorRequest,
  clearOperatorJwksCache,
  normalizeCloudflareAccessTeamDomain,
  OPERATOR_LOCAL_EMAIL_HEADER,
  OPERATOR_SECRET_HEADER,
  OPERATOR_SECRET_MIN_LENGTH,
  operatorConfiguredMethods,
  parseOperatorEmails,
  type OperatorAuthMethod,
  type OperatorAuthOptions,
  type OperatorAuthResult,
} from "./operator-auth";

// D1 caps bound parameters at 100 per statement; leave headroom for filters.
const D1_IN_CHUNK_SIZE = 80;
const AUDIT_ACTION_PREFIX = "operator.";
const PLAN_AUDIT_ACTION = "operator.plan_updated";
const OPERATOR_ROUTE_PATTERN = /^\/v1\/operator(\/|$)/;
const PERCENT_PATTERN = /%/g;
const JSON_NO_STORE_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
} as const;

// ---------------------------------------------------------------------------
// Data access (Drizzle only)
// ---------------------------------------------------------------------------

const planSchema = z.enum(["free", "pro"]);
type Plan = z.infer<typeof planSchema>;

const tenantQuerySchema = z.object({
  q: z.string().trim().max(254).optional(),
  plan: planSchema.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
});

const planUpdateSchema = z
  .object({
    plan: planSchema,
    reason: z.string().trim().max(240).optional(),
  })
  .strict();

const auditQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

const workspaceIdSchema = z.string().min(1).max(128);

function database(env: Env) {
  if (!env.AUTH_DB) throw new OperatorRouteError(503, "auth_db_unavailable");
  return drizzle(env.AUTH_DB);
}

function toIso(value: Date | null | undefined) {
  return value instanceof Date && !Number.isNaN(value.getTime())
    ? value.toISOString()
    : null;
}

function parsePlanValue(value: string | undefined): Plan | null {
  return value === "free" || value === "pro" ? value : null;
}

function effectivePlanFor(
  env: Env,
  plan: string,
  ownerEmail: string,
  proEmailSet?: ReadonlySet<string>,
) {
  const proViaAllowlist = proEmailSet
    ? proEmailSet.has(ownerEmail.trim().toLowerCase())
    : isProEmail(env, ownerEmail);
  const storedPlan: Plan = plan === "pro" ? "pro" : "free";
  return {
    plan: storedPlan,
    proViaAllowlist,
    effectivePlan: (storedPlan === "pro" || proViaAllowlist
      ? "pro"
      : "free") as Plan,
  };
}

export async function listOperatorTenants(
  env: Env,
  input: z.input<typeof tenantQuerySchema>,
) {
  const query = tenantQuerySchema.parse(input);
  const db = database(env);
  const filters: SQL[] = [];
  // `instr` rather than LIKE: D1 rejects LIKE patterns over 50 bytes, which is
  // shorter than many email addresses. `lower` folds ASCII case only.
  const needle = query.q?.replace(PERCENT_PATTERN, "").trim();
  if (needle) {
    filters.push(
      or(
        ...[authUser.email, authUser.name, workspace.name, workspace.id].map(
          (column) => sql`instr(lower(${column}), lower(${needle})) > 0`,
        ),
      ) as SQL,
    );
  }
  // The plan filter matches the effective plan, which is what operators see.
  const proEmailSet = parseOperatorEmails(env.OPENMEMORY_PRO_EMAILS);
  const allowlist = [...proEmailSet];
  // Allowlist entries are lowercased, so normalize stored emails to match.
  const normalizedOwnerEmail = sql`lower(trim(${authUser.email}))`;
  if (query.plan === "pro")
    filters.push(
      (allowlist.length
        ? or(
            eq(workspace.plan, "pro"),
            inArray(normalizedOwnerEmail, allowlist),
          )
        : eq(workspace.plan, "pro")) as SQL,
    );
  if (query.plan === "free")
    filters.push(
      (allowlist.length
        ? and(
            eq(workspace.plan, "free"),
            notInArray(normalizedOwnerEmail, allowlist),
          )
        : eq(workspace.plan, "free")) as SQL,
    );
  const where = filters.length ? and(...filters) : undefined;

  const [rows, totals] = await Promise.all([
    db
      .select({
        workspaceId: workspace.id,
        workspaceName: workspace.name,
        ownerUserId: workspace.ownerUserId,
        ownerEmail: authUser.email,
        ownerName: authUser.name,
        ownerImage: authUser.image,
        plan: workspace.plan,
        createdAt: workspace.createdAt,
        updatedAt: workspace.updatedAt,
      })
      .from(workspace)
      .innerJoin(authUser, eq(authUser.id, workspace.ownerUserId))
      .where(where)
      .orderBy(desc(workspace.createdAt), desc(workspace.id))
      .limit(query.limit)
      .offset(query.offset),
    db
      .select({ total: count() })
      .from(workspace)
      .innerJoin(authUser, eq(authUser.id, workspace.ownerUserId))
      .where(where),
  ]);

  const memberCounts = new Map<string, number>();
  const workspaceIds = rows.map((row) => row.workspaceId);
  if (workspaceIds.length > 0) {
    const queryChunk = (chunk: string[]) =>
      db
        .select({ workspaceId: workspaceMember.workspaceId, members: count() })
        .from(workspaceMember)
        .where(
          and(
            inArray(workspaceMember.workspaceId, chunk),
            eq(workspaceMember.status, "active"),
            isNotNull(workspaceMember.acceptedAt),
          ),
        )
        .groupBy(workspaceMember.workspaceId);
    if (workspaceIds.length <= D1_IN_CHUNK_SIZE) {
      const counts = await queryChunk(workspaceIds);
      for (const row of counts) {
        memberCounts.set(row.workspaceId, Number(row.members));
      }
    } else {
      const chunks: string[][] = [];
      for (let i = 0; i < workspaceIds.length; i += D1_IN_CHUNK_SIZE) {
        chunks.push(workspaceIds.slice(i, i + D1_IN_CHUNK_SIZE));
      }
      const chunkCounts = await Promise.all(chunks.map(queryChunk));
      for (const counts of chunkCounts) {
        for (const row of counts) {
          memberCounts.set(row.workspaceId, Number(row.members));
        }
      }
    }
  }

  return {
    tenants: rows.map((row) => ({
      workspaceId: row.workspaceId,
      workspaceName: row.workspaceName,
      ownerUserId: row.ownerUserId,
      ownerEmail: row.ownerEmail,
      ownerName: row.ownerName,
      ownerImage: row.ownerImage ?? null,
      ...effectivePlanFor(env, row.plan, row.ownerEmail, proEmailSet),
      memberCount: memberCounts.get(row.workspaceId) ?? 0,
      createdAt: toIso(row.createdAt),
      updatedAt: toIso(row.updatedAt),
    })),
    total: Number(totals[0]?.total ?? 0),
    limit: query.limit,
    offset: query.offset,
  };
}

function auditId(now: number) {
  // Time-prefixed so same-second rows still sort newest-first by id.
  return `opaudit_${now.toString().padStart(15, "0")}_${crypto.randomUUID()}`;
}

function encodePlanAuditAction(
  from: Plan,
  to: Plan,
  actorEmail: string,
  reason?: string,
) {
  const parts = [
    `${PLAN_AUDIT_ACTION}:${from}->${to}`,
    `actor=${encodeURIComponent(actorEmail)}`,
  ];
  if (reason) parts.push(`reason=${encodeURIComponent(reason)}`);
  return parts.join("|");
}

export function parseOperatorAuditAction(action: string) {
  const [head, ...fields] = action.split("|");
  const [kind, transition] = head.split(":", 2);
  const [fromPlan, toPlan] = transition?.split("->") ?? [];
  const values = new Map<string, string>();
  for (const field of fields) {
    const index = field.indexOf("=");
    if (index < 0) continue;
    const key = field.slice(0, index);
    const rawValue = field.slice(index + 1);
    if (!rawValue.includes("%")) {
      values.set(key, rawValue);
      continue;
    }
    try {
      values.set(key, decodeURIComponent(rawValue));
    } catch {
      values.set(key, rawValue);
    }
  }
  return {
    kind,
    fromPlan: parsePlanValue(fromPlan),
    toPlan: parsePlanValue(toPlan),
    actorEmail: values.get("actor") ?? null,
    reason: values.get("reason") ?? null,
  };
}

export async function updateOperatorTenantPlan(
  env: Env,
  actorEmail: string,
  workspaceId: string,
  input: unknown,
  now = Date.now(),
) {
  const id = workspaceIdSchema.parse(workspaceId);
  const body = planUpdateSchema.parse(input);
  const db = database(env);
  const [existing] = await db
    .select({
      plan: workspace.plan,
      ownerUserId: workspace.ownerUserId,
      ownerEmail: authUser.email,
      updatedAt: workspace.updatedAt,
    })
    .from(workspace)
    .innerJoin(authUser, eq(authUser.id, workspace.ownerUserId))
    .where(eq(workspace.id, id))
    .limit(1);
  if (!existing) throw new OperatorRouteError(404, "workspace_not_found");

  const previousPlan: Plan = existing.plan === "pro" ? "pro" : "free";
  const changed = previousPlan !== body.plan;
  let updatedAt = existing.updatedAt;
  if (changed) {
    updatedAt = new Date(now);
    // Compare-and-set on the plan we read, so a concurrent change is not
    // silently overwritten or audited with the wrong previous plan.
    const updated = await db
      .update(workspace)
      .set({ plan: body.plan, updatedAt })
      .where(and(eq(workspace.id, id), eq(workspace.plan, existing.plan)))
      .returning({ id: workspace.id });
    if (updated.length === 0) throw new OperatorRouteError(409, "conflict");
    await db.insert(workspaceAudit).values({
      id: auditId(now),
      workspaceId: id,
      subjectUserId: existing.ownerUserId,
      memberId: null,
      action: encodePlanAuditAction(
        previousPlan,
        body.plan,
        actorEmail,
        body.reason || undefined,
      ),
      createdAt: updatedAt,
    });
    console.info(
      JSON.stringify({
        event: "openmemory.operator.plan_updated",
        workspaceId: id,
        previousPlan,
        plan: body.plan,
        actorEmail,
      }),
    );
  }
  const plans = effectivePlanFor(env, body.plan, existing.ownerEmail);
  return {
    ok: true as const,
    workspaceId: id,
    previousPlan,
    plan: plans.plan,
    effectivePlan: plans.effectivePlan,
    proViaAllowlist: plans.proViaAllowlist,
    changed,
    updatedAt: toIso(updatedAt),
  };
}

const QUOTA_METRICS = [
  ["activeMemories", "maxMemories"],
  ["dailyWrites", "dailyWrites"],
  ["dailyRecalls", "dailyRecalls"],
  ["dailyExports", "dailyExports"],
] as const;
type QuotaMetric = (typeof QUOTA_METRICS)[number][0];

/**
 * Quota and Vectorize drift for one tenant: usage against the effective
 * plan's limits (a demoted tenant can sit over them) and whether the vector
 * index still matches the graph. Read-only; memory content and ids stay in
 * the tenant's graph, so only counts are returned.
 */
export async function getOperatorTenantUsage(
  env: Env,
  workspaceId: string,
  now = Date.now(),
) {
  const id = workspaceIdSchema.parse(workspaceId);
  const [row] = await database(env)
    .select({
      plan: workspace.plan,
      ownerUserId: workspace.ownerUserId,
      ownerEmail: authUser.email,
    })
    .from(workspace)
    .innerJoin(authUser, eq(authUser.id, workspace.ownerUserId))
    .where(eq(workspace.id, id))
    .limit(1);
  if (!row) throw new OperatorRouteError(404, "workspace_not_found");
  if (!env.MEMORY_GRAPHS)
    throw new OperatorRouteError(503, "memory_graphs_unavailable");

  const plans = effectivePlanFor(env, row.plan, row.ownerEmail);
  const limits = getPlanLimits(plans.effectivePlan);
  const tenantId = normalizeTenantId(row.ownerUserId) || row.ownerUserId;
  const graph = getGraph(env, tenantId);
  const [usage, inventory] = await Promise.all([
    graph.getUsageSnapshot(now),
    graph.getIndexInventory(),
  ]);
  const diagnostic = await getSemanticIndexDiagnostic(env, tenantId, inventory);

  const quota = {} as Record<
    QuotaMetric,
    { used: number; limit: number; ratio: number; exceeded: boolean }
  >;
  const overQuota: QuotaMetric[] = [];
  for (const [metric, limitKey] of QUOTA_METRICS) {
    const used = usage[metric];
    const limit = limits[limitKey];
    const exceeded = used > limit;
    quota[metric] = {
      used,
      limit,
      ratio: limit > 0 ? Math.round((used / limit) * 1000) / 1000 : 0,
      exceeded,
    };
    if (exceeded) overQuota.push(metric);
  }

  return {
    workspaceId: id,
    tenantId,
    ...plans,
    quota,
    overQuota,
    dayUtc: usage.dayUtc,
    resetsAt: usage.resetsAt,
    semanticIndex: {
      status: diagnostic.status,
      configured: diagnostic.configured,
      expectedVectors: diagnostic.expectedVectors,
      staleVectorCandidates: diagnostic.staleVectorCandidates,
      checkedVectorSample: diagnostic.checkedVectorSample,
      missingVectors: diagnostic.missingVectorSample.length,
      staleVectors: diagnostic.staleVectorSample.length,
      repairRecommended: diagnostic.repairRecommended,
    },
  };
}

export async function listOperatorAudit(
  env: Env,
  input: z.input<typeof auditQuerySchema>,
) {
  const query = auditQuerySchema.parse(input);
  const rows = await database(env)
    .select({
      id: workspaceAudit.id,
      workspaceId: workspaceAudit.workspaceId,
      workspaceName: workspace.name,
      subjectUserId: workspaceAudit.subjectUserId,
      action: workspaceAudit.action,
      createdAt: workspaceAudit.createdAt,
    })
    .from(workspaceAudit)
    .leftJoin(workspace, eq(workspace.id, workspaceAudit.workspaceId))
    .where(like(workspaceAudit.action, `${AUDIT_ACTION_PREFIX}%`))
    .orderBy(desc(workspaceAudit.createdAt), desc(workspaceAudit.id))
    .limit(query.limit);
  return {
    entries: rows.map((row) => {
      const parsed = parseOperatorAuditAction(row.action);
      return {
        id: row.id,
        workspaceId: row.workspaceId,
        workspaceName: row.workspaceName ?? null,
        subjectUserId: row.subjectUserId ?? null,
        action: parsed.kind,
        fromPlan: parsed.fromPlan,
        toPlan: parsed.toPlan,
        actorEmail: parsed.actorEmail,
        reason: parsed.reason,
        createdAt: toIso(row.createdAt),
      };
    }),
    limit: query.limit,
  };
}

// ---------------------------------------------------------------------------
// HTTP routing
// ---------------------------------------------------------------------------

export class OperatorRouteError extends Error {
  constructor(
    readonly status: number,
    readonly error: string,
  ) {
    super(error);
  }
}

export function isOperatorRoute(path: string) {
  return path.startsWith("/v1/operator") && OPERATOR_ROUTE_PATTERN.test(path);
}

function decodeWorkspaceIdSegment(segment: string) {
  if (!segment.includes("%")) return segment;
  try {
    return decodeURIComponent(segment);
  } catch (error) {
    if (error instanceof URIError)
      throw new OperatorRouteError(400, "invalid_request");
    throw error;
  }
}

function isJsonContentType(header: string | null): boolean {
  if (!header) return false;
  if (header === "application/json") return true;
  const semi = header.indexOf(";");
  const mediaType = (semi === -1 ? header : header.slice(0, semi)).trim();
  return (
    mediaType === "application/json" ||
    mediaType.toLowerCase() === "application/json"
  );
}

function respond(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: JSON_NO_STORE_HEADERS,
  });
}

export async function handleOperatorRequest(
  env: Env,
  request: Request,
  options: OperatorAuthOptions = {},
): Promise<Response> {
  try {
    const auth = await authenticateOperatorRequest(request, env, options);
    if (!auth.ok)
      return respond({ error: auth.error, message: auth.message }, auth.status);
    const url = new URL(request.url);
    const parts = url.pathname.split("/").filter(Boolean);
    const method = request.method;
    const resource = parts[2];

    if (resource === "me" && parts.length === 3 && method === "GET")
      return respond({
        actorEmail: auth.actorEmail,
        authMethod: auth.authMethod,
        configuredMethods: operatorConfiguredMethods(env),
      });

    if (resource === "tenants" && parts.length === 3 && method === "GET")
      return respond(
        await listOperatorTenants(env, {
          q: url.searchParams.get("q") ?? undefined,
          plan: (url.searchParams.get("plan") || undefined) as Plan | undefined,
          limit: url.searchParams.get("limit") || undefined,
          offset: url.searchParams.get("offset") || undefined,
        } as z.input<typeof tenantQuerySchema>),
      );

    if (
      resource === "tenants" &&
      parts.length === 5 &&
      parts[4] === "plan" &&
      method === "PATCH"
    ) {
      if (!isJsonContentType(request.headers.get("content-type")))
        return respond({ error: "json_required" }, 415);
      let body: unknown;
      try {
        body = await request.json();
      } catch {
        return respond({ error: "invalid_json" }, 400);
      }
      return respond(
        await updateOperatorTenantPlan(
          env,
          auth.actorEmail,
          decodeWorkspaceIdSegment(parts[3]),
          body,
          options.now,
        ),
      );
    }

    if (
      resource === "tenants" &&
      parts.length === 5 &&
      parts[4] === "usage" &&
      method === "GET"
    )
      return respond(
        await getOperatorTenantUsage(
          env,
          decodeWorkspaceIdSegment(parts[3]),
          options.now,
        ),
      );

    if (resource === "audit" && parts.length === 3 && method === "GET")
      return respond(
        await listOperatorAudit(env, {
          limit: url.searchParams.get("limit") || undefined,
        } as z.input<typeof auditQuerySchema>),
      );

    return respond({ error: "not_found" }, 404);
  } catch (error) {
    if (error instanceof z.ZodError)
      return respond(
        {
          error: "invalid_request",
          issues: error.issues.map((issue) => ({
            path: issue.path.join("."),
            message: issue.message,
          })),
        },
        400,
      );
    if (error instanceof OperatorRouteError)
      return respond({ error: error.error }, error.status);
    throw error;
  }
}
