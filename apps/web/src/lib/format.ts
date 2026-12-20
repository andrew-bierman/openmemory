import { OpenMemoryApiError } from "@openmemory/client";

export function formatError(error: unknown) {
  if (error instanceof OpenMemoryApiError) {
    return `${error.status}: ${error.message}`;
  }

  return error instanceof Error ? error.message : "Unexpected error";
}

export function parseTags(value: string) {
  return value
    .split(",")
    .map((tag) => tag.trim())
    .filter(Boolean);
}

export function parseRedirectUris(value: string) {
  return value
    .split(/[\n,]/)
    .map((uri) => uri.trim())
    .filter(Boolean);
}
