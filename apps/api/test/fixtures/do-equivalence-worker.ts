import { DurableObject } from "cloudflare:workers";
import bundle from "../../drizzle-do/migrations.js";
import { adoptLegacyBaseline } from "../../src/db/do-adoption";
import { MemoryGraph } from "../../src/memory-graph";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { migrate } from "drizzle-orm/durable-sqlite/migrator";

// Local test fixture only; no production Wrangler config imports it.

// The test project cannot resolve `cloudflare:workers` types, so type the base loosely.
const ProbeBase = DurableObject as unknown as new (
  ctx: unknown,
  env: unknown,
) => { ctx: { storage: DurableObjectStorage } };

type DurableObjectStorage = Parameters<typeof drizzle>[0];
type Row = Record<string, unknown>;
type Sql = {
  exec(query: string, ...bindings: unknown[]): { toArray(): unknown[] };
};

const rows = (sql: Sql, query: string, ...bindings: unknown[]) =>
  sql.exec(query, ...bindings).toArray() as Row[];

// Objects owned by Workers/SQLite itself or by FTS5 / drizzle bookkeeping.
// FTS5 virtual tables are created by memory-graph.ts and are deliberately not
// part of the drizzle baseline (reported separately).
const IGNORED =
  /^(sqlite_|_cf_|__drizzle_migrations|memories_fts|memories_search)/;

export function dumpSchema(storage: DurableObjectStorage) {
  const sql = storage.sql;
  const tables: Record<string, unknown> = {};
  const all = rows(
    sql,
    `select name from sqlite_master where type = 'table' order by name`,
  );
  for (const { name } of all) {
    const table = String(name);
    if (IGNORED.test(table)) continue;
    const columns = rows(sql, `select * from pragma_table_xinfo(?)`, table).map(
      (c) => ({
        name: c.name,
        type: String(c.type).toLowerCase(),
        notnull: c.notnull,
        default:
          c.dflt_value === null
            ? null
            : String(c.dflt_value).replace(/\s+/g, " "),
        pk: c.pk,
        hidden: c.hidden,
        cid: c.cid,
      }),
    );
    const indexes = rows(sql, `select * from pragma_index_list(?)`, table).map(
      (i) => {
        const cols = rows(
          sql,
          `select * from pragma_index_xinfo(?)`,
          String(i.name),
        )
          .filter((c) => c.key === 1)
          .map(
            (c) =>
              `${String(c.name)}${c.desc ? " desc" : ""}${c.coll === "BINARY" ? "" : ` collate ${String(c.coll)}`}`,
          );
        // Auto-indexes (pk / unique constraint) get engine-assigned names.
        const origin = String(i.origin);
        return {
          name: origin === "c" ? i.name : `(${origin})`,
          unique: i.unique,
          origin,
          partial: i.partial,
          columns: cols,
        };
      },
    );
    indexes.sort((a, b) =>
      JSON.stringify(a.columns).localeCompare(JSON.stringify(b.columns)),
    );
    const fks = rows(
      sql,
      `select * from pragma_foreign_key_list(?)`,
      table,
    ).map((f) => ({
      from: f.from,
      table: f.table,
      to: f.to,
      on_update: f.on_update,
      on_delete: f.on_delete,
    }));
    tables[table] = { columns, indexes, fks };
  }
  const standaloneIndexes = rows(
    sql,
    `select name, tbl_name from sqlite_master where type = 'index' and name not like 'sqlite_%' order by name`,
  ).map((r) => `${String(r.tbl_name)}.${String(r.name)}`);
  const indexNames = Object.fromEntries(
    standaloneIndexes.map((n) => [n, true]),
  );
  const other = rows(
    sql,
    `select type, name from sqlite_master where type in ('trigger', 'view') order by name`,
  );
  return { tables, indexNames, otherObjects: other };
}

export function ftsObjects(storage: DurableObjectStorage) {
  return rows(
    storage.sql,
    `select name from sqlite_master where name like 'memories_fts%' or name like 'memories_search%' order by name`,
  ).map((r) => String(r.name));
}

// Behaviour the structural dump cannot see: generated column expression,
// CHECK constraints, UNIQUE constraint, AUTOINCREMENT.
export function behaviourProbe(storage: DurableObjectStorage) {
  const sql = storage.sql;
  const attempt = (query: string, ...bindings: unknown[]) => {
    try {
      sql.exec(query, ...bindings).toArray();
      return "ok";
    } catch (error) {
      return String(error).replace(/\s+/g, " ").slice(0, 120);
    }
  };
  const result: Record<string, unknown> = {};
  result.insertMemory = attempt(
    `insert into memories (id, content, source, tags_json, metadata_json, created_at, updated_at, entity_ids_json)
     values ('probe', 'c', 's', '["a","b"]', '{}', 'x', 'x', '["e"]')`,
  );
  result.signalsCount = rows(
    sql,
    `select signals_count as v from memories where id = 'probe'`,
  )[0]?.v;
  result.writeGenerated = attempt(
    `update memories set signals_count = 9 where id = 'probe'`,
  ).includes("generated")
    ? "rejected"
    : "accepted";
  result.checkRejectsSecondRow = attempt(
    `insert into tenant_lifecycle (id, retired) values (2, 0)`,
  ).includes("CHECK")
    ? "rejected"
    : "accepted";
  const share = `insert into memory_shares (share_id, memory_id, workspace_id, owner_membership_id, generation, request_id, created_at) values (?, 'm', 'w', 'o', 0, 'same-request', 'x')`;
  attempt(share, "s1");
  result.duplicateRequestId = attempt(share, "s2").includes("UNIQUE")
    ? "rejected"
    : "accepted";
  attempt(
    `insert into memory_share_audit (share_id, workspace_id, memory_id, event, created_at) values ('s1', 'w', 'm', 'e', 'x')`,
  );
  result.autoincrementId = rows(
    sql,
    `select max(id) as v from memory_share_audit`,
  )[0]?.v;
  return result;
}

export class LegacyProbe extends MemoryGraph {
  dump() {
    return dumpSchema(this.ctx.storage);
  }
  fts() {
    return ftsObjects(this.ctx.storage);
  }
  behaviour() {
    return behaviourProbe(this.ctx.storage);
  }
  // Legacy-populated tenant: realistic rows across several tables.
  seed() {
    const sql = this.ctx.storage.sql;
    sql.exec(
      `insert into memories (id, content, source, tags_json, metadata_json, created_at, updated_at, entity_ids_json)
       values ('m1', 'hello world', 'test', '["t1","t2"]', '{"title":"x"}', '2026-01-01', '2026-01-02', '["e1"]'),
              ('m2', 'second memory', 'test', '[]', '{}', '2026-01-03', '2026-01-03', '[]')`,
    );
    sql.exec(
      `insert into edges (source_id, target_id, relationship, weight, metadata_json, created_at, updated_at) values ('m1', 'm2', 'related_to', 0.5, '{}', 'a', 'a')`,
    );
    sql.exec(
      `insert into memory_tags (memory_id, tag) values ('m1','t1'), ('m1','t2')`,
    );
    sql.exec(
      `insert into daily_usage_counters (day_utc, metric, count, updated_at) values ('2026-01-01', 'writes', 7, 'a')`,
    );
    sql.exec(`update tenant_lifecycle set retired = 0 where id = 1`);
  }
  data() {
    const sql = this.ctx.storage.sql;
    const q = (query: string) => rows(sql, query);
    return {
      memories: q(
        `select id, content, tags_json, signals_count from memories order by id`,
      ),
      edges: q(`select * from edges order by source_id`),
      tags: q(`select * from memory_tags order by tag`),
      usage: q(`select * from daily_usage_counters`),
      lifecycle: q(`select * from tenant_lifecycle`),
      generation: q(`select * from ingestion_generation`),
    };
  }
  // The recall queries, under the SQL limits only workerd enforces.
  async recall() {
    for (const [content, type] of [
      ["kestrel", "fact"],
      [`kestrel${" filler".repeat(30)}`, "decision"],
      ["weekly review", "episode"],
    ]) {
      await this.createMemory({ content, type });
    }
    const results = await this.search({
      q: "kestrel",
      limit: 10,
      tags: [],
      explain: true,
    });
    const profile = await this.getProfile();
    return {
      bm25: results.map((result) => result.breakdown?.bm25),
      stable: profile.stable.length,
      current: profile.current.length,
    };
  }
  migrationRows() {
    const hasTable = rows(
      this.ctx.storage.sql,
      `select 1 as one from sqlite_master where name = '__drizzle_migrations'`,
    ).length;
    return hasTable
      ? rows(
          this.ctx.storage.sql,
          `select id, hash, created_at from __drizzle_migrations order by id`,
        )
      : null;
  }
  adopt() {
    return adoptLegacyBaseline(this.ctx.storage, bundle);
  }
  // What happens without adoption: the generated baseline against a legacy tenant.
  async naiveBaseline() {
    try {
      await migrate(drizzle(this.ctx.storage), bundle);
      return { ok: true as const };
    } catch (error) {
      return { ok: false as const, error: String(error).slice(0, 200) };
    }
  }
}

// Empty DO that only ever sees the generated baseline.
export class BaselineProbe extends ProbeBase {
  dump() {
    return dumpSchema(this.ctx.storage);
  }
  behaviour() {
    return behaviourProbe(this.ctx.storage);
  }
  adopt() {
    return adoptLegacyBaseline(this.ctx.storage, bundle);
  }
  migrationRows() {
    return rows(
      this.ctx.storage.sql,
      `select id, hash, created_at from __drizzle_migrations order by id`,
    );
  }
}

// Half-migrated tenant: adoption must refuse rather than guess.
export class PartialProbe extends ProbeBase {
  async adopt() {
    this.ctx.storage.sql.exec(`create table memories (id text primary key)`);
    try {
      return {
        ok: true as const,
        outcome: await adoptLegacyBaseline(this.ctx.storage, bundle),
      };
    } catch (error) {
      return {
        ok: false as const,
        error: String(error),
        tables: rows(
          this.ctx.storage.sql,
          `select name from sqlite_master where type = 'table' and name not like '_cf_%' and name not like '__miniflare%' order by name`,
        ).map((r) => String(r.name)),
      };
    }
  }
}

type DurableObjectStub = Record<string, () => Promise<unknown>>;
type DurableObjectNamespace = {
  idFromName(name: string): string;
  get(id: string): DurableObjectStub;
};
type Env = Record<string, DurableObjectNamespace>;

export default {
  async fetch(request: Request, env: Env) {
    const url = new URL(request.url);
    if (url.pathname === "/health") return new Response("ok");
    const { binding, name, method } = (await request.json()) as {
      binding: string;
      name: string;
      method: string;
    };
    const ns = env[binding];
    const stub = ns.get(ns.idFromName(name));
    try {
      return Response.json({ result: (await stub[method]()) ?? null });
    } catch (error) {
      return Response.json({ error: String(error) }, { status: 500 });
    }
  },
};
