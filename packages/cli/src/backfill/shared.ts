import type { IngestItem } from "../types";

export const BACKFILL_SOURCES = [
  "threads",
  "shell",
  "github",
  "instructions",
  "vault",
] as const;
export type BackfillSource = (typeof BACKFILL_SOURCES)[number];

/** Runs a fixed argv and returns its stdout, or undefined when it can't. */
export type CommandRunner = (command: string[]) => string | undefined;

export type Log = (line: string) => void;

/** An item plus the date `limit` orders by, which need not be uploaded. */
export type Candidate = { item: IngestItem; date: string };

/** What one source contributes. `unavailable` says why it has nothing to read. */
export type SourcePlan = {
  candidates: Candidate[];
  redacted: number;
  unavailable?: string;
};

export function tagsFor(source: BackfillSource, project: string) {
  return ["backfill", `backfill:${source}`, `project:${project}`.slice(0, 80)];
}

export function metadataFor(
  source: BackfillSource,
  observedAt: string,
  extra: Record<string, string | undefined> = {},
) {
  return {
    source: "backfill",
    collector: source,
    observed_at: observedAt,
    ...Object.fromEntries(
      Object.entries(extra).filter(([, value]) => value !== undefined),
    ),
  };
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The calendar day of an ISO timestamp, or undefined when it isn't one. */
export function dayOf(value: unknown) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}/.test(value)) return;
  const day = value.slice(0, 10);
  const parsed = new Date(`${day}T00:00:00Z`);
  // Date rolls 2026-02-30 over to March, so compare after the round trip.
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(day)
    ? day
    : undefined;
}

/** Plain code-unit order: locale collation differs between machines. */
export function compare(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function groupBy<T>(values: T[], keyOf: (value: T) => string) {
  const groups = new Map<string, T[]>();
  for (const value of values) {
    const group = groups.get(keyOf(value));
    if (group) group.push(value);
    else groups.set(keyOf(value), [value]);
  }
  return groups;
}
