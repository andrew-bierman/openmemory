import {
  GEMINI_CATEGORIES,
  GEMINI_LIMITS,
  type GeminiCategory,
  type GeminiItem,
  type GeminiParseResult,
  type GeminiWarning,
} from "./contract";

// Input is untrusted and can be megabytes on one line, so every regex below is
// either anchored with bounded quantifiers or a single-character-class scan.

/**
 * A line starting with a backslash is a literal statement: one backslash is
 * dropped and nothing else is interpreted. The same prefix works on evidence.
 */
const LITERAL = "\\";

const HEADINGS = new Map<string, GeminiCategory>([
  ...GEMINI_CATEGORIES.map(
    ({ id, heading }) => [headingKey(heading), id] as const,
  ),
  ["demographics", "demographics"],
  ["demographic", "demographics"],
  ["demographic information", "demographics"],
  ["interests", "preferences"],
  ["preferences", "preferences"],
  ["interest and preference", "preferences"],
  ["relationship", "relationships"],
  ["events", "events"],
  ["dated events", "events"],
  ["events projects and plans", "events"],
  ["projects and plans", "events"],
  ["instruction", "instructions"],
]);

const PLACEHOLDERS = new Set([
  "none",
  "none available",
  "none known",
  "none provided",
  "none recorded",
  "n/a",
  "not applicable",
  "not available",
  "not specified",
  "not provided",
  "nothing",
  "unknown",
  "no data",
  "no entries",
  "no information",
  "no information available",
  "no information provided",
  "no information recorded",
  "no information stored",
  "no known information",
  "yyyy-mm-dd",
]);

const FENCE = /^(?:`{3,}|~{3,})\s{0,3}[\w-]{0,20}$/;
const RULE = /^[-–—*_=]{2,}$/;
const LONE_BULLET = /^[-–—*•‣◦·+]$/;
const BULLET = /^(?:[-–—*‣◦·+]\s|•|\d{1,3}[.)]\s)/;
const EVIDENCE_LINE =
  /^(?:[-–—−*•·+>]\s{0,4}){0,3}[*_]{0,3}(evidence|date)[*_]{0,3}\s{0,3}[::][*_]{0,3}/i;
const INLINE_EVIDENCE = /Evidence[*_]{0,3}\s{0,3}[::][*_]{0,3}/g;
/** What may sit between a statement and evidence on the same line. */
const INLINE_SEPARATOR =
  /(?:(?<=[.!?"”’)\]])\s{1,3}|\s{1,3}[-–—•|;]\s{0,3}|\s{0,3}[([])[*_]{0,3}$/;
const TRAILING_DATE =
  /[*_]{0,3}(date)[*_]{0,3}\s{0,3}[::][*_]{0,3}\s{0,3}[*_]{0,3}[[("“]?(?:(\d{4})[-/‐‑–](\d{1,2})[-/‐‑–](\d{1,2})|yyyy-mm-dd|unknown|undated|unspecified|none|n\/a|no date|not specified|not available|not provided)[\])"”]?[*_]{0,3}[.,;)\s]{0,4}$/i;
/** Longer than any TRAILING_DATE match. */
const DATE_WINDOW = 96;
const MAX_HEADING_LENGTH = 120;
/** How far a quote in an evidence line may run on. */
const MAX_QUOTE_LINES = 10;
const MAX_EVIDENCE_LINES = 50;

type Line =
  | { kind: "ignored" }
  | { kind: "fence" }
  /** `level` counts the leading "#"; other heading styles have level 0. */
  | { kind: "heading"; category: GeminiCategory | undefined; level: number }
  | { kind: "evidence"; raw: string }
  | { kind: "literal"; text: string }
  | { kind: "statement"; text: string; bulleted: boolean; evidence?: string };

type Evidence = { text?: string; date?: string; impossibleDate: boolean };

type Entry = {
  category: GeminiCategory;
  statement: string[];
  evidence: { line: number; parts: string[] }[];
  /** Placeholders are kept open so that their evidence is dropped too. */
  placeholder: boolean;
};

export function formatGeminiMemoryText(items: readonly GeminiItem[]): string {
  const buckets = new Map<GeminiCategory, string[]>();
  for (const { id } of GEMINI_CATEGORIES) {
    buckets.set(id, []);
  }
  for (const item of items) {
    const bucket = buckets.get(item.category);
    if (!bucket) continue;
    const statement = collapse(item.statement);
    if (!statement) continue;
    const evidence = formatEvidence(collapse(item.evidence ?? ""), item.date);
    const line = isPlainStatement(statement) ? statement : LITERAL + statement;
    bucket.push(evidence ? `${line}\n${evidence}` : line);
  }
  const sections: string[] = [];
  for (const { id, heading } of GEMINI_CATEGORIES) {
    const entries = buckets.get(id);
    if (entries && entries.length > 0) {
      sections.push(`${heading}\n${entries.join("\n\n")}\n`);
    }
  }
  return sections.join("\n");
}

export function parseGeminiMemoryText(text: string): GeminiParseResult {
  const items: GeminiItem[] = [];
  const warnings: GeminiWarning[] = [];
  let warningCount = 0;
  const warn = (line: number, message: string) => {
    warningCount += 1;
    if (warnings.length < GEMINI_LIMITS.maxWarnings)
      warnings.push({ line, message });
  };

  let sectionLevel = 0;
  let section: GeminiCategory | "skipped" | "outside" = "outside";
  let outsideWarned = false;
  let seenHeading = false;
  let inFence = false;
  let headingInFence = false;
  let entry: Entry | undefined;
  /** The text a wrapped line would continue. */
  let wrap: string[] | undefined;
  /** Lines still to come that belong to a quote opened in an evidence line. */
  let quote: { parts: string[]; lines: number } | undefined;

  const flush = () => {
    if (
      entry &&
      !entry.placeholder &&
      items.length < GEMINI_LIMITS.maxMemories + 1
    ) {
      items.push(finishEntry(entry, warn));
    }
    entry = undefined;
    wrap = undefined;
  };

  for (const { source, number, next } of readLines(text)) {
    // Keep one overflow sentinel so the caller can reject the import without
    // parsing further entries into memory.
    if (items.length >= GEMINI_LIMITS.maxMemories + 1) break;
    const line = source.trim();
    if (quote) {
      quote.parts.push(line);
      quote.lines -= 1;
      if (quote.lines === 0) quote = undefined;
      continue;
    }
    const parsed = classify(line);

    if (parsed.kind === "ignored") {
      wrap = undefined;
      continue;
    }
    if (parsed.kind === "fence") {
      inFence = !inFence;
      wrap = undefined;
      // The answer was the fenced block; what follows it is chat.
      if (!inFence && headingInFence) {
        flush();
        section = "outside";
        outsideWarned = false;
      }
      headingInFence = false;
      continue;
    }
    if (parsed.kind === "heading") {
      flush();
      if (parsed.category) {
        section = parsed.category;
        sectionLevel = parsed.level;
        seenHeading = true;
        headingInFence = inFence;
      } else if (
        section !== "outside" &&
        section !== "skipped" &&
        (parsed.level === 0 ||
          (sectionLevel > 0 && parsed.level > sectionLevel))
      ) {
        warn(
          number,
          "Unrecognized sub-heading; its entries were kept in the section above.",
        );
      } else {
        section = "skipped";
        warn(number, "Unrecognized section heading; the section was skipped.");
      }
      continue;
    }
    if (section === "skipped") continue;
    if (section === "outside") {
      if (!outsideWarned)
        warn(
          number,
          seenHeading
            ? "Text after the end of the memory list was ignored."
            : "Text before the first section heading was ignored.",
        );
      outsideWarned = true;
      continue;
    }

    if (parsed.kind === "evidence") {
      if (!entry) {
        warn(number, "Evidence without a statement was ignored.");
        continue;
      }
      if (entry.evidence.length >= MAX_EVIDENCE_LINES) {
        warn(number, "Too many evidence lines; this one was ignored.");
        continue;
      }
      const parts = [parsed.raw];
      entry.evidence.push({ line: number, parts });
      wrap = findTrailingDate(parsed.raw, false) ? undefined : parts;
      const lines = countQuoteLines(text, line, next);
      if (lines > 0) {
        quote = { parts, lines };
        wrap = undefined;
      }
      continue;
    }

    if (
      entry &&
      wrap &&
      parsed.kind === "statement" &&
      !parsed.bulleted &&
      continues(wrap, source)
    ) {
      if (wrap !== entry.statement) {
        wrap.push(line);
        if (findTrailingDate(line, false)) wrap = undefined;
        continue;
      }
      entry.statement.push(parsed.text);
      if (parsed.evidence !== undefined) {
        entry.evidence.push({ line: number, parts: [parsed.evidence] });
        wrap = undefined;
      }
      continue;
    }

    flush();
    const opened: Entry = {
      category: section,
      statement: [parsed.text],
      evidence: [],
      placeholder: parsed.kind === "statement" && isPlaceholder(parsed.text),
    };
    entry = opened;
    if (parsed.kind === "statement") {
      if (parsed.evidence !== undefined)
        opened.evidence.push({ line: number, parts: [parsed.evidence] });
      else if (!opened.placeholder && parsed.bulleted) wrap = opened.statement;
    }
  }
  flush();
  return { items, warnings, warningCount };
}

function finishEntry(
  entry: Entry,
  warn: (line: number, message: string) => void,
): GeminiItem {
  const texts: string[] = [];
  let date: string | undefined;
  for (const { line, parts } of entry.evidence) {
    const evidence = readEvidence(parts.join(" "));
    if (evidence.impossibleDate)
      warn(line, "The date is not a real calendar date and was dropped.");
    if (evidence.text) texts.push(evidence.text);
    if (evidence.date && (!date || evidence.date > date)) date = evidence.date;
  }
  let evidence = texts.join("; ");
  if (evidence.length > GEMINI_LIMITS.maxEvidenceChars) {
    evidence = truncateEvidence(evidence);
    warn(entry.evidence[0]?.line ?? 0, "Long evidence was shortened.");
  }
  return {
    category: entry.category,
    statement: collapse(entry.statement.join(" ")),
    ...(evidence ? { evidence } : {}),
    ...(date ? { date } : {}),
  };
}

export function truncateEvidence(evidence: string): string {
  return (
    evidence
      .slice(0, GEMINI_LIMITS.maxEvidenceChars)
      // Never leave half of a surrogate pair.
      .replace(/[\uD800-\uDBFF]$/, "")
      .trimEnd()
  );
}

/** One line at a time: splitting hostile input would build millions of strings. */
function* readLines(text: string, start = 0) {
  const lineEnd = /\r\n|\r|\n/g;
  let position = start;
  for (let number = 1; ; number += 1) {
    lineEnd.lastIndex = position;
    const end = lineEnd.exec(text);
    const next = end ? lineEnd.lastIndex : text.length;
    yield { source: text.slice(position, end?.index), number, next };
    if (!end) return;
    position = next;
  }
}

/**
 * Lines after an evidence line that belong to the quote it leaves open, or 0
 * when the quote is balanced or never closes (such as an inch mark).
 */
function countQuoteLines(text: string, line: string, start: number): number {
  let open = quoteBalance(line);
  if (open <= 0) return 0;
  for (const { source, number } of readLines(text, start)) {
    if (number > MAX_QUOTE_LINES) return 0;
    if (source.length > GEMINI_LIMITS.maxEvidenceChars) return 0;
    const { kind } = classify(source.trim());
    if (kind === "heading" || kind === "evidence" || kind === "fence") return 0;
    // An odd number of straight quotes closes the open one.
    const straight = countOf(source, '"') % 2;
    const curly = countOf(source, "“") - countOf(source, "”");
    open += curly - straight;
    if (open <= 0) return number;
  }
  return 0;
}

function quoteBalance(line: string): number {
  return (
    (countOf(line, '"') % 2) +
    Math.max(0, countOf(line, "“") - countOf(line, "”"))
  );
}

function countOf(text: string, character: string): number {
  let count = 0;
  for (
    let index = text.indexOf(character);
    index >= 0;
    index = text.indexOf(character, index + 1)
  )
    count += 1;
  return count;
}

/** `line` must be trimmed. Meaning never depends on the surrounding lines. */
function classify(line: string): Line {
  if (!line || RULE.test(line) || LONE_BULLET.test(line))
    return { kind: "ignored" };
  if (line.startsWith(LITERAL)) {
    const text = line.slice(LITERAL.length).trim();
    return text ? { kind: "literal", text } : { kind: "ignored" };
  }
  if (FENCE.test(line)) return { kind: "fence" };

  const category = knownHeading(line);
  const level = /^#{0,6}/.exec(line)?.[0].length ?? 0;
  if (category) return { kind: "heading", category, level };

  const marker = EVIDENCE_LINE.exec(line);
  if (marker) {
    const rest = line.slice(marker[0].length).trim();
    const isDate = marker[1]?.toLowerCase() === "date";
    return { kind: "evidence", raw: isDate ? `Date: ${rest}` : rest };
  }
  if (isUnknownHeading(line))
    return { kind: "heading", category: undefined, level };

  const bullet = BULLET.exec(line);
  const body = bullet ? line.slice(bullet[0].length).trim() : line;
  const { text, evidence } = splitInlineEvidence(body);
  return {
    kind: "statement",
    text: unwrapBold(text),
    bulleted: bullet !== null,
    ...(evidence === undefined ? {} : { evidence }),
  };
}

function splitInlineEvidence(body: string): {
  text: string;
  evidence?: string;
} {
  for (const match of body.matchAll(INLINE_EVIDENCE)) {
    const windowStart = Math.max(0, match.index - 12);
    const separator = INLINE_SEPARATOR.exec(
      body.slice(windowStart, match.index),
    );
    if (!separator) continue;
    const text = body.slice(0, windowStart + separator.index).trim();
    if (!text) continue;
    let evidence = body.slice(match.index + match[0].length).trim();
    if (/[([]/.test(separator[0]))
      evidence = evidence.replace(/[)\]](\.?)$/, "$1");
    return { text, evidence };
  }
  const date = findTrailingDate(body, true);
  if (date) {
    const text = dropSeparator(body.slice(0, date.index).trim());
    if (text) return { text, evidence: body.slice(date.index) };
  }
  return { text: body };
}

function findTrailingDate(raw: string, inStatement: boolean) {
  const offset = Math.max(0, raw.length - DATE_WINDOW);
  const match = TRAILING_DATE.exec(raw.slice(offset));
  if (!match) return undefined;
  const index = offset + match.index;
  const before = raw.slice(Math.max(0, index - 8), index).trimEnd();
  // "The wedding date: 2026-06-01" is prose, not a date field.
  const separated =
    /[.!?"”’)\],;|([–—-]$/.test(before) ||
    (!inStatement &&
      (index === 0 ||
        (match[1] === "Date" && /[\s*_]/.test(raw.charAt(index - 1)))));
  if (!separated) return undefined;
  const [, , year, month, day] = match;
  return {
    index,
    date:
      year && month && day
        ? `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`
        : undefined,
  };
}

function readEvidence(raw: string): Evidence {
  const found = findTrailingDate(raw, false);
  let text = collapse(found ? raw.slice(0, found.index) : raw);
  if (text.endsWith(".")) text = text.slice(0, -1).trimEnd();
  else if (found) text = dropSeparator(text);

  if (text.startsWith(LITERAL)) text = text.slice(LITERAL.length);
  else if (isPlaceholder(text)) text = "";

  const valid = found?.date !== undefined && isCalendarDate(found.date);
  return {
    ...(text ? { text } : {}),
    ...(valid ? { date: found.date } : {}),
    impossibleDate: found?.date !== undefined && !valid,
  };
}

/** The plainest line that reads back as exactly this evidence and date. */
function formatEvidence(text: string, date: string | undefined): string {
  if (!text) return date ? `– Date: ${date}.` : "";
  const end = /[!?]$/.test(text) ? "" : ".";
  // The last date field wins, so an explicit "unknown" protects evidence that
  // itself ends in one.
  const suffixes = date ? [` Date: ${date}.`] : ["", " Date: unknown."];
  let line = "";
  for (const prefix of ["", LITERAL]) {
    for (const suffix of suffixes) {
      line = `– Evidence: ${prefix}${text}${end}${suffix}`;
      const parsed = classify(line);
      if (parsed.kind !== "evidence") continue;
      const evidence = readEvidence(parsed.raw);
      if (
        evidence.text === text &&
        evidence.date === date &&
        !evidence.impossibleDate
      )
        return line;
    }
  }
  return line;
}

function isPlainStatement(statement: string): boolean {
  const parsed = classify(statement);
  return (
    parsed.kind === "statement" &&
    parsed.text === statement &&
    parsed.evidence === undefined &&
    !isPlaceholder(statement)
  );
}

/** Only an indented line continues the previous one; others are entries. */
function continues(wrap: string[], source: string): boolean {
  return (
    /[\p{L}\p{N},]$/u.test(wrap.at(-1) ?? "") && /^(?:\t| {2})/.test(source)
  );
}

function headingKey(label: string): string {
  return label
    .toLowerCase()
    .replaceAll("&", " and ")
    .replaceAll(",", " ")
    .split(/\s+/)
    .filter(Boolean)
    .join(" ")
    .replace(" and and ", " and ");
}

function headingLabel(line: string): string {
  return line
    .replace(/^#{1,6}\s*/, "")
    .replace(/^[-–—*•+]\s+(?=[*_]{2})/, "")
    .replace(/^[*_]{1,3}/, "")
    .replace(/^(?:(?:section|category)\s+)?(?:\d{1,2}|[ivx]{1,4})[.):]\s*/i, "")
    .replace(/^[*_]{1,3}/, "")
    .replace(/[\s*_::#]{1,12}$/, "");
}

function knownHeading(line: string): GeminiCategory | undefined {
  if (line.length > MAX_HEADING_LENGTH) return undefined;
  const label = headingLabel(line);
  const category = HEADINGS.get(headingKey(label));
  if (category) return category;
  // "Relationships: None"
  const colon = label.search(/[::]/);
  if (colon < 0 || !isPlaceholder(label.slice(colon + 1))) return undefined;
  return HEADINGS.get(headingKey(label.slice(0, colon).replace(/[*_]/g, "")));
}

/**
 * Skipping a section loses data, so without a "#" only short title-case labels
 * that are bold or end in a colon count as headings.
 */
function isUnknownHeading(line: string): boolean {
  if (/^#{1,6}\s/.test(line)) return true;
  if (line.length > MAX_HEADING_LENGTH) return false;
  const numberless = line.replace(/^\d{1,2}[.)]\s+/, "");
  const bold = /^(\*\*|__)[^*_]+\1[::]?$/.test(numberless);
  if (!bold && !/[::]$/.test(numberless)) return false;
  const words = headingLabel(line).split(/\s+/);
  return (
    words.length <= 6 &&
    words.every((word) =>
      /^(?:\p{Lu}[\p{L}\p{N}'’/-]*,?|&|and|or|of|the|for|to|in)$/u.test(word),
    )
  );
}

function isPlaceholder(text: string): boolean {
  if (text.length > 60) return false;
  const key = text
    .toLowerCase()
    .replace(/^[\s([*_"“]+/, "")
    .replace(/[\s)\]*_"”.]+$/, "");
  return PLACEHOLDERS.has(key);
}

function unwrapBold(text: string): string {
  if (text.length < 5 || !text.startsWith("**") || !text.endsWith("**"))
    return text;
  const inner = text.slice(2, -2);
  return inner.includes("*") ? text : inner.trim();
}

function dropSeparator(text: string): string {
  return /[,;|([–—-]$/.test(text) ? text.slice(0, -1).trimEnd() : text;
}

function collapse(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function isCalendarDate(date: string): boolean {
  const [year = 0, month = 0, day = 0] = date.split("-").map(Number);
  if (month < 1 || month > 12 || day < 1) return false;
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const lengths = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day <= (lengths[month - 1] ?? 0);
}
