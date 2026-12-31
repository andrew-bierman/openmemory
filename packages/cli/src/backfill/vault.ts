/**
 * A markdown vault (Obsidian-style) as a backfill source. Each note becomes
 * one source item, chunked by `documentItems` like every other document.
 * Frontmatter supplies the title and tags; `[[wikilinks]]` are captured in
 * metadata so the graph can grow from them. Nothing here sends anything.
 */
import { lstatSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, extname, join, relative, resolve, sep } from "node:path";
import {
  documentItems,
  MAX_TAG_CHARS,
  MAX_TAGS,
  normalizeTags,
} from "../ingest/items";
import { hasSecret, removeSecretLines, safeText } from "./secrets";
import {
  type Candidate,
  type Log,
  metadataFor,
  type SourcePlan,
  tagsFor,
} from "./shared";

const VAULT_EXTENSIONS = new Set([".md", ".markdown"]);
const MAX_VAULT_FILES = 1000;
const FRONTMATTER_FENCE = "---";
const HEADING_RE = /^#{1,6}\s+(.+?)\s*#*\s*$/;
const WIKILINK_RE = /!?\[\[([^\]\n]+)\]\]/g;
const BLOCK_LIST_RE = /^\s*-\s+(.+?)\s*$/;
const KEY_VALUE_RE = /^([A-Za-z][\w-]*)\s*:\s*(.*)$/;

export type Frontmatter = {
  data: Record<string, unknown>;
  body: string;
};

function unquote(value: string) {
  const trimmed = value.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function parseInlineList(value: string): string[] {
  const inner = value.trim().replace(/^\[|\]$/g, "");
  // Split on commas only outside quotes, so "beta, gamma" stays one entry.
  const parts: string[] = [];
  let current = "";
  let quote: string | undefined;
  for (const char of inner) {
    if (quote) {
      current += char;
      if (char === quote) quote = undefined;
    } else if (char === '"' || char === "'") {
      quote = char;
      current += char;
    } else if (char === ",") {
      parts.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  parts.push(current);
  return parts.map(unquote).filter(Boolean);
}

/**
 * The YAML subset Obsidian notes actually use: `key: scalar`, `key: [a, b]`
 * and block lists. Anything else is kept as a raw string, never guessed at.
 * An unclosed fence is not frontmatter: the whole text is body.
 */
export function parseFrontmatter(text: string): Frontmatter {
  const lines = text.split("\n");
  if (lines[0]?.trim() !== FRONTMATTER_FENCE) return { data: {}, body: text };
  let close = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i]?.trim() === FRONTMATTER_FENCE || lines[i]?.trim() === "...") {
      close = i;
      break;
    }
  }
  if (close === -1) return { data: {}, body: text };
  const data: Record<string, unknown> = {};
  let key: string | undefined;
  for (const line of lines.slice(1, close)) {
    const item = line.match(BLOCK_LIST_RE);
    if (item && key !== undefined) {
      const current = data[key];
      data[key] = [
        ...(Array.isArray(current) ? current : []),
        unquote(item[1]!),
      ];
      continue;
    }
    const pair = line.match(KEY_VALUE_RE);
    if (!pair) {
      key = undefined;
      continue;
    }
    key = pair[1]!;
    const value = pair[2]!.trim();
    data[key] =
      value.startsWith("[") && value.endsWith("]")
        ? parseInlineList(value)
        : unquote(value);
  }
  return { data, body: lines.slice(close + 1).join("\n") };
}

/** `[[Target|Alias]]`, `[[Target#Heading]]` and embeds `![[...]]` give `Target`. */
export function extractWikilinks(text: string): string[] {
  const links: string[] = [];
  const seen = new Set<string>();
  for (const match of text.matchAll(WIKILINK_RE)) {
    const target = (match[1] ?? "").split("|")[0]?.split("#")[0]?.trim();
    if (target && !seen.has(target)) {
      seen.add(target);
      links.push(target);
    }
  }
  return links;
}

function stringList(value: unknown): string[] {
  if (typeof value === "string") return value ? [value] : [];
  if (Array.isArray(value))
    return value.filter((entry): entry is string => typeof entry === "string");
  return [];
}

function frontmatterTags(data: Record<string, unknown>): string[] {
  const tags = [...stringList(data.tags), ...stringList(data.tag)];
  return normalizeTags(
    tags.filter((tag) => tag.length <= MAX_TAG_CHARS && !hasSecret(tag)),
  ).slice(0, MAX_TAGS);
}

function noteTitle(
  data: Record<string, unknown>,
  text: string,
  file: string,
): string | undefined {
  // First candidate that carries no secret wins: frontmatter title, then
  // each heading in the (already redacted) text, then the file name.
  const candidates: string[] = [];
  if (typeof data.title === "string" && data.title.trim())
    candidates.push(data.title.trim());
  for (const line of text.split("\n")) {
    const heading = line.match(HEADING_RE);
    if (heading) candidates.push(heading[1]!.trim());
  }
  candidates.push(basename(file).replace(/\.(md|markdown)$/i, ""));
  for (const candidate of candidates) {
    const safe = safeText(candidate);
    if (safe !== undefined) return safe;
  }
  return undefined;
}

/** Recursive, sorted, and safe: symlinks are never followed, hidden
 *  entries and `node_modules` are skipped, so a vault cannot escape itself. */
function* walkVault(
  directory: string,
  log: Log,
  root: string,
): Generator<string> {
  let entries;
  try {
    entries = readdirSync(directory, { withFileTypes: true }).sort(
      (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
    );
  } catch {
    log(`vault: could not list ${relative(root, directory) || "."}`);
    return;
  }
  for (const entry of entries) {
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
    const path = join(directory, entry.name);
    let type;
    try {
      type = lstatSync(path);
    } catch {
      continue;
    }
    if (type.isSymbolicLink()) continue;
    if (type.isDirectory()) yield* walkVault(path, log, root);
    else if (
      type.isFile() &&
      VAULT_EXTENSIONS.has(extname(entry.name).toLowerCase())
    )
      yield path;
  }
}

export function planVault(
  dir: string | undefined,
  log: Log,
  since?: string,
): SourcePlan {
  if (!dir)
    return {
      candidates: [],
      redacted: 0,
      unavailable: "no --vault directory given",
    };
  const root = resolve(dir);
  let rootStat;
  try {
    rootStat = statSync(root);
  } catch {
    return {
      candidates: [],
      redacted: 0,
      unavailable: `vault directory not found: ${dir}`,
    };
  }
  if (!rootStat.isDirectory())
    return {
      candidates: [],
      redacted: 0,
      unavailable: `not a directory: ${dir}`,
    };

  const candidates: Candidate[] = [];
  let redacted = 0;
  let found = 0;
  let scanned = 0;
  for (const path of walkVault(root, log, root)) {
    if (scanned++ >= MAX_VAULT_FILES) {
      log(`vault: stopped at ${MAX_VAULT_FILES} notes`);
      break;
    }
    found++;
    let raw: string;
    let changed: string;
    try {
      raw = readFileSync(path, "utf8");
      changed = statSync(path).mtime.toISOString();
    } catch {
      log(`vault: could not read ${relative(root, path)}`);
      continue;
    }
    if (since && changed.slice(0, 10) < since) continue;
    const { data, body } = parseFrontmatter(raw);
    const safe = removeSecretLines(body);
    redacted += safe?.removed ?? 1;
    if (!safe?.text.trim()) continue;
    const title = noteTitle(data, safe.text, path);
    if (title === undefined) {
      redacted++;
      continue;
    }
    const rel = relative(root, path).split(sep).join("/");
    const project = rel.includes("/") ? rel.split("/")[0]! : "vault";
    const links = extractWikilinks(safe.text).filter(
      (link) => !hasSecret(link),
    );
    const tags = normalizeTags([
      ...tagsFor("vault", project),
      ...frontmatterTags(data),
    ]).slice(0, MAX_TAGS);
    for (const part of documentItems(title, safe.text)) {
      candidates.push({
        date: changed,
        item: {
          ...part,
          tags,
          metadata: metadataFor("vault", changed.slice(0, 10), {
            path: rel,
            ...(links.length ? { links: links.join(", ") } : {}),
          }),
        },
      });
    }
  }
  return {
    candidates,
    redacted,
    unavailable: found ? undefined : `no markdown notes found in ${dir}`,
  };
}
