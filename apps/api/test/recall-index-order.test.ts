import { describe, expect, test, vi } from "vitest";
import { createLocalMemoryGraph } from "./support/local-memory-graph";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class MockDurableObject {
    protected ctx: unknown;
    protected env: unknown;
    constructor(ctx: unknown, env: unknown) {
      this.ctx = ctx;
      this.env = env;
    }
  },
}));

const { MemoryGraph } = await import("../src/memory-graph");

async function setup() {
  const { graph, sql } = await createLocalMemoryGraph(MemoryGraph);
  const exec = vi.spyOn(sql, "exec");
  const plansOf = (fragment: string) =>
    exec.mock.calls
      .filter(
        ([query]) => query.includes(fragment) && !query.startsWith("explain"),
      )
      .map(([query, ...bindings]) =>
        sql
          .exec<{ detail: string }>(`explain query plan ${query}`, ...bindings)
          .toArray()
          .map((row) => row.detail)
          .join("\n"),
      );
  return { graph, sql, plansOf };
}

describe("recall reads in index order", () => {
  test("full-text matches come back ranked without sorting every match", async () => {
    const { graph, plansOf } = await setup();
    // Shorter text ranks higher in BM25.
    for (const padding of [12, 0, 6]) {
      await graph.createMemory({
        content: `kestrel${" filler".repeat(padding)}`,
      });
    }

    const results = await graph.search({ q: "kestrel", limit: 10, tags: [] });
    expect(results).toHaveLength(3);

    const [plan] = plansOf("memories_fts match");
    expect(plan).toContain("SCAN memories_fts");
    expect(plan).not.toContain("TEMP B-TREE");
  });

  test("the match limit keeps the best matches, not the first ones", async () => {
    const { graph, sql } = await setup();
    for (let i = 0; i < 130; i += 1) {
      await graph.createMemory({ content: `kestrel${" filler".repeat(40)}` });
    }
    const best = await graph.createMemory({ content: "kestrel" });

    const rows = sql
      .exec<{ id: string }>(
        `select memory_id as id from memories_fts where memories_fts match '"kestrel"'
         order by bm25(memories_fts) limit 1`,
      )
      .toArray();
    expect(rows[0]?.id).toBe(best.id);
    const results = await graph.search({ q: "kestrel", limit: 10, tags: [] });
    expect(results.map((memory) => memory.id)).toContain(best.id);
  });

  test("each profile section merges its types by importance, then recency", async () => {
    const { graph, sql, plansOf } = await setup();
    const add = async (
      content: string,
      type: string,
      importance: number,
      updatedAt: string,
    ) => {
      const { id } = await graph.createMemory({ content, type, importance });
      sql.exec(
        `update memories set updated_at = ? where id = ?`,
        updatedAt,
        id,
      );
      return id;
    };
    await add("old fact", "fact", 0.5, "2026-01-01T00:00:00.000Z");
    await add("top decision", "decision", 0.9, "2026-01-01T00:00:00.000Z");
    await add("new preference", "preference", 0.5, "2026-03-01T00:00:00.000Z");
    await add("mid profile", "profile", 0.5, "2026-02-01T00:00:00.000Z");
    await add("episode", "episode", 0.2, "2026-01-01T00:00:00.000Z");
    await add("insight", "insight", 0.8, "2026-01-01T00:00:00.000Z");
    await add("procedure", "procedure", 1, "2026-01-01T00:00:00.000Z");
    const gone = await add("gone", "fact", 1, "2026-01-01T00:00:00.000Z");
    await graph.forgetMemory(gone, {});

    const stable = [
      "top decision",
      "new preference",
      "mid profile",
      "old fact",
    ];
    const profile = await graph.getProfile();
    expect(profile.stable.map((memory) => memory.content)).toEqual(stable);
    expect(profile.current.map((memory) => memory.content)).toEqual([
      "insight",
      "episode",
    ]);

    const later = await graph.getProfile("2099-01-01T00:00:00.000Z");
    expect(later.stable.map((memory) => memory.content)).toEqual(stable);

    await graph.saveLens("work", { name: "Work", types: ["fact", "insight"] });
    const lensed = await graph.getProfile(undefined, "work");
    expect(lensed.stable.map((memory) => memory.content)).toEqual(["old fact"]);
    expect(lensed.current.map((memory) => memory.content)).toEqual(["insight"]);

    // Two sections for each of the three reads above.
    const plans = plansOf("indexed by memories_profile_order_idx");
    expect(plans).toHaveLength(6);
    for (const plan of plans) {
      expect(plan).toContain("memories_profile_order_idx (type=?)");
      expect(plan).not.toContain("TEMP B-TREE");
    }
  });

  test("the profile index replaces the redundant index on type", async () => {
    const { sql } = await setup();
    const names = sql
      .exec<{ name: string }>(
        `select name from sqlite_master where type = 'index' and tbl_name = 'memories'`,
      )
      .toArray()
      .map((row) => row.name);
    expect(names).toContain("memories_profile_order_idx");
    expect(names).toContain("memories_type_order_idx");
    expect(names).not.toContain("memories_type_idx");
  });
});
