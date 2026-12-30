import type { GraphExportPayload } from "@openmemory/core";
import { describe, expect, test } from "vitest";
import { readZip, writeZip } from "../src/gemini/archive";
import {
  GEMINI_CATEGORIES,
  GEMINI_LIMITS,
  GEMINI_SIDECAR_ENTRY,
  GEMINI_TEXT_ENTRY,
} from "../src/gemini/contract";
import {
  formatGeminiMemoryText,
  parseGeminiMemoryText,
} from "../src/gemini/memory-text";
import {
  buildGeminiExport,
  encodeBase64,
  resolveGeminiImport,
} from "../src/gemini/profile";

type Memory = GraphExportPayload["memories"][number];
const NOW = "2026-06-15T12:00:00.000Z";
const encode = (value: string) => new TextEncoder().encode(value);

function memory(id: string, overrides: Partial<Memory> = {}): Memory {
  return {
    id,
    content: `Content of ${id}`,
    source: "test",
    tags: [],
    metadata: {},
    type: "fact",
    status: "active",
    isLatest: true,
    confidence: 0.8,
    importance: 0.5,
    entityIds: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

const exportOf = (memories: Memory[], exportedAt = NOW) =>
  buildGeminiExport({ exportedAt, memories });
const importOf = (payload: unknown, existing: Memory[] = []) =>
  resolveGeminiImport({
    payload,
    loadExisting: async () => existing,
    now: NOW,
  });
const zipOf = (files: Record<string, string | Uint8Array>) => ({
  archive: encodeBase64(
    writeZip(
      Object.entries(files).map(([name, data]) => ({
        name,
        data: typeof data === "string" ? encode(data) : data,
      })),
    ),
  ),
});

describe("Gemini contract constants", () => {
  test("pins limits, categories, and error identity", () => {
    expect(GEMINI_LIMITS).toEqual({
      maxArchiveBytes: 8 * 1024 * 1024,
      maxInflatedBytes: 8 * 1024 * 1024,
      maxTextChars: 2 * 1024 * 1024,
      maxStatementChars: 200_000,
      maxEvidenceChars: 2_000,
      maxEntries: 16,
      maxMemories: 10_000,
      maxWarnings: 50,
    });
    expect(GEMINI_CATEGORIES.map(({ id, type }) => `${id}:${type}`)).toEqual([
      "demographics:profile",
      "preferences:preference",
      "relationships:fact",
      "events:fact",
      "instructions:procedure",
    ]);
  });
});

describe("Gemini text normalization and recovery", () => {
  test("reads fenced markdown with BOM/CRLF and reports ignored preamble", () => {
    const parsed = parseGeminiMemoryText(
      `\uFEFFHere is the summary:\r\n\`\`\`markdown\r\n## Interests & Preferences\r\n**Likes green tea.**\r\n– Evidence: User said "I prefer green tea". Date: 2026-03-04.\r\n\`\`\`\r\n`,
    );
    expect(parsed.items).toEqual([
      {
        category: "preferences",
        statement: "Likes green tea.",
        evidence: 'User said "I prefer green tea"',
        date: "2026-03-04",
      },
    ]);
    expect(parsed.warnings).toEqual([
      {
        line: 1,
        message: "Text before the first section heading was ignored.",
      },
    ]);
    expect(parsed.warningCount).toBe(1);
  });

  test("normalizes whitespace and wrapped evidence deterministically", () => {
    const raw =
      'Instructions\r\n  Answer\tin   French.\r\n– Evidence: User said "Please use\r\nFrench". Date: [2026-04-05].\r\n';
    const parsed = parseGeminiMemoryText(raw);
    expect(parsed.items).toEqual([
      {
        category: "instructions",
        statement: "Answer in French.",
        evidence: 'User said "Please use French"',
        date: "2026-04-05",
      },
    ]);
    const formatted = formatGeminiMemoryText(parsed.items);
    expect(parseGeminiMemoryText(formatted).items).toEqual(parsed.items);
  });

  test("caps evidence and parsed entries at strict bounds", async () => {
    const longEvidence = "x".repeat(GEMINI_LIMITS.maxEvidenceChars + 20);
    const truncated = parseGeminiMemoryText(
      `Instructions\nBe brief.\n– Evidence: ${longEvidence}.\n`,
    );
    expect(truncated.items[0]?.evidence).toHaveLength(
      GEMINI_LIMITS.maxEvidenceChars,
    );
    expect(truncated.warnings[0]?.message).toContain("shortened");

    const lines = Array.from(
      { length: GEMINI_LIMITS.maxMemories + 5 },
      (_, index) => `Remember item ${index}.`,
    );
    const overflow = `Instructions\n${lines.join("\n")}`;
    expect(parseGeminiMemoryText(overflow).items).toHaveLength(
      GEMINI_LIMITS.maxMemories + 1,
    );
    await expect(importOf({ text: overflow })).rejects.toMatchObject({
      code: "invalid_gemini_import",
      message: expect.stringContaining("at most"),
    });
  });
});

describe("Gemini profile bounds and malformed archive recovery", () => {
  test("rejects sidecars that are malformed or over the memory limit", async () => {
    const text = "Instructions\nBe brief.\n";
    const memories = Array.from(
      { length: GEMINI_LIMITS.maxMemories + 1 },
      () => ({}),
    );
    const oversized = JSON.stringify({
      format: "openmemory-gemini",
      version: 1,
      textSha256: "0".repeat(64),
      memories,
    });
    const withSidecar = (sidecar: string) =>
      importOf(
        zipOf({ [GEMINI_TEXT_ENTRY]: text, [GEMINI_SIDECAR_ENTRY]: sidecar }),
      );
    await expect(withSidecar(oversized)).rejects.toMatchObject({
      code: "invalid_gemini_import",
      message: expect.stringContaining("at most"),
    });
    await expect(withSidecar("{")).rejects.toMatchObject({
      code: "invalid_gemini_archive",
    });
  });

  test("refuses exports its own text or sidecar import would reject", async () => {
    const rejectsExport = (content: string) =>
      expect(exportOf([memory("m", { content })])).rejects.toMatchObject({
        code: "gemini_export_too_large",
      });
    await rejectsExport("x".repeat(GEMINI_LIMITS.maxStatementChars + 1));
    await rejectsExport(`x${" ".repeat(GEMINI_LIMITS.maxStatementChars)}`);

    const atLimit = memory("at-limit", {
      content: "x".repeat(GEMINI_LIMITS.maxStatementChars),
    });
    const exported = await exportOf([atLimit]);
    const reimported = await importOf({
      archive: encodeBase64(exported.archive),
    });
    expect(reimported.graphExport.memories).toHaveLength(1);

    const shared = "x".repeat(GEMINI_LIMITS.maxStatementChars);
    const tooMuchText = Array.from({ length: 11 }, (_, index) =>
      memory(`m${index}`, { content: shared }),
    );
    await expect(exportOf(tooMuchText)).rejects.toMatchObject({
      code: "gemini_export_too_large",
    });
  });
});

describe("Gemini archive writer contract", () => {
  test("writes the entry limit and refuses archives the reader refuses", async () => {
    const data = encode("x");
    const atLimit = Array.from(
      { length: GEMINI_LIMITS.maxEntries },
      (_, i) => ({
        name: `file-${i}.txt`,
        data,
      }),
    );
    expect((await readZip(writeZip(atLimit))).size).toBe(
      GEMINI_LIMITS.maxEntries,
    );
    expect(() =>
      writeZip([...atLimit, { name: "overflow.txt", data }]),
    ).toThrow(expect.objectContaining({ code: "gemini_export_too_large" }));
    const badNames = ["", "/absolute", "../escape", "C:drive", "\uD800.txt"];
    for (const name of badNames) {
      expect(() => writeZip([{ name, data }])).toThrow(
        expect.objectContaining({ code: "invalid_gemini_archive" }),
      );
    }
    expect(() =>
      writeZip([
        { name: "Notes.txt", data },
        { name: "notes.txt", data },
      ]),
    ).toThrow(expect.objectContaining({ code: "invalid_gemini_archive" }));
  });
});
