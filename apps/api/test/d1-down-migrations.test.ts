import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";
import {
  introspectSqlite,
  openMemorySqlite,
  resolveSafeTmpRoot,
} from "../../../scripts/check-drizzle-migrations";
import { checkRemoteWranglerD1Usage } from "../../../scripts/check-d1-sql-ratchet";
import { planDown } from "../../../scripts/d1-down";
import {
  buildDownArtifacts,
  checkDownDirectory,
  DOWN_DIR_NAME,
  downFileName,
  irreversibleFileName,
  readJournalTags,
  resolveDrizzleDirs,
  type IrreversibleMarker,
} from "../../../scripts/generate-d1-down-migrations";

const repoRoot = path.resolve(import.meta.dirname, "../../..");
const { upDir, downDir } = resolveDrizzleDirs(repoRoot);
const entries = readJournalTags(upDir);

const reversible = entries.filter(
  (e) => !existsSync(path.join(downDir, irreversibleFileName(e.tag))),
);
const irreversible = entries.filter((e) =>
  existsSync(path.join(downDir, irreversibleFileName(e.tag))),
);

function readUp(tag: string) {
  return readFileSync(path.join(upDir, `${tag}.sql`), "utf8");
}

async function schemaAfter(upTo: number, downTag?: string) {
  const db = await openMemorySqlite();
  try {
    for (const e of entries.filter((x) => x.idx <= upTo))
      db.exec(readUp(e.tag));
    if (downTag)
      db.exec(readFileSync(path.join(downDir, downFileName(downTag)), "utf8"));
    return introspectSqlite(db);
  } finally {
    db.close();
  }
}

interface SnapshotTable {
  columns: Record<string, unknown>;
  indexes: Record<string, unknown>;
}

function snapshotShape(idx: number) {
  const snapshot = JSON.parse(
    readFileSync(
      path.join(upDir, "meta", `${String(idx).padStart(4, "0")}_snapshot.json`),
      "utf8",
    ),
  ) as { tables: Record<string, SnapshotTable> };
  return Object.fromEntries(
    Object.entries(snapshot.tables)
      .map(([name, t]) => [
        name,
        {
          columns: Object.keys(t.columns).sort(),
          indexes: Object.keys(t.indexes).sort(),
        },
      ])
      .sort(([a], [b]) => String(a).localeCompare(String(b))),
  );
}

function liveShape(schema: Awaited<ReturnType<typeof schemaAfter>>) {
  return Object.fromEntries(
    Object.entries(schema)
      .map(([name, t]) => [
        name,
        {
          columns: t.columns.map((c) => c.name).sort(),
          indexes: t.indexes.map((i) => i.name).sort(),
        },
      ])
      .sort(([a], [b]) => String(a).localeCompare(String(b))),
  );
}

describe("generated D1 down migrations", () => {
  test("every up migration has a down file or an explicit irreversible marker", () => {
    for (const e of entries) {
      const hasDown = existsSync(path.join(downDir, downFileName(e.tag)));
      const hasMarker = existsSync(
        path.join(downDir, irreversibleFileName(e.tag)),
      );
      expect(
        hasDown !== hasMarker,
        `${e.tag}: exactly one of down file / marker`,
      ).toBe(true);
    }
  });

  test("regenerating produces no diff", async () => {
    expect(await checkDownDirectory(repoRoot)).toEqual([]);
    const artifacts = await buildDownArtifacts(repoRoot);
    for (const a of artifacts) {
      expect(readFileSync(path.join(downDir, a.file), "utf8")).toBe(a.content);
    }
  });

  test("the baseline and the trigger/backfill migrations are irreversible, with reasons", () => {
    const tags = irreversible.map((e) => e.idx);
    expect(tags).toContain(0);
    expect(tags).toContain(5);
    expect(tags).toContain(6);
    for (const e of irreversible) {
      const marker = JSON.parse(
        readFileSync(path.join(downDir, irreversibleFileName(e.tag)), "utf8"),
      ) as IrreversibleMarker;
      expect(marker.tag).toBe(e.tag);
      expect(marker.reason.length).toBeGreaterThan(20);
    }
  });

  test("there is at least one reversible migration to replay", () => {
    // The per-migration tests below are generated from this list.
    expect(reversible.length).toBeGreaterThan(0);
  });

  for (const e of reversible) {
    test(`${e.tag}: down restores the N-1 schema (tables, columns, indexes)`, async () => {
      const afterDown = await schemaAfter(e.idx, e.tag);
      const previous = await schemaAfter(e.idx - 1);
      // Replay equivalence: down(N) after ups to N equals ups to N-1.
      expect(afterDown).toEqual(previous);
      // And it matches drizzle's own snapshot N-1.
      expect(liveShape(afterDown)).toEqual(snapshotShape(e.idx - 1));
    });
  }

  // A throwaway repo, so neither branch depends on what the latest real
  // migration happens to be.
  function withLatestMigration(
    artifact: "down" | "irreversible",
    run: (root: string) => void,
  ) {
    const tmp = resolveSafeTmpRoot();
    mkdirSync(tmp, { recursive: true });
    const root = mkdtempSync(path.join(tmp, "d1-down-"));
    try {
      const dirs = resolveDrizzleDirs(root);
      const tag = "0001_latest";
      mkdirSync(path.join(dirs.upDir, "meta"), { recursive: true });
      mkdirSync(dirs.downDir, { recursive: true });
      writeFileSync(
        path.join(dirs.upDir, "meta", "_journal.json"),
        JSON.stringify({ entries: [{ idx: 1, tag }] }),
      );
      if (artifact === "down") {
        writeFileSync(path.join(dirs.downDir, downFileName(tag)), "SELECT 1;");
      } else {
        writeFileSync(
          path.join(dirs.downDir, irreversibleFileName(tag)),
          JSON.stringify({ tag, reason: "backfills rows in place" }),
        );
      }
      run(root);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }

  test("db:down plans the latest reversible migration locally and refuses remote without break-glass", () => {
    withLatestMigration("down", (root) => {
      const local = planDown(root, { env: {} });
      expect(local.remote).toBe(false);
      const flat = local.commands.map((c) => c.argv.join(" ")).join("\n");
      expect(flat).toContain("--local");
      expect(flat).toContain("0001_latest.down.sql");
      expect(flat).not.toContain("--remote");
      expect(() => planDown(root, { remote: true, env: {} })).toThrow(
        /break-glass/,
      );
      const remote = planDown(root, {
        remote: true,
        env: { OPENMEMORY_ALLOW_MANUAL_PROD_D1_MIGRATION: "1" },
      });
      expect(remote.commands[0]!.argv.join(" ")).toContain(
        "check-d1-recovery-point.sh",
      );
      expect(remote.commands).toHaveLength(3);
      expect(
        remote.commands.slice(1).every((c) => c.argv.includes("--remote")),
      ).toBe(true);
    });
  });

  test("db:down refuses when the latest migration is irreversible", () => {
    withLatestMigration("irreversible", (root) => {
      expect(() => planDown(root, { env: {} })).toThrow(
        /0001_latest: it is irreversible\. backfills rows in place/,
      );
    });
  });

  test("the ratchet keeps rejecting remote D1 commands outside its allowlist", () => {
    expect(checkRemoteWranglerD1Usage(repoRoot)).toEqual([]);
  });
});

describe("down files never sit where Wrangler applies them", () => {
  const manifests = [
    "apps/api/wrangler.jsonc",
    "wrangler.jsonc",
    "wrangler.maintenance.jsonc",
    "wrangler.selfhost.jsonc",
  ];

  function allFiles(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const full = path.join(dir, name);
      return statSync(full).isDirectory() ? allFiles(full) : [full];
    });
  }

  for (const manifest of manifests) {
    test(`${manifest} migrations_dir contains no down file`, () => {
      const raw = readFileSync(path.join(repoRoot, manifest), "utf8");
      const dirs = [...raw.matchAll(/"migrations_dir"\s*:\s*"([^"]+)"/g)].map(
        (m) => path.resolve(path.dirname(path.join(repoRoot, manifest)), m[1]!),
      );
      expect(
        dirs.length,
        `${manifest} declares a migrations_dir`,
      ).toBeGreaterThan(0);
      for (const dir of dirs) {
        expect(dir).not.toBe(downDir);
        expect(path.relative(dir, downDir).startsWith("..")).toBe(true);
        const offenders = allFiles(dir).filter(
          (f) =>
            f.endsWith(".down.sql") ||
            f.includes(`${DOWN_DIR_NAME}${path.sep}`),
        );
        expect(offenders).toEqual([]);
      }
    });
  }

  test("every .sql file in the up directory is a journaled up migration", () => {
    const journaled = new Set(entries.map((e) => `${e.tag}.sql`));
    const sql = readdirSync(upDir).filter((f) => f.endsWith(".sql"));
    expect(sql.sort()).toEqual([...journaled].sort());
  });
});
