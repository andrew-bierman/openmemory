import type { MemoryRecord } from "@openmemory/core";

/**
 * Gemini "Import memory" profile.
 *
 * Gemini imports memories as pasted text: five labelled categories, each entry
 * a third-person statement followed by an evidence/date line. It has no ZIP
 * format for memories (its ZIP upload is for ChatGPT/Claude chat history). The
 * ZIP here is OpenMemory's own container: the text to paste into Gemini, plus a
 * lossless sidecar so an unedited archive round-trips into OpenMemory.
 */
export const GEMINI_TEXT_ENTRY = "gemini-memory.txt";
export const GEMINI_SIDECAR_ENTRY = "openmemory.json";
export const GEMINI_SOURCE = "gemini-import";

export const GEMINI_LIMITS = {
  /** Compressed archive, after base64 decoding. */
  maxArchiveBytes: 8 * 1024 * 1024,
  /**
   * All entries together, measured while inflating. Our own archives are
   * stored, so this never needs to exceed `maxArchiveBytes`. Raising it lets a
   * tiny upload exhaust the isolate once the content is parsed.
   */
  maxInflatedBytes: 8 * 1024 * 1024,
  /** Summary text that has to be parsed (UTF-16 units). */
  maxTextChars: 2 * 1024 * 1024,
  /** Matches `MemoryRecordSchema`; checked before any normalization. */
  maxStatementChars: 200_000,
  /** Longer evidence is cut, with a warning. */
  maxEvidenceChars: 2_000,
  maxEntries: 16,
  /** Matches `GraphExportPayloadSchema`. */
  maxMemories: 10_000,
  /** Warnings returned to the caller; the rest are only counted. */
  maxWarnings: 50,
} as const;

/** In the order Gemini's prompt asks for them. `heading` is Gemini's label. */
export const GEMINI_CATEGORIES = [
  { id: "demographics", heading: "Demographics Information", type: "profile" },
  {
    id: "preferences",
    heading: "Interests & Preferences",
    type: "preference",
  },
  { id: "relationships", heading: "Relationships", type: "fact" },
  { id: "events", heading: "Dated Events, Projects & Plans", type: "fact" },
  { id: "instructions", heading: "Instructions", type: "procedure" },
] as const satisfies ReadonlyArray<{
  id: string;
  heading: string;
  /** Memory type an entry gets when it is imported from text. */
  type: MemoryRecord["type"];
}>;

export type GeminiCategory = (typeof GEMINI_CATEGORIES)[number]["id"];

export type GeminiItem = {
  category: GeminiCategory;
  statement: string;
  evidence?: string;
  /** YYYY-MM-DD, always a real calendar date. */
  date?: string;
};

export type GeminiWarning = { line: number; message: string };

export type GeminiParseResult = {
  items: GeminiItem[];
  /** Capped at `GEMINI_LIMITS.maxWarnings`. */
  warnings: GeminiWarning[];
  /** Total, including warnings dropped by the cap. */
  warningCount: number;
};

export type GeminiErrorCode =
  | "invalid_gemini_import"
  | "invalid_gemini_archive"
  | "gemini_archive_too_large"
  | "gemini_import_empty"
  | "gemini_import_unsupported_mode"
  | "gemini_export_too_large";

/** User-facing failure. `message` must never contain archive content. */
export class GeminiProfileError extends Error {
  constructor(
    readonly code: GeminiErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "GeminiProfileError";
  }
}
