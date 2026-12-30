import {
  createDreamProposalId,
  createDreamRunId,
  type DreamProposal,
  DreamRunSchema,
  type GraphExportPayload,
  type LensInput,
} from "@openmemory/core";
import { beforeAll, describe, expect, test, vi } from "vitest";
import { summarizeDreamProposals } from "../src/dreaming";
import type { Env } from "../src/env";
import { parseMemoryPageQuery, type RawQuery } from "../src/memory-pagination";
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
const { buildRecallContext } = await import("../src/recall");
type Local = Awaited<
  ReturnType<typeof createLocalMemoryGraph<InstanceType<typeof MemoryGraph>>>
>;
type Memory = GraphExportPayload["memories"][number];
type Edge = GraphExportPayload["edges"][number];
type Rules = Partial<LensInput>;
type Proposal = Pick<DreamProposal, "kind" | "payload">;

const START = Date.parse("2026-01-01T00:00:00.000Z");
const at = (minute: number) => new Date(START + minute * 60_000).toISOString();
const EXPIRED = "2026-06-01T00:00:00.000Z";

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
    createdAt: at(0),
    updatedAt: at(0),
    ...overrides,
  };
}

function edge(
  sourceId: string,
  targetId: string,
  overrides: Partial<Edge> = {},
): Edge {
  return {
    sourceId,
    targetId,
    relationship: "relates_to",
    weight: 0.5,
    metadata: {},
    createdAt: at(0),
    updatedAt: at(0),
    ...overrides,
  };
}

async function restored(memories: Memory[], edges: Edge[] = []) {
  const local = await createLocalMemoryGraph(MemoryGraph);
  await local.graph.restoreGraph({
    version: 1,
    exportedAt: at(0),
    memories,
    edges,
  });
  return local;
}

async function openRun({ graph }: Local, payloads: Proposal[]) {
  const runId = createDreamRunId();
  const createdAt = new Date().toISOString();
  const proposals = payloads.map((item) => ({
    ...item,
    id: createDreamProposalId(),
    runId,
    status: "pending" as const,
    origin: "deterministic" as const,
    confidence: 0.9,
    summary: "Proposal.",
    createdAt,
  })) as DreamProposal[];
  await graph.saveDreamRun(
    DreamRunSchema.parse({
      id: runId,
      analyzedMemoryCount: 2,
      proposals,
      summary: summarizeDreamProposals(proposals),
      createdAt,
    }),
  );
  return runId;
}

const merge = (keepId: string, duplicateId: string) =>
  ({
    kind: "merge_duplicate",
    payload: {
      keepId,
      duplicateId,
      mergedTags: [],
      mergedEntityIds: [],
      rationale: "Same.",
    },
  }) as Proposal;

const supersede = (newerId: string, outdatedId: string) =>
  ({
    kind: "supersede_outdated",
    payload: { newerId, outdatedId, rationale: "Newer." },
  }) as Proposal;

const distilledFrom = (procedureId: string, episodeId: string) =>
  edge(procedureId, episodeId, {
    relationship: "derived_from",
    weight: 0.78,
    metadata: { origin: "dream_distill" },
  });

const idsOf = (items: { id: string }[]) => items.map((item) => item.id);
const sorted = (ids: Iterable<string>) => [...ids].sort();

// ---------------------------------------------------------------------------
// The big graph. Every property is a function of the index, with co-prime
// periods, so that tags, types, statuses and assignments mix freely.

const TAGS = [
  ["Red"],
  ["RED", "misc"],
  ["blue"],
  ["Blue", "red"],
  ["École"],
  ["école", "Green"],
  [],
];
const TYPES = ["fact", "preference", "decision", "episode", "insight"] as const;

type World = {
  memories: Memory[];
  edges: Edge[];
  /** `[hidden, stand-in]`, as the open dream run and distillation say. */
  redundant: Array<[string, string]>;
  proposals: Proposal[];
  assignments: { include: string[]; exclude: string[] };
};

const idAt = (index: number) => `mem_${String(index).padStart(5, "0")}`;

function buildWorld(count: number): World {
  const memories = Array.from({ length: count }, (_, index) => {
    const superseded = index % 11 === 10;
    const forgotten = index % 53 === 7;
    return memory(idAt(index), {
      content: `Falcon note ${idAt(index)} group${index % 97} ${"filler ".repeat(index % 5)}`,
      tags: TAGS[index % TAGS.length],
      type: index % 41 === 0 ? "procedure" : TYPES[index % TYPES.length],
      importance: ((index * 37) % 1000) / 1000,
      createdAt: at(index),
      updatedAt: at((index * 7919) % count),
      ...(superseded
        ? { status: "superseded", isLatest: false, supersededAt: at(index + 5) }
        : {}),
      ...(forgotten
        ? { status: "forgotten", isLatest: false, forgottenAt: at(index + 5) }
        : {}),
      ...(index % 59 === 3 ? { validUntil: EXPIRED } : {}),
    });
  });
  const edges: Edge[] = [];
  const redundant: World["redundant"] = [];
  const proposals: Proposal[] = [];
  for (let index = 0; index < count; index += 1) {
    const weight = ((index * 31) % 100) / 100;
    edges.push(edge(idAt(index), idAt((index + 1) % count), { weight }));
    edges.push(
      edge(idAt(index), idAt((index * 13 + 5) % count), {
        relationship: "supports",
        weight,
      }),
    );
    // Stand-ins are `index`, what they replace is `index + 7` (same tags) or
    // `index + 8` (other tags), so no memory is both.
    if (index % 30 === 1 && index + 8 < count) {
      const redundantId = idAt(index + (index % 60 === 1 ? 7 : 8));
      proposals.push(
        index % 90 === 1
          ? supersede(idAt(index), redundantId)
          : merge(idAt(index), redundantId),
      );
      redundant.push([redundantId, idAt(index)]);
    }
  }
  // Episodes distilled into procedures.
  for (let index = 0; index < count; index += 41) {
    // One that a merge hides would make a chain; those have their own test.
    if (redundant.some(([id]) => id === idAt(index))) continue;
    const target = memories.find(
      (item, position) =>
        position > index + 20 &&
        item.type === "episode" &&
        !redundant.some((pair) => pair.includes(item.id)),
    );
    if (!target) continue;
    edges.push(distilledFrom(idAt(index), target.id));
    redundant.push([target.id, idAt(index)]);
  }
  return {
    memories,
    edges,
    redundant,
    proposals,
    assignments: {
      include: [
        ...idsOf(memories.filter((_, index) => index % 17 === 4)),
        // Both halves of some pairs, so hand-picked lenses consolidate too.
        ...redundant.filter((_, index) => index % 4 === 0).flat(),
      ],
      exclude: idsOf(memories.filter((_, index) => index % 19 === 6)),
    },
  };
}

const LENSES: Record<string, Rules> = {
  everything: {},
  tagged: { includeTags: ["red"], excludeTags: ["BLUE"] },
  accents: { includeTags: ["ÉCOLE"] },
  "no-accents": { excludeTags: ["École"] },
  typed: { includeTags: ["Red", "Green"], types: ["fact", "episode"] },
  picked: { match: "assigned", includeTags: ["red"] },
};
const CASES = Object.entries(LENSES).flatMap(([name, rules]) =>
  [false, true].map((consolidated) => ({
    lens: consolidated ? `${name}-lean` : name,
    rules: { ...rules, consolidated },
  })),
);

/** What docs/api.md says a lens shows, worked out without the implementation. */
function oracle(world: World, rules: Rules) {
  const include = new Set(world.assignments.include);
  const exclude = new Set(world.assignments.exclude);
  const lower = (tags: string[] = []) => tags.map((tag) => tag.toLowerCase());
  const inScope = (item: Memory) => {
    if (exclude.has(item.id)) return false;
    if (include.has(item.id)) return true;
    if (rules.match === "assigned") return false;
    const tags = lower(item.tags);
    const wanted = lower(rules.includeTags);
    const banned = lower(rules.excludeTags);
    return (
      (wanted.length === 0 || tags.some((tag) => wanted.includes(tag))) &&
      !tags.some((tag) => banned.includes(tag)) &&
      (!rules.types?.length || rules.types.includes(item.type))
    );
  };
  const byId = new Map(world.memories.map((item) => [item.id, item]));
  const isActive = (item: Memory) => item.status === "active" && item.isLatest;
  const isCurrent = (item: Memory) => isActive(item) && !item.validUntil;
  const hidden = new Set<string>();
  if (rules.consolidated) {
    for (const [id, standInId] of world.redundant) {
      const standIn = byId.get(standInId);
      if (standIn && isCurrent(standIn) && inScope(standIn)) hidden.add(id);
    }
  }
  const scope = world.memories.filter(inScope);
  const active = scope.filter((item) => isActive(item) && !hidden.has(item.id));
  return {
    scope,
    hidden,
    /** What listings show. */
    active,
    /** What recall and profile show: also inside its validity window. */
    current: active.filter(isCurrent),
  };
}

const newestFirst = (items: Memory[]) =>
  [...items].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
const mostImportantFirst = (items: Memory[]) =>
  [...items].sort(
    (a, b) =>
      b.importance - a.importance || b.updatedAt.localeCompare(a.updatedAt),
  );

async function loadWorld(count: number) {
  const world = buildWorld(count);
  const local = await restored(world.memories, world.edges);
  await openRun(local, world.proposals);
  for (const { lens, rules } of CASES) {
    await local.graph.saveLens(lens, rules);
    for (const key of ["include", "exclude"] as const) {
      await local.graph.assignLens(lens, { [key]: world.assignments[key] });
    }
  }
  return { world, ...local };
}

/** Every row of every table, including the search index and access counts. */
function dump({ sql }: Local) {
  return sql
    .exec<{ name: string }>(
      `select name from sqlite_master where type = 'table' order by name`,
    )
    .toArray()
    .map(({ name }) => [name, sql.exec(`select * from "${name}"`).toArray()]);
}

function pageRequest(query: RawQuery) {
  const parsed = parseMemoryPageQuery(query, "tenant");
  if (!parsed.ok) throw new Error(parsed.error.message);
  return parsed.value;
}

/** Every id a listing shows, page by page, and the total its first page gave. */
async function pageThrough({ graph }: Pick<Local, "graph">, query: RawQuery) {
  const ids: string[] = [];
  let total: number | undefined;
  let cursor: string | undefined;
  do {
    const page = await graph.listMemoriesPage(
      pageRequest({ ...query, limit: "200", ...(cursor ? { cursor } : {}) }),
    );
    total ??= page.totalEstimate;
    ids.push(...idsOf(page.items));
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  return { ids, total };
}

/** One of each lens read. */
function lensReads({ graph }: Local, lens: string) {
  const q = "Falcon note";
  return {
    list: () => graph.listMemories(50, false, 0, lens),
    page: () => graph.listMemoriesPage(pageRequest({ lens })),
    preview: () => graph.previewLens({ id: lens, consolidated: true }),
    hidden: () => graph.getLensHidden(lens),
    pastPage: () =>
      graph.listMemoriesPage(pageRequest({ lens, status: "historical" })),
    graph: () => graph.getLensGraph(lens, 100),
    profile: () => graph.getProfile(undefined, lens),
    procedures: () => graph.listProcedures(25, lens),
    search: () => graph.search({ q, lens, limit: 50 }),
    history: () => graph.search({ q, lens, includeHistorical: true }),
    asOf: () => graph.search({ q, lens, asOf: at(500) }),
    context: () => graph.getContext({ q, lens }),
    member: () => graph.isMemoryInLens(idAt(1), lens),
  };
}

async function recordSql(local: Local, read: () => Promise<unknown>) {
  const exec = vi.spyOn(local.sql, "exec");
  try {
    await read();
    return exec.mock.calls.map(([query, ...bindings]) => ({
      query: String(query),
      bindings,
    }));
  } finally {
    exec.mockRestore();
  }
}

const COUNT = 2_000;
const SETUP_TIMEOUT = 120_000;

describe(`lenses over ${COUNT} memories agree with the documented rules`, () => {
  let big: Awaited<ReturnType<typeof loadWorld>>;
  beforeAll(async () => {
    big = await loadWorld(COUNT);
  }, SETUP_TIMEOUT);

  test("the fixture exercises every rule", () => {
    const sizes = CASES.map(({ lens, rules }) => {
      const { active, hidden, scope } = oracle(big.world, rules);
      // Every lens leaves something out and shows more than one search page.
      expect(active.length, lens).toBeGreaterThan(50);
      expect(active.length, lens).toBeLessThan(COUNT);
      const hiddenInScope = scope.filter((item) => hidden.has(item.id));
      expect(hiddenInScope.length > 0, lens).toBe(rules.consolidated);
      return active.length;
    });
    expect(Math.max(...sizes)).toBeGreaterThan(1_000);
    expect(new Set(sizes).size).toBe(sizes.length);
  });

  test.each(CASES)("$lens: listing and graph view", async ({ lens, rules }) => {
    const { graph, world } = big;
    const expected = idsOf(newestFirst(oracle(world, rules).active));

    const listed = [
      ...(await graph.listMemories(1_000, false, 0, lens)),
      ...(await graph.listMemories(1_000, false, 1_000, lens)),
    ];
    expect(idsOf(listed)).toEqual(expected);

    const paged = await pageThrough(big, { lens, sort: "created" });
    expect(paged).toEqual({ ids: expected, total: expected.length });
    const past = oracle(world, rules).scope.filter(
      (item) => item.status !== "forgotten",
    );
    expect(
      await pageThrough(big, { lens, sort: "created", status: "historical" }),
    ).toEqual({ ids: idsOf(newestFirst(past)), total: past.length });

    for (const [limit, size] of [
      [undefined, 200],
      [40, 40],
      [5_000, 500],
    ] as const) {
      const view = await graph.getLensGraph(lens, limit);
      if (!view) throw new Error("lens missing");
      const shown = expected.slice(0, size);
      expect(idsOf(view.memories)).toEqual(shown);
      expect(view.truncated).toBe(expected.length > size);
      const inside = new Set(shown);
      const key = (item: Edge) =>
        `${item.sourceId} ${item.relationship} ${item.targetId}`;
      expect(sorted(view.edges.map((item) => key(item as Edge)))).toEqual(
        sorted(
          world.edges
            .filter(
              (item) => inside.has(item.sourceId) && inside.has(item.targetId),
            )
            .map(key),
        ),
      );
    }
  });

  test.each(CASES)(
    "$lens: preview and hidden list",
    async ({ lens, rules }) => {
      const { graph, world } = big;
      const { active, hidden, scope } = oracle(world, rules);
      const latest = (items: Memory[]) =>
        idsOf(
          [...items].sort(
            (a, b) =>
              b.updatedAt.localeCompare(a.updatedAt) ||
              b.id.localeCompare(a.id),
          ),
        );
      // Editing the saved lens counts its assignments. A new one has none.
      const edited = await graph.previewLens({ ...rules, id: lens });
      expect(edited.total).toBe(active.length);
      expect(idsOf(edited.sample)).toEqual(latest(active).slice(0, 10));
      const bare = { ...world, assignments: { include: [], exclude: [] } };
      const fresh = await graph.previewLens(rules);
      expect(fresh.total).toBe(oracle(bare, rules).active.length);

      const standInOf = new Map(world.redundant);
      const listed = await graph.getLensHidden(lens);
      expect(listed?.truncated).toBe(false);
      expect(
        listed?.items.map(({ memory, standIn }) => [memory.id, standIn.id]),
      ).toEqual(
        latest(
          scope.filter(
            (item) =>
              hidden.has(item.id) && item.status === "active" && item.isLatest,
          ),
        ).map((id) => [id, standInOf.get(id)]),
      );
    },
  );

  test.each(CASES)("$lens: search", async ({ lens, rules }) => {
    const { graph, world } = big;
    const { current, scope } = oracle(world, rules);
    const visible = new Set(idsOf(current));
    const inScope = new Set(idsOf(scope));

    // Every memory matches, so out-of-lens ones compete for every slot.
    const common = await graph.search({ q: "Falcon note", lens, limit: 50 });
    expect(common).toHaveLength(50);
    expect(idsOf(common).filter((id) => !visible.has(id))).toEqual([]);

    // A word that about twenty memories share: all of the lens's are found.
    let found = 0;
    for (const group of [3, 20, 58]) {
      const word = `group${group}`;
      const results = await graph.search({ q: word, lens, limit: 50 });
      const ids = idsOf(results);
      const matches = idsOf(
        current.filter((item) => item.content.includes(`${word} `)),
      );
      found += matches.length;
      expect(matches.filter((id) => !ids.includes(id))).toEqual([]);
      expect(ids.filter((id) => !visible.has(id))).toEqual([]);
    }
    expect(found).toBeGreaterThan(0);

    // Vector matches arrive unscoped.
    const vectorIds = idsOf(world.memories.slice(100, 130));
    const semantic = idsOf(
      await graph.search({
        q: "zzz",
        lens,
        limit: 50,
        semanticIds: vectorIds,
        semanticScores: Object.fromEntries(vectorIds.map((id) => [id, 0.9])),
      }),
    );
    expect(semantic.filter((id) => !visible.has(id))).toEqual([]);
    expect(
      vectorIds.filter((id) => visible.has(id) && !semantic.includes(id)),
    ).toEqual([]);

    // Old versions are readable, but only the lens's own.
    for (const extra of [{ includeHistorical: true }, { asOf: at(900) }]) {
      const past = await graph.search({
        q: "Falcon note",
        lens,
        limit: 50,
        ...extra,
      });
      expect(past.length).toBeGreaterThan(30);
      expect(idsOf(past).filter((id) => !inScope.has(id))).toEqual([]);
    }
  });

  test.each(CASES)(
    "$lens: profile, procedures and context",
    async ({ lens, rules }) => {
      const { graph, world } = big;
      const { current } = oracle(world, rules);
      const top = (types: string[], limit: number) =>
        idsOf(
          mostImportantFirst(
            current.filter((item) => types.includes(item.type)),
          ).slice(0, limit),
        );

      const profile = await graph.getProfile(undefined, lens);
      expect(idsOf(profile.stable)).toEqual(
        top(["fact", "preference", "decision", "profile"], 12),
      );
      expect(idsOf(profile.current)).toEqual(top(["episode", "insight"], 12));

      expect(idsOf(await graph.listProcedures(100, lens))).toEqual(
        top(["procedure"], 100),
      );

      const context = await buildRecallContext({} as Env, "tenant", graph, {
        q: "Falcon note group20",
        limit: 30,
        includeProfile: true,
        includeHistorical: false,
        lens,
      });
      // Contents name their own id, so the text shows whose content is in it.
      const mentioned = context.context.match(/mem_\d{5}/g) ?? [];
      const visible = new Set(idsOf(current));
      expect(mentioned.length).toBeGreaterThan(30);
      expect(mentioned.filter((id) => !visible.has(id))).toEqual([]);
    },
  );

  test(
    "reading through a lens writes nothing",
    async () => {
      const before = dump(big);
      expect(before.length).toBeGreaterThan(10);
      for (const lens of ["tagged", "tagged-lean", "picked-lean"]) {
        for (const [name, read] of Object.entries(lensReads(big, lens))) {
          const statements = await recordSql(big, read);
          expect(statements.length, name).toBeGreaterThan(0);
          for (const { query } of statements) {
            expect(query.trim().toLowerCase(), name).toMatch(
              /^(select|with)\b/,
            );
          }
        }
      }
      expect(dump(big)).toEqual(before);
    },
    SETUP_TIMEOUT,
  );

  test(
    "lens reads look up edges, tags and assignments by index",
    async () => {
      let checked = 0;
      for (const lens of ["tagged-lean", "accents-lean", "picked-lean"]) {
        for (const [name, read] of Object.entries(lensReads(big, lens))) {
          for (const { query, bindings } of await recordSql(big, read)) {
            if (!/lens_assignments|dream_distill/.test(query)) continue;
            checked += 1;
            const plan = big.sql
              .exec<{ detail: string }>(
                `explain query plan ${query}`,
                ...bindings,
              )
              .toArray()
              .map((row) => row.detail);
            // `la`, `lt`, `e` and `edges` are the tables that grow with the graph
            // and are joined per memory.
            expect(
              plan.filter((line) =>
                /^SCAN (la|lt|e|edges|lens_assignments|memory_tags)\b/.test(
                  line,
                ),
              ),
              `${name}: ${query}`,
            ).toEqual([]);
            // Only the outermost loop may walk many memories. A second one, even
            // through an index, would pair every memory with every other. The
            // branches of one OR ("INDEX 2" and up) belong to the same loop. The
            // arms of a merged `union all` run side by side, so each has its own.
            let walks = 0;
            let mostWalks = 0;
            plan.forEach((line, index) => {
              if (/^(LEFT|RIGHT)$/.test(line)) walks = 0;
              if (
                / INDEX memories_/.test(line) &&
                !/[( ]id=\?/.test(line) &&
                !/^INDEX ([2-9]|\d{2,})$/.test(plan[index - 1] ?? "")
              ) {
                walks += 1;
                mostWalks = Math.max(mostWalks, walks);
              }
            });
            expect(
              mostWalks,
              `${name}: ${query}\n${plan.join("\n")}`,
            ).toBeLessThanOrEqual(1);
          }
        }
      }
      expect(checked).toBeGreaterThan(20);
    },
    SETUP_TIMEOUT,
  );

  test(
    "the number of statements does not grow with the graph",
    async () => {
      const small = await loadWorld(700);
      for (const lens of ["everything-lean", "tagged-lean", "accents-lean"]) {
        const counts = async (local: Local) => {
          const result: Record<string, number> = {};
          for (const [name, read] of Object.entries(lensReads(local, lens))) {
            result[name] = (await recordSql(local, read)).length;
          }
          return result;
        };
        const fewer = await counts(small);
        const more = await counts(big);
        for (const name of Object.keys(more)) {
          const searches = ["search", "history", "asOf", "context"].includes(
            name,
          );
          // A search reads at most 120 keyword candidates and the neighbours of
          // 30 memories one by one, so its count varies but has a ceiling.
          if (searches) expect(more[name], `${lens} ${name}`).toBeLessThan(400);
          else expect(more[name], `${lens} ${name}`).toBe(fewer[name]);
        }
      }
    },
    SETUP_TIMEOUT,
  );
});

describe("limits count only what the lens shows", () => {
  const crowd = (count: number, make: (index: number) => Memory) =>
    Array.from({ length: count }, (_, index) => make(index));

  test("better and newer matches outside do not crowd out the one inside", async () => {
    const { graph } = await restored([
      ...crowd(1_200, (index) =>
        memory(`out_${index}`, {
          content: "kestrel kestrel kestrel",
          tags: ["other"],
          importance: 1,
          createdAt: at(index + 1),
          updatedAt: at(index + 1),
          type: (["fact", "episode", "procedure"] as const)[index % 3],
        }),
      ),
      ...(["fact", "episode", "procedure"] as const).map((type) =>
        memory(`in_${type}`, {
          content: `One kestrel among ${"many other words ".repeat(20)}`,
          tags: ["Mine"],
          importance: 0.1,
          type,
        }),
      ),
    ]);
    await graph.saveLens("mine", { includeTags: ["mine"] });
    const inside = ["in_episode", "in_fact", "in_procedure"];
    for (const extra of [
      {},
      { includeHistorical: true },
      { asOf: at(10_000) },
    ]) {
      const found = await graph.search({
        q: "kestrel",
        lens: "mine",
        limit: 3,
        ...extra,
      });
      expect(sorted(idsOf(found))).toEqual(inside);
    }
    const profile = await graph.getProfile(undefined, "mine");
    expect(idsOf(profile.stable)).toEqual(["in_fact"]);
    expect(idsOf(profile.current)).toEqual(["in_episode"]);
    expect(idsOf(await graph.listProcedures(1, "mine"))).toEqual([
      "in_procedure",
    ]);
    expect(await graph.getLensGraph("mine", 3)).toMatchObject({
      memories: { length: 3 },
      truncated: false,
    });
  });

  test("newer forgotten memories outside do not crowd out one inside", async () => {
    const forgotten = { status: "forgotten", isLatest: false } as const;
    const { graph } = await restored([
      ...crowd(250, (index) =>
        memory(`out_${index}`, {
          ...forgotten,
          content: "kestrel",
          tags: ["other"],
          updatedAt: at(index + 1),
        }),
      ),
      memory("in", { ...forgotten, content: "kestrel", tags: ["mine"] }),
    ]);
    await graph.saveLens("mine", { includeTags: ["mine"] });
    const found = await graph.search({
      q: "kestrel",
      lens: "mine",
      includeForgotten: true,
      includeHistorical: true,
    });
    expect(idsOf(found)).toEqual(["in"]);
  });

  test("stronger edges to memories outside do not crowd out a neighbour", async () => {
    const outside = crowd(60, (index) =>
      memory(`out_${index}`, { tags: ["other"] }),
    );
    const { graph } = await restored(
      [
        memory("hub", { content: "Zanzibar rollout", tags: ["mine"] }),
        memory("near", { content: "Unrelated wording", tags: ["mine"] }),
        memory("behind", { content: "Only past the wall", tags: ["mine"] }),
        ...outside,
      ],
      [
        ...outside.map((item) => edge("hub", item.id, { weight: 0.9 })),
        edge("hub", "near", { weight: 0.6 }),
        // In the lens, but linked to the hub only through a memory outside it.
        edge("out_0", "behind", { weight: 1 }),
      ],
    );
    await graph.saveLens("mine", { includeTags: ["mine"] });
    for (const extra of [
      {},
      { includeHistorical: true },
      { asOf: at(10_000) },
    ]) {
      const found = await graph.search({
        q: "Zanzibar rollout",
        lens: "mine",
        ...extra,
      });
      expect(idsOf(found), JSON.stringify(extra)).toEqual(["hub", "near"]);
    }
  });
});

describe("consolidated lenses keep what nothing stands in for", () => {
  test.each([
    ["expired", { validUntil: EXPIRED }],
    ["not yet valid", { validFrom: "2999-01-01T00:00:00.000Z" }],
    ["superseded", { status: "superseded", isLatest: false }],
    ["archived", { status: "archived" }],
  ] as Array<[string, Partial<Memory>]>)(
    "a stand-in that is %s hides nothing",
    async (_, state) => {
      const local = await restored(
        [
          memory("keep", { content: "Kestrel plan", ...state }),
          memory("copy", { content: "Kestrel plan" }),
          memory("steps", {
            content: "Kestrel steps",
            type: "procedure",
            ...state,
          }),
          memory("run", { content: "Kestrel run", type: "episode" }),
        ],
        [distilledFrom("steps", "run")],
      );
      await openRun(local, [merge("keep", "copy")]);
      await local.graph.saveLens("lean", { consolidated: true });
      const found = await local.graph.search({ q: "Kestrel", lens: "lean" });
      expect(sorted(idsOf(found))).toEqual(["copy", "run"]);
    },
  );

  test("chains and cycles always leave one memory visible", async () => {
    const names = ["a", "b", "c", "x", "y"];
    const local = await restored(
      names.map((id) => memory(id, { content: "Kestrel plan" })),
    );
    await openRun(local, [
      merge("b", "a"),
      supersede("c", "b"),
      merge("y", "x"),
      merge("x", "y"),
    ]);
    await local.graph.saveLens("lean", { consolidated: true });
    const listed = await local.graph.listMemories(10, false, 0, "lean");
    expect(sorted(idsOf(listed))).toEqual(["c", "y"]);
    // The stand-in named is one the lens shows, not the hidden one between.
    const hidden = await local.graph.getLensHidden("lean");
    expect(
      hidden?.items
        .map(({ memory, standIn, reason }) => [memory.id, standIn.id, reason])
        .sort(),
    ).toEqual([
      ["a", "c", "duplicate"],
      ["b", "c", "outdated"],
      ["x", "y", "duplicate"],
    ]);
  });
});

test("a lens made after a distillation judges the procedure by its sources", async () => {
  const local = await restored([
    memory("red", { type: "episode", tags: ["red"] }),
    memory("red2", { type: "episode", tags: ["red"] }),
    memory("blue", { type: "episode", tags: ["blue"] }),
  ]);
  const distill = (sourceIds: string[], tags: string[]) =>
    ({
      kind: "distill_procedure",
      payload: {
        sourceIds,
        content: `Kestrel steps from ${sourceIds.join(" and ")}`,
        tags,
        importance: 0.8,
        confidence: 0.8,
        rationale: "Repeated.",
      },
    }) as Proposal;
  const { graph } = local;
  const runId = await openRun(local, [
    distill(["red", "blue"], ["red"]),
    distill(["red", "red2"], ["other"]),
  ]);
  const applied = await graph.applyDreamRun(runId);
  const [mixed = "", pure = ""] = applied?.createdMemoryIds ?? [];
  // A new version of the procedure still holds the text of its sources.
  const edited = await graph.updateMemory(mixed, { content: "Kestrel v2" });

  // A preview judges them the same way before there is anything saved.
  const preview = await graph.previewLens({ includeTags: ["red"] });
  expect(preview.total).toBe(3);
  expect(sorted(idsOf(preview.sample))).toEqual(sorted(["red", "red2", pure]));

  await graph.saveLens("red", { includeTags: ["red"] });
  const shown = idsOf(await graph.listProcedures(10, "red"));
  expect(shown).not.toContain(edited?.id);
  expect(shown).toEqual([pure]);

  // Changed rules, or a source moved by hand, judge the procedures again.
  await graph.saveLens("narrowed", {});
  expect(idsOf(await graph.listProcedures(10, "narrowed"))).toHaveLength(2);
  await graph.saveLens("narrowed", { includeTags: ["blue"] });
  expect(await graph.listProcedures(10, "narrowed")).toEqual([]);
  await graph.saveLens("narrowed", { includeTags: ["red"] });
  expect(idsOf(await graph.listProcedures(10, "narrowed"))).toEqual([pure]);
  await graph.assignLens("narrowed", { exclude: ["red2"] });
  expect(await graph.listProcedures(10, "narrowed")).toEqual([]);

  // Changing the lens later keeps a choice made by hand.
  await graph.assignLens("red", { include: [edited?.id ?? ""] });
  const kept = await graph.previewLens({ id: "red", includeTags: ["blue"] });
  expect(sorted(idsOf(kept.sample))).toEqual(
    sorted(["blue", edited?.id ?? ""]),
  );
  await graph.saveLens("red", { includeTags: ["red"], name: "Red" });
  expect(idsOf(await graph.listProcedures(10, "red"))).toContain(edited?.id);
});

test.each(["restoreGraph", "mergeGraph"] as const)(
  "%s judges the procedures it brings in for the lenses that exist",
  async (write) => {
    const { graph } = await createLocalMemoryGraph(MemoryGraph);
    await graph.saveLens("red", { includeTags: ["red"] });
    const procedure = (id: string, sourceIds: string[]) =>
      memory(id, {
        type: "procedure",
        tags: ["red"],
        metadata: { origin: "dream_distill", sourceIds },
      });
    await graph[write]({
      version: 1,
      exportedAt: at(0),
      memories: [
        memory("red", { type: "episode", tags: ["red"] }),
        memory("blue", { type: "episode", tags: ["blue"] }),
        procedure("pure", ["red"]),
        procedure("mixed", ["red", "blue"]),
      ],
      edges: [],
    });
    expect(idsOf(await graph.listProcedures(10, "red"))).toEqual(["pure"]);
    expect(
      sorted(idsOf(await graph.listMemories(10, false, 0, "red"))),
    ).toEqual(["pure", "red"]);
  },
);

test("a lens says when it hides more than it lists", async () => {
  const copies = Array.from({ length: 201 }, (_, index) => `copy${index}`);
  const hiddenOf = async (ids: string[]) => {
    const local = await restored(["keep", ...ids].map((id) => memory(id)));
    await openRun(
      local,
      ids.map((id) => merge("keep", id)),
    );
    await local.graph.saveLens("lean", { consolidated: true });
    const hidden = await local.graph.getLensHidden("lean");
    return [hidden?.items.length, hidden?.truncated];
  };
  expect(await hiddenOf(copies.slice(1))).toEqual([200, false]);
  expect(await hiddenOf(copies)).toEqual([200, true]);
});

test("a lens graph says when it leaves out edges", async () => {
  // Every ordered pair of 72 memories is 5,112 edges, past the limit of 5,000.
  const names = Array.from({ length: 72 }, (_, index) => `m${index}`);
  const edges = names.flatMap((from) =>
    names.filter((to) => to !== from).map((to) => edge(from, to)),
  );
  const read = async (kept: Edge[]) => {
    const { graph } = await restored(
      names.map((id) => memory(id)),
      kept,
    );
    await graph.saveLens("all", {});
    return graph.getLensGraph("all", 500);
  };
  const full = await read(edges.slice(0, 5_000));
  expect([full?.edges.length, full?.truncated]).toEqual([5_000, false]);
  const cut = await read(edges);
  expect([cut?.edges.length, cut?.truncated]).toEqual([5_000, true]);
});
