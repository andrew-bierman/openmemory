import { CliError } from "../types";

/** The server refused this one item. Nothing was stored; others may still pass. */
export class RejectedError extends CliError {}

/** A write may or may not have been stored. See the policy in `api.ts`. */
export class UncertainError extends CliError {}

/**
 * The run cannot usefully continue now, but nothing is wrong with the items:
 * an exhausted quota, an unreachable server, an interrupt. This request stored
 * nothing, so the item stays pending for the next run.
 */
export class StopError extends CliError {}

/**
 * Makes server or file text safe to print on one line: drops control characters
 * (escape sequences) and bidirectional overrides, and bounds the length.
 */
export function printable(text: string, maxLength = 500): string {
  const clean = text
    .replace(/[\p{Cc}\u2028\u2029]+/gu, " ")
    .replace(/[\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, "")
    .trim();
  return clean.length > maxLength ? `${clean.slice(0, maxLength)}...` : clean;
}

export function errorText(error: unknown): string {
  return printable(error instanceof Error ? error.message : String(error));
}
