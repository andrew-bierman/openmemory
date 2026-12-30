/** Largest export file the import form will read into the browser. */
export const MAX_IMPORT_FILE_BYTES = 25 * 1024 * 1024;

export type ImportPayloadInspection =
  | {
      bytes: number;
      edgeCount: number;
      exportedAt: string | null;
      memoryCount: number;
      ok: true;
      version: number | null;
    }
  | { error: string; ok: false };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Cheap client-side check of an export file before the server preview: valid
 * JSON, shaped like a graph export, with the counts the user expects.
 */
export function inspectImportPayload(text: string): ImportPayloadInspection {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { error: "This file is not valid JSON.", ok: false };
  }
  if (!isRecord(parsed)) {
    return { error: "A graph export must be a JSON object.", ok: false };
  }
  if (!Array.isArray(parsed.memories)) {
    return {
      error: 'This does not look like a graph export: no "memories" list.',
      ok: false,
    };
  }
  return {
    bytes: new TextEncoder().encode(text).byteLength,
    edgeCount: Array.isArray(parsed.edges) ? parsed.edges.length : 0,
    exportedAt:
      typeof parsed.exportedAt === "string" ? parsed.exportedAt : null,
    memoryCount: parsed.memories.length,
    ok: true,
    version: typeof parsed.version === "number" ? parsed.version : null,
  };
}

export function formatImportBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export type ImportFileResult =
  | {
      inspection: Extract<ImportPayloadInspection, { ok: true }>;
      ok: true;
      text: string;
    }
  | { error: string; ok: false };

/** Reads and inspects a dropped or picked export file. */
export async function readImportFile(
  file: Pick<File, "name" | "size" | "text">,
): Promise<ImportFileResult> {
  if (file.size > MAX_IMPORT_FILE_BYTES) {
    return {
      error: `${file.name} is ${formatImportBytes(file.size)}; exports over ${formatImportBytes(MAX_IMPORT_FILE_BYTES)} cannot be imported here.`,
      ok: false,
    };
  }
  let text: string;
  try {
    text = await file.text();
  } catch {
    return { error: `Could not read ${file.name}.`, ok: false };
  }
  const inspection = inspectImportPayload(text);
  if (!inspection.ok) {
    return { error: `${file.name}: ${inspection.error}`, ok: false };
  }
  return { inspection, ok: true, text };
}
