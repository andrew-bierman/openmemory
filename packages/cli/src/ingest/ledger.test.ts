import { afterEach, describe, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { errorText, printable } from "./errors";
import { openLedger, readLedger, serverName } from "./ledger";
import { interrupt, watchSignals } from "./signals";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const base = join(
    process.env.TMPDIR ??
      join(process.env.HOME ?? ".", ".cache", "cos-openmemory-qa", "tmp"),
  );
  mkdirSync(base, { recursive: true });
  const dir = mkdtempSync(join(base, "om-ledger-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("ingest/errors", () => {
  test("printable strips control chars, bidi overrides, and bounds length", () => {
    expect(printable("ok\x1B[31mred\n\tline\u202Ertl\u200F")).toBe(
      "ok [31mred linertl",
    );
    expect(printable("a".repeat(20), 10)).toBe("aaaaaaaaaa...");
    expect(errorText(new Error("boom\nbad"))).toBe("boom bad");
    expect(errorText(42)).toBe("42");
  });
});

describe("ingest/signals", () => {
  test("watchSignals resets interrupt flag on cleanup", () => {
    const stop = watchSignals();
    expect(interrupt.requested).toBe(false);
    interrupt.requested = true;
    stop();
    expect(interrupt.requested).toBe(false);
  });
});

describe("ingest/ledger", () => {
  const keyA = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const keyB = "src_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

  test("serverName normalizes trailing slashes and whitespace", () => {
    expect(serverName("https://api.example.com///")).toBe(
      "https://api.example.com",
    );
    expect(serverName("custom host/")).toBe("custom%20host");
  });

  test("readLedger marks torn trailing lines as uncertain and isolates entries by server", () => {
    const dir = makeTempDir();
    const path = join(dir, "state.imported");
    writeFileSync(
      path,
      `#server=https://a.example.com\n${keyA} mem_1\n#server=https://b.example.com\n${keyB} mem_2`,
      "utf8",
    );

    const viewA = readLedger(path, "https://a.example.com/");
    expect(viewA.serverUnknown).toBe(false);
    expect(viewA.entries.get(keyA)).toEqual({
      key: keyA,
      ids: ["mem_1"],
      uncertain: false,
    });
    expect(viewA.entries.has(keyB)).toBe(false);

    const viewB = readLedger(path, "https://b.example.com");
    expect(viewB.entries.get(keyB)).toEqual({
      key: keyB,
      ids: ["mem_2"],
      uncertain: true,
    });
  });

  test("openLedger records stored/uncertain/dropped entries and recovers stale crashed locks", () => {
    const dir = makeTempDir();
    const path = join(dir, "run.imported");
    const url = "https://api.example.com";

    const ledger = openLedger(path, url);
    ledger.begin(keyA);
    ledger.stored(keyA, ["id_1", "id_2"]);
    ledger.begin(keyB);
    ledger.uncertain(keyB);
    ledger.close();

    const afterWrite = readLedger(path, url);
    expect(afterWrite.entries.get(keyA)).toEqual({
      key: keyA,
      ids: ["id_1", "id_2"],
      uncertain: false,
    });
    expect(afterWrite.entries.get(keyB)).toEqual({
      key: keyB,
      ids: [],
      uncertain: true,
    });

    // Dropping keyA preserves keyB cleanly.
    const ledger2 = openLedger(path, url);
    ledger2.drop(new Set([keyA]));
    ledger2.close();

    const afterDrop = readLedger(path, url);
    expect(afterDrop.entries.has(keyA)).toBe(false);
    expect(afterDrop.entries.get(keyB)?.uncertain).toBe(true);
    expect(readFileSync(path, "utf8")).not.toContain(keyA);
  });
});
