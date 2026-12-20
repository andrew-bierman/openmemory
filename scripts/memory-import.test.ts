import { describe, expect, test } from "bun:test";
import { parseRecords, parseState, recordKey, storedId } from "./memory-import";

describe("memory-import", () => {
  test("parses JSONL records and skips blank lines", () => {
    const records = parseRecords(
      '{"content":" Andrew prefers Bun ","type":"preference","tags":["bun"]}\n\n{"content":"OpenMemory runs on Cloudflare"}\n',
    );
    expect(records).toEqual([
      {
        content: "Andrew prefers Bun",
        type: "preference",
        tags: ["bun"],
        metadata: undefined,
      },
      {
        content: "OpenMemory runs on Cloudflare",
        type: undefined,
        tags: undefined,
        metadata: undefined,
      },
    ]);
  });

  test("keeps extra candidate fields as metadata", () => {
    const [record] = parseRecords(
      '{"content":"x","importance":0.9,"evidence":"repos.txt","metadata":{"source":"backfill"}}',
    );
    expect(record.metadata).toEqual({
      importance: 0.9,
      evidence: "repos.txt",
      source: "backfill",
    });
  });

  test("rejects empty content and unknown types with the line number", () => {
    expect(() => parseRecords('{"content":"ok"}\n{"content":"  "}')).toThrow(
      "line 2",
    );
    expect(() => parseRecords('{"content":"x","type":"rumor"}')).toThrow(
      "unknown type rumor",
    );
  });

  test("keys ignore whitespace and case so re-runs stay idempotent", () => {
    expect(recordKey({ content: "Andrew  uses Rex" })).toBe(
      recordKey({ content: "andrew uses rex" }),
    );
    expect(recordKey({ content: "Andrew uses Rex" })).not.toBe(
      recordKey({ content: "Andrew uses cmux" }),
    );
  });

  test("reads state written before and after ids were recorded", () => {
    expect(parseState("abc\ndef mem_1\n\n")).toEqual([
      { key: "abc" },
      { key: "def", id: "mem_1" },
    ]);
  });

  test("extracts the memory id from the remember reply", () => {
    expect(
      storedId([
        { type: "text", text: "Stored mem_4ebc-2cef: Andrew uses Rex" },
      ]),
    ).toBe("mem_4ebc-2cef");
    expect(
      storedId([{ type: "text", text: "Memory not stored" }]),
    ).toBeUndefined();
  });
});
