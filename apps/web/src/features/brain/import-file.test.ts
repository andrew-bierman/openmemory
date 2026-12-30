import type { GraphImportPreviewResult } from "@openmemory/client";
import { describe, expect, test } from "vitest";
import {
  formatImportBytes,
  formatImportPreviewSummaryText,
  inspectImportPayload,
  MAX_IMPORT_FILE_BYTES,
  readImportFile,
} from "./import-file";

const GOOD = JSON.stringify({
  edges: [{}, {}],
  exportedAt: "2026-07-18T00:00:00.000Z",
  memories: [{}, {}, {}],
  version: 1,
});

describe("inspectImportPayload", () => {
  test("counts memories and edges", () => {
    expect(inspectImportPayload(GOOD)).toMatchObject({
      edgeCount: 2,
      exportedAt: "2026-07-18T00:00:00.000Z",
      memoryCount: 3,
      ok: true,
      version: 1,
    });
  });

  test("tolerates a missing edges list and version", () => {
    expect(inspectImportPayload('{"memories":[]}')).toMatchObject({
      edgeCount: 0,
      exportedAt: null,
      ok: true,
      version: null,
    });
  });

  test.each([
    ["{nope", "not valid JSON"],
    ["[]", "JSON object"],
    ["null", "JSON object"],
    ['{"edges":[]}', "memories"],
    ['{"memories":{}}', "memories"],
  ])("rejects %s", (text, message) => {
    const result = inspectImportPayload(text);
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.error).toContain(message);
  });
});

describe("readImportFile", () => {
  test("returns text and inspection for a valid file", async () => {
    const result = await readImportFile({
      name: "graph.json",
      size: GOOD.length,
      text: async () => GOOD,
    });
    expect(result).toMatchObject({ ok: true, text: GOOD });
  });

  test("refuses oversized files without reading them", async () => {
    let read = false;
    const result = await readImportFile({
      name: "huge.json",
      size: MAX_IMPORT_FILE_BYTES + 1,
      text: async () => {
        read = true;
        return "";
      },
    });
    expect(read).toBe(false);
    expect(result).toMatchObject({ ok: false });
  });

  test("names the file when the content is invalid or unreadable", async () => {
    const bad = await readImportFile({
      name: "a.json",
      size: 3,
      text: async () => "abc",
    });
    expect(bad.ok === false && bad.error).toContain("a.json");
    const unreadable = await readImportFile({
      name: "b.json",
      size: 3,
      text: async () => {
        throw new Error("denied");
      },
    });
    expect(unreadable.ok === false && unreadable.error).toBe(
      "Could not read b.json.",
    );
  });
});

describe("formatImportBytes", () => {
  test("scales units", () => {
    expect(formatImportBytes(512)).toBe("512 B");
    expect(formatImportBytes(2048)).toBe("2.0 KB");
    expect(formatImportBytes(3 * 1024 * 1024)).toBe("3.0 MB");
  });
});

describe("inspectImportPayload structural diagnostics", () => {
  test("extracts tenantId, type counts, orphans, duplicate IDs, self-loops, and dangling edges", () => {
    const raw = JSON.stringify({
      edges: [
        { sourceId: "m1", targetId: "m2" },
        { sourceId: "m1", targetId: "m1" },
        { sourceId: "m1", targetId: "missing-node" },
      ],
      exportedAt: "2026-12-30T00:00:00.000Z",
      memories: [
        { id: "m1", type: "fact" },
        { id: "m2", type: "procedure" },
        { id: "m2", type: "procedure" },
        { id: "m3", type: "fact" },
      ],
      tenantId: "tenant-alpha",
      version: 1,
    });
    const res = inspectImportPayload(raw);
    expect(res).toMatchObject({
      danglingEdgeCount: 1,
      duplicateMemoryIdCount: 1,
      edgeCount: 3,
      memoryCount: 4,
      ok: true,
      orphanMemoryCount: 1,
      selfLoopEdgeCount: 1,
      tenantId: "tenant-alpha",
      typeCounts: [
        { count: 2, type: "fact" },
        { count: 2, type: "procedure" },
      ],
    });
  });

  test("formatImportPreviewSummaryText includes tenant, counts, and conflicts", () => {
    const preview = {
      candidates: {
        newMemoryIds: ["mem-1", "mem-2"],
      },
      conflictPolicy: "semantic_merge",
      conflicts: {
        changedMemoryIds: ["mem-42"],
        duplicateMemoryIds: ["mem-42"],
        fieldConflicts: [{ fields: ["content", "tags"], id: "mem-42" }],
      },
      impact: {
        edgesImported: 2,
        memoriesImported: 3,
        memoriesMerged: 1,
        memoriesOverwritten: 0,
        memoriesSkipped: 0,
        wouldDelete: { edges: 0, memories: 0 },
      },
      mode: "merge",
      tenantId: "tenant-alpha",
    } as unknown as GraphImportPreviewResult;

    const text = formatImportPreviewSummaryText(preview);
    expect(text).toContain("tenant-alpha");
    expect(text).toContain("Incoming: 3 memories, 2 edges");
    expect(text).toContain("mem-42: content, tags");
  });
});
