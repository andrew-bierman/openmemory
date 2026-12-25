import { constants, Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { hasSecret, safeText } from "./secrets";
import {
  type Candidate,
  compare,
  type Log,
  metadataFor,
  type SourcePlan,
  tagsFor,
} from "./shared";
import { normalizeCwd, redact } from "./threads";

type CountRow = { n: number };
type CommandRow = CountRow & { c: string };
type HostRow = CountRow & { h: string };

const historyPath = (home: string) =>
  join(home, ".local/share/atuin/history.db");

/** Runs `read` on Atuin's history without writing to it or beside it. */
function withHistory<T>(
  path: string,
  read: (db: Database, all: string, human: string) => T,
) {
  // Even a read-only connection creates -wal and -shm files next to a WAL
  // database. With no -wal there is nothing pending, so open it as immutable.
  const db = existsSync(`${path}-wal`)
    ? new Database(path, { readonly: true })
    : new Database(
        `${pathToFileURL(path).href}?immutable=1`,
        constants.SQLITE_OPEN_READONLY | constants.SQLITE_OPEN_URI,
      );
  try {
    const columns = new Set(
      db
        .query<{ name: string }, []>("pragma table_info(history)")
        .all()
        .map(({ name }) => name),
    );
    const all = columns.has("deleted_at") ? "deleted_at is null" : "1";
    // Atuin tags agent-run commands with author_kind 2; people have no kind.
    // Older versions have no such column.
    const human = columns.has("author_kind")
      ? `${all} and author_kind is null`
      : all;
    return read(db, all, human);
  } finally {
    db.close();
  }
}

export function collectShell(
  home: string,
  log: Log,
  write: (name: string, text: string) => void,
) {
  const path = historyPath(home);
  if (!existsSync(path)) return log("skip shell: no atuin history.db");
  let lines: string[];
  try {
    lines = withHistory(path, (db, all, human) => [
      "# hosts",
      ...db
        .query<HostRow, []>(
          `select hostname h, count(*) n from history where ${all} group by h order by n desc`,
        )
        .all()
        .map((r) => `${r.h}: ${r.n}`),
      "# most-used commands",
      ...db
        .query<CommandRow, []>(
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
    ]);
  } catch {
    return log("skip shell: atuin history.db could not be read");
  }
  write(
    "shell-habits.txt",
    lines.map(redact).filter(Boolean).join("\n") + "\n",
  );
  log("shell: wrote shell-habits.txt");
}

const ASSIGNMENTS =
  /^(?:[A-Za-z_]\w*=(?:"(?:\\.|[^"\\])*"|'[^']*'|\\.|[^\s"'\\])*\s+)+/;
const WRAPPER =
  /^(?:sudo|command|exec|time|nohup|env|builtin|noglob|nice(?:\s+-n\s+-?\d+)?)\s+/;
const PROGRAM = /^[A-Za-z][\w+.-]{0,30}$/;

/** The program a command line starts, or undefined when it isn't plainly one. */
export function programOf(command: string) {
  let rest = command.trim();
  for (let previous = ""; previous !== rest;) {
    previous = rest;
    rest = rest.replace(ASSIGNMENTS, "").replace(WRAPPER, "");
  }
  const word = rest.match(/^[^\s;|&()<>]+/)?.[0] ?? "";
  // Some keys contain slashes, so check before keeping only the last part.
  if (word.includes("/") && hasSecret(word)) return undefined;
  const name = word.replace(/^.*\//, "");
  return PROGRAM.test(name) ? name : undefined;
}

const BANDS = [10_000, 1_000, 100, 10];
const MAX_NAMES = 40;

/**
 * Names grouped by order of magnitude, alphabetical inside a group. Exact counts
 * and a ranking would change with every command typed; this text changes only
 * when a name first crosses 10, 100, 1,000 or 10,000. The floor rises until the
 * list fits, so no name is cut by its rank. It also keeps out one-off typos,
 * including a password typed at a prompt.
 */
export function describeUse(counts: Map<string, number>) {
  const atLeast = (floor: number) =>
    [...counts].filter(([, n]) => n >= floor).length;
  const floor =
    [...BANDS].reverse().find((band) => atLeast(band) <= MAX_NAMES) ??
    BANDS[0]!;
  return BANDS.filter((band) => band >= floor)
    .map((band, index) => {
      const names = [...counts]
        .filter(([, n]) => n >= band && (index === 0 || n < band * 10))
        .map(([name]) => name)
        .sort(compare)
        .slice(0, MAX_NAMES);
      return names.length
        ? `${band.toLocaleString("en-US")} or more commands: ${names.join(", ")}.`
        : "";
    })
    .filter(Boolean)
    .join(" ");
}

export function planShell(home: string): SourcePlan {
  const none = { candidates: [], redacted: 0 };
  const path = historyPath(home);
  if (!existsSync(path))
    return { ...none, unavailable: "no Atuin history database" };
  let history: {
    hosts: HostRow[];
    commands: CommandRow[];
    span: { first: string | null; last: string | null } | null;
  };
  try {
    history = withHistory(path, (db, all, human) => ({
      hosts: db
        .query<HostRow, []>(
          `select hostname h, count(*) n from history where ${all} group by h`,
        )
        .all(),
      commands: db
        .query<CommandRow, []>(
          `select command c, count(*) n from history where ${human} group by command`,
        )
        .all(),
      span: db
        .query<{ first: string | null; last: string | null }, []>(
          `select date(min(timestamp) / 1000000000, 'unixepoch') first, date(max(timestamp) / 1000000000, 'unixepoch') last from history where ${all}`,
        )
        .get(),
    }));
  } catch {
    return {
      ...none,
      unavailable: "the Atuin history database could not be read",
    };
  }
  const first = history.span?.first;
  const last = history.span?.last;
  if (!first || !last)
    return { ...none, unavailable: "the Atuin history is empty" };

  let redacted = 0;
  const tally = (rows: { name: string | undefined; n: number }[]) => {
    const counts = new Map<string, number>();
    for (const { name, n } of rows)
      if (name) counts.set(name, (counts.get(name) ?? 0) + n);
    for (const name of counts.keys())
      if (hasSecret(name)) {
        counts.delete(name);
        redacted++;
      }
    return describeUse(counts);
  };
  const hosts = tally(
    history.hosts.map(({ h, n }) => {
      // Atuin stores "host:user". A bare hex name is a container id.
      const host = String(h).split(":")[0] ?? "";
      const usable =
        /^[\w.-]{1,60}$/.test(host) && !/^[0-9a-f]{12}$/.test(host);
      return { name: usable ? host : undefined, n };
    }),
  );
  const programs = tally(
    history.commands.map(({ c, n }) => ({ name: programOf(String(c)), n })),
  );

  const candidates: Candidate[] = [];
  const add = (text: string) => {
    const content = safeText(text);
    if (content === undefined) return redacted++;
    candidates.push({
      date: last,
      item: {
        kind: "memory",
        type: "fact",
        content,
        tags: tagsFor("shell", "machine-setup"),
        // The start of the history: the end would move every day.
        metadata: metadataFor("shell", first),
      },
    });
  };
  if (hosts)
    add(
      `Machines in the user's shell history, recorded since ${first}, by number of commands run there. ${hosts}`,
    );
  if (programs)
    add(
      `Command-line programs the user runs most, from shell history recorded since ${first} without agent-run commands. ${programs}`,
    );
  return { candidates, redacted };
}
