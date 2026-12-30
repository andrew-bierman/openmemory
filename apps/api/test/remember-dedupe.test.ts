import { afterEach, describe, expect, test, vi } from "vitest";
import { PLAN_LIMITS, type PlanLimits } from "@openmemory/core";
import type { Env } from "../src/env";
import { createAndIndexMemory } from "../src/memory-lifecycle";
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

const CONTENT = "Kestrel deploys from main";

async function setup() {
  const { graph, sql } = await createLocalMemoryGraph(MemoryGraph);
  const aiRun = vi.fn(async () => ({ data: [[0.1, 0.2]] }));
  const env = {
    EMBEDDING_MODEL: "@cf/test",
    MEMORY_GRAPHS: { idFromName: (id: string) => id, get: () => graph },
    AI: { run: aiRun },
    MEMORY_VECTORS: {
      upsert: async () => {},
      deleteByIds: async () => {},
      query: async () => ({ matches: [] }),
    },
  } as unknown as Env;
  const store = (
    input: Record<string, unknown> & { content: string },
    options: { dedupe?: { lens?: string }; maxMemories?: number } = {},
  ) =>
    createAndIndexMemory({
      env,
      tenantId: "tenant-a",
      graph,
      input: { source: "test", ...input },
      plan: "pro",
      limits: {
        ...PLAN_LIMITS.pro,
        ...(options.maxMemories ? { maxMemories: options.maxMemories } : {}),
      } as PlanLimits,
      dedupe: "dedupe" in options ? options.dedupe : {},
    });
  const count = () => graph.countMemories(false);
  return { graph, sql, aiRun, store, count };
}

describe("duplicate writes", () => {
  afterEach(() => vi.useRealTimers());

  test("a repeated statement returns the stored memory and costs no write", async () => {
    const h = await setup();
    const first = await h.store({ content: CONTENT });
    const again = await h.store({ content: `${CONTENT}.`, tags: ["new"] });
    expect(first.duplicate).toBe(false);
    expect(again).toMatchObject({
      duplicate: true,
      memory: { id: first.memory.id, content: CONTENT },
    });
    expect(await h.count()).toBe(1);
    expect((await h.graph.getUsageSnapshot()).dailyWrites).toBe(1);
  });

  test("agents storing the same statement at once leave one memory", async () => {
    const h = await setup();
    const results = await Promise.all(
      Array.from({ length: 5 }, () => h.store({ content: CONTENT })),
    );
    expect(new Set(results.map((result) => result.memory.id)).size).toBe(1);
    expect(await h.count()).toBe(1);
  });

  test("a full account can still repeat what it stored", async () => {
    const h = await setup();
    await h.store({ content: CONTENT });
    await expect(
      h.store({ content: CONTENT }, { dedupe: {}, maxMemories: 1 }),
    ).resolves.toMatchObject({ duplicate: true });
    await expect(
      h.store({ content: "Something else" }, { dedupe: {}, maxMemories: 1 }),
    ).rejects.toMatchObject({ code: "memory_limit_exceeded" });
  });

  test("a repeat is indexed again only while it could be a retry", async () => {
    const h = await setup();
    await h.store({ content: CONTENT });
    await h.store({ content: CONTENT });
    expect(h.aiRun).toHaveBeenCalledTimes(2);

    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 11 * 60_000 });
    await expect(h.store({ content: CONTENT })).resolves.toMatchObject({
      duplicate: true,
      edges: [],
    });
    expect(h.aiRun).toHaveBeenCalledTimes(2);
  });

  test.each([
    ["another case", { content: CONTENT.toLowerCase() }],
    ["another type", { content: CONTENT, type: "decision" }],
    ["an end date", { content: CONTENT, validUntil: "2099-01-01T00:00:00Z" }],
    ["a start date", { content: CONTENT, validFrom: "2026-01-01T00:00:00Z" }],
  ])("a statement with %s is stored", async (_name, input) => {
    const h = await setup();
    await h.store({ content: CONTENT });
    await expect(h.store(input)).resolves.toMatchObject({ duplicate: false });
    expect(await h.count()).toBe(2);
  });

  test("forgotten, replaced and expiring memories are not matched", async () => {
    const h = await setup();
    const forgotten = await h.store({ content: "Forgotten note" });
    await h.graph.forgetMemory(forgotten.memory.id, {});
    const replaced = await h.store({ content: "Replaced note" });
    await h.graph.updateMemory(replaced.memory.id, { content: "Newer note" });
    await h.store({
      content: "Expiring note",
      validUntil: "2099-01-01T00:00:00Z",
    });
    for (const content of [
      "Forgotten note",
      "Replaced note",
      "Expiring note",
    ]) {
      expect((await h.store({ content })).duplicate, content).toBe(false);
    }
  });

  test("a lens never learns of a memory it does not show", async () => {
    const h = await setup();
    await h.graph.saveLens("work", { match: "assigned" });
    const hidden = await h.store({ content: CONTENT });
    const inLens = await h.store(
      { content: CONTENT },
      { dedupe: { lens: "work" } },
    );
    expect(inLens.duplicate).toBe(false);
    expect(inLens.memory.id).not.toBe(hidden.memory.id);

    await h.graph.assignLens("work", { include: [inLens.memory.id] });
    await expect(
      h.store({ content: CONTENT }, { dedupe: { lens: "work" } }),
    ).resolves.toMatchObject({
      duplicate: true,
      memory: { id: inLens.memory.id },
    });
    // A lens deleted mid-request stores the memory rather than failing.
    await expect(
      h.store({ content: CONTENT }, { dedupe: { lens: "gone" } }),
    ).resolves.toMatchObject({ duplicate: false });
  });

  test("the lookup seeks by content length instead of scanning the graph", async () => {
    const h = await setup();
    const exec = vi.spyOn(h.sql, "exec");
    await h.store({ content: CONTENT });
    const lookup = exec.mock.calls.find(([query]) =>
      query.includes("where length(content)"),
    );
    if (!lookup) throw new Error("no duplicate lookup ran");
    const [query, ...bindings] = lookup;
    const plan = h.sql
      .exec<{ detail: string }>(`explain query plan ${query}`, ...bindings)
      .toArray()
      .map((row) => row.detail)
      .join("\n");
    expect(plan).toContain(
      "memories_content_length_idx (<expr>>? AND <expr><?)",
    );
  });

  test("without dedupe every write is stored", async () => {
    const h = await setup();
    await h.store({ content: CONTENT }, { dedupe: undefined });
    await h.store({ content: CONTENT }, { dedupe: undefined });
    expect(await h.count()).toBe(2);
  });
});
