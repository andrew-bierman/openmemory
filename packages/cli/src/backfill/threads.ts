import { oneLine, safeText, truncate } from "./secrets";
import {
  type Candidate,
  type CommandRunner,
  dayOf,
  isRecord,
  type Log,
  metadataFor,
  type SourcePlan,
  tagsFor,
} from "./shared";

const SECRET =
  /token|password|passwd|secret|api[_-]?key|bearer|ghp_|gho_|sk-[a-z0-9]|-p[A-Z0-9]|AKIA[0-9A-Z]/i;
const AUTOMATED =
  /conversation title generator|^\[(factory|city)\]|heartbeat|hook --claim|scratchpad\.md/i;
const HOME_PREFIX_RE = /^\/(home|Users)\/[^/]+\//;
const VOLUMES_PREFIX_RE = /^\/Volumes\/[^/]+\//;
const HOME_ONLY_RE = /^\/(home|Users)\/[^/]+\/?$/;
const PROJECT_RE = /^~\/Code\/([^/]+)/;
const WORKTREE_SUFFIX_RE = /([.-]worktrees?|-wt.*)$/;
const SHARD_SIZE = 140;
/** Each session is uploaded once, so wait until its last reply has settled. */
const SETTLE_MS = 24 * 60 * 60 * 1000;

export type ThreadRow = {
  atuin_id?: string;
  updated_at?: string;
  harness: string;
  cwd?: string;
  started_at: string;
  title?: string;
  preview?: string;
  last_reply?: string;
};

export type Theme = { name: string; pattern: RegExp };

export const DEFAULT_THEMES: Theme[] = [
  {
    name: "dotfiles-machine-setup",
    pattern:
      /dotfiles|\.claude|\.codex|\.config|mise|ssh|tailscale|install|atuin|zsh|terminal/i,
  },
  {
    name: "agents-automation",
    pattern: /agent|swarm|fleet|factory|workflow|orchestrat|beads|cron|loop/i,
  },
];

export function normalizeCwd(cwd = "") {
  return cwd.replace(HOME_PREFIX_RE, "~/").replace(VOLUMES_PREFIX_RE, "~/");
}

/** The digest filter: drops any line that mentions a credential at all. Uploads use ./secrets. */
export function redact(line: string) {
  return SECRET.test(line) ? undefined : line;
}

/** Keep human-started sessions: drop empty prompts, automation boilerplate, and prompts repeated more than `maxRepeats` times. */
export function humanThreads(rows: ThreadRow[], maxRepeats = 3) {
  const counts = new Map<string, number>();
  const prefixes: string[] = [];
  for (const row of rows) {
    const key = (row.preview ?? "").slice(0, 60);
    prefixes.push(key);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const kept: ThreadRow[] = [];
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i]!;
    const preview = row.preview?.trim();
    if (
      preview &&
      (counts.get(prefixes[i]!) ?? 0) <= maxRepeats &&
      !AUTOMATED.test(preview.slice(0, 200))
    ) {
      kept.push(row);
    }
  }
  return kept;
}

function projectOf(cwd: string) {
  return cwd.match(PROJECT_RE)?.[1]?.replace(WORKTREE_SUFFIX_RE, "");
}

export function groupThreads(
  rows: ThreadRow[],
  themes: Theme[] = DEFAULT_THEMES,
) {
  const groups = new Map<string, Record<string, string>[]>();
  for (const row of rows) {
    const cwd = normalizeCwd(row.cwd);
    const project = projectOf(cwd);
    const haystack = `${cwd} ${row.title ?? ""} ${(row.preview ?? "").slice(0, 400)}`;
    const name =
      themes.find((theme) => theme.pattern.test(haystack))?.name ??
      (project ? `project-${project}` : "misc");
    const entry = {
      date: row.started_at.slice(0, 10),
      harness: row.harness,
      cwd,
      title: (row.title ?? "").slice(0, 120),
      ask: (row.preview ?? "").slice(0, 500),
      outcome: (row.last_reply ?? "").slice(0, 300),
    };
    if (
      SECRET.test(entry.date) ||
      SECRET.test(entry.harness) ||
      SECRET.test(entry.cwd) ||
      SECRET.test(entry.title) ||
      SECRET.test(entry.ask) ||
      SECRET.test(entry.outcome)
    ) {
      continue;
    }
    let bucket = groups.get(name);
    if (!bucket) {
      bucket = [];
      groups.set(name, bucket);
    }
    bucket.push(entry);
  }
  // Fold tiny project groups into misc so each shard is worth an extractor.
  let misc = groups.get("misc");
  for (const [name, entries] of groups) {
    if (name.startsWith("project-") && entries.length < 15) {
      if (!misc) {
        misc = [];
        groups.set("misc", misc);
      }
      misc.push(...entries);
      groups.delete(name);
    }
  }
  return groups;
}

function parseRow(line: string): ThreadRow | undefined {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return;
  }
  if (!isRecord(value) || !dayOf(value.started_at)) return;
  if (typeof value.harness !== "string" || !value.harness.trim()) return;
  const optional = [value.cwd, value.title, value.preview, value.last_reply];
  if (optional.some((field) => field != null && typeof field !== "string"))
    return;
  const text = (field: unknown) =>
    typeof field === "string" ? field : undefined;
  return {
    harness: value.harness,
    started_at: value.started_at as string,
    atuin_id: text(value.atuin_id),
    updated_at: text(value.updated_at),
    cwd: text(value.cwd),
    title: text(value.title),
    preview: text(value.preview),
    last_reply: text(value.last_reply),
  };
}

function readThreads(run: CommandRunner, log: Log) {
  const raw = run([
    "atuin",
    "threads",
    "list",
    "--exclude-subagents",
    "--style",
    "ndjson",
    "--limit",
    "1000000",
  ]);
  if (!raw) return;
  const lines = raw.split("\n").filter((line) => line.trim());
  const rows = lines.map(parseRow).filter((row) => row !== undefined);
  if (rows.length < lines.length)
    log(`threads: skipped ${lines.length - rows.length} malformed rows`);
  return rows;
}

export function collectThreads(
  run: CommandRunner,
  log: Log,
  write: (name: string, text: string) => void,
) {
  const rows = readThreads(run, log);
  if (!rows) return log("skip threads: atuin threads unavailable");
  const kept = humanThreads(rows);
  for (const [name, entries] of groupThreads(kept)) {
    entries.sort((a, b) => (a.date ?? "").localeCompare(b.date ?? ""));
    for (let i = 0; i * SHARD_SIZE < entries.length; i++) {
      const shard = entries.slice(i * SHARD_SIZE, (i + 1) * SHARD_SIZE);
      write(
        `threads-${name}-${String(i + 1).padStart(2, "0")}.jsonl`,
        shard.map((e) => JSON.stringify(e)).join("\n") + "\n",
      );
    }
  }
  log(
    `threads: kept ${kept.length} of ${rows.length} (automation and repeats dropped)`,
  );
}

function toMemory(row: ThreadRow): Candidate | undefined {
  const date = row.started_at.slice(0, 10);
  // The home directory itself has no trailing slash for normalizeCwd to match.
  const home = (row.cwd ?? "").replace(HOME_ONLY_RE, "~");
  const safeHarness = safeText(row.harness);
  if (safeHarness === undefined) return;
  const safeCwd = safeText(normalizeCwd(home));
  if (safeCwd === undefined) return;
  const safeTitle = safeText(row.title ?? "");
  if (safeTitle === undefined) return;
  const safeAsk = safeText(row.preview ?? "");
  if (safeAsk === undefined) return;
  const safeOutcome = safeText(row.last_reply ?? "");
  if (safeOutcome === undefined) return;
  const short = (field: string, max: number) => truncate(oneLine(field), max);
  const harness = short(safeHarness, 40);
  const cwd = short(safeCwd, 200);
  const title = short(safeTitle, 120);
  const outcome = short(safeOutcome, 600);
  const project = projectOf(cwd);
  const content = [
    `On ${date}, the user started a ${harness} agent session${cwd ? ` in ${cwd}` : ""}${project ? ` (project ${project})` : ""}.`,
    title && `Session title: ${title}`,
    `The user asked: ${short(safeAsk, 900)}`,
    outcome
      ? `The agent's last reply: ${outcome}`
      : "No outcome was recorded for the session.",
  ];
  return {
    date: row.started_at,
    item: {
      kind: "memory",
      type: "episode",
      // Agents started together share a time and directory, so prefer the id.
      identity: `thread ${row.atuin_id ?? `${row.started_at} ${harness} ${cwd}`}`,
      content: content.filter(Boolean).join("\n"),
      tags: tagsFor("threads", project ?? "general"),
      metadata: metadataFor("threads", date, {
        harness,
        cwd: cwd || undefined,
        project,
      }),
    },
  };
}

export function planThreads(
  run: CommandRunner,
  log: Log,
  now: number,
  since?: string,
): SourcePlan {
  const rows = readThreads(run, log);
  if (!rows)
    return {
      candidates: [],
      redacted: 0,
      unavailable: "atuin is missing or has no agent threads",
    };
  // Filter by date last, so a prompt's repeat count doesn't depend on `since`.
  const kept = humanThreads(rows).filter(
    (row) =>
      (!since || row.started_at.slice(0, 10) >= since) &&
      !(Date.parse(row.updated_at ?? row.started_at) > now - SETTLE_MS),
  );
  const candidates = kept.map(toMemory).filter((item) => item !== undefined);
  return { candidates, redacted: kept.length - candidates.length };
}
