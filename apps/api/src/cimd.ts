import { cimd } from "@better-auth/cimd";
import { isPublicRoutableHost } from "@better-auth/core/utils/host";
import type { ClientMetadataResourceFetch } from "@better-auth/oauth-provider";
import type { Env } from "./env";
import { allowCimdMetadataFetch } from "./operational-controls";

// OAuth Client ID Metadata Documents (draft-ietf-oauth-client-id-metadata-
// document, MCP authorization 2025-11-25). Any https client_id URL is accepted,
// so every fetch this module allows is a server-side request to an address an
// unauthenticated caller chose. Better Auth's cimd plugin already enforces the
// document rules: a 5 KB body cap, a 5 s timeout, no redirects, an exact
// client_id match, redirect_uris validated at authorization, cache-control
// bounds, and no cached failures. This module supplies what it cannot: the
// network boundary on Cloudflare Workers, and the request budget.

const FETCH_TIMEOUT_MS = 5_000;
const TRAILING_DOTS_PATTERN = /\.+$/;
const IPV4_LITERAL_PATTERN = /^[\d.]+$/;
const DEFAULT_FETCH_IMPL: typeof fetch = Object.assign(
  (input: RequestInfo | URL, init?: RequestInit) => fetch(input, init),
  { preconnect: () => {} },
);
// Names that never resolve on the public internet. Workers could not reach
// them anyway; refusing them keeps the intent explicit.
const INTERNAL_SUFFIXES = [
  ".local",
  ".localdomain",
  ".internal",
  ".home.arpa",
  ".lan",
  ".intranet",
  ".corp",
  ".private",
];

// Why a URL may not be fetched, or undefined when it may. This only reads the
// URL. The WHATWG parser has already folded decimal, octal and hex IPv4 forms
// and IPv4-mapped IPv6 into canonical addresses by the time we see them, and
// the classifier checks the RFC 6890 special-purpose ranges.
export function refuseCimdTarget(input: string | URL): string | undefined {
  let url: URL;
  if (input instanceof URL) {
    url = input;
  } else {
    try {
      url = new URL(input);
    } catch {
      return "not a valid URL";
    }
  }
  if (url.protocol !== "https:") return "only https URLs are fetched";
  if (url.username || url.password) return "URL must not contain credentials";
  if (url.port) return "only the default https port is fetched";
  const host = url.hostname.toLowerCase().replace(TRAILING_DOTS_PATTERN, "");
  if (!host) return "URL has no host";
  if (!isPublicRoutableHost(host))
    return "host is not a public routable address";
  const isLiteral = host.startsWith("[") || IPV4_LITERAL_PATTERN.test(host);
  if (
    !isLiteral &&
    (!host.includes(".") ||
      INTERNAL_SUFFIXES.some((suffix) => host.endsWith(suffix)))
  )
    return "host is not a public name";
  return undefined;
}

function refused(reason: string, code: string) {
  return Object.assign(new TypeError(`CIMD fetch refused: ${reason}`), {
    code,
  });
}

// The cimd plugin asks its transport to resolve DNS once, pin the connection
// to the approved address, and refuse redirects. A Worker cannot do the first
// two: fetch() resolves and connects inside the runtime, so no address is
// visible to pin. What it can do is judge the URL before the request and refuse
// every redirect. Whether the runtime will connect to private space is the
// platform's rule, see docs/mcp.md.
export function createWorkersCimdFetch(
  fetchImpl: typeof fetch = DEFAULT_FETCH_IMPL,
): ClientMetadataResourceFetch {
  return async (input, init) => {
    const rawMethod = init?.method;
    const method =
      rawMethod === undefined || rawMethod === "GET"
        ? "GET"
        : rawMethod === "HEAD"
          ? "HEAD"
          : rawMethod.toUpperCase();
    if (method !== "GET" && method !== "HEAD")
      throw refused("only GET and HEAD", "ERR_CIMD_METHOD");
    const target: string | URL =
      typeof input === "string" || input instanceof URL ? input : input.url;
    const reason = refuseCimdTarget(target);
    if (reason) throw refused(reason, "ERR_CIMD_TARGET");
    const href = target instanceof URL ? target.href : target;
    const timeout = AbortSignal.timeout(FETCH_TIMEOUT_MS);
    const response = await fetchImpl(href, {
      method,
      headers: init?.headers,
      redirect: "manual",
      signal: init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout,
    });
    // "manual" hands a redirect back instead of following it. A document may
    // not live at a different URL than its client_id, so it ends here.
    if (
      response.redirected ||
      (response.status >= 300 && response.status < 400)
    ) {
      await response.body?.cancel();
      throw refused("redirects are not followed", "ERR_CIMD_REDIRECT");
    }
    return response;
  };
}

export type CimdTransport = ClientMetadataResourceFetch;

const DEFAULT_WORKERS_CIMD_FETCH = createWorkersCimdFetch();

// `request` is the one that triggered discovery. It names who to rate-limit.
export function openMemoryCimd(
  env: Env,
  request: Request,
  transport: CimdTransport = DEFAULT_WORKERS_CIMD_FETCH,
) {
  return cimd({
    fetchClientMetadataResource: transport,
    // Requires client_name and redirect_uris, as MCP does.
    metadataProfile: "mcp-2026-07-28",
    // The ceiling on cache freshness; a shorter Cache-Control wins.
    metadataRevalidationInterval: "30m",
    isMetadataDocumentUrlAllowed: (clientIdUrl) =>
      allowCimdMetadataFetch(env, request, clientIdUrl),
  });
}
