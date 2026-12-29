export class OpenMemoryApiError extends Error {
  public readonly code?: string;
  public readonly limitRequestUrl?: string;

  constructor(
    message: string,
    public readonly status: number,
    details?: { code?: string; limitRequestUrl?: string },
  ) {
    super(message);
    this.name = "OpenMemoryApiError";
    this.code = details?.code;
    this.limitRequestUrl = details?.limitRequestUrl;
  }
}

export function isOpenMemoryApiError(
  value: unknown,
): value is OpenMemoryApiError {
  return value instanceof OpenMemoryApiError;
}

export function isAsyncIterable(value: unknown) {
  return (
    typeof value === "object" && value !== null && Symbol.asyncIterator in value
  );
}

export function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

export function extractApiErrorDetails(error: unknown): {
  code?: string;
  limitRequestUrl?: string;
  message?: string;
} {
  if (!error || typeof error !== "object") {
    return {};
  }
  const record = error as Record<string, unknown>;
  const payload =
    record.value && typeof record.value === "object"
      ? (record.value as Record<string, unknown>)
      : record;
  return {
    code: nonEmptyString(payload.error),
    limitRequestUrl: nonEmptyString(payload.limitRequestUrl),
    message: nonEmptyString(payload.message),
  };
}

export function formatEdenError(error: unknown, status?: number) {
  if (!error) {
    return "OpenMemory API returned an empty response.";
  }

  if (typeof error === "string") {
    return error;
  }

  if (error instanceof Error) {
    // Eden's message is the reply body as a string, which says nothing when
    // the body is an object or a stream.
    return "value" in error && typeof error.value === "object"
      ? `OpenMemory API request failed (${status ?? "no status"}).`
      : error.message;
  }

  try {
    return JSON.stringify(error);
  } catch {
    return "OpenMemory API request failed.";
  }
}
