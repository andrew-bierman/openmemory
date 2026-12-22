import type { Env } from "./env";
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

export async function checkGlobalRateLimit(
  request: Request,
  env: Env,
  now = Date.now(),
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

  const id = env.MEMORY_GRAPHS.idFromName("__openmemory_global_rate_limiter");
  return env.MEMORY_GRAPHS.get(id).checkRateLimit({
    key: rateLimitKey(request),
    limit: options.limit,
    now,
  });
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
    const result = env.MEMORY_GRAPHS
      ? await env.MEMORY_GRAPHS.get(
          env.MEMORY_GRAPHS.idFromName("__openmemory_global_rate_limiter"),
        ).checkRateLimit({ key, limit, now })
      : checkIsolateBucket(key, limit, now);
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
    result = env.MEMORY_GRAPHS
      ? await env.MEMORY_GRAPHS.get(
          env.MEMORY_GRAPHS.idFromName("__openmemory_global_rate_limiter"),
        ).checkRateLimit({ key, limit, now })
      : checkIsolateBucket(key, limit, now);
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
