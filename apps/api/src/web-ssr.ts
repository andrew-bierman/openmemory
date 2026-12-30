import type { Env } from "./env";
import { buildWebPageCsp } from "./web-csp";

/**
 * Real per-request TanStack Start SSR for the dashboard's HTML routes.
 *
 * Wrangler aliases `openmemory-web-ssr` to `apps/web/dist/server/server.js`
 * (see `alias` in the Wrangler configs). `scripts/ensure-web-assets.ts` writes a
 * stub there when the web app has not been built, and plain Bun tests cannot
 * resolve the alias at all, so a missing bundle falls back to static assets.
 */
type WebServer = {
  fetch(request: Request): Promise<Response> | Response;
};

const API_PATH =
  /^\/(?:api|v1|mcp|consent|device|\.well-known)(?:\/|$)|^\/(?:health(?:\/ready)?|login)$/;
const STATIC_FILE_PATH =
  /^\/(?:assets\/|favicon|_headers$)|\.(?:avif|css|gif|ico|jpe?g|js|json|map|mjs|png|svg|txt|webmanifest|webp|woff2?|xml)$/i;

const BASE_PAGE_SECURITY_HEADERS: ReadonlyArray<readonly [string, string]> = [
  ["referrer-policy", "strict-origin-when-cross-origin"],
  ["x-content-type-options", "nosniff"],
  ["x-frame-options", "DENY"],
];

let webServerPromise: Promise<WebServer | null> | undefined;

export function isWebPageRequest(request: Request, pathname: string) {
  return (
    (request.method === "GET" || request.method === "HEAD") &&
    !API_PATH.test(pathname) &&
    !STATIC_FILE_PATH.test(pathname)
  );
}

export async function renderWebPage(
  request: Request,
  env: Pick<Env, "ASSETS">,
): Promise<Response> {
  const server = await loadWebServer();
  const response = server
    ? await server.fetch(request)
    : env.ASSETS
      ? await env.ASSETS.fetch(request)
      : new Response("Not found", { status: 404 });
  const headers = new Headers(response.headers);
  for (const [key, value] of BASE_PAGE_SECURITY_HEADERS) {
    headers.set(key, value);
  }
  if (!headers.has("cache-control")) {
    headers.set("cache-control", "no-store");
  }
  if (request.method === "HEAD") {
    await response.body?.cancel();
    headers.set(
      "content-security-policy",
      await buildWebPageCsp("", request.url),
    );
    return new Response(null, {
      headers,
      status: response.status,
      statusText: response.statusText,
    });
  }
  const contentType = (headers.get("content-type") ?? "").toLowerCase();
  if (contentType.includes("text/html")) {
    const html = await response.text();
    headers.set(
      "content-security-policy",
      await buildWebPageCsp(html, request.url),
    );
    headers.delete("content-length");
    return new Response(html, {
      headers,
      status: response.status,
      statusText: response.statusText,
    });
  }
  headers.set(
    "content-security-policy",
    await buildWebPageCsp("", request.url),
  );
  return new Response(response.body, {
    headers,
    status: response.status,
    statusText: response.statusText,
  });
}

function loadWebServer() {
  webServerPromise ??= import("openmemory-web-ssr").then(
    (module): WebServer | null => {
      const server: unknown = module.default;
      return isWebServer(server) ? server : null;
    },
    (): WebServer | null => null,
  );
  return webServerPromise;
}

function isWebServer(value: unknown): value is WebServer {
  return (
    typeof value === "object" &&
    value !== null &&
    "fetch" in value &&
    typeof value.fetch === "function"
  );
}
