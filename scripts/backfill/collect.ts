#!/usr/bin/env bun
/**
 * Collect local history into small, reviewable digests for an OpenMemory backfill.
 *
 *   bun scripts/backfill/collect.ts [--out ~/.cache/openmemory-backfill/digests] [--github <user>]
 *
 * Sources, each skipped when its tool is missing:
 * - Atuin agent threads (`atuin threads list`): one line per human-started session, grouped by theme.
 * - Atuin shell history (read-only SQLite): hosts, most-used commands, cwd hotspots. Secret-looking lines dropped.
 * - GitHub (`gh`): repo portfolio and merged PR titles grouped by repo.
 * - Agent instruction files (CLAUDE.md, AGENTS.md) listed in instructions.txt for the extractor to read.
 *
 * Nothing leaves the machine. Extraction and import are separate steps (see skills/openmemory-backfill).
 */
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const SECRET =
  /token|password|passwd|secret|api[_-]?key|bearer|ghp_|gho_|sk-[a-z0-9]|-p[A-Z0-9]|AKIA[0-9A-Z]/i;
const AUTOMATED =
  /conversation title generator|^\[(factory|city)\]|heartbeat|hook --claim|scratchpad\.md/i;
const SHARD_SIZE = 140;

export type ThreadRow = {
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
  return cwd
    .replace(/^\/(home|Users)\/[^/]+\//, "~/")
    .replace(/^\/Volumes\/[^/]+\//, "~/");
}

export function redact(line: string) {
  return SECRET.test(line) ? undefined : line;
}

/** Keep human-started sessions: drop empty prompts, automation boilerplate, and prompts repeated more than `maxRepeats` times. */
export function humanThreads(rows: ThreadRow[], maxRepeats = 3) {
  const prefix = (row: ThreadRow) => (row.preview ?? "").slice(0, 60);
  const counts = new Map<string, number>();
  for (const row of rows)
    counts.set(prefix(row), (counts.get(prefix(row)) ?? 0) + 1);
  return rows.filter((row) => {
    const preview = row.preview?.trim();
    return (
      preview &&
      (counts.get(prefix(row)) ?? 0) <= maxRepeats &&
      !AUTOMATED.test(preview.slice(0, 200))
    );
  });
}

export function groupThreads(
  rows: ThreadRow[],
  themes: Theme[] = DEFAULT_THEMES,
) {
  const groups = new Map<string, Record<string, string>[]>();
  for (const row of rows) {
    const cwd = normalizeCwd(row.cwd);
    const project = cwd
      .match(/^~\/Code\/([^/]+)/)?.[1]
      ?.replace(/([.-]worktrees?|-wt.*)$/, "");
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
    if (Object.values(entry).some((value) => SECRET.test(value))) continue;
    groups.set(name, [...(groups.get(name) ?? []), entry]);
  }
  // Fold tiny project groups into misc so each shard is worth an extractor.
  for (const [name, entries] of groups) {
    if (name.startsWith("project-") && entries.length < 15) {
      groups.set("misc", [...(groups.get("misc") ?? []), ...entries]);
      groups.delete(name);
    }
  }
  return groups;
}

function run(command: string[]) {
  const result = Bun.spawnSync(command, { stdout: "pipe", stderr: "ignore" });
  return result.exitCode === 0 ? result.stdout.toString() : undefined;
}

type CountRow = { n: number };
type GitHubRepo = {
  name: string;
  description: string | null;
  primaryLanguage: { name: string } | null;
  createdAt: string;
  pushedAt: string;
  isFork: boolean;
  isArchived: boolean;
  isPrivate: boolean;
  repositoryTopics: { name: string }[] | null;
};
type GitHubPr = {
  repository: { nameWithOwner: string };
  title: string;
  closedAt: string;
};

function collectThreads(out: string) {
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
  if (!raw) return console.log("skip threads: atuin threads unavailable");
  const rows = raw
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as ThreadRow);
  const kept = humanThreads(rows);
  for (const [name, entries] of groupThreads(kept)) {
    entries.sort((a, b) => a.date.localeCompare(b.date));
    for (let i = 0; i * SHARD_SIZE < entries.length; i++) {
      const shard = entries.slice(i * SHARD_SIZE, (i + 1) * SHARD_SIZE);
      writeFileSync(
        join(out, `threads-${name}-${String(i + 1).padStart(2, "0")}.jsonl`),
        shard.map((e) => JSON.stringify(e)).join("\n") + "\n",
      );
    }
  }
  console.log(
    `threads: kept ${kept.length} of ${rows.length} (automation and repeats dropped)`,
  );
}

function collectShell(out: string) {
  const path = join(homedir(), ".local/share/atuin/history.db");
  if (!existsSync(path)) return console.log("skip shell: no atuin history.db");
  const db = new Database(path, { readonly: true });
  // Atuin tags agent-run commands with author_kind 2; people have no kind.
  const human = "deleted_at is null and author_kind is null";
  const lines = [
    "# hosts",
    ...db
      .query<CountRow & { h: string }, []>(
        "select hostname h, count(*) n from history where deleted_at is null group by h order by n desc",
      )
      .all()
      .map((r) => `${r.h}: ${r.n}`),
    "# most-used commands",
    ...db
      .query<CountRow & { c: string }, []>(
        `select substr(command,1,160) c, count(*) n from history where ${human} group by command order by n desc limit 250`,
      )
      .all()
      .map((r) => `${r.n}x  ${r.c}`),
    "# cwd hotspots",
    ...db
      .query<CountRow & { cwd: string }, []>(
        `select cwd, count(*) n from history where ${human} group by cwd order by n desc limit 40`,
      )
      .all()
      .map((r) => `${r.n} ${normalizeCwd(r.cwd)}`),
  ];
  writeFileSync(
    join(out, "shell-habits.txt"),
    lines.map(redact).filter(Boolean).join("\n") + "\n",
  );
  console.log("shell: wrote shell-habits.txt");
}

function collectGitHub(out: string, user: string) {
  const repos = run([
    "gh",
    "repo",
    "list",
    user,
    "--limit",
    "1000",
    "--json",
    "name,description,primaryLanguage,createdAt,pushedAt,isFork,isArchived,isPrivate,repositoryTopics",
  ]);
  if (!repos)
    return console.log("skip github: gh unavailable or not logged in");
  const list = (JSON.parse(repos) as GitHubRepo[])
    .filter((r) => !r.isFork)
    .sort((a, b) => b.pushedAt.localeCompare(a.pushedAt));
  writeFileSync(
    join(out, "github-repos.txt"),
    list
      .map((r) =>
        [
          r.name,
          `created ${r.createdAt.slice(0, 10)}`,
          `pushed ${r.pushedAt.slice(0, 10)}`,
          r.primaryLanguage?.name ?? "",
          `${r.isArchived ? "archived " : ""}${r.isPrivate ? "private" : "public"}`,
          (r.repositoryTopics ?? []).map((t) => t.name).join(" "),
          (r.description ?? "").slice(0, 200),
        ].join(" | "),
      )
      .join("\n") + "\n",
  );
  const prs = JSON.parse(
    run([
      "gh",
      "search",
      "prs",
      "--author",
      user,
      "--merged",
      "--limit",
      "1000",
      "--json",
      "repository,title,closedAt",
    ]) ?? "[]",
  ) as GitHubPr[];
  const byRepo = new Map<string, string[]>();
  for (const pr of prs.sort((a, b) => b.closedAt.localeCompare(a.closedAt))) {
    const repo = pr.repository.nameWithOwner;
    byRepo.set(repo, [
      ...(byRepo.get(repo) ?? []),
      `- ${pr.closedAt.slice(0, 10)} ${pr.title.slice(0, 110)}`,
    ]);
  }
  const sections = [...byRepo]
    .sort((a, b) => b[1].length - a[1].length)
    .map(
      ([repo, titles]) =>
        `## ${repo} (${titles.length} merged PRs)\n${titles.slice(0, 40).join("\n")}`,
    );
  writeFileSync(join(out, "github-prs.txt"), sections.join("\n") + "\n");
  console.log(`github: ${list.length} repos, ${prs.length} merged PRs`);
}

function collectInstructions(out: string) {
  const home = homedir();
  const candidates = [
    ".claude/CLAUDE.md",
    ".codex/AGENTS.md",
    ".config/opencode/AGENTS.md",
    ".gemini/GEMINI.md",
  ].map((p) => join(home, p));
  const found = candidates.filter(existsSync);
  writeFileSync(join(out, "instructions.txt"), found.join("\n") + "\n");
  console.log(`instructions: ${found.length} files listed`);
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const flag = (name: string) => {
    const index = args.indexOf(name);
    return index >= 0 ? args[index + 1] : undefined;
  };
  const out =
    flag("--out") ?? join(homedir(), ".cache/openmemory-backfill/digests");
  mkdirSync(out, { recursive: true });
  collectThreads(out);
  collectShell(out);
  const user =
    flag("--github") ?? run(["gh", "api", "user", "--jq", ".login"])?.trim();
  if (user) collectGitHub(out, user);
  collectInstructions(out);
  console.log(`digests in ${out}`);
}
