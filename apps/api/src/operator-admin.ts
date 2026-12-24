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
import { getGraph, isLocalDevelopmentRequest } from "./auth";
import {
  authUser,
  workspace,
  workspaceAudit,
  workspaceMember,
} from "./db/schema";
import type { Env } from "./env";
import { getPlanLimits, isProEmail } from "./plans";
import { getSemanticIndexDiagnostic } from "./semantic-index";
import {
  assertWorkspaceRequestOrigin,
  WorkspaceAccessError,
} from "./workspace-access";

export type OperatorAuthMethod =
  "cloudflare_access" | "operator_secret" | "local_dev";

export type OperatorAuthResult =
  | { ok: true; actorEmail: string; authMethod: OperatorAuthMethod }
  | {
      ok: false;
      status: 401 | 403 | 503;
      error:
        | "operator_unauthorized"
        | "operator_forbidden"
        | "operator_not_configured";
      message: string;
    };

export type OperatorAuthOptions = {
  fetchFn?: typeof fetch;
  /** Epoch milliseconds; defaults to Date.now(). */
  now?: number;
};

export const OPERATOR_SECRET_MIN_LENGTH = 24;
export const OPERATOR_SECRET_HEADER = "x-openmemory-operator-secret";
export const OPERATOR_LOCAL_EMAIL_HEADER = "x-openmemory-operator-email";
const CF_ACCESS_JWT_HEADER = "cf-access-jwt-assertion";
const CF_ACCESS_COOKIE = "CF_Authorization";
const TEAM_DOMAIN_PATTERN = /^[a-z0-9-]+(?:\.cloudflareaccess\.com)?$/;
const JWKS_TTL_MS = 10 * 60_000;
const JWKS_UNKNOWN_KID_REFRESH_MIN_MS = 30_000;
const JWKS_FETCH_TIMEOUT_MS = 5_000;
const NBF_SKEW_SECONDS = 30;
const MAX_JWT_LENGTH = 16_384;
// D1 caps bound parameters at 100 per statement; leave headroom for filters.
const D1_IN_CHUNK_SIZE = 80;
const AUDIT_ACTION_PREFIX = "operator.";
const PLAN_AUDIT_ACTION = "operator.plan_updated";

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

/**
 * Normalizes `CF_ACCESS_TEAM_DOMAIN` to `<team>.cloudflareaccess.com`.
 * Returns undefined for anything that could redirect the JWKS fetch elsewhere.
 */
export function normalizeCloudflareAccessTeamDomain(
  value: string | undefined,
): string | undefined {
  const trimmed = value?.trim().toLowerCase();
  if (!trimmed || trimmed.length > 253) return undefined;
  if (!TEAM_DOMAIN_PATTERN.test(trimmed)) return undefined;
  const team = trimmed.endsWith(".cloudflareaccess.com")
    ? trimmed.slice(0, -".cloudflareaccess.com".length)
    : trimmed;
  if (!team || team.length > 63 || team.startsWith("-") || team.endsWith("-"))
    return undefined;
  return `${team}.cloudflareaccess.com`;
}

export function parseOperatorEmails(value: string | undefined): Set<string> {
  return new Set(
    (value ?? "")
      .split(",")
      .map((entry) => entry.trim().toLowerCase())
      .filter(Boolean),
  );
}

function cloudflareAccessConfig(env: Env) {
  const teamDomain = normalizeCloudflareAccessTeamDomain(
    env.CF_ACCESS_TEAM_DOMAIN,
  );
  const audience = env.CF_ACCESS_AUD?.trim();
  const emails = parseOperatorEmails(env.OPENMEMORY_OPERATOR_EMAILS);
  if (!teamDomain || !audience || emails.size === 0) return undefined;
  return { teamDomain, audience, emails };
}

function operatorSecret(env: Env) {
  const secret = env.OPENMEMORY_OPERATOR_SECRET?.trim();
  return secret && secret.length >= OPERATOR_SECRET_MIN_LENGTH
    ? secret
    : undefined;
}

export function operatorConfiguredMethods(env: Env) {
  return {
    cloudflareAccess: cloudflareAccessConfig(env) !== undefined,
    operatorSecret: operatorSecret(env) !== undefined,
  };
}

// ---------------------------------------------------------------------------
// Authentication
// ---------------------------------------------------------------------------

const unauthorized = (message: string): OperatorAuthResult => ({
  ok: false,
  status: 401,
  error: "operator_unauthorized",
  message,
});
const forbidden = (message: string): OperatorAuthResult => ({
  ok: false,
  status: 403,
  error: "operator_forbidden",
  message,
});

export async function authenticateOperatorRequest(
  request: Request,
  env: Env,
  options: OperatorAuthOptions = {},
): Promise<OperatorAuthResult> {
  const cfConfig = cloudflareAccessConfig(env);
  const secret = operatorSecret(env);
  const headerJwt = request.headers.get(CF_ACCESS_JWT_HEADER)?.trim();
  const cookieJwt = headerJwt
    ? undefined
    : readCookie(request.headers.get("cookie"), CF_ACCESS_COOKIE);
  const presentedSecret = readPresentedSecret(request);

  if (cfConfig && (headerJwt || cookieJwt)) {
    const token = (headerJwt || cookieJwt) as string;
    const verified = await verifyCloudflareAccessJwt(token, cfConfig, options);
    if (!verified.ok) {
      // A failed Access assertion still lets a valid operator secret through,
      // so stale cookies do not lock out scripted break-glass access.
      if (!(secret && presentedSecret)) return verified.result;
    } else {
      if (!cfConfig.emails.has(verified.email))
        return forbidden("This identity is not an OpenMemory operator.");
      if (cookieJwt && !headerJwt && !cookieRequestOriginAllowed(env, request))
        return forbidden(
          "Cookie-authenticated operator mutations require a same-origin request.",
        );
      return {
        ok: true,
        actorEmail: verified.email,
        authMethod: "cloudflare_access",
      };
    }
  }

  if (secret && presentedSecret) {
    if (await constantTimeEqual(presentedSecret, secret))
      return {
        ok: true,
        actorEmail: "operator-secret",
        authMethod: "operator_secret",
      };
    return unauthorized("Operator credentials are invalid.");
  }

  if (!cfConfig && !secret) {
    if (!isLocalDevelopmentRequest(request))
      return {
        ok: false,
        status: 503,
        error: "operator_not_configured",
        message: "Operator access is not configured for this deployment.",
      };
    const localEmail = request.headers
      .get(OPERATOR_LOCAL_EMAIL_HEADER)
      ?.trim()
      .toLowerCase();
    if (!localEmail)
      return unauthorized(
        `Local operator access requires the ${OPERATOR_LOCAL_EMAIL_HEADER} header.`,
      );
    const allowlist = parseOperatorEmails(env.OPENMEMORY_OPERATOR_EMAILS);
    if (allowlist.size > 0 && !allowlist.has(localEmail))
      return forbidden("This identity is not an OpenMemory operator.");
    return { ok: true, actorEmail: localEmail, authMethod: "local_dev" };
  }

  return unauthorized("Operator credentials are required.");
}

function readPresentedSecret(request: Request): string | undefined {
  const header = request.headers.get(OPERATOR_SECRET_HEADER)?.trim();
  if (header) return header;
  const authorization = request.headers.get("authorization")?.trim();
  const match = authorization?.match(/^Bearer\s+(.+)$/i);
  return match?.[1]?.trim() || undefined;
}

function readCookie(header: string | null, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index < 0) continue;
    if (part.slice(0, index).trim() === name) {
      const value = part.slice(index + 1).trim();
      return value || undefined;
    }
  }
  return undefined;
}

function cookieRequestOriginAllowed(env: Env, request: Request) {
  if (request.method === "GET" || request.method === "HEAD") return true;
  // Browsers always send Origin on unsafe methods; its absence means a
  // non-browser client replaying the cookie, which must use the header instead.
  if (!request.headers.get("origin")) return false;
  try {
    assertWorkspaceRequestOrigin(env, request, { requireJson: false });
    return true;
  } catch (error) {
    if (error instanceof WorkspaceAccessError) return false;
    throw error;
  }
}

async function constantTimeEqual(a: string, b: string): Promise<boolean> {
  const encoder = new TextEncoder();
  const [left, right] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(a)),
    crypto.subtle.digest("SHA-256", encoder.encode(b)),
  ]);
  const subtle = crypto.subtle as SubtleCrypto & {
    timingSafeEqual?: (a: ArrayBuffer, b: ArrayBuffer) => boolean;
  };
  if (typeof subtle.timingSafeEqual === "function")
    return subtle.timingSafeEqual(left, right);
  const x = new Uint8Array(left);
  const y = new Uint8Array(right);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

// ---------------------------------------------------------------------------
// Cloudflare Access JWT (RS256 via WebCrypto)
// ---------------------------------------------------------------------------

type JwksCacheEntry = { keys: Map<string, CryptoKey>; fetchedAt: number };
const jwksCache = new Map<string, JwksCacheEntry>();

export function clearOperatorJwksCache() {
  jwksCache.clear();
}

type JwtVerification =
  { ok: true; email: string } | { ok: false; result: OperatorAuthResult };

const jwtFailure = (message: string): JwtVerification => ({
  ok: false,
  result: unauthorized(message),
});

async function verifyCloudflareAccessJwt(
  token: string,
  config: { teamDomain: string; audience: string },
  options: OperatorAuthOptions,
): Promise<JwtVerification> {
  const now = options.now ?? Date.now();
  if (token.length > MAX_JWT_LENGTH)
    return jwtFailure("Access token is invalid.");
  const segments = token.split(".");
  if (segments.length !== 3) return jwtFailure("Access token is invalid.");
  const [encodedHeader, encodedPayload, encodedSignature] = segments;
  const header = decodeJsonSegment(encodedHeader);
  const payload = decodeJsonSegment(encodedPayload);
  const signature = decodeBase64Url(encodedSignature);
  if (!header || !payload || !signature)
    return jwtFailure("Access token is invalid.");
  if (header.alg !== "RS256" || typeof header.kid !== "string" || !header.kid)
    return jwtFailure("Access token algorithm is not accepted.");
  // RFC 7515 §4.1.11: unknown critical extensions must be rejected.
  if (header.crit !== undefined) return jwtFailure("Access token is invalid.");

  let key: CryptoKey | undefined;
  try {
    key = await resolveSigningKey(config.teamDomain, header.kid, now, options);
  } catch {
    return {
      ok: false,
      result: {
        ok: false,
        status: 503,
        error: "operator_not_configured",
        message: "Cloudflare Access signing keys are unavailable.",
      },
    };
  }
  if (!key) return jwtFailure("Access token signing key is unknown.");

  const valid = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    key,
    signature,
    new TextEncoder().encode(`${encodedHeader}.${encodedPayload}`),
  );
  if (!valid) return jwtFailure("Access token signature is invalid.");

  const nowSeconds = Math.floor(now / 1000);
  if (payload.iss !== `https://${config.teamDomain}`)
    return jwtFailure("Access token issuer is invalid.");
  const audiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!audiences.includes(config.audience))
    return jwtFailure("Access token audience is invalid.");
  if (typeof payload.exp !== "number" || payload.exp <= nowSeconds)
    return jwtFailure("Access token has expired.");
  if (
    payload.nbf !== undefined &&
    (typeof payload.nbf !== "number" ||
      payload.nbf > nowSeconds + NBF_SKEW_SECONDS)
  )
    return jwtFailure("Access token is not yet valid.");
  if (typeof payload.email !== "string" || !payload.email.trim())
    return {
      ok: false,
      result: forbidden("Access token does not identify an operator email."),
    };
  return { ok: true, email: payload.email.trim().toLowerCase() };
}

async function resolveSigningKey(
  teamDomain: string,
  kid: string,
  now: number,
  options: OperatorAuthOptions,
): Promise<CryptoKey | undefined> {
  const cached = jwksCache.get(teamDomain);
  if (cached && now - cached.fetchedAt < JWKS_TTL_MS) {
    const key = cached.keys.get(kid);
    // Refresh once on an unknown kid (key rotation), but not more often than
    // the minimum interval so forged kids cannot hammer the certs endpoint.
    if (key || now - cached.fetchedAt < JWKS_UNKNOWN_KID_REFRESH_MIN_MS)
      return key;
  }
  const keys = await fetchJwks(teamDomain, options.fetchFn ?? fetch);
  jwksCache.set(teamDomain, { keys, fetchedAt: now });
  return keys.get(kid);
}

async function fetchJwks(
  teamDomain: string,
  fetchFn: typeof fetch,
): Promise<Map<string, CryptoKey>> {
  const response = await fetchFn(`https://${teamDomain}/cdn-cgi/access/certs`, {
    headers: { accept: "application/json" },
    // Workers only supports follow|manual; a 3xx is non-ok and fails closed.
    redirect: "manual",
    signal: AbortSignal.timeout(JWKS_FETCH_TIMEOUT_MS),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`jwks_fetch_failed:${response.status}`);
  }
  const body = (await response.json()) as { keys?: unknown };
  const keys = new Map<string, CryptoKey>();
  for (const jwk of Array.isArray(body.keys) ? body.keys : []) {
    if (
      !jwk ||
      typeof jwk !== "object" ||
      (jwk as JsonWebKey).kty !== "RSA" ||
      typeof (jwk as { kid?: unknown }).kid !== "string"
    )
      continue;
    const { kid, alg, use } = jwk as {
      kid: string;
      alg?: string;
      use?: string;
    };
    if ((alg && alg !== "RS256") || (use && use !== "sig")) continue;
    try {
      const { n, e } = jwk as JsonWebKey;
      keys.set(
        kid,
        await crypto.subtle.importKey(
          "jwk",
          { kty: "RSA", n, e, alg: "RS256", ext: true },
          { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
          false,
          ["verify"],
        ),
      );
    } catch {
      // Skip malformed keys; other keys in the set may still be valid.
    }
  }
  // Never cache an empty key set: it would reject every token until the TTL.
  if (keys.size === 0) throw new Error("jwks_empty");
  return keys;
}

function decodeBase64Url(segment: string): Uint8Array<ArrayBuffer> | undefined {
  if (!/^[A-Za-z0-9_-]+$/.test(segment)) return undefined;
  try {
    const base64 = segment.replace(/-/g, "+").replace(/_/g, "/");
    const binary = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="));
    return Uint8Array.from(binary, (char) => char.charCodeAt(0));
  } catch {
    return undefined;
  }
}

function decodeJsonSegment(
  segment: string,
): Record<string, unknown> | undefined {
  const bytes = decodeBase64Url(segment);
  if (!bytes) return undefined;
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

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

function proAllowlist(env: Env) {
  return [...parseOperatorEmails(env.OPENMEMORY_PRO_EMAILS)];
}

function database(env: Env) {
  if (!env.AUTH_DB) throw new OperatorRouteError(503, "auth_db_unavailable");
  return drizzle(env.AUTH_DB);
}

function toIso(value: Date | null | undefined) {
  return value instanceof Date && !Number.isNaN(value.getTime())
    ? value.toISOString()
    : null;
}

function effectivePlanFor(env: Env, plan: string, ownerEmail: string) {
  const proViaAllowlist = isProEmail(env, ownerEmail);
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
  const needle = query.q?.replace(/%/g, "").trim();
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
  const allowlist = proAllowlist(env);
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
  for (let i = 0; i < workspaceIds.length; i += D1_IN_CHUNK_SIZE) {
    const chunk = workspaceIds.slice(i, i + D1_IN_CHUNK_SIZE);
    const counts = await db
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
    for (const row of counts)
      memberCounts.set(row.workspaceId, Number(row.members));
  }

  return {
    tenants: rows.map((row) => ({
      workspaceId: row.workspaceId,
      workspaceName: row.workspaceName,
      ownerUserId: row.ownerUserId,
      ownerEmail: row.ownerEmail,
      ownerName: row.ownerName,
      ownerImage: row.ownerImage ?? null,
      ...effectivePlanFor(env, row.plan, row.ownerEmail),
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
    try {
      values.set(
        field.slice(0, index),
        decodeURIComponent(field.slice(index + 1)),
      );
    } catch {
      values.set(field.slice(0, index), field.slice(index + 1));
    }
  }
  return {
    kind,
    fromPlan: planSchema.safeParse(fromPlan).success
      ? (fromPlan as Plan)
      : null,
    toPlan: planSchema.safeParse(toPlan).success ? (toPlan as Plan) : null,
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
      createdAt: new Date(now),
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
  for (const [metric, limitKey] of QUOTA_METRICS) {
    const used = usage[metric];
    const limit = limits[limitKey];
    quota[metric] = {
      used,
      limit,
      ratio: limit > 0 ? Math.round((used / limit) * 1000) / 1000 : 0,
      exceeded: used > limit,
    };
  }

  return {
    workspaceId: id,
    tenantId,
    ...plans,
    quota,
    overQuota: QUOTA_METRICS.map(([metric]) => metric).filter(
      (metric) => quota[metric].exceeded,
    ),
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
  return /^\/v1\/operator(\/|$)/.test(path);
}

function decodeWorkspaceIdSegment(segment: string) {
  try {
    return decodeURIComponent(segment);
  } catch (error) {
    if (error instanceof URIError)
      throw new OperatorRouteError(400, "invalid_request");
    throw error;
  }
}

function respond(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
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
      const contentType = request.headers
        .get("content-type")
        ?.split(";", 1)[0]
        .trim()
        .toLowerCase();
      if (contentType !== "application/json")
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
