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

// Exact-match POST write routes handled in O(1) before parameterized regexes.
const EXACT_POST_WRITE_ROUTES = new Set([
  "/v1/memories",
  "/v1/ingest",
  "/v1/sources",
  "/v1/sources/async",
  "/v1/conversations",
  "/v1/conversations/async",
  "/v1/graph/edges",
  "/v1/graph/edges/bulk",
  "/v1/snapshots",
  "/v1/exports",
  "/v1/dream/analyze",
]);

// Parameterized ordinary memory writes: what a user who granted `memory:write`
// agreed to. Everything else that is not a read needs the signed-in dashboard session.
const MEMORY_FEEDBACK_PATH = /^\/v1\/memories\/[^/]+\/feedback$/;
// The routes refuse a token when the run would rewrite memories.
const DREAM_RUN_MUTATION_PATH = /^\/v1\/dream\/runs\/[^/]+\/(?:apply|revert)$/;
const SINGLE_MEMORY_PATH = /^\/v1\/memories\/[^/]+$/;

// Admin surfaces managed from the dashboard. Closed to tokens even for GET:
// the plugin list holds webhook endpoints.
const SESSION_ONLY_PREFIX = /^\/v1\/(?:plugins|sandboxes)(?:\/|$)/;

function normalizePathname(pathname: string): string {
  let end = pathname.length;
  while (end > 0 && pathname.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  return end === 0 ? "/" : end === pathname.length ? pathname : pathname.slice(0, end);
}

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
  const path = normalizePathname(pathname);
  if (SESSION_ONLY_PREFIX.test(path)) return "session_only";
  if (verb === "GET" || verb === "HEAD") return "read";
  if (verb === "POST") {
    if (READ_ONLY_POSTS.has(path)) return "read";
    if (
      EXACT_POST_WRITE_ROUTES.has(path) ||
      MEMORY_FEEDBACK_PATH.test(path) ||
      DREAM_RUN_MUTATION_PATH.test(path)
    ) {
      return "write";
    }
    return "session_only";
  }
  if (verb === "PATCH" || verb === "DELETE") {
    return SINGLE_MEMORY_PATH.test(path) ? "write" : "session_only";
  }
  return "session_only";
}

/** Scopes the token must carry, or `undefined` when no token is enough. */
export function requiredV1BearerScopes(access: V1BearerAccess) {
  if (access === "session_only") return undefined;
  return access === "write" ? [V1_READ_SCOPE, V1_WRITE_SCOPE] : [V1_READ_SCOPE];
}
