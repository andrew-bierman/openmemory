export type V1BearerAccess = "read" | "write" | "session_only";

export const V1_READ_SCOPE = "memory:read";
export const V1_WRITE_SCOPE = "memory:write";

// POST routes that answer a question without changing the graph.
const READ_ONLY_POSTS = new Set([
  "/v1/search",
  "/v1/recall",
  "/v1/context",
  "/v1/imports/preview",
]);

// Ordinary memory writes: what a user who granted `memory:write` agreed to.
// Everything else that is not a read needs the signed-in dashboard session.
const WRITE_ROUTES: ReadonlyArray<readonly [method: string, path: RegExp]> = [
  ["POST", /^\/v1\/memories$/],
  ["POST", /^\/v1\/ingest$/],
  ["POST", /^\/v1\/sources(?:\/async)?$/],
  ["POST", /^\/v1\/conversations(?:\/async)?$/],
  ["PATCH", /^\/v1\/memories\/[^/]+$/],
  ["DELETE", /^\/v1\/memories\/[^/]+$/],
  ["POST", /^\/v1\/memories\/[^/]+\/feedback$/],
  ["POST", /^\/v1\/graph\/edges(?:\/bulk)?$/],
  ["POST", /^\/v1\/snapshots$/],
  ["POST", /^\/v1\/exports$/],
  ["POST", /^\/v1\/dream\/analyze$/],
  // The routes refuse a token when the run would rewrite memories.
  ["POST", /^\/v1\/dream\/runs\/[^/]+\/(?:apply|revert)$/],
];

// Admin surfaces managed from the dashboard. Closed to tokens even for GET:
// the plugin list holds webhook endpoints.
const SESSION_ONLY_PREFIX = /^\/v1\/(?:plugins|sandboxes)(?:\/|$)/;

/**
 * What an OAuth bearer token needs to call a `/v1` tenant route. Fails closed:
 * a route added later is `session_only` until it is listed here, so
 * `memory:write` never grows into tenant administration (purge, import,
 * restore, sandboxes, plugins) by accident.
 */
export function classifyV1BearerAccess(
  method: string,
  pathname: string,
): V1BearerAccess {
  const verb = method.toUpperCase();
  const path = pathname.replace(/\/+$/, "") || "/";
  if (SESSION_ONLY_PREFIX.test(path)) return "session_only";
  if (verb === "GET" || verb === "HEAD") return "read";
  if (verb === "POST" && READ_ONLY_POSTS.has(path)) return "read";
  return WRITE_ROUTES.some(
    ([routeMethod, pattern]) => routeMethod === verb && pattern.test(path),
  )
    ? "write"
    : "session_only";
}

/** Scopes the token must carry, or `undefined` when no token is enough. */
export function requiredV1BearerScopes(access: V1BearerAccess) {
  if (access === "session_only") return undefined;
  return access === "write" ? [V1_READ_SCOPE, V1_WRITE_SCOPE] : [V1_READ_SCOPE];
}
