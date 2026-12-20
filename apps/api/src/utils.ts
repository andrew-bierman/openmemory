const AUTH_BASE_PATH = "/api/auth";

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function parsePositiveInteger(
  value: string | undefined,
  fallback: number,
  options: { allowZero?: boolean } = {},
): number {
  const trimmed = value?.trim();
  if (!trimmed) {
    return fallback;
  }

  const parsed = Number(trimmed);
  const min = options.allowZero ? 0 : 1;
  return Number.isFinite(parsed) && parsed >= min
    ? Math.trunc(parsed)
    : fallback;
}

export function resolveResourceBaseUrl(authBaseURL: string): string {
  return authBaseURL.endsWith(AUTH_BASE_PATH)
    ? authBaseURL.slice(0, -AUTH_BASE_PATH.length)
    : authBaseURL;
}

const LOCALHOST_SUBDOMAIN_PATTERN =
  /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*\.localhost$/;

export function isLocalHostname(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase();
  return (
    normalized === "localhost" ||
    normalized === "127.0.0.1" ||
    normalized === "::1" ||
    normalized === "[::1]" ||
    LOCALHOST_SUBDOMAIN_PATTERN.test(normalized)
  );
}
