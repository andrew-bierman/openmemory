import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import net from "node:net";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, test } from "vitest";
import { resolveSafeTmpRoot } from "../../../scripts/check-drizzle-migrations";

const root = resolve(import.meta.dirname, "../../..");

// The generated baseline (apps/api/drizzle-do) must produce the same schema as
// the legacy MemoryGraph.migrate() in a real Durable Object (workerd), and the
// adoption step must leave a populated legacy tenant untouched.

type Dump = {
  tables: Record<string, unknown>;
  indexNames: Record<string, boolean>;
  otherObjects: unknown[];
};

function flatten(value: unknown, path = ""): Map<string, unknown> {
  const out = new Map<string, unknown>();
  if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      for (const [k, v] of flatten(child, path ? `${path}.${key}` : key))
        out.set(k, v);
    }
  } else {
    out.set(path, value);
  }
  return out;
}

function diff(legacy: unknown, baseline: unknown): string[] {
  const a = flatten(legacy);
  const b = flatten(baseline);
  const keys = [...new Set([...a.keys(), ...b.keys()])].sort();
  return keys
    .filter((key) => JSON.stringify(a.get(key)) !== JSON.stringify(b.get(key)))
    .map(
      (key) =>
        `${key}: legacy=${JSON.stringify(a.get(key))} baseline=${JSON.stringify(b.get(key))}`,
    );
}

// Every known difference, asserted exactly so a new or removed one fails the
// test. See docs/design/durable-object-drizzle.md "Equivalence result".
//  1. Legacy `id text primary key` leaves the column nullable in table_info
//     (SQLite quirk); drizzle emits `PRIMARY KEY NOT NULL`. Rows always carry
//     an id, so this only tightens the declared constraint.
//  2. `memory_shares.request_id unique` is an inline UNIQUE constraint
//     (auto-index, origin "u") in legacy; drizzle emits a named unique index
//     `memory_shares_request_id_unique` (origin "c"). Same uniqueness, so the
//     behaviour probe below still matches.
const PK_NOT_NULL_TABLES = [
  "consumed_share_intents",
  "dream_proposals",
  "dream_runs",
  "graph_revisions",
  "graph_sandboxes",
  "graph_snapshots",
  "ingestion_generation",
  "ingestion_jobs",
  "memories",
  "memory_lenses",
  "memory_plugins",
  "memory_search_index_state",
  "memory_share_audit",
  "memory_shares",
  "rate_limit_buckets",
  "tenant_lifecycle",
];
const KNOWN_DIFFERENCES: string[] = [
  "indexNames.memory_shares.memory_shares_request_id_unique: legacy=undefined baseline=true",
  ...PK_NOT_NULL_TABLES.map(
    (table) => `tables.${table}.columns.0.notnull: legacy=0 baseline=1`,
  ),
  'tables.memory_shares.indexes.1.name: legacy="(u)" baseline="memory_shares_request_id_unique"',
  'tables.memory_shares.indexes.1.origin: legacy="u" baseline="c"',
].sort();

test("generated DO baseline equals the legacy migrate() schema; adoption keeps data", async () => {
  const tmpRoot = resolveSafeTmpRoot();
  mkdirSync(tmpRoot, { recursive: true });
  const state = await mkdtemp(`${tmpRoot}/openmemory-do-equivalence-`);
  const worker = await start(state);
  try {
    const call = async <T = unknown>(
      binding: string,
      name: string,
      method: string,
    ): Promise<T> => {
      const response = await worker.call({ binding, name, method });
      const body = (await response.json()) as {
        result?: unknown;
        error?: string;
      };
      if (body.error) throw new Error(body.error);
      return body.result as T;
    };

    // 1. Structural equivalence: legacy migrate() vs baseline on an empty DO.
    const legacy = (await call("LEGACY", "equiv", "dump")) as Dump;
    expect(Object.keys(legacy.tables).length).toBeGreaterThan(15);
    expect(await call("BASELINE", "equiv", "adopt")).toBe("fresh-migrated");
    const baseline = (await call("BASELINE", "equiv", "dump")) as Dump;
    const differences = diff(legacy, baseline);
    expect(differences.slice().sort()).toEqual(KNOWN_DIFFERENCES);

    // 2. Behaviour the structural dump cannot see.
    const legacyBehaviour = await call("LEGACY", "equiv", "behaviour");
    expect(await call("BASELINE", "equiv", "behaviour")).toEqual(
      legacyBehaviour,
    );
    expect(legacyBehaviour).toMatchObject({
      signalsCount: 3,
      checkRejectsSecondRow: "rejected",
      duplicateRequestId: "rejected",
      autoincrementId: 1,
    });

    // 3. Objects legacy creates at runtime that drizzle cannot represent.
    const fts = (await call("LEGACY", "equiv", "fts")) as string[];
    expect(fts).toEqual(
      expect.arrayContaining(["memories_fts", "memories_search"]),
    );

    // Recall runs in workerd. If its full-text query fails there, search quietly
    // scans instead, which scores every one-word match exactly 1.
    const recall = await call<{
      bm25: number[];
      stable: number;
      current: number;
    }>("LEGACY", "recall", "recall");
    expect(recall).toMatchObject({ stable: 2, current: 1 });
    expect(recall.bm25).toHaveLength(2);
    for (const score of recall.bm25) expect(score).toBeLessThan(1);

    // 4. Why adoption exists: the baseline CREATE TABLE fails on a legacy tenant.
    expect(await call("LEGACY", "naive", "naiveBaseline")).toMatchObject({
      ok: false,
      // drizzle's durable-sqlite migrator calls tx.rollback() in its catch, so
      // the caller sees "Rollback" and the underlying "already exists" is lost.
      error: expect.stringMatching(/Rollback/),
    });
    // The failed attempt rolled back completely, including the bookkeeping table.
    expect(await call("LEGACY", "naive", "migrationRows")).toBeNull();

    // 5. Adoption on a populated legacy tenant: data untouched, baseline recorded.
    await call("LEGACY", "adopt", "seed");
    const before = await call<{ memories: unknown[] }>(
      "LEGACY",
      "adopt",
      "data",
    );
    const schemaBefore = await call("LEGACY", "adopt", "dump");
    expect(before.memories).toHaveLength(2);
    expect(await call("LEGACY", "adopt", "migrationRows")).toBeNull();
    expect(await call("LEGACY", "adopt", "adopt")).toBe("adopted");
    expect(await call("LEGACY", "adopt", "data")).toEqual(before);
    expect(await call("LEGACY", "adopt", "dump")).toEqual(schemaBefore);
    const recorded = (await call("LEGACY", "adopt", "migrationRows")) as {
      hash: string;
      created_at: number;
    }[];
    expect(recorded).toHaveLength(1);
    const baselineRows = (await call(
      "BASELINE",
      "equiv",
      "migrationRows",
    )) as typeof recorded;
    // Same record a fresh tenant gets from running the baseline.
    expect(recorded[0]).toMatchObject({
      hash: baselineRows[0]?.hash,
      created_at: baselineRows[0]?.created_at,
    });
    // Idempotent: a second start does not re-adopt or re-run.
    expect(await call("LEGACY", "adopt", "adopt")).toBe("already-managed");
    expect(await call("LEGACY", "adopt", "migrationRows")).toEqual(recorded);
    expect(await call("LEGACY", "adopt", "data")).toEqual(before);

    // 6. Partially migrated tenants are refused, not guessed at.
    const partial = await call<{
      ok: boolean;
      error?: string;
      tables?: string[];
    }>("PARTIAL", "partial", "adopt");
    expect(partial.ok).toBe(false);
    expect(partial.error).toMatch(/partially migrated/);
    // Nothing but the empty bookkeeping table was added; no baseline row recorded.
    expect(partial.tables).toEqual(["__drizzle_migrations", "memories"]);
  } finally {
    await worker.stop();
    await rm(state, { recursive: true, force: true });
  }
}, 120_000);

async function start(state: string) {
  const socket = net.createServer();
  socket.listen(0, "127.0.0.1");
  await once(socket, "listening");
  const port = (socket.address() as net.AddressInfo).port;
  await new Promise<void>((done) => socket.close(() => done()));
  const proc = spawn(
    resolve(root, "node_modules/.bin/wrangler"),
    [
      "dev",
      "--local",
      "--config",
      "apps/api/test/fixtures/wrangler.do-equivalence.jsonc",
      "--ip",
      "127.0.0.1",
      "--port",
      String(port),
      "--inspector-port",
      "0",
      "--persist-to",
      state,
      "--show-interactive-dev-session=false",
    ],
    {
      cwd: root,
      env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let output = "";
  proc.stdout.on("data", (chunk) => {
    output += chunk;
  });
  proc.stderr.on("data", (chunk) => {
    output += chunk;
  });
  const exited = new Promise<void>((done) => proc.once("exit", () => done()));
  const stop = async () => {
    if (proc.exitCode === null && proc.signalCode === null) {
      proc.kill("SIGTERM");
      await Promise.race([exited, delay(3000)]);
      if (proc.exitCode === null && proc.signalCode === null)
        proc.kill("SIGKILL");
      await exited;
    }
  };
  const base = `http://127.0.0.1:${port}`;
  try {
    let ready = false;
    for (let attempt = 0; attempt < 240; attempt++) {
      if (proc.exitCode !== null) throw new Error(output);
      try {
        ready = (
          await fetch(`${base}/health`, { signal: AbortSignal.timeout(500) })
        ).ok;
      } catch {
        /* Startup polling. */
      }
      if (ready) break;
      await delay(250);
    }
    if (!ready)
      throw new Error(`DO equivalence worker startup failed: ${output}`);
  } catch (error) {
    await stop();
    throw error;
  }
  return {
    stop,
    call: (body: unknown) =>
      fetch(`${base}/`, { method: "POST", body: JSON.stringify(body) }),
  };
}
