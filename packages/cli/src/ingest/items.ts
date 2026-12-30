import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, extname, join, relative, resolve, sep } from "node:path";
import {
  CliError,
  type IngestItem,
  MEMORY_TYPES,
  type MemoryItem,
  type MemoryType,
  type SourceItem,
} from "../types";
import {
  CHAT_EXPORT_FILE,
  CHAT_PROVIDER_NAMES,
  chatExportItems,
  detectChatExport,
  MAX_CHAT_CONVERSATIONS,
} from "./chat-exports";
import { printable } from "./errors";

/** Schema limits of the API. A plan may allow less; the server then says so. */
export const MAX_MEMORY_CHARS = 200_000;
/** Kept under the smallest plan's source cap (32,000), so every plan takes it. */
export const MAX_SOURCE_CHARS = 30_000;
const MAX_TITLE_CHARS = 200;
export const MAX_TAGS = 50;
export const MAX_TAG_CHARS = 80;

const WALKED_EXTENSIONS = new Set([".md", ".markdown", ".txt", ".jsonl"]);
const MEMORY_TYPE_SET = new Set<string>(MEMORY_TYPES);
const STRICT_UTF8_DECODER = new TextDecoder("utf-8", { fatal: true });
const WHITESPACE_RUN_RE = /\s+/g;
const LEADING_LOW_SURROGATE_RE = /^[\uDC00-\uDFFF]/;
const SPLIT_BOUNDARIES = ["\n\n", "\n", " "] as const;

const extension = (path: string) => extname(path).toLowerCase();
export const isJsonl = (path: string) => extension(path) === ".jsonl";
const isJson = (path: string) => extension(path) === ".json";

export const isObject = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

/** The API trims each tag, needs 1 to 80 characters, then drops repeats. */
export function tagsProblem(tags: unknown): string | undefined {
  if (!Array.isArray(tags)) return "tags must be an array";
  if (tags.length > MAX_TAGS) return `more than ${MAX_TAGS} tags`;
  return tags.every(
    (tag) =>
      typeof tag === "string" &&
      tag.trim().length > 0 &&
      tag.trim().length <= MAX_TAG_CHARS,
  )
    ? undefined
    : `each tag must be a string of 1 to ${MAX_TAG_CHARS} characters`;
}

export const normalizeTags = (tags: string[]) => [
  ...new Set(tags.map((tag) => (typeof tag === "string" ? tag.trim() : tag))),
];

/**
 * One JSON object per line: {"content", "type"?, "tags"?, "metadata"?}. Any
 * other field moves into metadata, where an explicit metadata field wins.
 */
export function parseRecords(text: string): MemoryItem[] {
  const items: MemoryItem[] = [];
  const withoutBom = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const lines = withoutBom.split("\n");
  for (const [index, raw] of lines.entries()) {
    const line = raw.trim();
    if (!line) continue;
    const fail = (problem: string): never => {
      throw new CliError(`line ${index + 1}: ${problem}`);
    };
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      fail("not valid JSON");
    }
    if (!isObject(value)) return fail("must be a JSON object");
    const { content, type, tags, metadata, ...extra } = value;
    if (typeof content !== "string" || !content.trim()) {
      return fail("content must be a non-empty string");
    }
    const trimmed = content.trim();
    if (trimmed.length > MAX_MEMORY_CHARS) {
      fail(`content is longer than ${MAX_MEMORY_CHARS} characters`);
    }
    if (type && (typeof type !== "string" || !MEMORY_TYPE_SET.has(type))) {
      fail(`unknown type ${printable(String(type), 80)}`);
    }
    const problem = tags ? tagsProblem(tags) : undefined;
    if (problem) fail(problem);
    const normalized = tags ? normalizeTags(tags as string[]) : undefined;
    if (metadata && !isObject(metadata)) fail("metadata must be an object");
    const known = (metadata || undefined) as MemoryItem["metadata"];
    items.push({
      kind: "memory",
      content: trimmed,
      type: (type || undefined) as MemoryType | undefined,
      tags: (normalized || undefined) as string[] | undefined,
      metadata: Object.keys(extra).length ? { ...extra, ...known } : known,
    });
  }
  return items;
}

const digest = (text: string) =>
  createHash("sha256").update(text).digest("hex").slice(0, 32);

/**
 * Identifies an item in a ledger. A memory key must stay equal to `recordKey`
 * in scripts/memory-import.ts, or existing ledgers would import again.
 */
export function itemKey(item: IngestItem): string {
  if (item.identity !== undefined)
    return `src_${digest(JSON.stringify(["identity", item.kind, item.identity]))}`;
  return item.kind === "memory"
    ? digest(item.content.replace(WHITESPACE_RUN_RE, " ").toLowerCase())
    : `src_${digest(JSON.stringify([item.title, item.content]))}`;
}

/** Never ends a slice between the two halves of a surrogate pair. */
function safeEnd(text: string, end: number) {
  const code = text.charCodeAt(end - 1);
  return end < text.length && code >= 0xd800 && code <= 0xdbff ? end - 1 : end;
}

/** Cuts at the last paragraph, else line, else word that fits in the limit. */
function splitText(text: string, limit: number): string[] {
  const parts: string[] = [];
  let offset = 0;
  const halfLimit = limit / 2;
  while (text.length - offset > limit) {
    let nextOffset = 0;
    const windowEnd = offset + limit;
    const minBoundaryStart = offset + halfLimit;
    for (const boundary of SPLIT_BOUNDARIES) {
      const searchFrom = windowEnd - boundary.length;
      if (searchFrom < minBoundaryStart) continue;
      const found = text.lastIndexOf(boundary, searchFrom);
      // An early boundary would leave a needlessly small part.
      if (found >= minBoundaryStart) {
        nextOffset = found + boundary.length;
        break;
      }
    }
    if (!nextOffset) {
      nextOffset = safeEnd(text, windowEnd);
    }
    const part = text.slice(offset, nextOffset);
    if (part.trim()) parts.push(part);
    offset = nextOffset;
  }
  const tail = offset === 0 ? text : text.slice(offset);
  if (tail.trim()) parts.push(tail);
  return parts;
}

/** Keeps the end of a long path, which holds the file name. */
function fitTitle(title: string, suffix = "") {
  const room = MAX_TITLE_CHARS - suffix.length;
  if (title.length <= room) return `${title}${suffix}`;
  const tail = title
    .slice(-(room - 1))
    .replace(LEADING_LOW_SURROGATE_RE, "");
  return `…${tail}${suffix}`;
}

export function documentItems(
  title: string,
  content: string,
  limit = MAX_SOURCE_CHARS,
): SourceItem[] {
  const parts = splitText(content, limit);
  return parts.map((part, index) => ({
    kind: "source",
    title: fitTitle(title, parts.length > 1 ? ` (part ${index + 1})` : ""),
    content: part,
  }));
}

function reading<T>(path: string, read: () => T): T {
  try {
    return read();
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    throw new CliError(
      code === "ENOENT"
        ? `No such file or directory: ${printable(path)}`
        : `Cannot read ${printable(path)}: ${code ?? "unknown error"}`,
    );
  }
}

function readText(path: string) {
  const bytes = reading(path, () => readFileSync(path));
  try {
    if (!bytes.includes(0)) {
      return STRICT_UTF8_DECODER.decode(bytes);
    }
  } catch {
    // Not UTF-8: the same answer as for a NUL byte.
  }
  throw new CliError(`Not a UTF-8 text file: ${printable(path)}`);
}

function* walk(directory: string): Generator<string> {
  const entries = reading(directory, () =>
    readdirSync(directory, { withFileTypes: true }),
  ).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const entry of entries) {
    const path = join(directory, entry.name);
    // Some filesystems do not report the type with the name.
    const known =
      entry.isFile() || entry.isDirectory() || entry.isSymbolicLink();
    const type = known ? entry : reading(path, () => lstatSync(path));
    if (type.isDirectory()) {
      if (!entry.name.startsWith(".") && entry.name !== "node_modules") {
        yield* walk(path);
      }
    } else if (
      type.isFile() &&
      (WALKED_EXTENSIONS.has(extension(path)) ||
        entry.name === CHAT_EXPORT_FILE)
    ) {
      yield path;
    }
  }
}

function parseFile(name: string, text: string) {
  try {
    return parseRecords(text);
  } catch (error) {
    if (!(error instanceof CliError)) throw error;
    throw new CliError(`${printable(name)}: ${error.message}`);
  }
}

const counted = (count: number, noun: string) =>
  `${count} ${noun}${count === 1 ? "" : "s"}`;

/** Undefined when the text is not a chat export this CLI can read. */
function parseChatExport(
  path: string,
  text: string,
  log: (line: string) => void,
): SourceItem[] | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  const provider = detectChatExport(value);
  if (!provider) return undefined;
  const { items, imported, skipped, overLimit, redacted } = chatExportItems(
    value,
    provider,
  );
  const notes = [
    counted(imported, `${CHAT_PROVIDER_NAMES[provider]} conversation`),
    skipped && `${skipped} skipped (malformed or without text from you)`,
    overLimit &&
      `${overLimit} skipped (over the limit of ${MAX_CHAT_CONVERSATIONS} per file)`,
    redacted &&
      `${counted(redacted, "passage")} removed because of a possible secret`,
  ];
  log(`${printable(path)}: ${notes.filter(Boolean).join(", ")}`);
  return items;
}

/**
 * Reads files, directories and "-" (JSONL on stdin). A document's title is part
 * of its ledger key, so it does not depend on the working directory: the path
 * inside the given directory, or the file name for a file given directly.
 */
export async function loadItems(
  paths: string[],
  options: {
    tags?: string[];
    stdin?: () => Promise<string>;
    /** Files already loaded. Share it between calls to load each file once. */
    seen?: Set<string>;
    /** Notes about chat exports. Never mixed with results on stdout. */
    log?: (line: string) => void;
  } = {},
): Promise<IngestItem[]> {
  const extraTags = options.tags ?? [];
  const items: IngestItem[] = [];
  const seen = options.seen ?? new Set<string>();
  const log = options.log ?? ((line: string) => console.error(line));
  let repeated = false;

  const add = (name: string, loaded: IngestItem[]) => {
    for (const item of loaded) {
      if (extraTags.length) {
        item.tags = normalizeTags([...(item.tags ?? []), ...extraTags]);
        const problem = tagsProblem(item.tags);
        if (problem) throw new CliError(`${printable(name)}: ${problem}`);
      }
      items.push(item);
    }
  };
  const addFile = (path: string, title: string, walked = false) => {
    // The same file can be named directly and again through its directory.
    if (seen.has(resolve(path))) {
      repeated = true;
      return;
    }
    seen.add(resolve(path));
    const text = readText(path);
    if (isJson(path)) {
      const exported = parseChatExport(path, text, log);
      if (exported) {
        add(path, exported);
        return;
      }
      const problem = `${printable(path)}: not a ChatGPT or Claude ${CHAT_EXPORT_FILE} export`;
      // Any project can hold a file of this name, so a walk goes on without it.
      if (!walked) {
        throw new CliError(
          `${problem}, the only .json files ingest reads. Use .jsonl for records.`,
        );
      }
      log(`${problem}, skipped`);
      return;
    }
    add(
      path,
      isJsonl(path) ? parseFile(path, text) : documentItems(title, text),
    );
  };

  for (const path of paths) {
    if (path === "-") {
      if (seen.has(path)) continue;
      seen.add(path);
      const text = await (options.stdin ?? (() => Bun.stdin.text()))();
      add("stdin", parseFile("stdin", text));
      continue;
    }
    const stats = reading(path, () => statSync(path));
    if (stats.isDirectory()) {
      for (const file of walk(path)) {
        addFile(file, relative(path, file).split(sep).join("/"), true);
      }
    } else if (stats.isFile()) {
      addFile(path, basename(path));
    } else {
      throw new CliError(`Not a regular file: ${printable(path)}`);
    }
  }
  if (!items.length && !repeated) {
    throw new CliError(
      `Nothing to ingest: no .jsonl records, .md, .markdown or .txt documents, or conversations in a ChatGPT or Claude ${CHAT_EXPORT_FILE} export found.`,
    );
  }
  return items;
}
