import type { GraphImportPreviewResult } from "@openmemory/client";
import { getGraphImportPreviewSummary } from "../../dashboard-model";

/** Largest export file the import form will read into the browser. */
export const MAX_IMPORT_FILE_BYTES = 25 * 1024 * 1024;

export type ImportTypeCount = {
  count: number;
  type: string;
};

export type ImportPayloadInspection =
  | {
      bytes: number;
      danglingEdgeCount: number;
      duplicateMemoryIdCount: number;
      edgeCount: number;
      exportedAt: string | null;
      memoryCount: number;
      ok: true;
      orphanMemoryCount: number;
      selfLoopEdgeCount: number;
      tenantId: string | null;
      typeCounts: ImportTypeCount[];
      version: number | null;
    }
  | { error: string; ok: false };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readNonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Cheap client-side check of an export file before the server preview: valid
 * JSON, shaped like a graph export, with counts, type distribution, and
 * structural integrity diagnostics (duplicate IDs, self-loops, dangling edges).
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

  const memoryIds = new Set<string>();
  const typeCountMap = new Map<string, number>();
  let duplicateMemoryIdCount = 0;

  for (const entry of parsed.memories) {
    if (!isRecord(entry)) continue;
    const id = readNonEmptyString(entry.id);
    if (id) {
      if (memoryIds.has(id)) {
        duplicateMemoryIdCount += 1;
      } else {
        memoryIds.add(id);
      }
    }
    const type = readNonEmptyString(entry.type);
    if (type) {
      typeCountMap.set(type, (typeCountMap.get(type) ?? 0) + 1);
    }
  }

  const rawEdges = Array.isArray(parsed.edges) ? parsed.edges : [];
  const connectedIds = new Set<string>();
  let danglingEdgeCount = 0;
  let selfLoopEdgeCount = 0;

  for (const entry of rawEdges) {
    if (!isRecord(entry)) continue;
    const sourceId = readNonEmptyString(entry.sourceId);
    const targetId = readNonEmptyString(entry.targetId);
    if (!sourceId || !targetId) continue;
    if (sourceId === targetId) {
      selfLoopEdgeCount += 1;
      continue;
    }
    if (
      memoryIds.size > 0 &&
      (!memoryIds.has(sourceId) || !memoryIds.has(targetId))
    ) {
      danglingEdgeCount += 1;
      continue;
    }
    connectedIds.add(sourceId);
    connectedIds.add(targetId);
  }

  let orphanMemoryCount = 0;
  for (const id of memoryIds) {
    if (!connectedIds.has(id)) {
      orphanMemoryCount += 1;
    }
  }

  const typeCounts: ImportTypeCount[] = Array.from(
    typeCountMap,
    ([type, count]) => ({ count, type }),
  ).sort((left, right) => right.count - left.count || left.type.localeCompare(right.type));

  return {
    bytes: new TextEncoder().encode(text).byteLength,
    danglingEdgeCount,
    duplicateMemoryIdCount,
    edgeCount: rawEdges.length,
    exportedAt:
      typeof parsed.exportedAt === "string" ? parsed.exportedAt : null,
    memoryCount: parsed.memories.length,
    ok: true,
    orphanMemoryCount,
    selfLoopEdgeCount,
    tenantId: readNonEmptyString(parsed.tenantId),
    typeCounts,
    version: typeof parsed.version === "number" ? parsed.version : null,
  };
}

export function formatImportBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Formats a compact plaintext/Markdown summary of a server import preview. */
export function formatImportPreviewSummaryText(
  preview: GraphImportPreviewResult,
): string {
  const summary = getGraphImportPreviewSummary(preview);
  const lines = [
    `Graph Import Preview (${preview.tenantId}, mode=${preview.mode})`,
    `- Status: ${summary.status}`,
    `- Incoming: ${summary.memoriesImported} memories, ${summary.edgesImported} edges`,
    `- New: ${summary.newMemories}, Changed: ${summary.changedDuplicates}, Duplicates: ${summary.duplicateMemories}`,
    `- Actions: skip=${summary.memoriesSkipped}, overwrite=${summary.memoriesOverwritten}, merge=${summary.memoriesMerged}, delete=${preview.impact.wouldDelete.memories}`,
  ];
  const conflicts = preview.conflicts.fieldConflicts;
  if (conflicts.length > 0) {
    lines.push(`- Field conflicts (${conflicts.length}):`);
    for (const conflict of conflicts.slice(0, 20)) {
      lines.push(`  - ${conflict.id}: ${conflict.fields.join(", ")}`);
    }
    if (conflicts.length > 20) {
      lines.push(`  - ...and ${conflicts.length - 20} more`);
    }
  }
  return `${lines.join("\n")}\n`;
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
