import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { hostname } from "node:os";
import { dirname, join, resolve } from "node:path";
import { CliError, type Runtime } from "../types";
import { printable } from "./errors";
import { isJsonl } from "./items";

/*
 * Format, one entry per line, append-only during a run:
 *
 *   #server=<base url>   the entries below belong to this server
 *   <key>                stored, id unknown (written by old versions)
 *   <key> <id> [<id>..]  stored
 *   <key> ?              may have been stored, see api.ts
 *
 * Entries above the first #server line belong to that first server, or to the
 * current one while there is none, and always to Main: they predate sandboxes.
 * A server name may end in #<account> and #sandbox=<id>. `parseState` in scripts/memory-import.ts
 * reads a #server line as one more key without an id, which it ignores.
 */
const SERVER_PREFIX = "#server=";
const UNCERTAIN = "?";
const KEY = /^(?:src_)?[0-9a-f]{32}$/;
const WHITESPACE_RE = /\s/;
const SPLIT_WHITESPACE_RE = /\s+/;
const TRAILING_SLASHES_RE = /\/+$/;
const ALL_WHITESPACE_RE = /\s/g;
const ABANDONED_GUARD_MS = 10_000;
const SANDBOX_SUFFIX = /#sandbox=[a-z0-9]+$/;

export type LedgerEntry = {
  key: string;
  ids: string[];
  /** Whether everything stored for this key is in `ids` is unknown. */
  uncertain: boolean;
};

export type LedgerView = {
  entries: Map<string, LedgerEntry>;
  /** Entries exist and no line says which server they belong to. */
  serverUnknown: boolean;
};

export function serverName(baseUrl: string) {
  const trimmed = URL.canParse(baseUrl) ? new URL(baseUrl).href : baseUrl;
  return trimmed
    .replace(TRAILING_SLASHES_RE, "")
    .replace(ALL_WHITESPACE_RE, "%20");
}

export function defaultLedgerPath(paths: string[], runtime: Runtime): string {
  const [first] = paths;
  if (paths.length === 1 && first && isJsonl(first)) return `${first}.imported`;
  const absolute = paths.map((path) => (path === "-" ? path : resolve(path)));
  const name = createHash("sha256")
    .update(
      JSON.stringify([
        serverName(runtime.baseUrl),
        ...[...new Set(absolute)].sort(),
      ]),
    )
    .digest("hex")
    .slice(0, 32);
  return join(runtime.configDir, "ledgers", `${name}.imported`);
}

function guarded<T>(path: string, action: () => T): T {
  try {
    return action();
  } catch (error) {
    if (error instanceof CliError) throw error;
    const { code, message } = error as NodeJS.ErrnoException;
    throw new CliError(
      `Cannot use the ledger ${printable(path)}: ${code ?? printable(message)}`,
    );
  }
}

const readIfPresent = (path: string) =>
  existsSync(path) ? readFileSync(path, "utf8") : "";

/** A last line without its newline was cut short, so ids may be missing. */
const TORN_SUFFIX = ` ${UNCERTAIN}\n`;
const isTorn = (text: string) => text !== "" && !text.endsWith("\n");

function readEntries(path: string) {
  const text = readIfPresent(path);
  return isTorn(text) ? text + TORN_SUFFIX : text;
}

function parseServerMarker(line: string): string | undefined {
  return line.startsWith(SERVER_PREFIX) && !WHITESPACE_RE.test(line)
    ? line.slice(SERVER_PREFIX.length)
    : undefined;
}

function findFirstServerMarker(rawLines: string[]): string | undefined {
  for (const rawLine of rawLines) {
    const line = rawLine.trim();
    if (line.length === 0) continue;
    const server = parseServerMarker(line);
    if (server !== undefined) return server;
  }
  return undefined;
}

function findLastServerMarker(text: string): string | undefined {
  const rawLines = text.split("\n");
  for (let i = rawLines.length - 1; i >= 0; i -= 1) {
    const line = rawLines[i]!.trim();
    if (line.length === 0) continue;
    const server = parseServerMarker(line);
    if (server !== undefined) return server;
  }
  return undefined;
}

/** Each line with the server it belongs to. */
function ownedLines(text: string, current: string) {
  const rawLines = text.split("\n");
  const first = findFirstServerMarker(rawLines);
  let owner = serverName((first ?? current).replace(SANDBOX_SUFFIX, ""));
  const lines: Array<{ line: string; owner: string; isMarker: boolean }> = [];
  for (const rawLine of rawLines) {
    const line = rawLine.trim();
    if (line.length === 0) continue;
    const server = parseServerMarker(line);
    if (server !== undefined) owner = server;
    lines.push({ line, owner, isMarker: server !== undefined });
  }
  return { recorded: first !== undefined, lines };
}

function parse(text: string, server: string): LedgerView {
  const entries = new Map<string, LedgerEntry>();
  if (!text) return { entries, serverUnknown: false };
  const rawLines = text.split("\n");
  const first = findFirstServerMarker(rawLines);
  const recorded = first !== undefined;
  let owner = serverName((first ?? server).replace(SANDBOX_SUFFIX, ""));
  const idSets = new Map<string, Set<string>>();

  for (const rawLine of rawLines) {
    const line = rawLine.trim();
    if (line.length === 0) continue;
    const markerServer = parseServerMarker(line);
    if (markerServer !== undefined) {
      owner = markerServer;
      continue;
    }
    if (owner !== server) continue;
    const parts = line.split(SPLIT_WHITESPACE_RE);
    const key = parts[0] ?? "";
    // A line torn inside its key matches nothing and is left alone.
    if (!KEY.test(key)) continue;
    let entry = entries.get(key);
    let seenIds = idSets.get(key);
    if (!entry) {
      entry = { key, ids: [], uncertain: false };
      entries.set(key, entry);
      seenIds = new Set<string>();
      idSets.set(key, seenIds);
    }
    for (let j = 1; j < parts.length; j += 1) {
      const value = parts[j]!;
      if (value === UNCERTAIN) {
        entry.uncertain = true;
      } else if (seenIds && !seenIds.has(value)) {
        seenIds.add(value);
        entry.ids.push(value);
      }
    }
  }
  return { entries, serverUnknown: entries.size > 0 && !recorded };
}

/** Reads without locking or writing, for dry runs. */
export function readLedger(path: string, baseUrl: string): LedgerView {
  return guarded(path, () => parse(readEntries(path), serverName(baseUrl)));
}

type LockHolder = { pid: number; host: string; server: string };
const heldHere = new Set<string>();

function parseLock(text: string) {
  const [first = "", ...journal] = text.split("\n");
  let holder: LockHolder | undefined;
  try {
    holder = JSON.parse(first) as LockHolder;
  } catch {
    // Its owner died between creating and filling the file, or is about to.
  }
  const inFlight = new Set<string>();
  for (const line of journal) {
    const key = line.slice(1);
    if (!KEY.test(key)) continue;
    if (line.startsWith("+")) inFlight.add(key);
    else inFlight.delete(key);
  }
  return { holder, inFlight };
}

function isStale(lockPath: string, holder: LockHolder | undefined) {
  if (!holder) {
    return Date.now() - statSync(lockPath).mtimeMs > ABANDONED_GUARD_MS;
  }
  // A process on another machine cannot be checked.
  if (holder.host !== hostname()) return false;
  // Same pid but not ours: reused, as in a restarted container.
  if (holder.pid === process.pid) return !heldHere.has(lockPath);
  try {
    process.kill(holder.pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}

function openExclusive(path: string): number | undefined {
  try {
    return openSync(path, "wx", 0o600);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return undefined;
    throw error;
  }
}

function busy(lockPath: string, holder?: LockHolder): never {
  throw new CliError(
    `Another run is using this ledger${holder ? ` (process ${holder.pid} on ${printable(String(holder.host))})` : ""}. If none is, delete ${printable(lockPath)} and try again.`,
  );
}

/**
 * Creates the lock, or takes over one whose owner died. The takeover happens
 * under a second exclusive file, so two starting runs cannot both win it.
 */
function acquireLock(
  lockPath: string,
  header: string,
  recover: (server: string, inFlight: Set<string>) => void,
): number {
  const created = openExclusive(lockPath);
  if (created !== undefined) {
    writeSync(created, header);
    return created;
  }
  const guardPath = `${lockPath}.recover`;
  if (
    existsSync(guardPath) &&
    Date.now() - statSync(guardPath).mtimeMs > ABANDONED_GUARD_MS
  ) {
    unlinkSync(guardPath);
  }
  const guard = openExclusive(guardPath);
  if (guard === undefined) busy(lockPath);
  try {
    if (!existsSync(lockPath)) busy(lockPath);
    const { holder, inFlight } = parseLock(readFileSync(lockPath, "utf8"));
    if (!isStale(lockPath, holder)) busy(lockPath, holder);
    if (holder) recover(holder.server, inFlight);
    writeSync(guard, header);
    renameSync(guardPath, lockPath);
    return guard;
  } catch (error) {
    closeSync(guard);
    if (existsSync(guardPath)) unlinkSync(guardPath);
    throw error;
  }
}

export type Ledger = LedgerView & {
  /** Notes, before sending, that an upload is in flight. */
  begin(key: string): void;
  /** The upload definitely stored nothing. */
  abandon(key: string): void;
  stored(key: string, ids: string[]): void;
  uncertain(key: string): void;
  /** Atomically rewrites the file without these entries of this server. */
  drop(keys: Set<string>): void;
  close(): void;
};

/**
 * Opens a ledger for one run and locks it. The lock file also journals uploads
 * in flight, so when a run is killed the next one marks those as uncertain
 * instead of sending them twice.
 */
export function openLedger(path: string, baseUrl: string): Ledger {
  return guarded(path, () => {
    if (!existsSync(dirname(path))) {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    }
    // An atomic rewrite must replace the file, not a link to it.
    const file = existsSync(path) ? realpathSync(path) : resolve(path);
    const server = serverName(baseUrl);
    const lockPath = `${file}.lock`;

    /** The server of the last #server line, once this run has appended. */
    let section: string | undefined;
    const append = (owner: string, line: string) => {
      let prefix = "";
      if (section === undefined) {
        const text = readIfPresent(file);
        if (isTorn(text)) prefix += TORN_SUFFIX;
        section = findLastServerMarker(text);
      }
      if (section !== owner) prefix += `${SERVER_PREFIX}${owner}\n`;
      const descriptor = openSync(file, "a", 0o600);
      try {
        writeSync(descriptor, `${prefix}${line}\n`);
      } finally {
        closeSync(descriptor);
      }
      section = owner;
    };

    const header = `${JSON.stringify({ pid: process.pid, host: hostname(), server } satisfies LockHolder)}\n`;
    const lock = acquireLock(lockPath, header, (owner, inFlight) => {
      const known = parse(readEntries(file), owner).entries;
      for (const key of inFlight) {
        if (!known.has(key)) append(owner, `${key} ${UNCERTAIN}`);
      }
    });
    heldHere.add(lockPath);

    const inFlight = new Set<string>();
    const settle = (key: string) => {
      writeSync(lock, `-${key}\n`);
      inFlight.delete(key);
    };
    const record = (key: string, values: string[]) =>
      guarded(path, () => {
        append(server, [key, ...values].join(" "));
        settle(key);
      });
    const close = () => {
      heldHere.delete(lockPath);
      closeSync(lock);
      // Entries that could not be recorded stay in the journal for next time.
      if (inFlight.size) return;
      if (readIfPresent(lockPath).startsWith(header)) unlinkSync(lockPath);
    };

    let view: LedgerView;
    try {
      view = parse(readEntries(file), server);
    } catch (error) {
      close();
      throw error;
    }
    return {
      ...view,
      begin: (key) =>
        guarded(path, () => {
          writeSync(lock, `+${key}\n`);
          inFlight.add(key);
        }),
      abandon: (key) => guarded(path, () => settle(key)),
      stored: record,
      uncertain: (key) => record(key, [UNCERTAIN]),
      drop: (keys) =>
        guarded(path, () => {
          if (!keys.size) return;
          const kept = ownedLines(readEntries(file), server).lines.filter(
            ({ line, owner }) =>
              owner !== server ||
              !keys.has(line.split(SPLIT_WHITESPACE_RE)[0] ?? ""),
          );
          const text = kept.some(({ isMarker }) => !isMarker)
            ? kept.map(({ line }) => `${line}\n`).join("")
            : "";
          const temporary = `${file}.${process.pid}.tmp`;
          const descriptor = openSync(temporary, "w", 0o600);
          try {
            writeSync(descriptor, text);
          } finally {
            closeSync(descriptor);
          }
          renameSync(temporary, file);
          section = undefined;
        }),
      close,
    };
  });
}
