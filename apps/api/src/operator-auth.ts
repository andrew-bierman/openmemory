import { isLocalDevelopmentRequest } from "./auth";
import type { Env } from "./env";
import {
  assertWorkspaceRequestOrigin,
  WorkspaceAccessError,
} from "./workspace-access";

export type OperatorAuthMethod =
  | "cloudflare_access"
  | "operator_secret"
  | "local_dev";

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
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;
const BEARER_TOKEN_PATTERN = /^Bearer\s+(.+)$/i;
const JWKS_TTL_MS = 10 * 60_000;
const JWKS_UNKNOWN_KID_REFRESH_MIN_MS = 30_000;
const JWKS_FETCH_TIMEOUT_MS = 5_000;
const MAX_JWKS_CACHE_ENTRIES = 16;
const NBF_SKEW_SECONDS = 30;
const MAX_JWT_LENGTH = 16_384;

const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder();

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
  const match = authorization?.match(BEARER_TOKEN_PATTERN);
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
  const [left, right] = await Promise.all([
    crypto.subtle.digest("SHA-256", TEXT_ENCODER.encode(a)),
    crypto.subtle.digest("SHA-256", TEXT_ENCODER.encode(b)),
  ]);
  const subtle = crypto.subtle as SubtleCrypto & {
    timingSafeEqual?: (a: ArrayBuffer, b: ArrayBuffer) => boolean;
  };
  if (typeof subtle.timingSafeEqual === "function")
    return subtle.timingSafeEqual(left, right);
  const x = new Uint8Array(left);
  const y = new Uint8Array(right);
  let diff = 0;
  for (let i = 0; i < x.length; i += 1) diff |= x[i] ^ y[i];
  return diff === 0;
}

// ---------------------------------------------------------------------------
// Cloudflare Access JWT (RS256 via WebCrypto)
// ---------------------------------------------------------------------------

type JwksCacheEntry = { keys: Map<string, CryptoKey>; fetchedAt: number };
type JwksInFlightEntry = {
  fetchFn: typeof fetch;
  promise: Promise<Map<string, CryptoKey>>;
};

const jwksCache = new Map<string, JwksCacheEntry>();
const jwksInFlight = new Map<string, JwksInFlightEntry>();

export function clearOperatorJwksCache() {
  jwksCache.clear();
  jwksInFlight.clear();
}

function cacheJwksEntry(teamDomain: string, entry: JwksCacheEntry) {
  jwksCache.delete(teamDomain);
  if (jwksCache.size >= MAX_JWKS_CACHE_ENTRIES) {
    const oldestKey = jwksCache.keys().next().value;
    if (oldestKey !== undefined) jwksCache.delete(oldestKey);
  }
  jwksCache.set(teamDomain, entry);
}

type JwtVerification =
  | { ok: true; email: string }
  | { ok: false; result: OperatorAuthResult };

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
    TEXT_ENCODER.encode(`${encodedHeader}.${encodedPayload}`),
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
    if (key || now - cached.fetchedAt < JWKS_UNKNOWN_KID_REFRESH_MIN_MS) {
      // Touch entry for LRU ordering.
      cacheJwksEntry(teamDomain, cached);
      return key;
    }
  }
  const fetchFn = options.fetchFn ?? fetch;
  const inFlight = jwksInFlight.get(teamDomain);
  if (inFlight && inFlight.fetchFn === fetchFn) {
    const keys = await inFlight.promise;
    return keys.get(kid);
  }
  const promise = fetchJwks(teamDomain, fetchFn);
  const entry: JwksInFlightEntry = { fetchFn, promise };
  jwksInFlight.set(teamDomain, entry);
  try {
    const keys = await promise;
    if (jwksInFlight.get(teamDomain) === entry) {
      cacheJwksEntry(teamDomain, { keys, fetchedAt: now });
    }
    return keys.get(kid);
  } finally {
    if (jwksInFlight.get(teamDomain) === entry) {
      jwksInFlight.delete(teamDomain);
    }
  }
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
  const candidates: Array<{ kid: string; n?: string; e?: string }> = [];
  for (const jwk of Array.isArray(body.keys) ? body.keys : []) {
    if (
      !jwk ||
      typeof jwk !== "object" ||
      (jwk as JsonWebKey).kty !== "RSA" ||
      typeof (jwk as { kid?: unknown }).kid !== "string"
    )
      continue;
    const { kid, alg, use, n, e } = jwk as JsonWebKey & {
      kid: string;
      alg?: string;
      use?: string;
    };
    if ((alg && alg !== "RS256") || (use && use !== "sig")) continue;
    candidates.push({ kid, n, e });
  }
  const imported = await Promise.all(
    candidates.map(async ({ kid, n, e }) => {
      try {
        const key = await crypto.subtle.importKey(
          "jwk",
          { kty: "RSA", n, e, alg: "RS256", ext: true },
          { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
          false,
          ["verify"],
        );
        return [kid, key] as const;
      } catch {
        // Skip malformed keys; other keys in the set may still be valid.
        return undefined;
      }
    }),
  );
  const keys = new Map<string, CryptoKey>();
  for (const item of imported) {
    if (item) keys.set(item[0], item[1]);
  }
  // Never cache an empty key set: it would reject every token until the TTL.
  if (keys.size === 0) throw new Error("jwks_empty");
  return keys;
}

function decodeBase64Url(segment: string): Uint8Array<ArrayBuffer> | undefined {
  if (!BASE64URL_PATTERN.test(segment)) return undefined;
  try {
    const base64 = segment.replace(/-/g, "+").replace(/_/g, "/");
    const binary = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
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
    const value: unknown = JSON.parse(TEXT_DECODER.decode(bytes));
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}
