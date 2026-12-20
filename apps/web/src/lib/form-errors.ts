/**
 * TanStack Form collects validator results per field: plain strings from
 * inline validators and `{ message }` issues from Standard Schema (zod)
 * validators. Returns the first readable message, if any.
 */
export function firstFieldError(errors: readonly unknown[]): string | null {
  for (const error of errors) {
    if (typeof error === "string" && error) {
      return error;
    }
    if (
      typeof error === "object" &&
      error !== null &&
      "message" in error &&
      typeof error.message === "string"
    ) {
      return error.message;
    }
  }
  return null;
}
