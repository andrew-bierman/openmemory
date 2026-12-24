import type { Env } from "./env";
import { loggableErrorMessage } from "./service-errors";
import { parsePositiveInteger } from "./utils";

const DEFAULT_RATE_LIMIT_PER_MINUTE = 600;
const RATE_LIMIT_WINDOW_MS = 60_000;
const buckets = new Map<string, RateLimitBucket>();

type RateLimitBucket = {
  count: number;
  resetAt: number;
};

type RateLimitOptions = {
  enabled: boolean;
  limit: number;
};

export type RateLimitResult = {
  enabled: boolean;
  headers: Record<string, string>;
  limit: number;
  limited: boolean;
  remaining: number;
  retryAfterSeconds: number;
  scope: "disabled" | "global" | "isolate";
};

export type RequestLogFields = {
  durationMs: number;
  rateLimited: boolean;
  request: Request;
  requestId: string;
  response: Response;
};

export type RateLimitSettings = {
  enabled: boolean;
  limit: number;
};

export function getRateLimitSettings(
  request: Request,
  env: Env,
): RateLimitSettings {
  return rateLimitOptions(request, env);
}

export function checkRateLimit(
  request: Request,
  env: Env,
  now = Date.now(),
): RateLimitResult {
  const options = rateLimitOptions(request, env);
  if (!options.enabled) {
    return rateLimitResult({
      enabled: false,
      limited: false,
      limit: options.limit,
      remaining: options.limit,
      retryAfterSeconds: 0,
      scope: "disabled",
    });
  }

  return checkIsolateRateLimit(request, options.limit, now);
}

/** Applied when no limiter ran: never limits and adds no headers. */
export const RATE_LIMIT_DISABLED: RateLimitResult = rateLimitResult({
  enabled: false,
  limited: false,
  limit: 0,
  remaining: 0,
  retryAfterSeconds: 0,
  scope: "disabled",
});

const SHARED_LIMITER_NAME = "__openmemory_global_rate_limiter";

/**
 * One bucket on the shared limiter Durable Object. Without the binding (local
 * and test mode) the per-isolate bucket stands in. A throw from the Durable
 * Object is the caller's to handle: only the general per-IP limiter may fall
 * back to the isolate, because for the unauthenticated budgets that would
 * turn one shared cap into one cap per isolate.
 */
async function checkSharedBucket(
  env: Env,
  key: string,
  limit: number,
  now: number,
): Promise<RateLimitResult> {
  if (!env.MEMORY_GRAPHS) return checkIsolateBucket(key, limit, now);
  return env.MEMORY_GRAPHS.get(
    env.MEMORY_GRAPHS.idFromName(SHARED_LIMITER_NAME),
  ).checkRateLimit({ key, limit, now });
}

// Not `openmemory.request_error`: that event pages, and these are handled.
function logLimiterFailure(
  outcome: "failed_open" | "failed_closed",
  limiter: "global" | "oauth_registration" | "cimd_fetch",
  error: unknown,
  requestId?: string,
) {
  console.error(
    JSON.stringify({
      event: `openmemory.rate_limit_${outcome}`,
      limiter,
      requestId,
      message: loggableErrorMessage(error),
    }),
  );
}

const FAILED_CLOSED_RETRY_AFTER_SECONDS = 5;

export async function checkGlobalRateLimit(
  request: Request,
  env: Env,
  now = Date.now(),
  requestId?: string,
): Promise<RateLimitResult> {
  const options = rateLimitOptions(request, env);
  if (!options.enabled) {
    return rateLimitResult({
      enabled: false,
      limited: false,
      limit: options.limit,
      remaining: options.limit,
      retryAfterSeconds: 0,
      scope: "disabled",
    });
  }

  const key = rateLimitKey(request);
  try {
    return await checkSharedBucket(env, key, options.limit, now);
  } catch (error) {
    // Every request passes through here, so a broken limiter must not fail
    // them all. The isolate bucket keeps a looser cap in the meantime.
    logLimiterFailure("failed_open", "global", error, requestId);
    return checkIsolateBucket(key, options.limit, now);
  }
}

function checkIsolateRateLimit(
  request: Request,
  limit: number,
  now: number,
): RateLimitResult {
  return checkIsolateBucket(rateLimitKey(request), limit, now);
}

function checkIsolateBucket(
  key: string,
  limit: number,
  now: number,
): RateLimitResult {
  cleanupExpiredBuckets(now);
  const bucket = buckets.get(key);
  const current =
    bucket && bucket.resetAt > now
      ? bucket
      : { count: 0, resetAt: now + RATE_LIMIT_WINDOW_MS };

  current.count += 1;
  buckets.set(key, current);

  const retryAfterSeconds = Math.max(
    1,
    Math.ceil((current.resetAt - now) / 1_000),
  );
  const remaining = Math.max(0, limit - current.count);

  return rateLimitResult({
    enabled: true,
    limited: current.count > limit,
    limit,
    remaining,
    retryAfterSeconds,
    scope: "isolate",
  });
}

// Each metadata document is a server-side fetch to a URL an unauthenticated
// caller chose, so it spends a budget per caller, per target origin, and in
// total, per minute. Every authorize, consent and token request for a URL
// client fetches its document again, so a flow costs a few; the caller limit
// leaves room for several users behind one address.
const CIMD_FETCH_LIMITS = { caller: 60, origin: 300, global: 1200 };

export async function allowCimdMetadataFetch(
  env: Env,
  request: Request,
  clientIdUrl: string,
  now = Date.now(),
): Promise<boolean> {
  let origin: string;
  try {
    origin = new URL(clientIdUrl).origin;
  } catch {
    return false;
  }
  const caller = request.headers.get("cf-connecting-ip")?.trim() || "no-ip";
  for (const [key, limit] of [
    [`cimd:caller:${caller}`, CIMD_FETCH_LIMITS.caller],
    [`cimd:origin:${origin}`, CIMD_FETCH_LIMITS.origin],
    ["cimd:global", CIMD_FETCH_LIMITS.global],
  ] as const) {
    let result: RateLimitResult;
    try {
      result = await checkSharedBucket(env, key, limit, now);
    } catch (error) {
      logLimiterFailure("failed_closed", "cimd_fetch", error);
      return false;
    }
    if (result.limited) {
      console.warn(
        JSON.stringify({ event: "openmemory.cimd_fetch_limited", key }),
      );
      return false;
    }
  }
  return true;
}

// Dynamic client registration is unauthenticated and writes OAuth client rows
// on every call, so it spends a budget per caller and in total, per minute. A
// client registers once per install, so the caller budget leaves room for a
// handful of installs behind one address (an office NAT, a CI runner) while
// keeping one anonymous caller far below the global per-IP request limit.
export const OAUTH_REGISTRATION_LIMITS = { caller: 10, global: 60 };

const OAUTH_REGISTRATION_PATH = "/api/auth/oauth2/register";

export function isOAuthClientRegistrationRequest(request: Request) {
  return (
    request.method === "POST" &&
    new URL(request.url).pathname === OAUTH_REGISTRATION_PATH
  );
}

/** `undefined` when the request is not a client registration. */
export async function checkOAuthRegistrationRateLimit(
  request: Request,
  env: Env,
  now = Date.now(),
  requestId?: string,
): Promise<RateLimitResult | undefined> {
  if (!isOAuthClientRegistrationRequest(request)) {
    return undefined;
  }

  const caller = request.headers.get("cf-connecting-ip")?.trim() || "no-ip";
  let result: RateLimitResult | undefined;
  for (const [key, limit] of [
    [`oauth-register:caller:${caller}`, OAUTH_REGISTRATION_LIMITS.caller],
    ["oauth-register:global", OAUTH_REGISTRATION_LIMITS.global],
  ] as const) {
    try {
      result = await checkSharedBucket(env, key, limit, now);
    } catch (error) {
      // Falling back to the isolate would multiply the shared budget by the
      // number of isolates, on a route anyone can call and that writes rows.
      logLimiterFailure(
        "failed_closed",
        "oauth_registration",
        error,
        requestId,
      );
      return rateLimitResult({
        enabled: true,
        limited: true,
        limit,
        remaining: 0,
        retryAfterSeconds: FAILED_CLOSED_RETRY_AFTER_SECONDS,
        scope: "global",
      });
    }
    if (result.limited) {
      console.warn(
        JSON.stringify({
          event: "openmemory.oauth_registration_limited",
          key,
        }),
      );
      return result;
    }
  }

  return result;
}

export function jsonResponse(
  body: unknown,
  init: Omit<ResponseInit, "headers"> & {
    headers?: Record<string, string>;
  } = {},
): Response {
  const headers = new Headers();
  for (const [key, value] of Object.entries(init.headers ?? {})) {
    headers.set(key, value);
  }
  headers.set("content-type", "application/json");

  return new Response(JSON.stringify(body), {
    ...init,
    headers,
  });
}

export function logRequest({
  durationMs,
  rateLimited,
  request,
  requestId,
  response,
}: RequestLogFields) {
  const url = new URL(request.url);
  const cf = request as Request & { cf?: { colo?: string } };
  console.info(
    JSON.stringify({
      event: "openmemory.request",
      requestId,
      method: request.method,
      path: url.pathname,
      status: response.status,
      durationMs,
      rateLimited,
      colo: cf.cf?.colo,
    }),
  );
}

function rateLimitResult({
  enabled,
  limited,
  limit,
  remaining,
  retryAfterSeconds,
  scope,
}: Omit<RateLimitResult, "headers">): RateLimitResult {
  return {
    enabled,
    headers: enabled
      ? {
          ...(limited ? { "retry-after": String(retryAfterSeconds) } : {}),
          "x-ratelimit-limit": String(limit),
          "x-ratelimit-remaining": String(remaining),
          "x-ratelimit-reset": String(retryAfterSeconds),
          "x-ratelimit-scope": scope,
        }
      : {},
    limit,
    limited,
    remaining,
    retryAfterSeconds,
    scope,
  };
}

function rateLimitKey(request: Request) {
  const connectingIp = request.headers.get("cf-connecting-ip")?.trim();
  return `global:${connectingIp || "no-ip"}`;
}

function cleanupExpiredBuckets(now: number) {
  if (buckets.size < 5_000) {
    return;
  }

  for (const [key, bucket] of buckets) {
    if (bucket.resetAt <= now) {
      buckets.delete(key);
    }
  }
}

function rateLimitOptions(request: Request, env: Env): RateLimitOptions {
  const limit = parsePositiveInteger(
    env.OPENMEMORY_RATE_LIMIT_PER_MINUTE,
    DEFAULT_RATE_LIMIT_PER_MINUTE,
    { allowZero: true },
  );

  return {
    enabled:
      request.method !== "OPTIONS" &&
      env.OPENMEMORY_RATE_LIMIT_ENABLED !== "false" &&
      limit > 0,
    limit,
  };
}
