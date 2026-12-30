import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openLedger, readLedger, serverName } from "./ledger";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const base = join(
    process.env.TMPDIR ??
      join(process.env.HOME ?? ".", ".cache", "openmemory-xhigh", "tmp"),
  );
  mkdirSync(base, { recursive: true });
  const dir = mkdtempSync(join(base, "om-ledger-perf-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("ledger single-pass parser and section detection", () => {
  const keyA = "11111111111111111111111111111111";
  const keyB = "22222222222222222222222222222222";
  const keyC = "src_33333333333333333333333333333333";

  test("attributes pre-header lines to the first #server marker and deduplicates repeated ids", () => {
    const dir = makeTempDir();
    const path = join(dir, "multi.imported");
    writeFileSync(
      path,
      [
        `${keyA} mem_1 mem_2 mem_1`,
        "#server=https://one.example.com",
        `${keyA} mem_2 mem_3`,
        "#server=https://two.example.com",
        `${keyB} mem_9`,
        "",
      ].join("\n"),
      "utf8",
    );

    const viewOne = readLedger(path, "https://one.example.com/");
    expect(viewOne.serverUnknown).toBe(false);
    expect(viewOne.entries.get(keyA)).toEqual({
      key: keyA,
      ids: ["mem_1", "mem_2", "mem_3"],
      uncertain: false,
    });
    expect(viewOne.entries.has(keyB)).toBe(false);

    const viewTwo = readLedger(path, "https://two.example.com");
    expect(viewTwo.entries.get(keyB)).toEqual({
      key: keyB,
      ids: ["mem_9"],
      uncertain: false,
    });
    expect(viewTwo.entries.has(keyA)).toBe(false);
  });

  test("openLedger reuses trailing server section without duplicating #server headers", () => {
    const dir = makeTempDir();
    const path = join(dir, "append.imported");
    const url = "https://one.example.com";

    const first = openLedger(path, url);
    first.begin(keyA);
    first.stored(keyA, ["mem_1"]);
    first.close();

    const second = openLedger(path, url);
    second.begin(keyC);
    second.stored(keyC, ["mem_2", "mem_3"]);
    second.close();

    const view = readLedger(path, url);
    expect(view.entries.size).toBe(2);
    expect(view.entries.get(keyC)?.ids).toEqual(["mem_2", "mem_3"]);
  });

  test("keeps pre-header entries scoped to Main and isolated from sandbox owners", () => {
    const dir = makeTempDir();
    const path = join(dir, "sandbox.imported");
    const sandboxOwner = serverName("https://one.example.com#sandbox=sb1");
    writeFileSync(
      path,
      [
        `${keyA} mem_main`,
        `#server=${sandboxOwner}`,
        `${keyB} mem_sb`,
        "",
      ].join("\n"),
      "utf8",
    );

    const mainView = readLedger(path, "https://one.example.com");
    expect(mainView.entries.has(keyA)).toBe(true);
    expect(mainView.entries.has(keyB)).toBe(false);

    const sandboxView = readLedger(path, "https://one.example.com#sandbox=sb1");
    expect(sandboxView.entries.has(keyA)).toBe(false);
    expect(sandboxView.entries.get(keyB)?.ids).toEqual(["mem_sb"]);
  });
});
