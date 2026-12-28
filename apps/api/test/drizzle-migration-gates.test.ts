import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
  checkD1SqlRatchet,
  countRawD1SqlSites,
} from "../../../scripts/check-d1-sql-ratchet";
import {
  checkJournalAndFiles,
  checkNewMigrationsForDml,
  compareMigrationSqlAndDrizzleExport,
  findForbiddenMigrationDml,
  resolveSafeTmpRoot,
} from "../../../scripts/check-drizzle-migrations";

const repoRoot = path.resolve(import.meta.dirname, "../../..");
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const root = resolveSafeTmpRoot();
  mkdirSync(root, { recursive: true });
  const dir = path.join(
    root,
    `${prefix}-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
  );
  mkdirSync(dir, { recursive: true });
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("Drizzle migration gates (scripts/check-drizzle-migrations.ts)", () => {
  test("never resolves /tmp as temp root", () => {
    const ramTmp = `${path.sep}tmp`;
    expect(resolveSafeTmpRoot(ramTmp)).not.toMatch(/^\/tmp(?:\/|$)/);
    expect(resolveSafeTmpRoot(path.join(ramTmp, "sub"))).not.toMatch(
      /^\/tmp(?:\/|$)/,
    );
    expect(resolveSafeTmpRoot("/custom/cache/dir")).toBe("/custom/cache/dir");
  });

  test("allows pure DDL, ON UPDATE FK clauses, comments, string literals, and trigger-body DML", () => {
    const sql = `
-- INSERT INTO ignored_comment VALUES (1);
/* UPDATE ignored_block SET x = 1; DELETE FROM ignored_block; */
CREATE TABLE \`demo\` (
  \`id\` text PRIMARY KEY NOT NULL,
  \`note\` text DEFAULT 'INSERT INTO UPDATE DELETE FROM' NOT NULL,
  \`user_id\` text NOT NULL,
  FOREIGN KEY (\`user_id\`) REFERENCES \`user\`(\`id\`) ON UPDATE no action ON DELETE cascade
);
CREATE TRIGGER demo_after_insert AFTER INSERT ON demo BEGIN
  UPDATE demo SET note = CASE WHEN id = 'a' THEN 'b' ELSE 'c' END WHERE id = NEW.id;
  INSERT INTO audit_log VALUES (NEW.id);
  DELETE FROM temp_queue WHERE id = NEW.id;
END;
`;
    expect(findForbiddenMigrationDml(sql)).toEqual([]);
  });

  test("flags INSERT INTO, UPDATE, and DELETE FROM outside CREATE TRIGGER blocks", () => {
    const sql = `
CREATE TABLE demo (id text PRIMARY KEY);
INSERT INTO demo VALUES ('a');
INSERT OR IGNORE INTO demo VALUES ('b');
UPDATE demo SET id = 'c' WHERE id = 'a';
CREATE TRIGGER t AFTER INSERT ON demo BEGIN
  DELETE FROM demo WHERE id = 'x';
END;
DELETE FROM demo WHERE id = 'b';
`;
    expect(findForbiddenMigrationDml(sql)).toEqual([
      { keyword: "INSERT INTO", line: 3 },
      { keyword: "INSERT INTO", line: 4 },
      { keyword: "UPDATE", line: 5 },
      { keyword: "DELETE FROM", line: 9 },
    ]);
  });

  test("enforces 1-to-1 journal, SQL file, and snapshot integrity", () => {
    const realDrizzleDir = path.join(repoRoot, "apps/api/drizzle");
    const result = checkJournalAndFiles(realDrizzleDir);
    expect(result.sqlFiles.length).toBeGreaterThanOrEqual(10);
    expect(result.entries.length).toBe(result.sqlFiles.length);

    const dir = makeTempDir("drizzle-journal");
    mkdirSync(path.join(dir, "meta"), { recursive: true });
    writeFileSync(path.join(dir, "0000_init.sql"), "CREATE TABLE a (id text);");
    writeFileSync(
      path.join(dir, "0001_raw_untracked.sql"),
      "CREATE TABLE b (id text);",
    );
    writeFileSync(
      path.join(dir, "meta/0000_snapshot.json"),
      JSON.stringify({
        id: "snap-0",
        prevId: "00000000-0000-0000-0000-000000000000",
      }),
    );
    writeFileSync(
      path.join(dir, "meta/_journal.json"),
      JSON.stringify({
        version: "7",
        dialect: "sqlite",
        entries: [
          {
            idx: 0,
            version: "6",
            when: 1,
            tag: "0000_init",
            breakpoints: true,
          },
        ],
      }),
    );

    expect(() => checkJournalAndFiles(dir)).toThrow(/Migration count mismatch/);
  });

  test("blocks DML only in migrations after 0009", () => {
    const dir = makeTempDir("drizzle-dml");
    writeFileSync(
      path.join(dir, "0009_legacy.sql"),
      "UPDATE workspace SET plan = 'free';",
    );
    writeFileSync(
      path.join(dir, "0010_seed.sql"),
      "INSERT INTO workspace(id) VALUES ('x');",
    );
    writeFileSync(
      path.join(dir, "0011_trigger.sql"),
      "CREATE TRIGGER t AFTER INSERT ON workspace BEGIN INSERT INTO workspace_audit VALUES ('1'); END;",
    );

    const failures = checkNewMigrationsForDml(dir, [
      "0009_legacy.sql",
      "0010_seed.sql",
      "0011_trigger.sql",
    ]);
    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain("0010_seed.sql:1");
    expect(failures[0]).toContain("INSERT INTO");
  });

  test("detects schema parity mismatches and tolerates ALTER TABLE column ordering", async () => {
    const dir = makeTempDir("drizzle-parity");
    writeFileSync(
      path.join(dir, "0000_base.sql"),
      "CREATE TABLE item (id text PRIMARY KEY NOT NULL, name text NOT NULL);",
    );
    writeFileSync(
      path.join(dir, "0001_add_tag.sql"),
      "ALTER TABLE item ADD COLUMN tag text NOT NULL DEFAULT 'a'; CREATE INDEX item_tag_idx ON item(tag);",
    );

    const matchingExport = `
CREATE TABLE item (
  tag text NOT NULL DEFAULT 'a',
  id text PRIMARY KEY NOT NULL,
  name text NOT NULL
);
CREATE INDEX item_tag_idx ON item(tag);
`;
    expect(
      await compareMigrationSqlAndDrizzleExport(
        dir,
        ["0000_base.sql", "0001_add_tag.sql"],
        matchingExport,
      ),
    ).toEqual([]);

    const driftedExport = `
CREATE TABLE item (
  id text PRIMARY KEY NOT NULL,
  name text NOT NULL,
  tag text NOT NULL DEFAULT 'a',
  extra integer
);
`;
    const diffs = await compareMigrationSqlAndDrizzleExport(
      dir,
      ["0000_base.sql", "0001_add_tag.sql"],
      driftedExport,
    );
    expect(diffs.length).toBeGreaterThanOrEqual(2);
    expect(diffs.some((d) => d.includes("Column mismatch"))).toBe(true);
    expect(diffs.some((d) => d.includes("Index mismatch"))).toBe(true);
  });
});

describe("D1 raw SQL ratchet (scripts/check-d1-sql-ratchet.ts)", () => {
  test("counts raw D1 SQL calls while ignoring comments, strings, regexes with quotes, and resolveGrantClaims.prepare", () => {
    const sample = `
// env.AUTH_DB.prepare("SELECT 1")
const emailPattern = /^[a-z']+@[a-z]+$/;
const text = "AUTH_DB.exec('DROP TABLE')";
const ok = resolveGrantClaims.prepare(userId, grantType);
await env.AUTH_DB.prepare("SELECT 1").first();
await db?.prepare("SELECT 2").first();
await env.AUTH_DB.exec("PRAGMA optimize");
await env.SEND_BUDGET_DB.batch([]);
await db.run(sql\`INSERT INTO x VALUES (1)\`);
`;
    expect(countRawD1SqlSites(sample)).toBe(5);
  });

  test("passes against the live repository with zero raw D1 SQL sites", () => {
    const result = checkD1SqlRatchet({ repoRoot });
    expect(result.violations).toEqual([]);
    expect(result.total).toBe(0);
  });

  test("bans raw SQL unless a named, justified exception matches exactly, and keeps the remote wrangler D1 allowlist", () => {
    const root = makeTempDir("d1-ratchet");
    mkdirSync(path.join(root, "apps/api/src"), { recursive: true });
    mkdirSync(path.join(root, "config"), { recursive: true });
    mkdirSync(path.join(root, "scripts"), { recursive: true });
    mkdirSync(path.join(root, ".github/workflows"), { recursive: true });

    writeFileSync(
      path.join(root, "apps/api/src/over.ts"),
      `await env.AUTH_DB.prepare("SELECT 1");\nawait env.AUTH_DB.prepare("SELECT 2");\n`,
    );
    writeFileSync(
      path.join(root, "apps/api/src/under.ts"),
      `await env.AUTH_DB.prepare("SELECT 1");\n`,
    );
    writeFileSync(
      path.join(root, "apps/api/src/unlisted.ts"),
      `await env.AUTH_DB.prepare("SELECT 1");\n`,
    );
    writeFileSync(
      path.join(root, "config/d1-raw-sql-ratchet.json"),
      JSON.stringify({
        exceptions: {
          "apps/api/src/over.ts": { count: 1, reason: "readiness probe" },
          "apps/api/src/under.ts": { count: 2, reason: "readiness probe" },
          "apps/api/src/unjustified.ts": { count: 1, reason: " " },
          "apps/api/src/gone.ts": { count: 1, reason: "deleted file" },
        },
      }),
    );
    writeFileSync(
      path.join(root, "apps/api/src/unjustified.ts"),
      `await env.AUTH_DB.prepare("SELECT 1");\n`,
    );
    writeFileSync(
      path.join(root, "package.json"),
      JSON.stringify({
        scripts: {
          bad: "wrangler d1 execute openmemory-auth --remote --command 'SELECT 1'",
        },
      }),
    );
    writeFileSync(
      path.join(root, "scripts/apply-d1-migrations-remote.sh"),
      "wrangler d1 migrations apply openmemory-auth --remote --config wrangler.jsonc\n",
    );

    const result = checkD1SqlRatchet({ repoRoot: root });
    expect(
      result.violations.some((v) =>
        v.includes(
          "apps/api/src/over.ts has 2 raw D1 SQL site(s) but only 1 are allowed",
        ),
      ),
    ).toBe(true);
    expect(
      result.violations.some((v) =>
        v.includes(
          "apps/api/src/under.ts has 1 raw D1 SQL site(s), fewer than",
        ),
      ),
    ).toBe(true);
    expect(
      result.violations.some((v) =>
        v.includes("apps/api/src/unlisted.ts contains 1 raw D1 SQL site(s)"),
      ),
    ).toBe(true);
    expect(
      result.violations.some((v) =>
        v.includes("Raw SQL exception apps/api/src/unjustified.ts needs"),
      ),
    ).toBe(true);
    expect(
      result.violations.some((v) =>
        v.includes("Stale raw SQL exception apps/api/src/gone.ts"),
      ),
    ).toBe(true);
    expect(
      result.violations.some((v) =>
        v.includes("Disallowed remote Wrangler D1 command in package.json"),
      ),
    ).toBe(true);
    expect(
      result.violations.some((v) =>
        v.includes("in scripts/apply-d1-migrations-remote.sh"),
      ),
    ).toBe(false);
  });
});
