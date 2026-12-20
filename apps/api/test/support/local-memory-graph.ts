// Runs the real MemoryGraph Durable Object class on an in-memory SQLite
// driver. Callers mock `cloudflare:workers` and pass the imported class in.
type SqlDriver = {
  exec(sql: string): void;
  all<T>(sql: string, bindings: unknown[]): T[];
  run(sql: string, bindings: unknown[]): void;
};

type BunSqliteModule = {
  Database: new (path: string) => {
    exec(sql: string): void;
    query(sql: string): {
      all(...bindings: unknown[]): unknown[];
      run(...bindings: unknown[]): void;
    };
  };
};

type NodeSqliteModule = {
  DatabaseSync: new (path: string) => {
    exec(sql: string): void;
    prepare(sql: string): {
      all(...bindings: unknown[]): unknown[];
      run(...bindings: unknown[]): void;
    };
  };
};

async function createSqliteDriver(): Promise<SqlDriver> {
  const bunModuleName = "bun:sqlite";
  try {
    const bunSqlite = (await import(bunModuleName)) as BunSqliteModule;
    const db = new bunSqlite.Database(":memory:");
    return {
      exec: (sql) => db.exec(sql),
      all: <T>(sql: string, bindings: unknown[]) =>
        db.query(sql).all(...bindings) as T[],
      run: (sql, bindings) => {
        db.query(sql).run(...bindings);
      },
    };
  } catch {
    const nodeModuleName = "node:sqlite";
    const nodeSqlite = (await import(nodeModuleName)) as NodeSqliteModule;
    const db = new nodeSqlite.DatabaseSync(":memory:");
    return {
      exec: (sql) => db.exec(sql),
      all: <T>(sql: string, bindings: unknown[]) =>
        db.prepare(sql).all(...bindings) as T[],
      run: (sql, bindings) => {
        db.prepare(sql).run(...bindings);
      },
    };
  }
}

export async function createLocalMemoryGraph<G>(
  MemoryGraph: new (ctx: never, env: Record<string, unknown>) => G,
) {
  const driver = await createSqliteDriver();
  const sqlApi = {
    exec<T = Record<string, unknown>>(query: string, ...bindings: unknown[]) {
      const trimmed = query.trim();
      const lower = trimmed.toLowerCase();
      if (
        bindings.length === 0 &&
        !lower.startsWith("select") &&
        !lower.startsWith("pragma") &&
        !lower.startsWith("with") &&
        !lower.startsWith("explain")
      ) {
        driver.exec(trimmed);
        return { toArray: () => [] as T[] };
      }
      if (
        lower.startsWith("select") ||
        lower.startsWith("pragma") ||
        lower.startsWith("with") ||
        lower.startsWith("explain")
      ) {
        const rows = driver.all<T>(trimmed, bindings);
        return { toArray: () => rows };
      }
      driver.run(trimmed, bindings);
      return { toArray: () => [] as T[] };
    },
  };

  let initPromise: Promise<void> = Promise.resolve();
  const ctx = {
    blockConcurrencyWhile(fn: () => Promise<void>) {
      initPromise = fn();
      return initPromise;
    },
    storage: {
      sql: sqlApi,
      transactionSync<T>(closure: () => T): T {
        driver.exec("begin immediate");
        try {
          const result = closure();
          driver.exec("commit");
          return result;
        } catch (error) {
          driver.exec("rollback");
          throw error;
        }
      },
    },
  };

  const graph = new MemoryGraph(ctx as never, {});
  await initPromise;
  return { graph, sql: sqlApi };
}
