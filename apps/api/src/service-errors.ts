/**
 * A dependency (D1, a queue) failed. Kept apart from authentication and quota
 * errors so an outage is never reported as a bad credential or a free plan.
 */
export class ServiceUnavailableError extends Error {
  readonly status = 503;

  constructor(
    readonly code: string,
    options?: { cause?: unknown },
  ) {
    super(code, options);
    this.name = "ServiceUnavailableError";
  }
}

/**
 * Message for logs and analytics. Drizzle puts the SQL text and its bound
 * values, such as session tokens, in the message, so use the cause instead.
 */
export function loggableErrorMessage(error: unknown): string {
  if (!(error instanceof Error)) return "unknown error";
  const cause =
    error.cause instanceof Error ? loggableErrorMessage(error.cause) : "";
  if (error.message.startsWith("Failed query:")) {
    return cause ? `database query failed: ${cause}` : "database query failed";
  }
  return error instanceof ServiceUnavailableError && cause
    ? `${error.message}: ${cause}`
    : error.message.trim() || "unknown error";
}
