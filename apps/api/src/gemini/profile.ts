import {
  type GraphExportPayload,
  GraphExportPayloadSchema,
  type MemoryRecord,
  MemoryRecordSchema,
} from "@openmemory/core";
import { z } from "zod";
import { isRecord } from "../utils";
import { readZip, writeZip } from "./archive";
import {
  GEMINI_CATEGORIES,
  GEMINI_LIMITS,
  GEMINI_SIDECAR_ENTRY,
  GEMINI_SOURCE,
  GEMINI_TEXT_ENTRY,
  type GeminiCategory,
  type GeminiItem,
  type GeminiParseResult,
  GeminiProfileError,
  type GeminiWarning,
} from "./contract";
import {
  formatGeminiMemoryText,
  parseGeminiMemoryText,
  truncateEvidence,
} from "./memory-text";

export type GeminiImportSummary = {
  origin: "sidecar" | "text";
  /** Entries read, before duplicates are dropped. */
  parsed: number;
  duplicates: number;
  /** Skipped because the user forgot a memory with the same content. */
  forgotten: number;
  warnings: GeminiWarning[];
  warningCount: number;
};

const SidecarSchema = z
  .object({
    format: z.literal("openmemory-gemini"),
    version: z.literal(1),
    textSha256: z.string().regex(/^[0-9a-f]{64}$/),
    memories: z.array(MemoryRecordSchema).max(GEMINI_LIMITS.maxMemories),
  })
  .strict();

const ImportPayloadSchema = z.union([
  z.object({ archive: z.string().min(1) }).strict(),
  z.object({ text: z.string() }).strict(),
]);

const CATEGORY_BY_TYPE: Partial<Record<MemoryRecord["type"], GeminiCategory>> =
  {
    profile: "demographics",
    preference: "preferences",
    procedure: "instructions",
  };

const CATEGORY_ORDER = new Map<string, number>(
  GEMINI_CATEGORIES.map(({ id }, index) => [id, index]),
);
const TEXT_ENCODER = new TextEncoder();
const UTF8_FATAL_DECODER = new TextDecoder("utf-8", {
  fatal: true,
  ignoreBOM: false,
});
const WHITESPACE_PATTERN = /\s+/g;
const CALENDAR_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const HEX_BYTE_TABLE = Array.from({ length: 256 }, (_, value) =>
  value.toString(16).padStart(2, "0"),
);

export async function buildGeminiExport(graphExport: {
  exportedAt: string;
  memories: MemoryRecord[];
}): Promise<{
  archive: Uint8Array<ArrayBuffer>;
  text: string;
  memoryCount: number;
  omittedCount: number;
}> {
  const exportedAt = Date.parse(graphExport.exportedAt);
  const entries: Array<{
    memory: MemoryRecord;
    item: GeminiItem;
    order: number;
  }> = [];
  for (const memory of graphExport.memories) {
    if (!isActiveLatest(memory) || isExpired(memory, exportedAt)) continue;
    const statement = collapseWhitespace(memory.content);
    // Blank content has no statement to write.
    if (!statement) continue;
    if (
      memory.content.length > GEMINI_LIMITS.maxStatementChars ||
      statement.length > GEMINI_LIMITS.maxStatementChars
    ) {
      throw exportTooLarge();
    }
    const item = toGeminiItem(memory, statement);
    entries.push({ memory, item, order: categoryIndex(item.category) });
  }
  entries.sort(
    (a, b) =>
      a.order - b.order ||
      compareStrings(a.memory.createdAt, b.memory.createdAt) ||
      compareStrings(a.memory.id, b.memory.id),
  );
  if (entries.length > GEMINI_LIMITS.maxMemories) throw exportTooLarge();

  const text = formatGeminiMemoryText(entries.map(({ item }) => item));
  if (text.length > GEMINI_LIMITS.maxTextChars) throw exportTooLarge();
  const textBytes = TEXT_ENCODER.encode(text);
  const sidecarBytes = TEXT_ENCODER.encode(
    JSON.stringify({
      format: "openmemory-gemini",
      version: 1,
      textSha256: await sha256Hex(textBytes),
      memories: entries.map(({ memory }) => memory),
    }),
  );
  if (
    textBytes.byteLength + sidecarBytes.byteLength >
    GEMINI_LIMITS.maxInflatedBytes
  ) {
    throw exportTooLarge();
  }
  const archive = writeZip([
    { name: GEMINI_TEXT_ENTRY, data: textBytes },
    { name: GEMINI_SIDECAR_ENTRY, data: sidecarBytes },
  ]);
  if (archive.byteLength > GEMINI_LIMITS.maxArchiveBytes) {
    throw exportTooLarge();
  }

  return {
    archive,
    text,
    memoryCount: entries.length,
    omittedCount: graphExport.memories.length - entries.length,
  };
}

export async function resolveGeminiImport(input: {
  payload: unknown;
  /** Called only once the payload has been read and is valid. */
  loadExisting: () => Promise<readonly MemoryRecord[]>;
  now: string;
}): Promise<{
  graphExport: GraphExportPayload;
  summary: GeminiImportSummary;
}> {
  const payload = ImportPayloadSchema.safeParse(input.payload);
  if (!payload.success) {
    throw new GeminiProfileError(
      "invalid_gemini_import",
      "A Gemini import needs exactly one of archive (a base64 ZIP) or text.",
    );
  }

  const source =
    "archive" in payload.data
      ? await readArchive(payload.data.archive)
      : { origin: "text" as const, ...parseText(payload.data.text) };
  const parsed =
    source.origin === "sidecar" ? source.memories.length : source.items.length;
  if (parsed === 0) {
    throw new GeminiProfileError(
      "gemini_import_empty",
      "No Gemini memory entries were found.",
    );
  }
  if (parsed > GEMINI_LIMITS.maxMemories) throw tooManyMemories();

  if (
    source.origin === "text" &&
    source.items.some(
      ({ statement }) => statement.length > GEMINI_LIMITS.maxStatementChars,
    )
  ) {
    throw entryTooLarge();
  }

  const nowDatePrefix = input.now.slice(0, 10);
  const [incoming, existing] = await Promise.all([
    source.origin === "sidecar"
      ? Promise.resolve(source.memories)
      : Promise.all(
          source.items.map((item) =>
            toMemoryRecord(item, input.now, nowDatePrefix),
          ),
        ),
    input.loadExisting(),
  ]);
  const { memories, forgotten } = dropKnown(
    // Sidecar memories are distinct records even when their content matches.
    source.origin === "text" ? uniqueByContent(incoming) : incoming,
    existing,
    input.now,
  );
  const graphExport = GraphExportPayloadSchema.safeParse({
    version: 1,
    exportedAt: input.now,
    memories,
    edges: [],
  });
  if (!graphExport.success) {
    throw entryTooLarge();
  }

  return {
    graphExport: graphExport.data,
    summary: {
      origin: source.origin,
      parsed,
      duplicates: incoming.length - memories.length - forgotten,
      forgotten,
      warnings: source.origin === "text" ? source.warnings : [],
      warningCount: source.origin === "text" ? source.warningCount : 0,
    },
  };
}

/** Encodes in chunks: a whole archive is too long for one argument list. */
export function encodeBase64(bytes: Uint8Array<ArrayBuffer>): string {
  // A multiple of 3 (12,288 bytes) so only the last chunk is padded and argument
  // counts stay well below engine stack limits.
  const chunkSize = 0x3000;
  const parts: string[] = [];
  for (let start = 0; start < bytes.length; start += chunkSize) {
    const chunk = bytes.subarray(start, start + chunkSize);
    parts.push(btoa(String.fromCharCode(...chunk)));
  }
  return parts.join("");
}

function decodeArchive(base64: string): Uint8Array<ArrayBuffer> {
  if (base64.length > Math.ceil(GEMINI_LIMITS.maxArchiveBytes / 3) * 4) {
    throw archiveTooLarge();
  }
  let binary: string;
  try {
    binary = atob(base64);
  } catch {
    throw new GeminiProfileError(
      "invalid_gemini_archive",
      "The Gemini archive is not valid base64.",
    );
  }
  if (binary.length > GEMINI_LIMITS.maxArchiveBytes) throw archiveTooLarge();
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

async function readArchive(
  base64: string,
): Promise<
  | { origin: "sidecar"; memories: MemoryRecord[] }
  | ({ origin: "text" } & GeminiParseResult)
> {
  const entries = withoutSharedFolder(await readZip(decodeArchive(base64)));
  const sidecarBytes = entries.get(GEMINI_SIDECAR_ENTRY);
  const sidecar = sidecarBytes ? parseSidecar(sidecarBytes) : undefined;
  const textBytes = findTextEntry(entries);
  if (sidecar && sidecar.textSha256 === (await sha256Hex(textBytes))) {
    return { origin: "sidecar", memories: sidecar.memories };
  }
  // No sidecar, or the text was edited after the export: the text wins.
  return { origin: "text", ...parseText(decodeUtf8(textBytes)) };
}

/** Re-zipping the extracted folder must not hide the sidecar. */
function withoutSharedFolder(
  entries: Map<string, Uint8Array<ArrayBuffer>>,
): Map<string, Uint8Array<ArrayBuffer>> {
  const [first = ""] = entries.keys();
  const folder = first.slice(0, first.indexOf("/") + 1);
  if (!folder || ![...entries.keys()].every((name) => name.startsWith(folder)))
    return entries;
  return new Map(
    [...entries].map(([name, data]) => [name.slice(folder.length), data]),
  );
}

function parseSidecar(bytes: Uint8Array<ArrayBuffer>) {
  const malformed = () =>
    new GeminiProfileError(
      "invalid_gemini_archive",
      `${GEMINI_SIDECAR_ENTRY} in the archive is not valid.`,
    );
  let json: unknown;
  try {
    json = JSON.parse(decodeUtf8(bytes));
  } catch {
    throw malformed();
  }
  // Checked first so an oversized list is not validated record by record.
  if (
    isRecord(json) &&
    Array.isArray(json.memories) &&
    json.memories.length > GEMINI_LIMITS.maxMemories
  ) {
    throw tooManyMemories();
  }
  const sidecar = SidecarSchema.safeParse(json);
  if (!sidecar.success) throw malformed();
  const { memories, textSha256 } = sidecar.data;
  if (
    new Set(memories.map(({ id }) => id)).size !== memories.length ||
    !memories.every(isActiveLatest)
  ) {
    throw malformed();
  }
  return {
    textSha256,
    // The superseded memory is not in the archive, so the link would dangle.
    memories: memories.map(({ supersedesId: _dropped, ...memory }) => memory),
  };
}

function findTextEntry(
  entries: Map<string, Uint8Array<ArrayBuffer>>,
): Uint8Array<ArrayBuffer> {
  const named = entries.get(GEMINI_TEXT_ENTRY);
  if (named) return named;
  const [only, ...others] = [...entries].filter(([name]) =>
    /\.(?:txt|md)$/i.test(name),
  );
  if (!only || others.length > 0) {
    throw new GeminiProfileError(
      "invalid_gemini_archive",
      `The archive has no ${GEMINI_TEXT_ENTRY}. Chat-history and Google Takeout exports hold no memory summary; import the text Gemini's memory prompt produces instead.`,
    );
  }
  return only[1];
}

function decodeUtf8(bytes: Uint8Array<ArrayBuffer>): string {
  try {
    return UTF8_FATAL_DECODER.decode(bytes);
  } catch {
    throw new GeminiProfileError(
      "invalid_gemini_archive",
      "The archive holds text that is not valid UTF-8.",
    );
  }
}

function parseText(text: string): GeminiParseResult {
  if (text.length > GEMINI_LIMITS.maxTextChars) {
    throw new GeminiProfileError(
      "invalid_gemini_import",
      "The Gemini memory text is too large.",
    );
  }
  return parseGeminiMemoryText(text);
}

function toGeminiItem(memory: MemoryRecord, statement: string): GeminiItem {
  const saved = isRecord(memory.metadata.gemini) ? memory.metadata.gemini : {};
  const evidence =
    typeof saved.evidence === "string"
      ? truncateEvidence(collapseWhitespace(saved.evidence))
      : "";
  const date = [
    saved.date,
    (memory.validFrom ?? memory.createdAt).slice(0, 10),
  ].find(isCalendarDate);
  return {
    category: isGeminiCategory(saved.category)
      ? saved.category
      : (CATEGORY_BY_TYPE[memory.type] ?? "events"),
    statement,
    // Never a made-up user quote.
    evidence: evidence || `OpenMemory ${memory.type} memory`,
    ...(date ? { date } : {}),
  };
}

async function toMemoryRecord(
  item: GeminiItem,
  now: string,
  nowDatePrefix: string,
): Promise<MemoryRecord> {
  const { category, statement, evidence, date } = item;
  const hash = await sha256Hex(
    TEXT_ENCODER.encode(`${category}\n${dedupeKey(statement)}`),
  );
  return {
    id: `mem_gemini_${hash.slice(0, 32)}`,
    content: statement,
    source: GEMINI_SOURCE,
    tags: [GEMINI_SOURCE],
    metadata: {
      gemini: {
        category,
        ...(evidence ? { evidence } : {}),
        ...(date ? { date } : {}),
      },
    },
    type: GEMINI_CATEGORIES[categoryIndex(category)]?.type ?? "fact",
    status: "active",
    isLatest: true,
    confidence: 0.8,
    importance: 0.5,
    // A planned event must not hide the memory until its date arrives.
    ...(date && date <= nowDatePrefix
      ? { validFrom: `${date}T00:00:00.000Z` }
      : {}),
    entityIds: [],
    createdAt: now,
    updatedAt: now,
  };
}

function uniqueByContent(memories: readonly MemoryRecord[]): MemoryRecord[] {
  const seen = new Set<string>();
  return memories.filter(({ content }) => {
    const key = dedupeKey(content);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Drops memories the graph already holds, or that the user forgot: importing
 * an older summary must not bring a forgotten memory back under a new id.
 */
function dropKnown(
  incoming: readonly MemoryRecord[],
  existing: readonly MemoryRecord[],
  now: string,
): { memories: MemoryRecord[]; forgotten: number } {
  const nowMs = Date.parse(now);
  const existingIds = new Set<string>();
  const activeKeys = new Set<string>();
  const forgottenKeys = new Set<string>();
  for (const memory of existing) {
    existingIds.add(memory.id);
    if (memory.status === "forgotten") {
      forgottenKeys.add(dedupeKey(memory.content));
    } else if (isActiveLatest(memory) && !isExpired(memory, nowMs)) {
      // An expired copy is no longer usable, so it is not a duplicate.
      activeKeys.add(dedupeKey(memory.content));
    }
  }
  let forgotten = 0;
  const memories = incoming.filter((memory) => {
    // A known id stays in: the graph merge reports it as skipped.
    if (existingIds.has(memory.id)) return true;
    const key = dedupeKey(memory.content);
    if (activeKeys.has(key)) return false;
    if (!forgottenKeys.has(key)) return true;
    forgotten += 1;
    return false;
  });
  return { memories, forgotten };
}

function dedupeKey(content: string): string {
  return collapseWhitespace(content.normalize("NFKC")).toLowerCase();
}

function collapseWhitespace(value: string): string {
  return value.replace(WHITESPACE_PATTERN, " ").trim();
}

function isActiveLatest(memory: MemoryRecord): boolean {
  return memory.status === "active" && memory.isLatest;
}

function isExpired(memory: MemoryRecord, at: number): boolean {
  return Boolean(memory.validUntil && Date.parse(memory.validUntil) <= at);
}

function isGeminiCategory(value: unknown): value is GeminiCategory {
  return typeof value === "string" && CATEGORY_ORDER.has(value);
}

function categoryIndex(category: GeminiCategory): number {
  return CATEGORY_ORDER.get(category) ?? 0;
}

function isCalendarDate(value: unknown): value is string {
  if (typeof value !== "string" || !CALENDAR_DATE_PATTERN.test(value)) {
    return false;
  }
  const time = Date.parse(`${value}T00:00:00.000Z`);
  return (
    !Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === value
  );
}

/** By code unit, so the order does not depend on the runtime's locale. */
function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

async function sha256Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  let out = "";
  for (const byte of digest) {
    out += HEX_BYTE_TABLE[byte];
  }
  return out;
}

function exportTooLarge() {
  return new GeminiProfileError(
    "gemini_export_too_large",
    "This memory graph is too large for a Gemini export. Use the native export instead.",
  );
}

function entryTooLarge() {
  return new GeminiProfileError(
    "invalid_gemini_import",
    "A Gemini memory entry does not fit OpenMemory's limits.",
  );
}

function archiveTooLarge() {
  return new GeminiProfileError(
    "gemini_archive_too_large",
    `The Gemini archive is larger than ${GEMINI_LIMITS.maxArchiveBytes} bytes.`,
  );
}

function tooManyMemories() {
  return new GeminiProfileError(
    "invalid_gemini_import",
    `A Gemini import can hold at most ${GEMINI_LIMITS.maxMemories} memories.`,
  );
}
