import type { RetryOptions } from "./types";

const DEFAULT_RETRY_BASE_DELAY_MS = 200;
const DEFAULT_RETRY_MAX_DELAY_MS = 5_000;
const DEFAULT_BATCH_CONCURRENCY = 6;
const MAX_BATCH_CONCURRENCY = 16;

const RETRYABLE_STATUSES = new Set([429, 502, 503, 504]);
const IDEMPOTENT_METHODS = new Set(["GET", "HEAD"]);

export function isRetryableStatus(status: number): boolean {
  return RETRYABLE_STATUSES.has(status);
}

/**
 * Parses an HTTP `Retry-After` header (delta-seconds or HTTP-date) into ms.
 */
export function parseRetryAfterMs(
  headerValue: string | null | undefined,
  nowMs = Date.now(),
): number | undefined {
  if (!headerValue) {
    return undefined;
  }
  const trimmed = headerValue.trim();
  if (!trimmed) {
    return undefined;
  }
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed);
    return Number.isFinite(seconds) && seconds >= 0
      ? Math.round(seconds * 1_000)
      : undefined;
  }
  // Every HTTP-date starts with a weekday name. Without this check Date.parse
  // reads values such as "-1" as a year and reports "retry now".
  const parsedDate = /^[a-z]/i.test(trimmed)
    ? Date.parse(trimmed)
    : Number.NaN;
  if (Number.isNaN(parsedDate)) {
    return undefined;
  }
  return Math.max(0, parsedDate - nowMs);
}

function createAbortError(signal: AbortSignal): Error {
  if (signal.reason instanceof Error) {
    return signal.reason;
  }
  const error = new Error("The operation was aborted.");
  error.name = "AbortError";
  return error;
}

export function sleepWithSignal(
  delayMs: number,
  signal?: AbortSignal,
): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(createAbortError(signal));
  }
  if (delayMs <= 0) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(createAbortError(signal as AbortSignal));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, delayMs);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function resolveRequestMethod(
  input: Parameters<typeof fetch>[0],
  init?: Parameters<typeof fetch>[1],
): string {
  if (typeof init?.method === "string" && init.method.trim()) {
    return init.method.trim().toUpperCase();
  }
  if (typeof input === "object" && input !== null && "method" in input) {
    const method = (input as Request).method;
    if (typeof method === "string" && method.trim()) {
      return method.trim().toUpperCase();
    }
  }
  return "GET";
}

function resolveSignal(
  input: Parameters<typeof fetch>[0],
  init?: Parameters<typeof fetch>[1],
): AbortSignal | undefined {
  if (init?.signal) {
    return init.signal;
  }
  if (typeof input === "object" && input !== null && "signal" in input) {
    return (input as Request).signal;
  }
  return undefined;
}

/**
 * Wraps a fetch implementation with opt-in bounded retries for idempotent
 * `GET`/`HEAD` requests hitting transient `429`/`502`/`503`/`504` responses or
 * network failures, honoring `Retry-After` and `AbortSignal`.
 */
export function createRetryingFetch(
  baseFetch: typeof fetch,
  retry?: RetryOptions,
): typeof fetch {
  const maxRetries =
    typeof retry?.maxRetries === "number" &&
    Number.isFinite(retry.maxRetries) &&
    retry.maxRetries > 0
      ? Math.min(Math.floor(retry.maxRetries), 5)
      : 0;
  if (maxRetries === 0) {
    return baseFetch;
  }

  const baseDelayMs =
    typeof retry?.baseDelayMs === "number" &&
    Number.isFinite(retry.baseDelayMs) &&
    retry.baseDelayMs >= 0
      ? retry.baseDelayMs
      : DEFAULT_RETRY_BASE_DELAY_MS;
  const maxDelayMs =
    typeof retry?.maxDelayMs === "number" &&
    Number.isFinite(retry.maxDelayMs) &&
    retry.maxDelayMs >= 0
      ? retry.maxDelayMs
      : DEFAULT_RETRY_MAX_DELAY_MS;

  const retryingFetch = async (
    input: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1],
  ): Promise<Response> => {
    const method = resolveRequestMethod(input, init);
    if (!IDEMPOTENT_METHODS.has(method)) {
      return baseFetch(input, init);
    }
    const signal = resolveSignal(input, init);
    for (let attempt = 0; ; attempt += 1) {
      try {
        const response = await baseFetch(input, init);
        if (attempt >= maxRetries || !isRetryableStatus(response.status)) {
          return response;
        }
        const retryAfterMs = parseRetryAfterMs(
          response.headers.get("retry-after"),
        );
        const backoffMs = Math.min(maxDelayMs, baseDelayMs * 2 ** attempt);
        const delayMs =
          retryAfterMs !== undefined
            ? Math.min(maxDelayMs, retryAfterMs)
            : backoffMs;
        // Release the failed response body before retrying.
        await response.body?.cancel?.().catch(() => undefined);
        await sleepWithSignal(delayMs, signal);
      } catch (error) {
        if (attempt >= maxRetries || signal?.aborted) {
          throw error;
        }
        const delayMs = Math.min(maxDelayMs, baseDelayMs * 2 ** attempt);
        await sleepWithSignal(delayMs, signal);
      }
    }
  };

  return Object.assign(retryingFetch, { preconnect: baseFetch.preconnect });
}

/**
 * Executes async work across `items` with bounded concurrency while preserving
 * input order and stopping new starts if `signal` aborts.
 */
export async function mapBoundedConcurrency<T, R>(
  items: readonly T[],
  concurrency: number | undefined,
  fn: (item: T, index: number) => Promise<R>,
  signal?: AbortSignal,
): Promise<R[]> {
  if (items.length === 0) {
    return [];
  }
  if (signal?.aborted) {
    throw createAbortError(signal);
  }
  const normalized =
    typeof concurrency === "number" &&
    Number.isFinite(concurrency) &&
    concurrency >= 1
      ? Math.min(Math.floor(concurrency), MAX_BATCH_CONCURRENCY)
      : DEFAULT_BATCH_CONCURRENCY;
  const workerCount = Math.min(normalized, items.length);
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  async function worker() {
    while (true) {
      if (signal?.aborted) {
        throw createAbortError(signal);
      }
      const index = nextIndex;
      if (index >= items.length) {
        return;
      }
      nextIndex += 1;
      results[index] = await fn(items[index] as T, index);
    }
  }

  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return results;
}
