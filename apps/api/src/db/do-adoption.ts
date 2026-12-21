import { getTableName } from "drizzle-orm";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { migrate } from "drizzle-orm/durable-sqlite/migrator";
import {
  getTableConfig,
  integer,
  numeric,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core";
import * as doSchema from "./do-schema";

/**
 * Baseline adoption for per-tenant Durable Object SQLite. NOT wired into the
 * runtime: nothing imports this module yet.
 *
 * Existing tenants already hold every baseline table (legacy
 * `MemoryGraph.migrate()` created them), so running the generated baseline
 * `CREATE TABLE` against them would fail. Adoption detects a fully migrated
 * legacy schema and records the baseline as applied in `__drizzle_migrations`
 * WITHOUT running its SQL. Fresh tenants run the baseline normally.
 *
 * The caller must run the legacy migration first for any tenant that is not
 * fresh, so that every legacy tenant has the full schema before adoption.
 */

type DurableObjectStorage = Parameters<typeof drizzle>[0];

export type DoMigrationBundle = {
  journal: {
    entries: { idx: number; when: number; tag: string; breakpoints: boolean }[];
  };
  migrations: Record<string, string>;
};

export type AdoptionOutcome =
  /** `__drizzle_migrations` already had rows; only newer migrations ran. */
  | "already-managed"
  /** Legacy schema detected; baseline recorded without running it. */
  | "adopted"
  /** Empty database; baseline (and anything newer) was executed. */
  | "fresh-migrated";

// Same shape drizzle's migrator creates (`id SERIAL PRIMARY KEY, hash, created_at`).
const drizzleMigrations = sqliteTable("__drizzle_migrations", {
  id: integer("id").primaryKey(),
  hash: text("hash").notNull(),
  createdAt: numeric("created_at"),
});

type SchemaProbe = { name: string; columns: string[] }[];

function expectedBaselineSchema(): SchemaProbe {
  return Object.values(doSchema)
    .map((table) => getTableConfig(table))
    .map((config) => ({
      name: getTableName(config.columns[0]!.table),
      columns: config.columns.map((column) => column.name),
    }));
}

function readExistingColumns(storage: DurableObjectStorage, table: string) {
  return storage.sql
    .exec<{ name: string }>(`select name from pragma_table_xinfo(?)`, table)
    .toArray()
    .map((row: { name: string }) => row.name);
}

export function classifySchema(
  storage: DurableObjectStorage,
): "empty" | "legacy" | "partial" {
  const expected = expectedBaselineSchema();
  let present = 0;
  let complete = 0;
  for (const table of expected) {
    const existing = readExistingColumns(storage, table.name);
    if (existing.length === 0) continue;
    present += 1;
    if (table.columns.every((column) => existing.includes(column))) {
      complete += 1;
    }
  }
  if (present === 0) return "empty";
  return complete === expected.length ? "legacy" : "partial";
}

export async function adoptLegacyBaseline(
  storage: DurableObjectStorage,
  bundle: DoMigrationBundle,
): Promise<AdoptionOutcome> {
  const db = drizzle(storage);
  const baseline = bundle.journal.entries[0];
  if (!baseline) throw new Error("DO migration bundle has no baseline entry");

  // An empty journal makes drizzle create `__drizzle_migrations` and nothing else.
  await migrate(db, { journal: { entries: [] }, migrations: {} });

  if (db.select().from(drizzleMigrations).limit(1).all().length > 0) {
    await migrate(db, bundle);
    return "already-managed";
  }

  const kind = classifySchema(storage);
  if (kind === "partial") {
    throw new Error(
      "Durable Object schema is partially migrated; refusing to adopt the baseline",
    );
  }
  if (kind === "empty") {
    await migrate(db, bundle);
    return "fresh-migrated";
  }

  db.insert(drizzleMigrations)
    .values({ hash: "", createdAt: String(baseline.when) })
    .run();
  await migrate(db, bundle);
  return "adopted";
}
