import { parseConversationTranscript } from "./transcript";

export const INGEST_MAX_FILE_BYTES = 256 * 1024;
const MAX_INGEST_TAGS = 20;
const DOCUMENT_CHUNK_ESTIMATE_CHARS = 1_200;

export const INGEST_SAMPLE_CONVERSATION = [
  "user: We decided to store tenant knowledge graphs in Cloudflare Durable Objects SQLite.",
  "assistant: Noted — keeping per-tenant SQLite state co-located with the worker avoids cross-region fan-out.",
  "user: Remember that every production deploy should run bun run verify before wrangler deploy.",
  "assistant: Saved as a deployment procedure linked to the Cloudflare architecture decision.",
].join("\n");

export type IngestDraftSummary = {
  charCount: number;
  estimatedChunks: number;
  estimatedTokens: number;
  roleCounts: ReadonlyArray<readonly [string, number]>;
  turnCount: number;
  wordCount: number;
};

/** Parses comma- or newline-separated tags into unique trimmed labels. */
export function parseIngestTags(raw: string): string[] {
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const part of raw.split(/[,\n]+/)) {
    const cleaned = part.trim().replace(/^#+/, "").trim();
    if (!cleaned) {
      continue;
    }
    const key = cleaned.toLowerCase();
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    tags.push(cleaned);
    if (tags.length >= MAX_INGEST_TAGS) {
      break;
    }
  }
  return tags;
}

/** Derives a clean source label from an uploaded filename. */
export function inferSourceFromFileName(fileName: string): string {
  const base = fileName
    .replace(/^.*[\\/]/, "")
    .replace(/\.[^.]+$/, "")
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^[.-]+|[.-]+$/g, "");
  return base || "document";
}

/** Detects whether text looks like an explicit `role: message` transcript. */
export function looksLikeConversationTranscript(content: string): boolean {
  const lines = content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 12);
  if (lines.length === 0) {
    return false;
  }
  const roleLinePattern = /^(system|developer|user|assistant|tool)\s*:\s*.+$/i;
  return lines.some((line) => roleLinePattern.test(line));
}

/** Summarizes an ingest draft before submission so users see turn/chunk/token impact. */
export function summarizeIngestDraft(
  content: string,
  mode: "conversation" | "document",
): IngestDraftSummary {
  const trimmed = content.trim();
  if (!trimmed) {
    return {
      charCount: 0,
      estimatedChunks: 0,
      estimatedTokens: 0,
      roleCounts: [],
      turnCount: 0,
      wordCount: 0,
    };
  }
  const charCount = trimmed.length;
  const wordCount = trimmed.split(/\s+/).filter(Boolean).length;
  const estimatedTokens = Math.max(1, Math.ceil(charCount / 4));

  if (mode === "conversation") {
    const messages = parseConversationTranscript(trimmed);
    const counts = new Map<string, number>();
    for (const message of messages) {
      counts.set(message.role, (counts.get(message.role) ?? 0) + 1);
    }
    return {
      charCount,
      estimatedChunks: messages.length,
      estimatedTokens,
      roleCounts: Array.from(counts.entries()),
      turnCount: messages.length,
      wordCount,
    };
  }

  return {
    charCount,
    estimatedChunks: Math.max(
      1,
      Math.ceil(charCount / DOCUMENT_CHUNK_ESTIMATE_CHARS),
    ),
    estimatedTokens,
    roleCounts: [],
    turnCount: 0,
    wordCount,
  };
}
