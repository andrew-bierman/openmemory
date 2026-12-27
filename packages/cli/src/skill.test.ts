import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { type CliDeps, runCli } from "./cli";

let directory: string;
let out: string[];
let err: string[];

const deps = (overrides: CliDeps = {}): CliDeps => ({
  baseUrl: "https://memory.example.test",
  configDir: join(directory, "config"),
  home: directory,
  env: {},
  sleep: async () => {},
  out: (line) => out.push(line),
  err: (line) => err.push(line),
  ...overrides,
});

const cli = (args: string[], overrides?: CliDeps) =>
  runCli(args, deps(overrides));

beforeEach(() => {
  const root = join(homedir(), ".cache", "openmemory-cli-skill-test");
  mkdirSync(root, { recursive: true });
  directory = mkdtempSync(join(root, "skill-"));
  out = [];
  err = [];
});

afterEach(() => rmSync(directory, { recursive: true, force: true }));

describe("skill", () => {
  test("installs openmemory skill to ~/.agents/skills/openmemory/SKILL.md by default", async () => {
    const target = join(
      directory,
      ".agents",
      "skills",
      "openmemory",
      "SKILL.md",
    );
    expect(await cli(["skill"])).toBe(0);
    expect(existsSync(target)).toBe(true);
    const expected = readFileSync(
      resolve(import.meta.dirname, "../../../skills/openmemory/SKILL.md"),
      "utf8",
    );
    expect(readFileSync(target, "utf8")).toBe(expected);
    expect(out[0]).toContain("Installed openmemory skill");

    // Re-running is idempotent and reports unchanged.
    out = [];
    expect(await cli(["skill", "install", "--json"])).toBe(0);
    expect(JSON.parse(out[0] ?? "")).toEqual({
      dir: join(directory, ".agents", "skills"),
      dryRun: false,
      skills: [{ name: "openmemory", path: target, status: "unchanged" }],
    });
  });

  test("updates an outdated skill file and supports --dry-run", async () => {
    const customDir = join(directory, "custom-skills");
    const target = join(customDir, "openmemory", "SKILL.md");
    mkdirSync(join(customDir, "openmemory"), { recursive: true });
    writeFileSync(target, "stale\n", "utf8");

    expect(
      await cli([
        "skill",
        "install",
        "--dir",
        customDir,
        "--dry-run",
        "--json",
      ]),
    ).toBe(0);
    expect(JSON.parse(out[0] ?? "")).toEqual({
      dir: customDir,
      dryRun: true,
      skills: [{ name: "openmemory", path: target, status: "updated" }],
    });
    expect(readFileSync(target, "utf8")).toBe("stale\n");

    out = [];
    expect(await cli(["skill", "install", "--dir", customDir])).toBe(0);
    expect(out[0]).toContain("Updated openmemory skill");
    expect(readFileSync(target, "utf8")).not.toBe("stale\n");
  });

  test("installs all bundled skills with --all", async () => {
    const customDir = join(directory, "all-skills");
    expect(
      await cli(["skill", "install", "--all", "--dir", customDir, "--json"]),
    ).toBe(0);
    const parsed = JSON.parse(out[0] ?? "") as {
      skills: { name: string; status: string }[];
    };
    expect(parsed.skills.map((s) => s.name)).toEqual([
      "openmemory",
      "openmemory-backfill",
    ]);
    expect(existsSync(join(customDir, "openmemory", "SKILL.md"))).toBe(true);
    expect(existsSync(join(customDir, "openmemory-backfill", "SKILL.md"))).toBe(
      true,
    );
  });

  test("lists and shows bundled skills", async () => {
    expect(await cli(["skill", "list", "--json"])).toBe(0);
    const listData = JSON.parse(out[0] ?? "") as {
      skills: { name: string; description: string }[];
    };
    expect(listData.skills.map((s) => s.name)).toEqual([
      "openmemory",
      "openmemory-backfill",
    ]);
    expect(listData.skills[0]?.description).toContain("OpenMemory");

    out = [];
    expect(await cli(["skill", "show", "openmemory"])).toBe(0);
    expect(out[0]).toContain("name: openmemory");
  });

  test.each([
    [["skill", "bogus"], 'Unknown skill command "bogus"'],
    [["skill", "install", "bogus"], 'Unknown skill "bogus"'],
    [["skill", "install", "--all", "openmemory"], "does not take a skill name"],
    [["skill", "install", "a", "b"], "Unexpected argument: b"],
    [["skill", "list", "extra"], "Unexpected argument: extra"],
    [["skill", "list", "--dir", "custom-dir"], "--dir does not apply"],
    [["skill", "show", "--dry-run"], "--dry-run does not apply"],
  ])("%j exits 2", async (args, message) => {
    expect(await cli(args)).toBe(2);
    expect(err.join("\n")).toContain(message);
  });
});
