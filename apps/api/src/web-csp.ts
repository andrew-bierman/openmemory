const INLINE_SCRIPT_TAG = /<script\b/i;
const INLINE_SCRIPT_PATTERN =
  /<script\b(?![^>]*\bsrc\s*=)[^>]*>([\s\S]*?)<\/script>/gi;

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const TEXT_ENCODER = new TextEncoder();
const MAX_CACHED_SCRIPT_CHARS = 8_192;
const MAX_HASH_CACHE_ENTRIES = 64;
const scriptHashCache = new Map<string, string>();

const REMOTE_CONNECT_SRC = "'self' https:";
const LOOPBACK_CONNECT_SRC =
  "'self' https: http://127.0.0.1:* http://localhost:*";

function assembleCsp(scriptSrc: string, connectSrc: string): string {
  return (
    `default-src 'self'; script-src ${scriptSrc}; ` +
    "style-src 'self' 'unsafe-inline'; " +
    "img-src 'self' data: blob:; " +
    "font-src 'self' data:; " +
    `connect-src ${connectSrc}; ` +
    "worker-src 'self' blob:; " +
    "object-src 'none'; " +
    "frame-ancestors 'none'; " +
    "base-uri 'self'; " +
    "form-action 'self'"
  );
}

const STATIC_CSP_REMOTE = assembleCsp("'self'", REMOTE_CONNECT_SRC);
const STATIC_CSP_LOOPBACK = assembleCsp("'self'", LOOPBACK_CONNECT_SRC);

function isLoopbackRequestUrl(requestUrl: string | undefined): boolean {
  if (!requestUrl) return false;
  try {
    return LOOPBACK_HOSTS.has(new URL(requestUrl).hostname.toLowerCase());
  } catch {
    return false;
  }
}

export function extractInlineScriptBodies(html: string): string[] {
  if (!html || !INLINE_SCRIPT_TAG.test(html)) {
    return [];
  }
  const bodies: string[] = [];
  for (const match of html.matchAll(INLINE_SCRIPT_PATTERN)) {
    const body = match[1] ?? "";
    if (body.length > 0) {
      bodies.push(body);
    }
  }
  return bodies;
}

async function sha256ScriptToken(value: string): Promise<string> {
  if (value.length <= MAX_CACHED_SCRIPT_CHARS) {
    const cached = scriptHashCache.get(value);
    if (cached !== undefined) {
      scriptHashCache.delete(value);
      scriptHashCache.set(value, cached);
      return cached;
    }
  }
  const digest = await crypto.subtle.digest(
    "SHA-256",
    TEXT_ENCODER.encode(value),
  );
  const bytes = new Uint8Array(digest);
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  const token = `'sha256-${btoa(binary)}'`;
  if (value.length <= MAX_CACHED_SCRIPT_CHARS) {
    if (scriptHashCache.size >= MAX_HASH_CACHE_ENTRIES) {
      const oldest = scriptHashCache.keys().next().value;
      if (oldest !== undefined) scriptHashCache.delete(oldest);
    }
    scriptHashCache.set(value, token);
  }
  return token;
}

/**
 * Build a strict dashboard CSP using per-response SHA-256 hashes for inline SSR
 * hydration scripts (never `'unsafe-inline'` or `'unsafe-eval'` in `script-src`).
 */
export async function buildWebPageCsp(
  html: string,
  requestUrl?: string,
): Promise<string> {
  const bodies = extractInlineScriptBodies(html);
  const loopback = isLoopbackRequestUrl(requestUrl);
  if (bodies.length === 0) {
    return loopback ? STATIC_CSP_LOOPBACK : STATIC_CSP_REMOTE;
  }
  const uniqueBodies = bodies.length > 1 ? [...new Set(bodies)] : bodies;
  const hashes = await Promise.all(uniqueBodies.map(sha256ScriptToken));
  const scriptSrc = `'self' ${hashes.join(" ")}`;
  return assembleCsp(
    scriptSrc,
    loopback ? LOOPBACK_CONNECT_SRC : REMOTE_CONNECT_SRC,
  );
}
