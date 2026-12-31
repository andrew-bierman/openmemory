/**
 * Turns a person's local history into digests to review (`collect`) or items to
 * upload (`planBackfill`). Nothing here sends anything anywhere.
 *
 * Sources, each skipped when its tool is missing:
 * - Atuin agent threads (`atuin threads list`): human-started sessions.
 * - Atuin shell history (read-only SQLite): hosts and most-used programs.
 * - GitHub (`gh`): repositories and merged pull request titles.
 * - Agent instruction files (CLAUDE.md, AGENTS.md, GEMINI.md).
 */
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { CliError, type IngestItem } from "../types";
import { collectGitHub, planGitHub } from "./github";
import { collectInstructions, planInstructions } from "./instructions";
import { hasSecret, redactEmails } from "./secrets";
import {
  BACKFILL_SOURCES,
  type BackfillSource,
  type CommandRunner,
  compare,
  dayOf,
  type SourcePlan,
} from "./shared";
import { collectShell, planShell } from "./shell";
import { collectThreads, planThreads } from "./threads";
import { planVault } from "./vault";

export { BACKFILL_SOURCES, type BackfillSource, type CommandRunner };
export {
  DEFAULT_THEMES,
  groupThreads,
  humanThreads,
  normalizeCwd,
  redact,
  type Theme,
  type ThreadRow,
} from "./threads";

function runCommand(command: string[]) {
  try {
    const result = Bun.spawnSync(command, { stdout: "pipe", stderr: "ignore" });
    return result.exitCode === 0 ? result.stdout.toString() : undefined;
  } catch {
    // The program isn't installed.
    return undefined;
  }
}

export { planVault } from "./vault";

export async function collect(options: {
  out: string;
  sources?: BackfillSource[];
  githubUser?: string;
  home?: string;
  run?: CommandRunner;
  log: (line: string) => void;
}): Promise<void> {
  const { out, log } = options;
  const home = options.home ?? homedir();
  const run = options.run ?? runCommand;
  const wanted = new Set(options.sources ?? BACKFILL_SOURCES);
  mkdirSync(out, { recursive: true, mode: 0o700 });
  const write = (name: string, text: string) => {
    const path = join(out, name);
    // `mode` only applies to a new file, so tighten an old one before filling it.
    if (existsSync(path)) chmodSync(path, 0o600);
    writeFileSync(path, text, { mode: 0o600 });
  };
  if (wanted.has("threads")) collectThreads(run, log, write);
  if (wanted.has("shell")) collectShell(home, log, write);
  if (wanted.has("github")) collectGitHub(run, options.githubUser, log, write);
  if (wanted.has("instructions")) collectInstructions(home, log, write);
}

/** The last check before an item can leave: no field, tag or title may hold a secret or an address. */
function isSafeValue(value: unknown): boolean {
  if (typeof value === "string") {
    return !hasSecret(value) && redactEmails(value) === value;
  }
  if (typeof value !== "object" || value === null) return true;
  if (Array.isArray(value)) {
    for (const entry of value) {
      if (!isSafeValue(entry)) return false;
    }
    return true;
  }
  for (const entry of Object.values(value)) {
    if (!isSafeValue(entry)) return false;
  }
  return true;
}

function isSafe(item: IngestItem) {
  return isSafeValue(item);
}

export async function planBackfill(options: {
  sources?: BackfillSource[];
  githubUser?: string;
  vault?: string;
  home?: string;
  since?: string;
  limit?: number;
  run?: CommandRunner;
  now?: number;
  log: (line: string) => void;
}): Promise<{
  items: IngestItem[];
  counts: Record<BackfillSource, number>;
  skipped: string[];
  redacted: number;
}> {
  const { since, limit, log } = options;
  if (since !== undefined && dayOf(since) !== since)
    throw new CliError(`Not a date (YYYY-MM-DD): ${since}`, 2);
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 0))
    throw new CliError(`Not a valid limit: ${limit}`, 2);
  const home = options.home ?? homedir();
  const run = options.run ?? runCommand;
  const now = options.now ?? Date.now();
  const planners: Record<BackfillSource, () => SourcePlan> = {
    threads: () => planThreads(run, log, now, since),
    shell: () => planShell(home),
    github: () => planGitHub(run, options.githubUser, log, now, since),
    instructions: () => planInstructions(home, log),
    vault: () => planVault(options.vault, log, since),
  };

  const wanted = new Set(options.sources ?? BACKFILL_SOURCES);
  const skipped: string[] = [];
  const counts = Object.fromEntries(
    BACKFILL_SOURCES.map((source) => [source, 0]),
  ) as Record<BackfillSource, number>;
  let redacted = 0;
  const found: {
    key: string;
    date: string;
    source: BackfillSource;
    item: IngestItem;
  }[] = [];
  const seen = new Set<string>();
  for (const source of BACKFILL_SOURCES) {
    if (!wanted.has(source)) continue;
    const plan = planners[source]();
    redacted += plan.redacted;
    if (plan.unavailable) skipped.push(`${source}: ${plan.unavailable}`);
    for (const { item, date } of plan.candidates) {
      if (!isSafe(item)) {
        redacted++;
        continue;
      }
      const key = JSON.stringify(item);
      if (seen.has(key)) continue;
      seen.add(key);
      found.push({ key, date, source, item });
    }
  }
  // Break ties on content, so the order never depends on what a tool printed first.
  found.sort((a, b) => compare(b.date, a.date) || compare(a.key, b.key));
  const kept = found.slice(0, limit);
  for (const { source } of kept) counts[source]++;
  return { items: kept.map(({ item }) => item), counts, skipped, redacted };
}
