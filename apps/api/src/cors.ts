import type { Env } from "./env";
import {
  OPERATOR_LOCAL_EMAIL_HEADER,
  OPERATOR_SECRET_HEADER,
} from "./operator-admin";
import { isLocalHostname } from "./utils";

// Operator credentials travel in custom headers, so browsers must be allowed
// to send them on the preflighted /v1/operator/* requests.
const CORS_ALLOW_HEADERS = [
  "authorization",
  "content-type",
  "x-openmemory-user-id",
  "x-openmemory-sandbox",
  "x-openmemory-lens",
  OPERATOR_SECRET_HEADER,
  OPERATOR_LOCAL_EMAIL_HEADER,
  "cf-access-jwt-assertion",
  // Sent by browser MCP clients on every /mcp request after initialize.
  "mcp-protocol-version",
  "mcp-session-id",
  "last-event-id",
].join(", ");

// Response headers a cross-origin script may read. Without an entry here the
// browser hides the header, so a client could not back off on a 429 or quote
// the request id in a bug report.
const CORS_EXPOSE_HEADERS = [
  "x-total-count",
  "x-has-more",
  "x-openmemory-truncated",
  "x-openmemory-safety-snapshot",
  "x-openmemory-safety-snapshot-warning",
  "www-authenticate",
  "x-openmemory-request-id",
  "retry-after",
  "x-ratelimit-limit",
  "x-ratelimit-remaining",
  "x-ratelimit-reset",
  "x-ratelimit-scope",
  "mcp-session-id",
].join(", ");

function normalizeOrigin(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const parsed = new URL(value.trim());
    if (
      (parsed.protocol !== "https:" && parsed.protocol !== "http:") ||
      parsed.origin === "null"
    ) {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

function matchesConfiguredOrigins(raw: string | undefined, origin: string) {
  if (!raw) return false;
  let start = 0;
  while (start <= raw.length) {
    const comma = raw.indexOf(",", start);
    const end = comma === -1 ? raw.length : comma;
    const candidate = raw.slice(start, end);
    if (candidate && normalizeOrigin(candidate) === origin) {
      return true;
    }
    if (comma === -1) break;
    start = comma + 1;
  }
  return false;
}

function isAllowedCorsOrigin(
  requestUrl: URL,
  requestEnv: Env,
  origin: string,
): boolean {
  if (!origin || origin === "null") return false;
  if (origin === requestUrl.origin) return true;
  if (
    normalizeOrigin(requestEnv.BETTER_AUTH_URL) === origin ||
    normalizeOrigin(requestEnv.OPENMEMORY_BASE_URL) === origin ||
    matchesConfiguredOrigins(requestEnv.OPENMEMORY_CORS_ALLOWED_ORIGINS, origin)
  ) {
    return true;
  }

  if (isLocalHostname(requestUrl.hostname)) {
    try {
      const parsed = new URL(origin);
      return (
        (parsed.protocol === "http:" || parsed.protocol === "https:") &&
        parsed.origin === origin &&
        isLocalHostname(parsed.hostname)
      );
    } catch {
      return false;
    }
  }
  return false;
}

// Browser-based MCP clients on any origin read OAuth metadata, register, and
// exchange codes with these endpoints. None of them reads a cookie or session,
// so they answer any origin without credentials. Everything else under
// /api/auth (get-session, sign-in, consent) stays on the allowlist.
const PUBLIC_OAUTH_PREFIXES = [
  "/.well-known/oauth-authorization-server",
  "/.well-known/openid-configuration",
  "/.well-known/oauth-protected-resource",
];
const PUBLIC_OAUTH_PATHS = new Set([
  "/api/auth/oauth2/register",
  "/api/auth/oauth2/token",
  "/api/auth/jwks",
]);

function mayBePublicOAuthUrl(url: string): boolean {
  return url.includes("/.well-known/") || url.includes("/api/auth/");
}

export function isPublicOAuthPath(pathname: string) {
  return (
    PUBLIC_OAUTH_PATHS.has(pathname) ||
    PUBLIC_OAUTH_PREFIXES.some(
      (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
    )
  );
}

export function corsHeaders(request: Request, requestEnv: Env) {
  const headers = new Headers({ vary: "Origin" });
  const origin = request.headers.get("origin");
  let requestUrl: URL | undefined;
  const getRequestUrl = () => {
    requestUrl ??= new URL(request.url);
    return requestUrl;
  };
  const allowedOrigin = origin
    ? isAllowedCorsOrigin(getRequestUrl(), requestEnv, origin)
    : false;
  if (allowedOrigin && origin) {
    headers.set("access-control-allow-origin", origin);
    headers.set("access-control-allow-credentials", "true");
    headers.set("access-control-allow-headers", CORS_ALLOW_HEADERS);
    headers.set(
      "access-control-allow-methods",
      "GET, POST, PUT, PATCH, DELETE, OPTIONS",
    );
    headers.set("access-control-expose-headers", CORS_EXPOSE_HEADERS);
    return headers;
  }
  if (
    mayBePublicOAuthUrl(request.url) &&
    isPublicOAuthPath(getRequestUrl().pathname)
  ) {
    headers.set("access-control-allow-origin", "*");
    headers.set("access-control-allow-methods", "GET, POST, OPTIONS");
    headers.set(
      "access-control-allow-headers",
      "authorization, content-type, mcp-protocol-version",
    );
    // Better Auth 1.7.23 puts WWW-Authenticate in its own expose list; a
    // custom list has to keep it for browser clients reading challenges.
    headers.set("access-control-expose-headers", "www-authenticate");
    headers.set("access-control-max-age", "86400");
  }
  return headers;
}
