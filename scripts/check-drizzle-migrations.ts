import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export interface JournalEntry {
  idx: number;
  version: string;
  when: number;
  tag: string;
  breakpoints: boolean;
}

export interface MigrationDmlViolation {
  keyword: "INSERT INTO" | "REPLACE INTO" | "UPDATE" | "DELETE FROM";
  line: number;
}

interface SqlToken {
  kind: "word" | "quoted" | "string" | "punct";
  value: string;
  upper: string;
  line: number;
}

export interface SqliteHandle {
  exec(sql: string): void;
  all<T>(sql: string): T[];
  close(): void;
}

export const MAX_LEGACY_DML_MIGRATION_IDX = 9;
const GENESIS_PREV_ID = "00000000-0000-0000-0000-000000000000";

function tokenizeSql(source: string): SqlToken[] {
  const tokens: SqlToken[] = [];
  let i = 0;
  let line = 1;

  while (i < source.length) {
    const ch = source[i]!;
    const next = source[i + 1];

    if (ch === "\n") {
      line++;
      i++;
      continue;
    }
    if (/\s/.test(ch)) {
      i++;
      continue;
    }

    // Single-line comment
    if (ch === "-" && next === "-") {
      i += 2;
      while (i < source.length && source[i] !== "\n") i++;
      continue;
    }

    // Block comment
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < source.length) {
        if (source[i] === "\n") line++;
        if (source[i] === "*" && source[i + 1] === "/") {
          i += 2;
          break;
        }
        i++;
      }
      continue;
    }

    // String or quoted identifier literal
    if (ch === "'" || ch === '"' || ch === "`") {
      const quote = ch;
      const startLine = line;
      let raw = quote;
      i++;
      while (i < source.length) {
        const c = source[i]!;
        if (c === "\n") line++;
        raw += c;
        i++;
        if (c === quote) {
          if (source[i] === quote) {
            raw += quote;
            i++;
          } else {
            break;
          }
        }
      }
      tokens.push({
        kind: quote === "'" ? "string" : "quoted",
        value: raw,
        upper: raw.toUpperCase(),
        line: startLine,
      });
      continue;
    }

    // Identifier / keyword
    if (/[A-Za-z_]/.test(ch)) {
      const start = i;
      const startLine = line;
      while (i < source.length && /[A-Za-z0-9_$]/.test(source[i]!)) i++;
      const value = source.slice(start, i);
      tokens.push({
        kind: "word",
        value,
        upper: value.toUpperCase(),
        line: startLine,
      });
      continue;
    }

    tokens.push({
      kind: "punct",
      value: ch,
      upper: ch,
      line,
    });
    i++;
  }

  return tokens;
}

/**
 * Finds INSERT INTO, UPDATE, or DELETE FROM statements outside CREATE TRIGGER ... END; blocks.
 * Comments, string literals, and FOREIGN KEY ON UPDATE / ON DELETE clauses are ignored.
 */
export function findForbiddenMigrationDml(
  sqlText: string,
): MigrationDmlViolation[] {
  const tokens = tokenizeSql(sqlText);
  const violations: MigrationDmlViolation[] = [];

  let i = 0;
  let inTriggerHeader = false;
  let inTriggerBody = false;
  let caseDepth = 0;

  while (i < tokens.length) {
    const token = tokens[i]!;
    const prev = i > 0 ? tokens[i - 1] : undefined;
    const next = i + 1 < tokens.length ? tokens[i + 1] : undefined;

    if (inTriggerHeader) {
      if (token.kind === "word" && token.upper === "BEGIN") {
        inTriggerHeader = false;
        inTriggerBody = true;
        caseDepth = 0;
      }
      i++;
      continue;
    }

    if (inTriggerBody) {
      if (token.kind === "word" && token.upper === "CASE") {
        caseDepth++;
      } else if (token.kind === "word" && token.upper === "END") {
        if (caseDepth > 0) {
          caseDepth--;
        } else {
          inTriggerBody = false;
        }
      }
      i++;
      continue;
    }

    // Enter CREATE [TEMP|TEMPORARY] TRIGGER
    if (token.kind === "word" && token.upper === "CREATE") {
      let lookahead = i + 1;
      if (
        tokens[lookahead]?.kind === "word" &&
        (tokens[lookahead]!.upper === "TEMP" ||
          tokens[lookahead]!.upper === "TEMPORARY")
      ) {
        lookahead++;
      }
      if (
        tokens[lookahead]?.kind === "word" &&
        tokens[lookahead]!.upper === "TRIGGER"
      ) {
        inTriggerHeader = true;
        i = lookahead + 1;
        continue;
      }
    }

    if (token.kind === "word" && token.upper === "INSERT") {
      let lookahead = i + 1;
      if (
        tokens[lookahead]?.kind === "word" &&
        tokens[lookahead]!.upper === "OR" &&
        tokens[lookahead + 1]?.kind === "word"
      ) {
        lookahead += 2;
      }
      if (
        tokens[lookahead]?.kind === "word" &&
        tokens[lookahead]!.upper === "INTO"
      ) {
        violations.push({ keyword: "INSERT INTO", line: token.line });
        i = lookahead + 1;
        continue;
      }
    }

    if (
      token.kind === "word" &&
      token.upper === "REPLACE" &&
      next?.kind === "word" &&
      next.upper === "INTO"
    ) {
      violations.push({ keyword: "REPLACE INTO", line: token.line });
      i += 2;
      continue;
    }

    if (
      token.kind === "word" &&
      token.upper === "DELETE" &&
      next?.kind === "word" &&
      next.upper === "FROM"
    ) {
      violations.push({ keyword: "DELETE FROM", line: token.line });
      i += 2;
      continue;
    }

    if (
      token.kind === "word" &&
      token.upper === "UPDATE" &&
      !(prev?.kind === "word" && prev.upper === "ON")
    ) {
      violations.push({ keyword: "UPDATE", line: token.line });
      i++;
      continue;
    }

    i++;
  }

  return violations;
}

export function checkJournalAndFiles(drizzleDir: string): {
  sqlFiles: string[];
  entries: JournalEntry[];
} {
  const errors: string[] = [];
  if (!existsSync(drizzleDir)) {
    throw new Error(`Drizzle migrations directory not found: ${drizzleDir}`);
  }

  const sqlFiles = readdirSync(drizzleDir)
    .filter((file) => file.endsWith(".sql"))
    .sort();

  const metaDir = path.join(drizzleDir, "meta");
  const journalPath = path.join(metaDir, "_journal.json");
  if (!existsSync(journalPath)) {
    throw new Error(`Missing Drizzle journal: ${journalPath}`);
  }

  const journal = JSON.parse(readFileSync(journalPath, "utf8")) as {
    entries?: JournalEntry[];
  };
  const entries = journal.entries;
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new Error(`Invalid or empty Drizzle journal: ${journalPath}`);
  }

  if (sqlFiles.length !== entries.length) {
    errors.push(
      `Migration count mismatch: found ${sqlFiles.length} .sql file(s) on disk vs ${entries.length} entry/entries in meta/_journal.json. Always generate migrations with drizzle-kit.`,
    );
  }

  const snapshotFiles = existsSync(metaDir)
    ? readdirSync(metaDir)
        .filter((file) => /^\d{4}_snapshot\.json$/.test(file))
        .sort()
    : [];
  const expectedSnapshots: string[] = [];

  let prevSnapshotId = GENESIS_PREV_ID;

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!;
    const expectedPrefix = String(i).padStart(4, "0");

    if (entry.idx !== i) {
      errors.push(
        `Journal entry ${i} has non-contiguous idx=${entry.idx} (expected ${i}).`,
      );
    }

    if (
      typeof entry.tag !== "string" ||
      !entry.tag.startsWith(`${expectedPrefix}_`)
    ) {
      errors.push(
        `Journal entry ${i} has invalid tag "${entry.tag}" (expected prefix "${expectedPrefix}_").`,
      );
    }

    const expectedSqlFile = `${entry.tag}.sql`;
    if (sqlFiles[i] !== expectedSqlFile) {
      errors.push(
        `Migration file mismatch at index ${i}: expected "${expectedSqlFile}" from _journal.json, found "${sqlFiles[i] ?? "<missing>"}".`,
      );
    }

    const snapshotName = `${expectedPrefix}_snapshot.json`;
    expectedSnapshots.push(snapshotName);
    const snapshotPath = path.join(metaDir, snapshotName);
    if (!existsSync(snapshotPath)) {
      errors.push(`Missing Drizzle snapshot file: meta/${snapshotName}.`);
      continue;
    }

    try {
      const snapshot = JSON.parse(readFileSync(snapshotPath, "utf8")) as {
        id?: string;
        prevId?: string;
      };
      if (typeof snapshot.id !== "string" || !snapshot.id) {
        errors.push(`Snapshot meta/${snapshotName} is missing a valid "id".`);
      }
      if (snapshot.prevId !== prevSnapshotId) {
        errors.push(
          `Snapshot meta/${snapshotName} has prevId="${snapshot.prevId ?? ""}" (expected "${prevSnapshotId}").`,
        );
      }
      if (typeof snapshot.id === "string" && snapshot.id) {
        prevSnapshotId = snapshot.id;
      }
    } catch (error) {
      errors.push(
        `Snapshot meta/${snapshotName} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  for (const snapshotFile of snapshotFiles) {
    if (!expectedSnapshots.includes(snapshotFile)) {
      errors.push(
        `Orphan Drizzle snapshot file without matching journal entry: meta/${snapshotFile}.`,
      );
    }
  }

  if (errors.length > 0) {
    throw new Error(
      `Drizzle migration integrity check failed:\n- ${errors.join("\n- ")}`,
    );
  }

  return { sqlFiles, entries };
}

export function checkNewMigrationsForDml(
  drizzleDir: string,
  sqlFiles: string[],
  maxLegacyIdx = MAX_LEGACY_DML_MIGRATION_IDX,
): string[] {
  const failures: string[] = [];
  for (const file of sqlFiles) {
    const match = /^(\d{4})_/.exec(file);
    if (!match) {
      failures.push(`Invalid migration filename format: ${file}`);
      continue;
    }
    const idx = Number.parseInt(match[1]!, 10);
    if (idx <= maxLegacyIdx) continue;

    const content = readFileSync(path.join(drizzleDir, file), "utf8");
    const violations = findForbiddenMigrationDml(content);
    for (const violation of violations) {
      failures.push(
        `${file}:${violation.line} contains forbidden DML (${violation.keyword}) outside a CREATE TRIGGER block. Migrations after ${String(maxLegacyIdx).padStart(4, "0")} must be schema-only; put data seeding in Admin UI or drizzle-seed.`,
      );
    }
  }
  return failures;
}

export async function openMemorySqlite(): Promise<SqliteHandle> {
  if (typeof process !== "undefined" && "bun" in process.versions) {
    const specifier = "bun:sqlite";
    const mod = (await import(specifier)) as {
      Database: new (filename: string) => {
        exec(sql: string): void;
        query(sql: string): { all(): unknown[] };
        close(): void;
      };
    };
    const db = new mod.Database(":memory:");
    return {
      exec: (sql) => db.exec(sql),
      all: <T>(sql: string) => db.query(sql).all() as T[],
      close: () => db.close(),
    };
  }

  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(":memory:");
  return {
    exec: (sql) => db.exec(sql),
    all: <T>(sql: string) => db.prepare(sql).all() as T[],
    close: () => db.close(),
  };
}

interface TableSchemaSnapshot {
  columns: Array<{
    name: string;
    type: string;
    notnull: number;
    dfltValue: string | null;
    pk: number;
  }>;
  indexes: Array<{
    name: string;
    unique: number;
    partial: number;
    columns: string[];
  }>;
  foreignKeys: Array<{
    from: string;
    table: string;
    to: string;
    onUpdate: string;
    onDelete: string;
  }>;
}

export function introspectSqlite(
  db: SqliteHandle,
): Record<string, TableSchemaSnapshot> {
  const tables = db
    .all<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .map((row) => row.name);

  const result: Record<string, TableSchemaSnapshot> = {};
  for (const table of tables) {
    const columns = db
      .all<{
        name: string;
        type: string;
        notnull: number;
        dflt_value: string | null;
        pk: number;
      }>(`PRAGMA table_info("${table}")`)
      .map((col) => ({
        name: col.name,
        type: String(col.type ?? "").toUpperCase(),
        notnull: Number(col.notnull),
        dfltValue: col.dflt_value === undefined ? null : col.dflt_value,
        pk: Number(col.pk),
      }))
      .sort((a, b) => a.name.localeCompare(b.name));

    const indexes = db
      .all<{ name: string; unique: number; partial: number }>(
        `PRAGMA index_list("${table}")`,
      )
      .filter((idx) => !idx.name.startsWith("sqlite_autoindex_"))
      .map((idx) => ({
        name: idx.name,
        unique: Number(idx.unique),
        partial: Number(idx.partial),
        columns: db
          .all<{ name: string }>(`PRAGMA index_info("${idx.name}")`)
          .map((col) => col.name),
      }))
      .sort((a, b) => a.name.localeCompare(b.name));

    const foreignKeys = db
      .all<{
        from: string;
        table: string;
        to: string | null;
        on_update: string;
        on_delete: string;
      }>(`PRAGMA foreign_key_list("${table}")`)
      .map((fk) => ({
        from: fk.from,
        table: fk.table,
        to: fk.to ?? "",
        onUpdate: String(fk.on_update ?? "").toUpperCase(),
        onDelete: String(fk.on_delete ?? "").toUpperCase(),
      }))
      .sort((a, b) =>
        `${a.from}:${a.table}:${a.to}`.localeCompare(
          `${b.from}:${b.table}:${b.to}`,
        ),
      );

    result[table] = { columns, indexes, foreignKeys };
  }
  return result;
}

export async function compareMigrationSqlAndDrizzleExport(
  drizzleDir: string,
  sqlFiles: string[],
  exportedSql: string,
): Promise<string[]> {
  const migrationDb = await openMemorySqlite();
  const exportDb = await openMemorySqlite();
  try {
    for (const file of sqlFiles) {
      migrationDb.exec(readFileSync(path.join(drizzleDir, file), "utf8"));
    }
    exportDb.exec(exportedSql);

    const migrated = introspectSqlite(migrationDb);
    const exported = introspectSqlite(exportDb);

    const diffs: string[] = [];
    const allTables = new Set([
      ...Object.keys(migrated),
      ...Object.keys(exported),
    ]);
    for (const table of [...allTables].sort()) {
      const left = migrated[table];
      const right = exported[table];
      if (!left) {
        diffs.push(
          `Table "${table}" exists in schema.ts export but is missing from SQL migrations.`,
        );
        continue;
      }
      if (!right) {
        diffs.push(
          `Table "${table}" exists in SQL migrations but is missing from schema.ts export.`,
        );
        continue;
      }
      if (JSON.stringify(left.columns) !== JSON.stringify(right.columns)) {
        diffs.push(
          `Column mismatch on table "${table}":\n  migrations: ${JSON.stringify(left.columns)}\n  schema.ts:  ${JSON.stringify(right.columns)}`,
        );
      }
      if (JSON.stringify(left.indexes) !== JSON.stringify(right.indexes)) {
        diffs.push(
          `Index mismatch on table "${table}":\n  migrations: ${JSON.stringify(left.indexes)}\n  schema.ts:  ${JSON.stringify(right.indexes)}`,
        );
      }
      if (
        JSON.stringify(left.foreignKeys) !== JSON.stringify(right.foreignKeys)
      ) {
        diffs.push(
          `Foreign key mismatch on table "${table}":\n  migrations: ${JSON.stringify(left.foreignKeys)}\n  schema.ts:  ${JSON.stringify(right.foreignKeys)}`,
        );
      }
    }
    return diffs;
  } finally {
    migrationDb.close();
    exportDb.close();
  }
}

const RAM_TMP_PREFIX = `${path.sep}tmp`;

export function resolveSafeTmpRoot(envTmpDir = process.env.TMPDIR): string {
  const trimmed = envTmpDir?.trim();
  if (trimmed) {
    const resolved = path.resolve(trimmed);
    if (
      resolved !== RAM_TMP_PREFIX &&
      !resolved.startsWith(`${RAM_TMP_PREFIX}${path.sep}`)
    ) {
      return resolved;
    }
  }
  return path.join(os.homedir(), ".cache", "openmemory", "tmp");
}

function runDrizzleKit(
  repoRoot: string,
  args: string[],
  tmpRoot: string,
): { stdout: string; stderr: string } {
  const localBin = path.join(repoRoot, "node_modules", ".bin", "drizzle-kit");
  const cmd = existsSync(localBin) ? localBin : "bunx";
  const fullArgs = existsSync(localBin) ? args : ["drizzle-kit", ...args];

  const result = spawnSync(cmd, fullArgs, {
    cwd: repoRoot,
    encoding: "utf8",
    env: {
      ...process.env,
      TMPDIR: tmpRoot,
    },
  });
  if (result.status !== 0) {
    const details = [result.stdout, result.stderr]
      .filter(Boolean)
      .join("\n")
      .trim();
    throw new Error(
      `drizzle-kit ${args.join(" ")} failed (exit ${result.status ?? "unknown"}):\n${details}`,
    );
  }
  return { stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

export async function runDrizzleMigrationChecks(options?: {
  repoRoot?: string;
  drizzleDir?: string;
  schemaPath?: string;
  tmpRoot?: string;
}): Promise<{ sqlCount: number }> {
  const repoRoot = options?.repoRoot ?? process.cwd();
  const drizzleDir =
    options?.drizzleDir ?? path.join(repoRoot, "apps", "api", "drizzle");
  const schemaPath =
    options?.schemaPath ??
    path.join(repoRoot, "apps", "api", "src", "db", "schema.ts");
  const tmpRoot = options?.tmpRoot ?? resolveSafeTmpRoot();
  mkdirSync(tmpRoot, { recursive: true });

  // (a) 1-to-1 journal/file/snapshot mapping + drizzle-kit check
  const { sqlFiles } = checkJournalAndFiles(drizzleDir);
  const relativeDrizzleDir = path.relative(repoRoot, drizzleDir);
  runDrizzleKit(
    repoRoot,
    ["check", "--dialect=sqlite", `--out=${relativeDrizzleDir}`],
    tmpRoot,
  );

  // (b) Copy drizzle dir to an isolated scratch dir under $TMPDIR and run drizzle-kit generate
  const driftDir = mkdtempSync(path.join(tmpRoot, "drizzle-drift-check-"));
  try {
    cpSync(drizzleDir, driftDir, { recursive: true });
    const relativeDriftDir = path.relative(repoRoot, driftDir);
    const relativeSchemaPath = path.relative(repoRoot, schemaPath);
    runDrizzleKit(
      repoRoot,
      [
        "generate",
        "--dialect=sqlite",
        `--schema=${relativeSchemaPath}`,
        `--out=${relativeDriftDir}`,
      ],
      tmpRoot,
    );
    const afterSqlFiles = readdirSync(driftDir)
      .filter((file) => file.endsWith(".sql"))
      .sort();
    const newlyGenerated = afterSqlFiles.filter(
      (file) => !sqlFiles.includes(file),
    );
    if (newlyGenerated.length > 0) {
      throw new Error(
        `Ungenerated Drizzle schema drift detected: drizzle-kit generate emitted ${newlyGenerated.join(", ")}. Run \`bun run db:generate\` and commit the generated migration + metadata.`,
      );
    }
  } finally {
    rmSync(driftDir, { recursive: true, force: true });
  }

  // (c) Compare all applied SQL migrations vs drizzle-kit export --sql in-memory
  const relativeSchemaPath = path.relative(repoRoot, schemaPath);
  const exported = runDrizzleKit(
    repoRoot,
    ["export", "--sql", "--dialect=sqlite", `--schema=${relativeSchemaPath}`],
    tmpRoot,
  );
  const schemaDiffs = await compareMigrationSqlAndDrizzleExport(
    drizzleDir,
    sqlFiles,
    exported.stdout,
  );
  if (schemaDiffs.length > 0) {
    throw new Error(
      `Schema parity check between apps/api/drizzle/*.sql and apps/api/src/db/schema.ts failed:\n- ${schemaDiffs.join("\n- ")}`,
    );
  }

  // (d) Block data seeding / DML in new migrations (> 0009)
  const dmlFailures = checkNewMigrationsForDml(drizzleDir, sqlFiles);
  if (dmlFailures.length > 0) {
    throw new Error(
      `Forbidden data seeding / DML detected in new Drizzle migration(s):\n- ${dmlFailures.join("\n- ")}`,
    );
  }

  return { sqlCount: sqlFiles.length };
}

const isMain =
  process.argv[1] !== undefined &&
  fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);

if (isMain) {
  runDrizzleMigrationChecks()
    .then(({ sqlCount }) => {
      console.log(
        `Drizzle migration checks passed (${sqlCount} migrations verified, zero schema drift, zero forbidden DML).`,
      );
    })
    .catch((error) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exit(1);
    });
}
