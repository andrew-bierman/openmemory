import { describe, expect, test } from "vitest";
import {
  formatImportBytes,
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
