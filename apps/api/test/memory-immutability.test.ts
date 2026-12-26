import {
  createDreamProposalId,
  createDreamRunId,
  type DreamProposal,
  DreamRunSchema,
  type GraphExportPayload,
} from "@openmemory/core";
import { describe, expect, test, vi } from "vitest";
import { summarizeDreamProposals } from "../src/dreaming";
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
type Local = Awaited<
  ReturnType<typeof createLocalMemoryGraph<InstanceType<typeof MemoryGraph>>>
>;
type Graph = Local["graph"];
type Sql = Local["sql"];
type Memory = GraphExportPayload["memories"][number];
type Row = Record<string, unknown>;

const AT = "2026-01-01T00:00:00.000Z";
const LATER = "2999-01-01T00:00:00.000Z";
const TIMEOUT = 180_000;

async function setup() {
  const local = await createLocalMemoryGraph(MemoryGraph);
  const original = local.sql.exec;
  // FTS5 leaves a rowid beyond 2^53 behind as the last insert id. Node's
  // driver throws on it after the write has already been made.
  local.sql.exec = ((query: string, ...bindings: unknown[]) => {
    try {
      return original(query, ...bindings);
    } catch (error) {
      const { code } = error as { code?: string };
      if (code !== "ERR_OUT_OF_RANGE" || /^\s*select/i.test(query)) throw error;
      return { toArray: () => [] };
    }
  }) as Local["sql"]["exec"];
  return local;
}

function memory(id: string, overrides: Partial<Memory> = {}): Memory {
  return {
    id,
    content: `Content of ${id}`,
    source: "test",
    tags: [],
    metadata: {},
    type: "fact",
    status: "active",
    isLatest: true,
    confidence: 0.8,
    importance: 0.5,
    entityIds: [],
    createdAt: AT,
    updatedAt: AT,
    ...overrides,
  };
}

function payload(
  memories: Memory[],
  edges: GraphExportPayload["edges"] = [],
): GraphExportPayload {
  return { version: 1, exportedAt: AT, memories, edges };
}

function edge(
  sourceId: string,
  targetId: string,
  weight: number,
): GraphExportPayload["edges"][number] {
  return {
    sourceId,
    targetId,
    relationship: "supports",
    weight,
    metadata: { weight },
    createdAt: AT,
    updatedAt: AT,
  };
}

async function historyOf(graph: Graph, id: string, limit?: number) {
  const history = await graph.getMemoryHistory(id, limit);
  if (!history) throw new Error(`no history for ${id}`);
  return history;
}

type ProposalInput = Pick<DreamProposal, "kind"> & { payload: unknown };

/** Saves a dream run with the given proposals and applies it. */
async function dream(graph: Graph, inputs: ProposalInput[]) {
  const runId = await saveDream(graph, inputs);
  const applied = await graph.applyDreamRun(runId);
  return { runId, applied: applied?.appliedProposalIds ?? [] };
}

async function saveDream(graph: Graph, inputs: ProposalInput[]) {
  const runId = createDreamRunId();
  const proposals = inputs.map((input) => ({
    ...input,
    id: createDreamProposalId(),
    runId,
    status: "pending",
    origin: "deterministic",
    confidence: 0.9,
    summary: "Test proposal.",
    createdAt: AT,
  })) as DreamProposal[];
  await graph.saveDreamRun(
    DreamRunSchema.parse({
      id: runId,
      status: "pending",
      useAi: false,
      aiUsed: false,
      analyzedMemoryCount: 2,
      proposals,
      summary: summarizeDreamProposals(proposals),
      createdAt: new Date().toISOString(),
    }),
  );
  return runId;
}

const mergeProposal = (keepId: string, duplicateId: string): ProposalInput => ({
  kind: "merge_duplicate",
  payload: {
    keepId,
    duplicateId,
    mergedTags: ["merged"],
    mergedEntityIds: ["merged-entity"],
    rationale: "Duplicate.",
  },
});
const supersedeProposal = (
  newerId: string,
  outdatedId: string,
): ProposalInput => ({
  kind: "supersede_outdated",
  payload: { newerId, outdatedId, rationale: "Outdated." },
});
const linkProposal = (sourceId: string, targetId: string): ProposalInput => ({
  kind: "link_memories",
  payload: {
    sourceId,
    targetId,
    relationship: "supports",
    weight: 0.77,
    rationale: "Related.",
  },
});

const SEARCH_TABLES = /memories_fts|memories_search|memory_search_index_state/;

function tableNames(sql: Sql) {
  return sql
    .exec<{ name: string }>(
      "select name from sqlite_master where type = 'table' order by name",
    )
    .toArray()
    .map(({ name }) => name);
}

/** Every row of every table except the derived search index. */
function dump(sql: Sql, except: string[] = []) {
  return Object.fromEntries(
    tableNames(sql)
      .filter((name) => !SEARCH_TABLES.test(name) && !except.includes(name))
      .map((name) => [
        name,
        sql
          .exec<Row>(`select * from ${name}`)
          .toArray()
          .map((row) => JSON.stringify(row))
          .sort(),
      ]),
  );
}

/** Park-Miller generator, so a failure reproduces from its seed. */
function seededRandom(seed: number) {
  let state = seed;
  return () => {
    state = (state * 48_271) % 2_147_483_647;
    return state / 2_147_483_647;
  };
}

/** What a memory row says, without lifecycle fields and feedback counters. */
function rawFields(record: Row) {
  return JSON.stringify([
    record.content,
    record.source,
    record.conversationId ?? null,
    record.type,
    record.tags,
    record.entityIds,
    record.metadata,
    record.confidence,
    record.importance,
    record.validFrom ?? null,
  ]);
}

function readMemories(sql: Sql) {
  const rows = sql.exec<Record<string, string>>("select * from memories");
  return new Map(
    rows.toArray().map((row) => [
      String(row.id),
      {
        content: row.content as string,
        validUntil: row.valid_until ?? null,
        raw: rawFields({
          content: row.content,
          source: row.source,
          conversationId: row.conversation_id,
          type: row.type,
          tags: JSON.parse(row.tags_json ?? ""),
          entityIds: JSON.parse(row.entity_ids_json ?? ""),
          metadata: JSON.parse(row.metadata_json ?? ""),
          confidence: row.confidence,
          importance: row.importance,
          validFrom: row.valid_from,
        }),
      },
    ]),
  );
}

function edgeFields(record: Row) {
  return JSON.stringify([
    record.weight,
    record.metadata,
    record.validFrom ?? null,
    record.validUntil ?? null,
  ]);
}

function readEdges(sql: Sql) {
  const rows = sql.exec<Record<string, string>>("select * from edges");
  return new Map(
    rows.toArray().map((row) => {
      const metadata = JSON.parse(row.metadata_json ?? "") as Row;
      return [
        `${row.source_id}|${row.relationship}|${row.target_id}`,
        {
          automatic: metadata.createdBy === "linkRelatedMemories",
          raw: edgeFields({
            weight: row.weight,
            metadata,
            validFrom: row.valid_from,
            validUntil: row.valid_until,
          }),
        },
      ];
    }),
  );
}

/**
 * Compares the graph with its state at the last check. Anything that changed
 * must have been logged as it was, and the log itself may only grow.
 */
function createWatcher(sql: Sql) {
  let memories = readMemories(sql);
  let edges = readEdges(sql);
  const log: string[] = [];
  /** Every text ever stored, by memory id. */
  const stored = new Map<string, Set<string>>();
  const first = new Map<string, string>();
  const logged = new Map<string, Set<string>>();
  const note = () => {
    for (const [id, { content }] of memories) {
      if (!first.has(id)) first.set(id, content);
      stored.set(id, (stored.get(id) ?? new Set()).add(content));
    }
  };
  note();

  return {
    first,
    stored,
    log,
    check(step: string, options: { extracted?: string } = {}) {
      const rows = sql
        .exec<Record<string, string>>(
          "select * from graph_revisions order by id",
        )
        .toArray();
      const texts = rows.map((row) => JSON.stringify(row));
      // Full rows, so an edited, reordered or deleted revision shows up.
      expect(texts.length, step).toBeGreaterThanOrEqual(log.length);
      const altered = log.findIndex((text, index) => text !== texts[index]);
      expect(altered, `${step}: altered revision`).toBe(-1);

      const archived = new Set<string>();
      for (const row of rows.slice(log.length)) {
        const record = JSON.parse(row.record_json ?? "") as Row;
        if (row.kind === "memory") {
          const id = String(row.memory_id);
          archived.add(`${id}=${rawFields(record)}`);
          archived.add(`${id}~${record.validUntil ?? null}`);
          logged.set(
            id,
            (logged.get(id) ?? new Set()).add(record.content as string),
          );
        } else {
          archived.add(
            `${row.memory_id}|${row.relationship}|${row.target_id}=${edgeFields(record)}`,
          );
        }
      }
      log.push(...texts.slice(log.length));

      const lost: string[] = [];
      const nextMemories = readMemories(sql);
      for (const [id, before] of memories) {
        const after = nextMemories.get(id);
        if (
          after?.raw !== before.raw &&
          id !== options.extracted &&
          !archived.has(`${id}=${before.raw}`)
        ) {
          lost.push(`memory ${id}`);
        }
        // An end that dreaming or a new version set itself is lifecycle state.
        if (
          before.validUntil === LATER &&
          after?.validUntil !== LATER &&
          !archived.has(`${id}~${LATER}`)
        ) {
          lost.push(`expiry ${id}`);
        }
      }
      const nextEdges = readEdges(sql);
      for (const [key, before] of edges) {
        if (
          nextEdges.get(key)?.raw !== before.raw &&
          !before.automatic &&
          !archived.has(`${key}=${before.raw}`)
        ) {
          lost.push(`edge ${key}`);
        }
      }
      expect(lost, step).toEqual([]);

      memories = nextMemories;
      edges = nextEdges;
      note();
      const gone: string[] = [];
      for (const [id, contents] of stored) {
        for (const content of contents) {
          if (
            memories.get(id)?.content !== content &&
            !logged.get(id)?.has(content)
          ) {
            gone.push(`${id}: ${content.slice(0, 60)}`);
          }
        }
      }
      expect(gone, step).toEqual([]);
    },
  };
}

describe("raw memory immutability", () => {
  test(
    "no sequence of writes loses a stored record or touches the log",
    async () => {
      const { graph, sql } = await setup();
      const random = seededRandom(20260725);
      const int = (max: number) => Math.floor(random() * max);
      const seeds = Array.from({ length: 1_000 }, (_, index) =>
        memory(`seed_${index}`, {
          content: `Seed ${index} about topic ${index % 40} \u{1F9E0}`,
          tags: [`topic-${index % 40}`],
          entityIds: [`entity-${index % 60}`],
          metadata: { index },
          ...(index % 7 === 0 ? { validUntil: LATER } : {}),
        }),
      );
      await graph.restoreGraph(
        payload(
          seeds,
          seeds
            .slice(1, 300)
            .map((seed, index) => edge(`seed_${index}`, seed.id, 0.4)),
        ),
      );
      const backup = (await graph.exportGraph()) as GraphExportPayload;
      const watcher = createWatcher(sql);
      const ids = seeds.map(({ id }) => id);
      const runs: string[] = [];
      // Half the picks land in a small set, so records are rewritten often.
      const pick = () =>
        ids[random() < 0.5 ? int(30) : int(ids.length)] as string;
      const pair = () => {
        const left = pick();
        let right = pick();
        while (right === left) right = pick();
        return [left, right] as const;
      };
      await graph.saveLens("work", { includeTags: ["topic-1", "topic-2"] });

      const incoming = (step: number) => {
        const [left, right] = pair();
        return payload(
          [
            memory(left, {
              content: `Imported ${step} left`,
              tags: ["imported"],
              type: "decision",
              metadata: { step },
            }),
            memory(right, { content: `  Imported ${step} right\n` }),
            memory(`import_${step}`, { validUntil: LATER }),
          ],
          [edge(left, right, int(100) / 100)],
        );
      };
      const applied = async (proposal: ProposalInput) => {
        const run = await dream(graph, [proposal]);
        runs.push(run.runId);
        return run.applied.length > 0;
      };
      const operations: Record<string, (step: number) => Promise<unknown>> = {
        create: async (step) => {
          const created = await graph.createMemory({
            content: `Created ${step}`,
            tags: ["made"],
            ...(step % 2 ? { validUntil: LATER } : {}),
          });
          ids.push(created.id);
          return true;
        },
        update: async (step) => {
          const next = await graph.updateMemory(pick(), {
            content: `Version ${step}`,
            relationship: step % 3 ? "updates" : "extends",
          });
          if (next) ids.push(next.id);
          return next;
        },
        retag: async (step) => {
          const id = pick();
          const current = await graph.getMemory(id);
          const next = await graph.updateMemory(id, {
            content: current?.content,
            tags: [`retag-${step}`],
          });
          if (next) ids.push(next.id);
          return next;
        },
        forget: async (step) =>
          step % 2
            ? graph.forgetMemory(pick(), { reason: "test" })
            : (await graph.forgetMemories([...pair()], {})).forgotten.length,
        mergeSkip: (step) => graph.mergeGraph(incoming(step), "skip"),
        mergeOverwrite: async (step) =>
          (await graph.mergeGraph(incoming(step), "overwrite"))
            .memoriesOverwritten,
        mergeSemantic: async (step) =>
          (await graph.mergeGraph(incoming(step), "semantic_merge"))
            .memoriesMerged,
        dreamLink: () => applied(linkProposal(...pair())),
        dreamMerge: () => applied(mergeProposal(...pair())),
        dreamSupersede: () => applied(supersedeProposal(...pair())),
        dreamDistill: async (step) =>
          applied({
            kind: "distill_procedure",
            payload: {
              sourceIds: [...pair()],
              content: `Procedure ${step}`,
              rationale: "Repeated.",
            },
          }),
        dreamUndo: async () => {
          const [runId] = runs.splice(int(runs.length), 1);
          if (!runId) return false;
          const undone = await graph.revertDreamRun(runId);
          return undone?.revertedProposalIds.length;
        },
        saveEdge: async () => {
          const [sourceId, targetId] = pair();
          await graph.addEdge({
            sourceId,
            targetId,
            relationship: "supports",
            weight: int(100) / 100,
          });
          return true;
        },
        lens: async () => {
          await graph.saveLens("work", { includeTags: [`topic-${int(40)}`] });
          return graph.assignLens("work", {
            include: [pick()],
            exclude: [pick()],
            clear: [pick()],
          });
        },
        read: async (step) => {
          await graph.search({ q: `topic ${step % 40}` });
          await graph.getContext({ q: `Seed ${step}`, lens: "work" });
          return graph.getProfile();
        },
        feedback: () => graph.reinforceMemory(pick(), { helpful: true }),
      };

      const names = Object.keys(operations);
      const effective = new Map<string, number>();
      const STEPS = names.length * 25;
      for (let step = 0; step < STEPS; step += 1) {
        const name = names[
          step < names.length ? step : int(names.length)
        ] as string;
        if (await operations[name]?.(step)) {
          effective.set(name, (effective.get(name) ?? 0) + 1);
        }
        watcher.check(`step ${step} ${name}`);

        if (step % 20 === 10) {
          const id = pick();
          const before = await graph.getMemory(id);
          const result = await graph.applyExtractedSignals(
            id,
            {
              tags: [`derived-${step}`],
              entityIds: [`entity-${int(60)}`],
              relationships: [],
            },
            await graph.getIngestionGeneration(),
          );
          if (result.applied) {
            const after = await graph.getMemory(id);
            expect(after?.content).toBe(before?.content);
            expect(after?.tags).toEqual(
              expect.arrayContaining(before?.tags ?? []),
            );
          }
          watcher.check(`step ${step} extraction`, { extracted: id });
        }
        if (step === Math.floor(STEPS / 2)) {
          // A restore replaces the rows, so what it drops lives in the safety
          // snapshot. The log stays, and the snapshot brings the rest back.
          const safety = (await graph.exportGraph()) as GraphExportPayload;
          const rows = dump(sql, ["dream_runs", "dream_proposals"]);
          await graph.restoreGraph(backup);
          expect(dump(sql).graph_revisions).toEqual(rows.graph_revisions);
          await graph.restoreGraph(safety);
          const { memories, edges } = dump(sql);
          expect({ memories, edges }).toEqual({
            memories: rows.memories,
            edges: rows.edges,
          });
          watcher.check("restore");
        }
      }

      // Each kind of write really happened, not only no-op calls.
      for (const name of names) {
        expect(effective.get(name) ?? 0, name).toBeGreaterThan(0);
      }
      expect(watcher.log.length).toBeGreaterThan(100);
      expect(readMemories(sql).size).toBeGreaterThan(1_000);
      // The history endpoint agrees: raw is the text each id started with.
      for (const [id, content] of watcher.first) {
        expect((await historyOf(graph, id)).raw.content).toBe(content);
      }

      await graph.purgeTenantData();
      expect(dump(sql).graph_revisions).toEqual([]);
      expect(dump(sql).memories).toEqual([]);
    },
    TIMEOUT,
  );

  test("dreaming archives an expiry it replaces", async () => {
    const { graph } = await setup();
    await graph.restoreGraph(
      payload([
        memory("keep"),
        memory("duplicate", { validUntil: LATER }),
        memory("outdated", { validUntil: LATER }),
        memory("plain"),
      ]),
    );
    const { runId, applied } = await dream(graph, [
      mergeProposal("keep", "duplicate"),
      supersedeProposal("keep", "outdated"),
      supersedeProposal("keep", "plain"),
    ]);
    expect(applied).toHaveLength(3);
    const records = async (id: string) =>
      (await historyOf(graph, id)).revisions.filter(
        ({ kind }) => kind === "memory",
      );
    for (const [index, id] of ["duplicate", "outdated"].entries()) {
      const history = await historyOf(graph, id);
      expect(history.current.validUntil).not.toBe(LATER);
      expect(history.raw).toMatchObject({
        status: "active",
        validUntil: LATER,
      });
      expect(await records(id)).toMatchObject([
        { cause: "dream_apply", refId: applied[index] },
      ]);
    }
    // Ending a memory that had no expiry is lifecycle state, not a rewrite.
    expect(await records("plain")).toEqual([]);

    await graph.revertDreamRun(runId);
    for (const id of ["duplicate", "outdated"]) {
      expect((await historyOf(graph, id)).current.validUntil).toBe(LATER);
    }
  });

  test("extraction leaves the tags and entities a memory was stored with", async () => {
    const { graph } = await setup();
    const tags = [" spaced ", "plain"];
    const entityIds = ["entity ", "own"];
    await graph.restoreGraph(payload([memory("a", { tags, entityIds })]));
    await graph.applyExtractedSignals(
      "a",
      { tags: ["plain", "derived"], entityIds: ["found"], relationships: [] },
      await graph.getIngestionGeneration(),
    );
    const history = await historyOf(graph, "a");
    expect(history.current.tags).toEqual([...tags, "derived"]);
    expect(history.current.entityIds).toEqual([...entityIds, "found"]);
    expect(history.raw).toMatchObject({ tags, entityIds });
  });
});

describe("reads", () => {
  test("reads, lenses, profile, recall and graph views write nothing", async () => {
    const { graph, sql } = await setup();
    const contents = [
      "  leading and trailing  \n\n",
      "tab\there\r\nwindows line\rold mac",
      "Caf\u00E9 is not Cafe\u0301",
      "\u{1F469}\u200D\u{1F4BB} \u{1F1F3}\u{1F1F1} \u200Bzero\u200Dwidth\uFEFF",
      "\u05E9\u05DC\u05D5\u05DD \u0645\u0631\u062D\u0628\u0627 \u202Eflip\u202C \u6F22\u5B57",
      '\' or 1=1; -- "quoted" \\n {"json": [null]} %_* <b>',
      `zebra ${"long \u00FC text ".repeat(16_000)}`,
      "\n",
    ];
    const memories = contents.map((content, index) =>
      memory(`m${index}`, {
        content,
        tags: [" Tag ", "zebra"],
        metadata: { note: content.slice(0, 40), title: " T\u00EFtle " },
        type: index % 2 ? "preference" : "profile",
        entityIds: ["shared"],
      }),
    );
    await graph.restoreGraph(
      payload(memories, [edge("m0", "m1", 0.3), edge("m1", "m2", 0.6)]),
    );
    const lensTables = ["memory_lenses", "lens_assignments"];
    const before = dump(sql, lensTables);
    const hex = () =>
      sql.exec<Row>("select id, hex(content) as h from memories").toArray();
    const bytes = hex();
    expect(bytes.map(({ h }) => h)).toEqual(
      contents.map((content) =>
        Buffer.from(content, "utf8").toString("hex").toUpperCase(),
      ),
    );

    await graph.saveLens("view", {
      includeTags: ["zebra"],
      consolidated: true,
    });
    await graph.assignLens("view", { exclude: ["m1"], include: ["m2"] });
    const seen = new Map<string, Set<string>>();
    const saw = (records: Array<{ id: string; content: string }>) => {
      expect(records.length).toBeGreaterThan(0);
      for (const { id, content } of records) {
        seen.set(id, (seen.get(id) ?? new Set()).add(content));
      }
    };
    for (const lens of [undefined, "view"]) {
      saw(await graph.listMemories(100, true, 0, lens));
      saw(await graph.search({ q: "zebra", limit: 50, lens }));
      const context = await graph.getContext({ q: "zebra", lens });
      saw(context.memories);
      const profile = await graph.getProfile(undefined, lens);
      expect(profile.summary).toContain("leading and trailing");
    }
    const lensGraph = await graph.getLensGraph("view");
    saw(lensGraph?.memories ?? []);
    saw((await graph.exportGraph()).memories);
    await graph.previewGraphImport(
      payload([memory("m0", { content: "other" })]),
      "merge",
      "overwrite",
    );
    await graph.getNeighborsPage("m1");
    await graph.listEdges();
    await graph.getStats();
    for (const [index, content] of contents.entries()) {
      const { current, raw, revisions } = await historyOf(graph, `m${index}`);
      expect([current.content, raw.content]).toEqual([content, content]);
      expect(revisions).toEqual([]);
      expect([...(seen.get(`m${index}`) ?? [])]).toEqual([content]);
    }

    await graph.deleteLens("view");
    expect(dump(sql, lensTables)).toEqual(before);
    expect(hex()).toEqual(bytes);

    // The archived copy of a rewritten memory is exact as well.
    await graph.mergeGraph(
      payload(contents.map((_, i) => memory(`m${i}`, { content: "new" }))),
      "overwrite",
    );
    for (const [index, content] of contents.entries()) {
      const { raw } = await historyOf(graph, `m${index}`);
      expect(raw.content).toBe(content);
      expect(raw.tags).toEqual([" Tag ", "zebra"]);
    }
  });
});

describe("history limits", () => {
  test(
    "over 1,000 revisions stay stored, ordered and flagged when cut",
    async () => {
      const { graph, sql } = await setup();
      const REWRITES = 1_050;
      await graph.restoreGraph(
        payload([memory("a", { content: "v0" }), memory("b")]),
      );
      const rewrite = (version: number) =>
        graph.mergeGraph(
          payload([
            memory("a", { content: `v${version}` }),
            memory("b", { content: `b${version}` }),
          ]),
          "overwrite",
        );
      const versions = (history: Awaited<ReturnType<typeof historyOf>>) =>
        history.revisions.map((revision) =>
          revision.kind === "memory" ? revision.record.content : "edge",
        );
      // `count` archived states ending with the newest, `v<last>`.
      const newest = (count: number, last: number) =>
        Array.from({ length: count }, (_, i) => `v${last - count + 1 + i}`);

      for (let version = 1; version <= REWRITES; version += 1) {
        await rewrite(version);
        // Exactly at the cap nothing is cut; one more must be flagged.
        if (version === 200 || version === 201) {
          const history = await historyOf(graph, "a", 200);
          expect(history.truncated).toBe(version === 201);
          expect(versions(history)).toEqual(newest(200, version - 1));
        }
      }

      const last = REWRITES - 1;
      for (const [limit, expected] of [
        [1, 1],
        [undefined, 50],
        [137, 137],
        [200, 200],
        [5_000, 200],
        [0, 1],
        [-3, 1],
        [Number.NaN, 50],
      ] as const) {
        const history = await historyOf(graph, "a", limit);
        expect(versions(history), `limit ${limit}`).toEqual(
          newest(expected, last),
        );
        expect(history.truncated).toBe(true);
        expect(history.raw.content).toBe("v0");
        expect(history.current.content).toBe(`v${REWRITES}`);
        const ids = history.revisions.map(({ id }) => id);
        expect(ids).toEqual([...ids].sort((left, right) => left - right));
      }
      expect(
        sql
          .exec<{ content: string }>(
            `select json_extract(record_json, '$.content') as content
             from graph_revisions where memory_id = 'a' order by id`,
          )
          .toArray()
          .map(({ content }) => content),
      ).toEqual(newest(REWRITES, last));
    },
    TIMEOUT,
  );
});

describe("atomicity", () => {
  /**
   * Fails the operation at its first write, then its second, and so on until
   * it gets through. Search index writes are left out: they are derived and a
   * failure there turns the index off instead of failing the write.
   */
  async function failEveryWrite(
    { sql }: Local,
    operation: () => Promise<unknown>,
  ) {
    const before = dump(sql);
    const original = sql.exec;
    /** Runs the operation with one write failing. Returns whether it did. */
    const failsAt = async (target: number) => {
      let writes = 0;
      sql.exec = ((query: string, ...bindings: unknown[]) => {
        if (
          /^\s*(insert|update|delete)/i.test(query) &&
          !SEARCH_TABLES.test(query)
        ) {
          writes += 1;
          if (writes === target) throw new Error("disk full");
        }
        return original(query, ...bindings);
      }) as Sql["exec"];
      try {
        await operation();
      } catch (error) {
        if (writes < target) throw error;
      } finally {
        sql.exec = original;
      }
      return writes >= target;
    };
    let failures = 0;
    while (await failsAt(failures + 1)) {
      failures += 1;
      expect(dump(sql), `failed at write ${failures}`).toEqual(before);
    }
    return failures;
  }

  const seedRows = () =>
    payload(
      [
        memory("a", { tags: ["one"], validUntil: LATER }),
        memory("b", { entityIds: ["two"], validUntil: LATER }),
      ],
      [edge("a", "b", 0.2)],
    );
  const newEdge = {
    sourceId: "a",
    targetId: "b",
    relationship: "supports",
    weight: 0.9,
  };
  const changed = () =>
    payload(
      [memory("a", { content: "New a" }), memory("c", { tags: ["x"] })],
      [edge("a", "b", 0.8)],
    );

  test.each<[string, (graph: Graph) => Promise<() => Promise<unknown>>]>([
    [
      "overwrite import",
      async (graph) => () => graph.mergeGraph(changed(), "overwrite"),
    ],
    [
      "semantic merge import",
      async (graph) => () => graph.mergeGraph(changed(), "semantic_merge"),
    ],
    ["edge update", async (graph) => () => graph.addEdge(newEdge)],
    [
      "charged edge update",
      async (graph) => () =>
        graph.addEdgeBetweenMemories(newEdge, {
          maxMemories: 10,
          dailyWrites: 10,
        }),
    ],
    [
      "new version",
      async (graph) => () => graph.updateMemory("a", { content: "v2" }),
    ],
    [
      "dream apply",
      async (graph) => {
        const runId = await saveDream(graph, [
          linkProposal("a", "b"),
          mergeProposal("a", "b"),
        ]);
        return () => graph.applyDreamRun(runId);
      },
    ],
    [
      "dream undo",
      async (graph) => {
        const { runId } = await dream(graph, [
          linkProposal("a", "b"),
          mergeProposal("a", "b"),
        ]);
        return () => graph.revertDreamRun(runId);
      },
    ],
  ])("a failure at any write of a %s changes nothing", async (_, prepare) => {
    const local = await setup();
    await local.graph.restoreGraph(seedRows());
    const operation = await prepare(local.graph);
    const revisions = () => dump(local.sql).graph_revisions?.length ?? 0;
    const before = revisions();
    const failures = await failEveryWrite(local, operation);
    expect(failures).toBeGreaterThanOrEqual(2);
    expect(revisions()).toBeGreaterThan(before);
  });

  test.each<[string, (graph: Graph) => Promise<() => Promise<unknown>>]>([
    [
      "create memory",
      async (graph) => () =>
        graph.createMemory({
          content: "new memory",
          tags: ["alpha"],
          entityIds: ["ent-1"],
        }),
    ],
    [
      "charged create",
      async (graph) => () =>
        graph.createMemoryWithQuota(
          {
            content: "charged memory",
            tags: ["alpha"],
            entityIds: ["ent-1"],
          },
          undefined,
          { maxMemories: 10, dailyWrites: 10 },
        ),
    ],
    [
      "charged update",
      async (graph) => () =>
        graph.updateMemoryWithQuota(
          "a",
          { content: "v2", tags: ["two"] },
          undefined,
          { maxMemories: 10, dailyWrites: 10 },
        ),
    ],
    [
      "charged reinforce",
      async (graph) => () =>
        graph.reinforceMemoryWithQuota(
          "a",
          { helpful: true, weight: 1 },
          { maxMemories: 10, dailyWrites: 10 },
        ),
    ],
    [
      "signal extraction",
      async (graph) => {
        const generation = await graph.getIngestionGeneration();
        return () =>
          graph.applyExtractedSignals(
            "a",
            {
              tags: ["extracted-tag"],
              entityIds: ["two"],
              relationships: [],
            },
            generation,
          );
      },
    ],
  ])(
    "a failure at any write of a %s rolls back all tables and quota",
    async (_, prepare) => {
      const local = await setup();
      await local.graph.restoreGraph(seedRows());
      const operation = await prepare(local.graph);
      const failures = await failEveryWrite(local, operation);
      expect(failures).toBeGreaterThanOrEqual(2);
    },
  );
});

describe("purge", () => {
  const MARKER = "zqxjkv";

  /** Tables, search index storage included, that still hold the marker. */
  function tablesWithMarker(sql: Sql) {
    return tableNames(sql).filter((name) => {
      const columns = sql
        .exec<{ name: string }>(`pragma table_info("${name}")`)
        .toArray()
        .map((column) => `hex("${column.name}")`);
      // The trigram index stores the text three letters at a time.
      const marker = name.startsWith("memories_search")
        ? MARKER.slice(0, 3)
        : MARKER;
      return sql
        .exec<Row>(`select ${columns.join(", ")} from "${name}"`)
        .toArray()
        .some((row) =>
          Object.values(row).some((value) =>
            Buffer.from(String(value), "hex")
              .toString("latin1")
              .toLowerCase()
              .includes(marker),
          ),
        );
    });
  }

  async function markedGraph() {
    const local = await setup();
    const { graph } = local;
    const marked = (id: string) =>
      memory(id, {
        content: `${MARKER} ${id}`,
        tags: [MARKER],
        entityIds: [MARKER],
        metadata: { title: MARKER },
      });
    await graph.restoreGraph(
      payload(["a", "b", "c", "d"].map(marked), [
        { ...edge("a", "b", 0.2), metadata: { note: MARKER } },
      ]),
    );
    await graph.mergeGraph(
      payload([memory("a", { content: "clean" })]),
      "overwrite",
    );
    await graph.addEdge({
      sourceId: "a",
      targetId: "b",
      relationship: "supports",
      metadata: { note: `${MARKER} again` },
    });
    await dream(graph, [mergeProposal("b", "c")]);
    await graph.forgetMemory("d", { reason: MARKER });
    await graph.saveLens(MARKER, { includeTags: [MARKER] });
    await graph.assignLens(MARKER, { include: ["b"] });
    await graph.createIngestionJob({
      sourceId: "source",
      input: { text: MARKER },
    });
    return local;
  }

  test.each([
    ["purge", false],
    ["account deletion", true],
  ] as const)("a tenant %s erases the text everywhere", async (_, retire) => {
    const { graph, sql } = await markedGraph();
    // Shows that the scan can see the text, search index storage included.
    expect(tablesWithMarker(sql)).toEqual(
      expect.arrayContaining([
        "dream_proposals",
        "edges",
        "graph_revisions",
        "ingestion_jobs",
        "lens_assignments",
        "memories",
        "memories_fts",
        "memories_fts_content",
        "memories_fts_data",
        "memories_search_data",
        "memory_entities",
        "memory_lenses",
        "memory_tags",
      ]),
    );
    await graph.purgeTenantData(retire);
    expect(tablesWithMarker(sql)).toEqual([]);
    expect(await graph.getMemoryHistory("a")).toBeUndefined();
    if (retire) return;

    // The emptied search index still works for what is stored next.
    const created = await graph.createMemory({ content: "Fresh giraffe note" });
    expect((await graph.search({ q: "giraffe" })).map(({ id }) => id)).toEqual([
      created.id,
    ]);
    const found = await graph.listMemoriesPage({
      q: "giraffe",
      limit: 10,
      status: "active",
      sort: "updated",
      order: "desc",
    } as Parameters<Graph["listMemoriesPage"]>[0]);
    expect(found.items.map(({ id }) => id)).toEqual([created.id]);
  });

  test("a purge also erases a search index that was turned off", async () => {
    const { graph, sql } = await markedGraph();
    const original = sql.exec;
    // One failed index write turns both indexes off until the next start.
    sql.exec = ((query: string, ...bindings: unknown[]) => {
      if (/insert into memories_(fts|search)/.test(query)) {
        throw new Error("index failure");
      }
      return original(query, ...bindings);
    }) as Sql["exec"];
    await graph.createMemory({ content: "Not indexed" });
    sql.exec = original;
    expect(tablesWithMarker(sql)).toEqual(
      expect.arrayContaining(["memories_fts_content", "memories_search_data"]),
    );
    await graph.purgeTenantData();
    expect(tablesWithMarker(sql)).toEqual([]);
  });

  test("forgetMemory refuses a retired tenant", async () => {
    const local = await setup();
    const created = await local.graph.createMemory({ content: "to forget" });
    await local.graph.purgeTenantData(true);
    await expect(
      local.graph.forgetMemory(created.id, { reason: "retired" }),
    ).rejects.toThrow("tenant_deleted");
  });
});
