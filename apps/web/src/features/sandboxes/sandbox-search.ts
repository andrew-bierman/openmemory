import { isValidSandboxId } from "@openmemory/core";

/** Search param that scopes every workspace route to one sandbox. */
export const SANDBOX_SEARCH_KEY = "sandbox";

export type SandboxSearch = {
  sandbox?: string;
};

/** Accepts only well-formed sandbox ids, so junk never reaches the API. */
export function parseSandboxParam(value: unknown): string | undefined {
  return typeof value === "string" && isValidSandboxId(value)
    ? value
    : undefined;
}

export function validateSandboxSearch(
  search: Record<string, unknown>,
): SandboxSearch {
  const sandbox = parseSandboxParam(search[SANDBOX_SEARCH_KEY]);
  return sandbox ? { sandbox } : {};
}
