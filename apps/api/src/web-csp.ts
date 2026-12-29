const INLINE_SCRIPT_PATTERN =
  /<script\b(?![^>]*\bsrc\s*=)[^>]*>([\s\S]*?)<\/script>/gi;

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

function isLoopbackRequestUrl(requestUrl: string | undefined): boolean {
  if (!requestUrl) return false;
  try {
    return LOOPBACK_HOSTS.has(new URL(requestUrl).hostname.toLowerCase());
  } catch {
    return false;
  }
}

export function extractInlineScriptBodies(html: string): string[] {
  const bodies: string[] = [];
  for (const match of html.matchAll(INLINE_SCRIPT_PATTERN)) {
    const body = match[1] ?? "";
    if (body.length > 0) {
      bodies.push(body);
    }
  }
  return bodies;
}

async function sha256Base64(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  let binary = "";
  for (const byte of new Uint8Array(digest)) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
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
  const hashes = await Promise.all(
    bodies.map(async (body) => `'sha256-${await sha256Base64(body)}'`),
  );
  const scriptSrc = ["'self'", ...new Set(hashes)].join(" ");
  const connectSrc = isLoopbackRequestUrl(requestUrl)
    ? "'self' https: http://127.0.0.1:* http://localhost:* http://[::1]:*"
    : "'self' https:";
  return [
    "default-src 'self'",
    `script-src ${scriptSrc}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src ${connectSrc}`,
    "worker-src 'self' blob:",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join("; ");
}
