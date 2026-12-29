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

/** Map `items` with at most `concurrency` in-flight promises, preserving order. */
export async function mapBoundedConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const cap = Number.isFinite(concurrency)
    ? Math.max(1, Math.trunc(concurrency))
    : 1;
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  const workerCount = Math.min(cap, items.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (nextIndex < items.length) {
        const index = nextIndex;
        nextIndex += 1;
        results[index] = await fn(items[index] as T);
      }
    }),
  );
  return results;
}
