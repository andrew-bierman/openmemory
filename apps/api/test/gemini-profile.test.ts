import type { GraphExportPayload } from "@openmemory/core";
import { describe, expect, test } from "vitest";
import { readZip, writeZip } from "../src/gemini/archive";
import {
  GEMINI_LIMITS,
  GEMINI_SIDECAR_ENTRY,
  GEMINI_SOURCE,
  GEMINI_TEXT_ENTRY,
  GeminiProfileError,
} from "../src/gemini/contract";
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

/** Entries of an export, for tests that tamper with one of them. */
async function exportedFiles(memories: Memory[]) {
  const entries = await readZip((await exportOf(memories)).archive);
  const read = (name: string) => new TextDecoder().decode(entries.get(name));
  return {
    text: read(GEMINI_TEXT_ENTRY),
    sidecar: JSON.parse(read(GEMINI_SIDECAR_ENTRY)) as Record<string, unknown>,
  };
}

const TEXT = `Demographics Information
The user's name is Ada.
– Evidence: User said "call me Ada". Date: 2026-01-02.

Instructions
Always answer in French.
– Evidence: User said "French please". Date: [2026-02-03].
`;

describe("buildGeminiExport", () => {
  test("gives identical bytes for the same graph, whatever the export time or row order", async () => {
    const memories = [memory("b"), memory("a"), memory("c")];
    const first = await exportOf(memories);
    const second = await exportOf(
      [...memories].reverse(),
      "2026-07-01T00:00:00.000Z",
    );
    expect(second.archive).toEqual(first.archive);
    expect([...(await readZip(first.archive)).keys()].sort()).toEqual(
      [GEMINI_TEXT_ENTRY, GEMINI_SIDECAR_ENTRY].sort(),
    );
  });

  test("orders by category, then createdAt, then id", async () => {
    const { sidecar } = await exportedFiles([
      memory("instruction", { type: "procedure" }),
      memory("event-b"),
      memory("event-a"),
      memory("event-old", { createdAt: "2025-01-01T00:00:00.000Z" }),
      memory("person", { type: "profile" }),
    ]);
    expect((sidecar.memories as Memory[]).map(({ id }) => id)).toEqual([
      "person",
      "event-old",
      "event-a",
      "event-b",
      "instruction",
    ]);
  });

  test("omits and counts inactive, outdated and expired memories", async () => {
    const result = await exportOf([
      memory("kept", { validUntil: "2026-06-15T12:00:00.001Z" }),
      memory("forgotten", { status: "forgotten" }),
      memory("outdated", { isLatest: false }),
      memory("expired", { validUntil: NOW }),
    ]);
    expect(result).toMatchObject({ memoryCount: 1, omittedCount: 3 });
    expect(result.text).toContain("Content of kept");
    expect(result.text).not.toMatch(/forgotten|outdated|expired/);
  });

  test("maps memory types to categories and prefers a saved category", async () => {
    const { text } = await exportOf([
      memory("m1", { type: "profile", content: "Is Ada." }),
      memory("m2", { type: "preference", content: "Likes tea." }),
      memory("m3", { type: "procedure", content: "Be brief." }),
      memory("m4", { type: "decision", content: "Chose Bun." }),
      memory("m5", {
        content: "Has a sister.",
        metadata: { gemini: { category: "relationships" } },
      }),
      memory("m6", {
        type: "preference",
        content: "Likes jam.",
        metadata: { gemini: { category: "nonsense" } },
      }),
    ]);
    const { graphExport } = await importOf({ text });
    expect(
      Object.fromEntries(
        graphExport.memories.map(({ content, metadata }) => [
          content,
          (metadata.gemini as { category: string }).category,
        ]),
      ),
    ).toEqual({
      "Is Ada.": "demographics",
      "Likes tea.": "preferences",
      "Be brief.": "instructions",
      "Chose Bun.": "events",
      "Has a sister.": "relationships",
      "Likes jam.": "preferences",
    });
  });

  test("never invents a user quote, and keeps saved evidence and dates", async () => {
    const plain = await exportOf([
      memory("m", { type: "decision", content: "Two\n  lines" }),
    ]);
    expect(plain.text).toContain("Two lines");
    expect(plain.text).toContain("OpenMemory decision memory");
    expect(plain.text).toContain("2026-01-01");
    expect(plain.text).not.toMatch(/User said|["“]/);

    const saved = await exportOf([
      memory("m", {
        metadata: {
          gemini: { evidence: 'User said "hi".', date: "2025-03-04" },
        },
      }),
    ]);
    expect(saved.text).toContain('User said "hi".');
    expect(saved.text).toContain("2025-03-04");

    const impossibleDate = await exportOf([
      memory("m", {
        metadata: { gemini: { date: "2025-02-30" } },
        validFrom: "2025-05-06T00:00:00.000Z",
      }),
    ]);
    expect(impossibleDate.text).toContain("2025-05-06");
    expect(impossibleDate.text).not.toContain("2025-02-30");
  });

  test("rejects an export its own import would refuse", async () => {
    const tooMany = Array.from(
      { length: GEMINI_LIMITS.maxMemories + 1 },
      (_, index) => memory(`m${index}`),
    );
    await expect(exportOf(tooMany)).rejects.toMatchObject({
      code: "gemini_export_too_large",
    });

    const content = "x".repeat(200_000);
    const tooBig = Array.from({ length: 25 }, (_, index) =>
      memory(`m${index}`, { content }),
    );
    await expect(exportOf(tooBig)).rejects.toMatchObject({
      code: "gemini_export_too_large",
    });
  });
});

describe("resolveGeminiImport from an archive", () => {
  test("round-trips an unedited export through the sidecar", async () => {
    const original = memory("mem_1", {
      type: "insight",
      content: "Line one\nLine two — café",
      tags: ["keep"],
      metadata: { nested: { value: 1 } },
      entityIds: ["ada"],
      accessCount: 4,
      supersedesId: "mem_0",
    });
    const { archive } = await exportOf([original]);
    const result = await importOf({ archive: encodeBase64(archive) });
    const { supersedesId: _dropped, ...expected } = original;
    expect(result.graphExport.memories).toEqual([expected]);
    expect(result.summary).toEqual({
      origin: "sidecar",
      parsed: 1,
      duplicates: 0,
      forgotten: 0,
      warnings: [],
      warningCount: 0,
    });
  });

  test("uses the text when it was edited after the export", async () => {
    const { text, sidecar } = await exportedFiles([
      memory("mem_1", { content: "Likes tea." }),
    ]);
    const { graphExport, summary } = await importOf(
      zipOf({
        [GEMINI_TEXT_ENTRY]: text.replace("Likes tea.", "Likes coffee."),
        [GEMINI_SIDECAR_ENTRY]: JSON.stringify(sidecar),
      }),
    );
    expect(summary.origin).toBe("text");
    expect(graphExport.memories.map(({ content }) => content)).toEqual([
      "Likes coffee.",
    ]);
  });

  test("rejects a malformed sidecar instead of falling back to the text", async () => {
    const { text, sidecar } = await exportedFiles([memory("mem_1")]);
    const [record] = sidecar.memories as Memory[];
    const sidecars: Array<string | Uint8Array> = [
      "{",
      "null",
      new Uint8Array([0x22, 0xff, 0x22]),
      JSON.stringify({ ...sidecar, version: 2 }),
      JSON.stringify({ ...sidecar, extra: true }),
      JSON.stringify({ ...sidecar, memories: [{ id: "mem_1" }] }),
      JSON.stringify({ ...sidecar, memories: [record, record] }),
      JSON.stringify({
        ...sidecar,
        memories: [{ ...record, status: "forgotten" }],
      }),
    ];
    for (const data of sidecars) {
      await expect(
        importOf(
          zipOf({ [GEMINI_TEXT_ENTRY]: text, [GEMINI_SIDECAR_ENTRY]: data }),
        ),
      ).rejects.toMatchObject({ code: "invalid_gemini_archive" });
    }
  });

  test("reads a ZIP that only holds text, under any .txt or .md name", async () => {
    for (const name of [GEMINI_TEXT_ENTRY, "notes.md"]) {
      const { graphExport, summary } = await importOf(zipOf({ [name]: TEXT }));
      expect(summary).toMatchObject({ origin: "text", parsed: 2 });
      expect(graphExport.memories).toHaveLength(2);
    }
  });

  test("rejects chat-history and Takeout archives with an explanation", async () => {
    const archives: Array<Record<string, string>> = [
      { "conversations.json": "[]", "user.json": "{}" },
      { "Takeout/My Activity/Gemini Apps/MyActivity.html": "<html></html>" },
      { "one.txt": TEXT, "two.txt": TEXT },
    ];
    for (const files of archives) {
      await expect(importOf(zipOf(files))).rejects.toMatchObject({
        code: "invalid_gemini_archive",
        message: expect.stringMatching(/Chat-history and Google Takeout/),
      });
    }
  });

  test("rejects bad base64, non-ZIP bytes, invalid UTF-8 and oversized archives", async () => {
    for (const payload of [
      { archive: "not base64!" },
      { archive: btoa("not a zip") },
      zipOf({ [GEMINI_TEXT_ENTRY]: new Uint8Array([0xc3, 0x28]) }),
    ]) {
      await expect(importOf(payload)).rejects.toMatchObject({
        code: "invalid_gemini_archive",
      });
    }
    // "!" is not base64, so this also shows the size is checked first.
    const oversized = "!".repeat(
      Math.ceil(GEMINI_LIMITS.maxArchiveBytes / 3) * 4 + 1,
    );
    await expect(importOf({ archive: oversized })).rejects.toMatchObject({
      code: "gemini_archive_too_large",
    });
  });
});

describe("resolveGeminiImport from text", () => {
  test("turns entries into memory records", async () => {
    const { graphExport } = await importOf({ text: TEXT });
    expect(graphExport).toMatchObject({
      version: 1,
      exportedAt: NOW,
      edges: [],
    });
    expect(graphExport.memories[0]).toMatchObject({
      id: expect.stringMatching(/^mem_gemini_[0-9a-f]{32}$/),
      content: "The user's name is Ada.",
      type: "profile",
      source: GEMINI_SOURCE,
      tags: [GEMINI_SOURCE],
      metadata: { gemini: { category: "demographics", date: "2026-01-02" } },
      validFrom: "2026-01-02T00:00:00.000Z",
      confidence: 0.8,
      importance: 0.5,
      createdAt: NOW,
      updatedAt: NOW,
    });
    expect(graphExport.memories[1]?.type).toBe("procedure");
    const again = await importOf({ text: TEXT });
    expect(again.graphExport.memories).toEqual(graphExport.memories);
  });

  test("keeps a future date as metadata without setting validFrom", async () => {
    const { graphExport } = await importOf({
      text: TEXT.replace("2026-01-02", "2026-06-16"),
    });
    expect(graphExport.memories[0]).toMatchObject({
      metadata: { gemini: { date: "2026-06-16" } },
    });
    expect(graphExport.memories[0]).not.toHaveProperty("validFrom");
  });

  test("drops duplicate content but leaves known ids for the merge to skip", async () => {
    const first = await importOf({ text: TEXT });
    const [ada, french] = first.graphExport.memories;
    if (!ada || !french) throw new Error("expected two memories");

    const { graphExport, summary } = await importOf({ text: TEXT }, [
      ada,
      memory("other", { content: "  ALWAYS answer\nin Ｆrench. " }),
    ]);
    expect(graphExport.memories.map(({ id }) => id)).toEqual([ada.id]);
    expect(summary).toMatchObject({ parsed: 2, duplicates: 1 });

    const forgotten = await importOf({ text: TEXT }, [
      memory("other", { content: french.content, status: "forgotten" }),
    ]);
    expect(forgotten.summary).toMatchObject({ duplicates: 0, forgotten: 1 });
    expect(forgotten.graphExport.memories.map(({ id }) => id)).toEqual([
      ada.id,
    ]);
  });

  test("keeps distinct sidecar memories that share their content", async () => {
    const twins = [
      memory("a", { content: "Same note", type: "fact" }),
      memory("b", { content: "Same note", type: "decision" }),
    ];
    const { archive } = await buildGeminiExport({
      exportedAt: NOW,
      memories: twins,
    });
    const { graphExport } = await importOf({ archive: encodeBase64(archive) });
    expect(graphExport.memories.map(({ id }) => id)).toEqual(
      twins.map(({ id }) => id),
    );
  });

  test("imports a fact whose existing copy has expired", async () => {
    const { graphExport, summary } = await importOf({ text: TEXT }, [
      memory("old", {
        content: "The user's name is Ada.",
        validUntil: "2020-01-01T00:00:00.000Z",
      }),
    ]);
    expect(graphExport.memories).toHaveLength(2);
    expect(summary.duplicates).toBe(0);
  });

  test("does not load the graph for an invalid payload", async () => {
    let loads = 0;
    const loadExisting = async () => {
      loads += 1;
      return [];
    };
    for (const payload of [{}, { text: "" }, { archive: "%%" }]) {
      await expect(
        resolveGeminiImport({ payload, loadExisting, now: NOW }),
      ).rejects.toBeInstanceOf(GeminiProfileError);
    }
    expect(loads).toBe(0);
  });

  test("keeps the sidecar when the export was re-zipped inside a folder", async () => {
    const { archive } = await exportOf([memory("a", { tags: ["kept"] })]);
    const nested = writeZip(
      [...(await readZip(archive))].map(([name, data]) => ({
        name: `my-export/${name}`,
        data,
      })),
    );
    const { graphExport, summary } = await importOf({
      archive: encodeBase64(nested),
    });
    expect(summary.origin).toBe("sidecar");
    expect(graphExport.memories[0]?.tags).toEqual(["kept"]);
  });

  test("rejects oversized text and statements", async () => {
    for (const text of [
      `Instructions\n${"a\n".repeat(GEMINI_LIMITS.maxTextChars / 2)}`,
      `Instructions\n${"a\n".repeat(GEMINI_LIMITS.maxMemories + 5)}`,
      `Instructions\n${"\uFDFA".repeat(GEMINI_LIMITS.maxStatementChars + 1)}`,
    ]) {
      await expect(importOf({ text })).rejects.toMatchObject({
        code: "invalid_gemini_import",
      });
    }
  });

  test("drops repeats within the payload", async () => {
    const { graphExport, summary } = await importOf({
      text: TEXT.replace("Always answer in French.", "the user's NAME is Ada."),
    });
    expect(graphExport.memories).toHaveLength(1);
    expect(summary).toMatchObject({ parsed: 2, duplicates: 1 });
  });

  test("succeeds with no memories when everything is a duplicate", async () => {
    const { graphExport, summary } = await importOf({ text: TEXT }, [
      memory("a", { content: "The user's name is Ada." }),
      memory("b", { content: "Always answer in French." }),
    ]);
    expect(graphExport.memories).toEqual([]);
    expect(summary).toMatchObject({ parsed: 2, duplicates: 2 });
  });

  test("reports an import with no entries as empty", async () => {
    const { archive } = await exportOf([]);
    for (const payload of [
      { text: "" },
      { text: "Demographics Information\n" },
      { archive: encodeBase64(archive) },
    ]) {
      await expect(importOf(payload)).rejects.toMatchObject({
        code: "gemini_import_empty",
      });
    }
  });

  test("rejects payloads that are not exactly one of archive or text", async () => {
    for (const payload of [
      null,
      {},
      { text: 1 },
      { text: TEXT, archive: "" },
      { text: TEXT, extra: true },
    ]) {
      await expect(importOf(payload)).rejects.toMatchObject({
        code: "invalid_gemini_import",
      });
    }
  });
});
