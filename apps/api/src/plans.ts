import {
  type OpenMemoryPlan,
  PLAN_LIMITS,
  type PlanLimits,
} from "@openmemory/core";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { authUser, workspace } from "./db/schema";
import type { Env } from "./env";
import type { MemoryGraph } from "./memory-graph";
import { getRateLimitSettings } from "./operational-controls";
import { ServiceUnavailableError } from "./service-errors";

const SUPPORT_REPO_PATTERN = /^[a-zA-Z0-9-]+\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/;
const DAY_MS = 86_400_000;
const MISSING_COLUMN_PATTERN = /(no such column|has no column named)/i;
const PLAN_WORD_PATTERN = /\bplan\b/i;

let cachedSupportRepoRaw: string | undefined;
let cachedSupportRepoUrl: string | undefined;

function hasProAllowlist(env: Env): boolean {
  return Boolean(env.OPENMEMORY_PRO_EMAILS?.trim());
}

export function isProEmail(env: Env, email: string): boolean {
  const allowlist = env.OPENMEMORY_PRO_EMAILS;
  if (!allowlist) return false;
  const normalized = email.trim().toLowerCase();
  if (!normalized) return false;
  return allowlist
    .split(",")
    .some((entry) => entry.trim().toLowerCase() === normalized);
}

export function userPlan(env: Env, email: string): OpenMemoryPlan {
  return isProEmail(env, email) ? "pro" : "free";
}

export function normalizePlan(value: unknown): OpenMemoryPlan {
  return value === "pro" ? "pro" : "free";
}

export function getPlanLimits(plan: OpenMemoryPlan): PlanLimits {
  return PLAN_LIMITS[plan];
}

export function utcDayKey(now = Date.now()): string {
  return new Date(now).toISOString().slice(0, 10);
}

export function nextUtcMidnightIso(now = Date.now()): string {
  const offsetInDay = ((now % DAY_MS) + DAY_MS) % DAY_MS;
  const startOfDay = now - offsetInDay;
  return new Date(startOfDay + DAY_MS).toISOString();
}

export function limitRequestUrl(env: Env): string | undefined {
  const raw = env.OPENMEMORY_SUPPORT_REPO?.trim();
  if (!raw) return undefined;
  if (raw === cachedSupportRepoRaw) return cachedSupportRepoUrl;
  if (!SUPPORT_REPO_PATTERN.test(raw)) {
    cachedSupportRepoRaw = raw;
    cachedSupportRepoUrl = undefined;
    return undefined;
  }
  const url = new URL(`https://github.com/${raw}/issues/new`);
  url.searchParams.set("title", "Request higher usage / Pro tier");
  url.searchParams.set(
    "body",
    [
      "Requested tier / limits: Pro",
      "Expected daily writes / recalls / memories: ",
      "Use case: ",
      "",
      "Omit credentials, tokens, and private memory content.",
    ].join("\n"),
  );
  cachedSupportRepoRaw = raw;
  cachedSupportRepoUrl = url.href;
  return url.href;
}

export function isMissingWorkspacePlanColumnError(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current; depth += 1) {
    const message =
      current instanceof Error
        ? current.message
        : typeof current === "string"
          ? current
          : "";
    if (
      MISSING_COLUMN_PATTERN.test(message) &&
      PLAN_WORD_PATTERN.test(message)
    ) {
      return true;
    }
    current =
      current instanceof Error && "cause" in current ? current.cause : null;
  }
  return false;
}

/**
 * Only a database that predates `workspace.plan` means "no plan stored". Any
 * other failure must not pass for the free plan: free retention would prune a
 * Pro tenant's automatic snapshots.
 */
function rethrowPlanLookupFailure(error: unknown) {
  if (isMissingWorkspacePlanColumnError(error)) return;
  throw new ServiceUnavailableError("plan_lookup_unavailable", {
    cause: error,
  });
}

export async function resolveTenantPlan(
  env: Env,
  context: {
    userId?: string;
    email?: string;
    workspacePlan?: unknown;
    isLocalHeader?: boolean;
  },
): Promise<OpenMemoryPlan> {
  if (context.isLocalHeader) {
    return env.OPENMEMORY_LOCAL_PLAN === "free" ? "free" : "pro";
  }

  if (context.email && isProEmail(env, context.email)) {
    return "pro";
  }
  if (context.workspacePlan === "pro") {
    return "pro";
  }

  if (env.AUTH_DB && context.userId) {
    const db = drizzle(env.AUTH_DB);
    // Only query authUser.email when a Pro email allowlist is actually configured.
    if (!context.email && hasProAllowlist(env)) {
      try {
        const [userRow] = await db
          .select({ email: authUser.email })
          .from(authUser)
          .where(eq(authUser.id, context.userId))
          .limit(1);
        if (userRow?.email && isProEmail(env, userRow.email)) {
          return "pro";
        }
      } catch (error) {
        rethrowPlanLookupFailure(error);
      }
    }
    try {
      const [workspaceRow] = await db
        .select({ plan: workspace.plan })
        .from(workspace)
        .where(eq(workspace.ownerUserId, context.userId))
        .limit(1);
      if (workspaceRow?.plan === "pro") {
        return "pro";
      }
    } catch (error) {
      rethrowPlanLookupFailure(error);
    }
  }

  return "free";
}

export async function resolveWorkspaceOwnerPlan(
  env: Env,
  workspaceId: string,
): Promise<OpenMemoryPlan> {
  if (!env.AUTH_DB) return "free";
  const db = drizzle(env.AUTH_DB);
  if (!hasProAllowlist(env)) {
    try {
      const [planRow] = await db
        .select({ plan: workspace.plan })
        .from(workspace)
        .where(eq(workspace.id, workspaceId))
        .limit(1);
      if (planRow?.plan === "pro") return "pro";
    } catch (error) {
      rethrowPlanLookupFailure(error);
    }
    return "free";
  }
  try {
    const [row] = await db
      .select({ email: authUser.email, plan: workspace.plan })
      .from(workspace)
      .innerJoin(authUser, eq(authUser.id, workspace.ownerUserId))
      .where(eq(workspace.id, workspaceId))
      .limit(1);
    if (row?.plan === "pro" || (row?.email && isProEmail(env, row.email))) {
      return "pro";
    }
    return "free";
  } catch (error) {
    if (!isMissingWorkspacePlanColumnError(error)) {
      rethrowPlanLookupFailure(error);
    }
  }
  // Pre-0009 D1 schema fallback when workspace.plan does not exist yet.
  try {
    const [ownerRow] = await db
      .select({ email: authUser.email })
      .from(workspace)
      .innerJoin(authUser, eq(authUser.id, workspace.ownerUserId))
      .where(eq(workspace.id, workspaceId))
      .limit(1);
    if (ownerRow?.email && isProEmail(env, ownerRow.email)) return "pro";
  } catch (error) {
    rethrowPlanLookupFailure(error);
  }
  return "free";
}

export type PlanErrorCode =
  | "memory_limit_exceeded"
  | "memory_content_too_large"
  | "source_content_too_large"
  | "daily_write_limit_exceeded"
  | "daily_recall_limit_exceeded"
  | "daily_export_limit_exceeded"
  | "plan_rate_limited"
  | "oauth_client_limit_exceeded"
  | "plugin_limit_exceeded"
  | "workspace_member_limit_exceeded"
  | "snapshot_limit_exceeded"
  | "sandbox_limit_exceeded"
  | "pro_plan_required";

export type PlanErrorOptions = {
  status: 400 | 403 | 429;
  code: PlanErrorCode;
  message: string;
  plan: OpenMemoryPlan;
  limit?: number;
  used?: number;
  resetAt?: string;
  retryAfterSeconds?: number;
};

export class PlanQuotaError extends Error {
  readonly status: 400 | 403 | 429;
  readonly code: PlanErrorCode;
  readonly plan: OpenMemoryPlan;
  readonly limit?: number;
  readonly used?: number;
  readonly resetAt?: string;
  readonly retryAfterSeconds?: number;

  constructor(options: PlanErrorOptions) {
    super(options.message);
    this.name = "PlanQuotaError";
    this.status = options.status;
    this.code = options.code;
    this.plan = options.plan;
    this.limit = options.limit;
    this.used = options.used;
    this.resetAt = options.resetAt;
    this.retryAfterSeconds = options.retryAfterSeconds;
  }
}

export function planErrorPayload(env: Env, error: PlanQuotaError) {
  const url = limitRequestUrl(env);
  const message = url
    ? `${error.message} Request an increase via GitHub: ${url}`
    : error.message;

  return {
    error: error.code,
    message,
    plan: error.plan,
    ...(error.limit !== undefined ? { limit: error.limit } : {}),
    ...(error.used !== undefined ? { used: error.used } : {}),
    ...(error.resetAt ? { resetAt: error.resetAt } : {}),
    ...(error.retryAfterSeconds !== undefined
      ? { retryAfterSeconds: error.retryAfterSeconds }
      : {}),
    ...(url ? { limitRequestUrl: url } : {}),
  };
}

export function planRateLimitHeaders(
  error: PlanQuotaError,
  now = Date.now(),
): Record<string, string> {
  if (error.code !== "plan_rate_limited" || error.limit === undefined) {
    // A daily quota names the moment it resets, so tell clients how long to
    // wait. A cap with no reset time, such as the memory limit, has no retry.
    const resetAtMs =
      error.status === 429 && error.resetAt
        ? Date.parse(error.resetAt)
        : Number.NaN;
    if (!Number.isFinite(resetAtMs)) {
      return {};
    }
    return {
      "retry-after": String(Math.max(1, Math.ceil((resetAtMs - now) / 1_000))),
    };
  }
  const retryAfter = String(Math.max(1, error.retryAfterSeconds ?? 1));
  return {
    "retry-after": retryAfter,
    "x-ratelimit-limit": String(error.limit),
    "x-ratelimit-remaining": "0",
    "x-ratelimit-reset": retryAfter,
    "x-ratelimit-scope": "tenant",
  };
}

export function formatLimitMessage(
  env: Env,
  message: string,
): { message: string; limitRequestUrl?: string } {
  const url = limitRequestUrl(env);
  return {
    message: url
      ? `${message} Request an increase via GitHub: ${url}`
      : message,
    ...(url ? { limitRequestUrl: url } : {}),
  };
}

export function throwWriteQuotaFailure(
  plan: OpenMemoryPlan,
  check: {
    reason?: "memory_limit_exceeded" | "daily_write_limit_exceeded";
    activeMemories: number;
    maxMemories: number;
    dailyWrites: number;
    dailyWriteLimit: number;
    resetsAt: string;
  },
): never {
  if (check.reason === "memory_limit_exceeded") {
    throw new PlanQuotaError({
      status: 429,
      code: "memory_limit_exceeded",
      message: `Active memory limit (${check.maxMemories}) reached for ${plan} plan.`,
      plan,
      limit: check.maxMemories,
      used: check.activeMemories,
    });
  }
  throw new PlanQuotaError({
    status: 429,
    code: "daily_write_limit_exceeded",
    message: `Daily write limit (${check.dailyWriteLimit}) reached for ${plan} plan. Resets at ${check.resetsAt}.`,
    plan,
    limit: check.dailyWriteLimit,
    used: check.dailyWrites,
    resetAt: check.resetsAt,
  });
}

export function assertMemoryContentLength(
  plan: OpenMemoryPlan,
  limits: PlanLimits,
  content: string,
) {
  if (content.length > limits.maxMemoryChars) {
    throw new PlanQuotaError({
      status: 400,
      code: "memory_content_too_large",
      message: `Memory content exceeds ${limits.maxMemoryChars} character limit for ${plan} plan.`,
      plan,
      limit: limits.maxMemoryChars,
      used: content.length,
    });
  }
}

export function assertSourceContentLength(
  plan: OpenMemoryPlan,
  limits: PlanLimits,
  length: number,
) {
  if (length > limits.maxSourceChars) {
    throw new PlanQuotaError({
      status: 400,
      code: "source_content_too_large",
      message: `Source content exceeds ${limits.maxSourceChars} character limit for ${plan} plan.`,
      plan,
      limit: limits.maxSourceChars,
      used: length,
    });
  }
}

export function assertAsyncIngestionAllowed(
  plan: OpenMemoryPlan,
  limits: PlanLimits,
) {
  if (!limits.allowAsyncIngestion) {
    throw new PlanQuotaError({
      status: 403,
      code: "pro_plan_required",
      message: "Async queue/workflow ingestion requires the Pro plan.",
      plan,
    });
  }
}

export function assertDreamAiAllowed(plan: OpenMemoryPlan) {
  if (plan !== "pro") {
    throw new PlanQuotaError({
      status: 403,
      code: "pro_plan_required",
      message: "AI-assisted dreaming requires the Pro plan.",
      plan,
    });
  }
}

export async function enforceTenantRateLimit(
  env: Env,
  request: Request,
  graph: Pick<MemoryGraph, "checkRateLimit">,
  plan: OpenMemoryPlan,
  limits: PlanLimits,
  options: { dashboardSessionRead?: boolean } = {},
  now = Date.now(),
) {
  const globalSettings = getRateLimitSettings(request, env);
  if (!globalSettings.enabled) return;
  // Only a verified dashboard session (see the callers) may use the global
  // bucket, and only for reads: a header or a fake cookie never qualifies,
  // and writes keep the plan limit. The method check here keeps that true
  // even if a caller passes the flag for a write.
  const dashboardSessionRead =
    options.dashboardSessionRead === true &&
    (request.method === "GET" || request.method === "HEAD");
  const effectiveLimit = dashboardSessionRead
    ? globalSettings.limit
    : Math.min(globalSettings.limit, limits.requestsPerMinute);
  if (effectiveLimit <= 0) return;

  const result = await graph.checkRateLimit({
    key: dashboardSessionRead ? "tenant:dashboard:rpm" : "tenant:rpm",
    limit: effectiveLimit,
    now,
  });
  if (result.limited) {
    throw new PlanQuotaError({
      status: 429,
      code: "plan_rate_limited",
      message: `Rate limit (${effectiveLimit} requests/minute) reached for ${plan} plan.`,
      plan,
      limit: effectiveLimit,
      retryAfterSeconds: result.retryAfterSeconds,
    });
  }
}

export async function enforceWriteQuota(
  graph: Pick<MemoryGraph, "consumeWriteQuota">,
  plan: OpenMemoryPlan,
  limits: PlanLimits,
  options: { memoryDelta?: number; writeCost?: number; now?: number } = {},
) {
  const check = await graph.consumeWriteQuota({
    maxMemories: limits.maxMemories,
    dailyWrites: limits.dailyWrites,
    memoryDelta: options.memoryDelta ?? 1,
    writeCost: options.writeCost ?? 1,
    now: options.now,
  });
  if (!check.allowed) {
    if (check.reason === "memory_limit_exceeded") {
      throw new PlanQuotaError({
        status: 429,
        code: "memory_limit_exceeded",
        message: `Active memory limit (${check.maxMemories}) reached for ${plan} plan.`,
        plan,
        limit: check.maxMemories,
        used: check.activeMemories,
      });
    }
    throw new PlanQuotaError({
      status: 429,
      code: "daily_write_limit_exceeded",
      message: `Daily write limit (${check.dailyWriteLimit}) reached for ${plan} plan. Resets at ${check.resetsAt}.`,
      plan,
      limit: check.dailyWriteLimit,
      used: check.dailyWrites,
      resetAt: check.resetsAt,
    });
  }
  return check;
}

function dailyQuotaError(
  plan: OpenMemoryPlan,
  metric: "recalls" | "exports",
  check: { limit: number; used: number; resetsAt: string },
) {
  return new PlanQuotaError({
    status: 429,
    code:
      metric === "recalls"
        ? "daily_recall_limit_exceeded"
        : "daily_export_limit_exceeded",
    message:
      metric === "recalls"
        ? `Daily recall limit (${check.limit}) reached for ${plan} plan. Resets at ${check.resetsAt}.`
        : `Daily export limit (${check.limit}) reached for ${plan} plan. Resets at ${check.resetsAt}.`,
    plan,
    limit: check.limit,
    used: check.used,
    resetAt: check.resetsAt,
  });
}

/** Throws if the daily export quota is already spent. Charges nothing. */
export async function assertDailyQuotaAvailable(
  graph: Pick<MemoryGraph, "getUsageSnapshot">,
  plan: OpenMemoryPlan,
  limits: PlanLimits,
  metric: "recalls" | "exports",
) {
  const usage = await graph.getUsageSnapshot();
  const [limit, used] =
    metric === "recalls"
      ? [limits.dailyRecalls, usage.dailyRecalls]
      : [limits.dailyExports, usage.dailyExports];
  if (used >= limit) {
    throw dailyQuotaError(plan, metric, {
      limit,
      used,
      resetsAt: usage.resetsAt,
    });
  }
}

/** Charges one recall for `run`, but nothing when it is refused or fails. */
export async function runChargedRecall<T>(
  graph: Pick<MemoryGraph, "getUsageSnapshot" | "consumeDailyQuota">,
  plan: OpenMemoryPlan,
  limits: PlanLimits,
  run: () => Promise<T>,
) {
  await assertDailyQuotaAvailable(graph, plan, limits, "recalls");
  const result = await run();
  await enforceDailyQuota(graph, plan, limits, "recalls", 1);
  return result;
}

export async function enforceDailyQuota(
  graph: Pick<MemoryGraph, "consumeDailyQuota">,
  plan: OpenMemoryPlan,
  limits: PlanLimits,
  metric: "recalls" | "exports",
  amount = 1,
  now?: number,
) {
  const limit =
    metric === "recalls" ? limits.dailyRecalls : limits.dailyExports;
  const check = await graph.consumeDailyQuota({
    metric,
    limit,
    amount,
    now,
  });
  if (!check.allowed) {
    throw dailyQuotaError(plan, metric, check);
  }
  return check;
}
