import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { SourceItem } from "../types";
import { extractWikilinks, parseFrontmatter, planVault } from "./vault";

let root: string;
let logs: string[];
const log = (line: string) => logs.push(line);

beforeEach(() => {
  const base = join(homedir(), ".cache/openmemory-cli-test");
  mkdirSync(base, { recursive: true });
  root = mkdtempSync(join(base, "vault-"));
  logs = [];
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function write(rel: string, content: string, mtime = "2026-03-01") {
  const path = join(root, rel);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
  const when = new Date(`${mtime}T12:00:00Z`);
  utimesSync(path, when, when);
  return path;
}

describe("parseFrontmatter", () => {
  test("reads scalars, inline lists and block lists, and returns the body", () => {
    const { data, body } = parseFrontmatter(
      '---\ntitle: My Note\ntags: [alpha, "beta gamma"]\naliases:\n  - One\n  - Two\ndraft: true\n---\n# Heading\nBody [[Link]]',
    );
    expect(data).toEqual({
      title: "My Note",
      tags: ["alpha", "beta gamma"],
      aliases: ["One", "Two"],
      draft: "true",
    });
    expect(body).toBe("# Heading\nBody [[Link]]");
  });

  test("inline list keeps a quoted entry containing a comma", () => {
    const { data } = parseFrontmatter(
      '---\ntags: [alpha, "beta, gamma", \'delta\']\n---\nBody',
    );
    expect(data.tags).toEqual(["alpha", "beta, gamma", "delta"]);
  });

  test("no fence, and an unclosed fence, leave the text as body", () => {
    expect(parseFrontmatter("plain")).toEqual({ data: {}, body: "plain" });
    const unclosed = "---\ntitle: Nope\nbody";
    expect(parseFrontmatter(unclosed)).toEqual({ data: {}, body: unclosed });
  });
});

describe("extractWikilinks", () => {
  test("strips aliases and headings, dedupes, and keeps order", () => {
    expect(
      extractWikilinks(
        "See [[Alpha|the alpha]], [[Beta#Section]], [[Alpha]], ![embed](x) [[Gamma#^block]] and [[  ]].",
      ),
    ).toEqual(["Alpha", "Beta", "Gamma"]);
    expect(extractWikilinks("no links")).toEqual([]);
  });
});

describe("planVault", () => {
  test("imports a note with frontmatter title, tags and wikilink metadata", () => {
    write(
      "projects/Alpha.md",
      '---\ntitle: Alpha project\ntags: [work, "deep dive"]\n---\n# Alpha\n\nShip it. See [[Beta]] and [[Beta#Plan]].\n',
    );
    const { candidates, redacted } = planVault(root, log);
    expect(redacted).toBe(0);
    expect(candidates).toHaveLength(1);
    const item = candidates[0]!.item as SourceItem;
    expect(item.kind).toBe("source");
    expect(item.title).toBe("Alpha project");
    expect(item.tags).toEqual([
      "backfill",
      "backfill:vault",
      "project:projects",
      "work",
      "deep dive",
    ]);
    expect(item.metadata).toMatchObject({
      source: "backfill",
      collector: "vault",
      path: "projects/Alpha.md",
      links: "Beta",
    });
    expect(item.content).toContain("Ship it.");
    expect(candidates[0]!.date).toContain("2026-03-01");
  });

  test("falls back to the first heading, then the file name", () => {
    write("headed.md", "# Real Heading\n\nBody text.\n");
    write("plain.md", "Just a body, no heading.\n");
    const titles = planVault(root, log).candidates.map(({ item }) =>
      item.kind === "source" ? item.title : "",
    );
    expect(titles).toEqual(["Real Heading", "plain"]);
  });

  test("a secret frontmatter title falls back to the first clean heading", () => {
    const secret = "ghp_0123456789abcdefghij";
    write(
      "note.md",
      `---\ntitle: ${secret}\n---\n# Real Heading\n\nBody.\n`,
    );
    const { candidates } = planVault(root, log);
    expect(candidates).toHaveLength(1);
    const item = candidates[0]!.item;
    expect(item.kind === "source" ? item.title : "").toBe("Real Heading");
  });

  test("a secret heading falls through to the next heading, then the file name", () => {
    const secret = "ghp_0123456789abcdefghij";
    write(
      "headed.md",
      `# api_key = ${secret}\n\n# Second Heading\n\nBody.\n`,
    );
    write("plain.md", `# api_key = ${secret}\n\nBody only.\n`);
    const titles = planVault(root, log).candidates.map(({ item }) =>
      item.kind === "source" ? item.title : "",
    );
    expect(titles).toEqual(["Second Heading", "plain"]);
  });

  // root can read a chmod 000 directory, so there is nothing to observe there
  test.skipIf(process.getuid?.() === 0)("an unreadable subdirectory is logged and skipped, not fatal", () => {
    write("keep.md", "Keep me.\n");
    write("locked/inner.md", "Locked.\n");
    chmodSync(join(root, "locked"), 0o000);
    try {
      const { candidates } = planVault(root, log);
      expect(
        candidates.map(({ item }) =>
          item.kind === "source" ? item.title : "",
        ),
      ).toEqual(["keep"]);
      expect(logs.some((line) => line.includes("locked"))).toBe(true);
    } finally {
      chmodSync(join(root, "locked"), 0o755);
    }
  });

  test("removes secret lines and drops secret tags instead of leaking them", () => {
    const secret = "ghp_0123456789abcdefghij";
    write(
      "note.md",
      `---\ntags: [safe, ${secret}]\n---\nKeep this line.\napi_key = ${secret}\nKeep this too.\n`,
    );
    const { candidates, redacted } = planVault(root, log);
    expect(redacted).toBeGreaterThan(0);
    expect(candidates).toHaveLength(1);
    const item = candidates[0]!.item;
    expect(item.content).toContain("Keep this line.");
    expect(item.content).toContain("Keep this too.");
    expect(item.content).not.toContain(secret);
    expect(item.tags).toContain("safe");
    expect(item.tags).not.toContain(secret);
  });

  test("skips hidden entries, node_modules, non-markdown and symlinks", () => {
    write("keep.md", "Keep me.\n");
    write(".hidden/secret.md", "Hidden.\n");
    write(".dotfile.md", "Hidden file.\n");
    write("node_modules/dep.md", "Dependency.\n");
    write("notes.txt", "Not markdown.\n");
    symlinkSync(join(root, "keep.md"), join(root, "alias.md"));
    const { candidates } = planVault(root, log);
    expect(
      candidates.map(({ item }) => (item.kind === "source" ? item.title : "")),
    ).toEqual(["keep"]);
  });

  test("since keeps only notes changed on or after the date", () => {
    write("old.md", "Old note.\n", "2025-01-01");
    write("new.md", "New note.\n", "2026-03-01");
    expect(
      planVault(root, log, "2026-01-01").candidates.map(({ item }) =>
        item.kind === "source" ? item.title : "",
      ),
    ).toEqual(["new"]);
  });

  test("reports a missing directory and an empty vault", () => {
    expect(planVault(join(root, "nope"), log).unavailable).toContain(
      "not found",
    );
    expect(planVault(root, log).unavailable).toContain("no markdown notes");
    expect(planVault(undefined, log).unavailable).toContain("no --vault");
  });
});
