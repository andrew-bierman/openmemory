import type { Memory, MemoryPage, SearchTuning } from "@openmemory/client";
import { hashKey } from "@tanstack/react-query";
import { describe, expect, test } from "vitest";
import { toMemoryPageQuery } from "../memories/memories-search";
import { summarizeMemoryPages } from "./memory-pages";
import {
  isKeyInScope,
  MEMORY_GRAPH_PREFIXES,
  type QueryScope,
  type ReadScope,
  workspaceKeys,
} from "./query-keys";

const main: ReadScope = [
  { dashboardScope: "user-1", lens: null, sandbox: null },
];
const sandbox: ReadScope = [
  { dashboardScope: "user-1", lens: null, sandbox: "sbx_1" },
];
const inLens = (lens: string): ReadScope => [{ ...main[0], lens }];

describe("memory page query keys", () => {
  test("compose the sandbox scope and the server filters", () => {
    const query = toMemoryPageQuery({
      memorySearch: "graph",
      memoryType: "decision",
    });
    expect(workspaceKeys.memoryPages(main, query)).toEqual([
      "openmemory",
      "memories",
      "pages",
      query,
      { dashboardScope: "user-1", lens: null, sandbox: null },
    ]);
    expect(workspaceKeys.memoryPages(sandbox, query)).not.toEqual(
      workspaceKeys.memoryPages(main, query),
    );
  });

  test("differ per filter so each filter keeps its own pages", () => {
    const active = workspaceKeys.memoryPages(main, toMemoryPageQuery({}));
    const forgotten = workspaceKeys.memoryPages(
      main,
      toMemoryPageQuery({ memoryStatus: "forgotten" }),
    );
    const sorted = workspaceKeys.memoryPages(
      main,
      toMemoryPageQuery({ memorySort: "type.asc" }),
    );
    expect(JSON.stringify(active)).not.toBe(JSON.stringify(forgotten));
    expect(JSON.stringify(active)).not.toBe(JSON.stringify(sorted));
  });

  test("stay under prefixes that memory mutations invalidate", () => {
    const prefixes = new Set<string>(MEMORY_GRAPH_PREFIXES);
    for (const key of [
      workspaceKeys.memoryPages(main, toMemoryPageQuery({})),
      workspaceKeys.memoryTypeCounts(main, "historical"),
      workspaceKeys.recentMemories(main, "2026-12-14"),
      workspaceKeys.forgottenMemoryIds(sandbox),
      workspaceKeys.graphEdgePages(main),
    ]) {
      expect(key[0]).toBe("openmemory");
      expect(prefixes.has(key[1])).toBe(true);
    }
    // The scope always comes last, so Main and sandbox caches never mix.
    expect(workspaceKeys.forgottenMemoryIds(sandbox).at(-1)).toEqual(
      sandbox[0],
    );
  });
});

const memory = (id: string): Memory => ({
  content: id,
  createdAt: "2026-12-01T00:00:00.000Z",
  entityIds: [],
  id,
  isLatest: true,
  status: "active",
  tags: [],
  type: "fact",
  updatedAt: "2026-12-01T00:00:00.000Z",
});

describe("summarizeMemoryPages", () => {
  test("flattens pages, drops duplicate ids and reports the estimate", () => {
    const pages: MemoryPage[] = [
      {
        items: [memory("a"), memory("b")],
        nextCursor: "c1",
        totalEstimate: 120,
        totalIsLowerBound: false,
      },
      { items: [memory("b"), memory("c")], nextCursor: null },
    ];
    expect(
      summarizeMemoryPages({ pageParams: [undefined, "c1"], pages }),
    ).toEqual({
      memories: [memory("a"), memory("b"), memory("c")],
      total: 120,
      totalIsLowerBound: false,
    });
  });

  test("marks the count as a floor when the server caps the estimate", () => {
    const summary = summarizeMemoryPages({
      pageParams: [undefined],
      pages: [
        {
          items: [memory("a")],
          nextCursor: "c1",
          totalEstimate: 10_000,
          totalIsLowerBound: true,
        },
      ],
    });
    expect(summary.total).toBe(10_000);
    expect(summary.totalIsLowerBound).toBe(true);
  });

  test("falls back to the loaded count without an estimate", () => {
    expect(
      summarizeMemoryPages({
        pageParams: [undefined],
        pages: [{ items: [memory("a")], nextCursor: "c1" }],
      }),
    ).toMatchObject({ total: 1, totalIsLowerBound: true });
    expect(summarizeMemoryPages(undefined)).toMatchObject({
      memories: [],
      total: 0,
    });
  });
});

describe("reads through a lens", () => {
  const lensAwareKeys = (scope: ReadScope) => [
    workspaceKeys.memoryPages(scope, toMemoryPageQuery({})),
    workspaceKeys.context(scope, "falcon", 8, false, { hopDepth: 2 }),
    workspaceKeys.profile(scope),
    workspaceKeys.lensGraph(scope),
  ];

  test("two lenses, or a lens and all memories, never share a key", () => {
    const keys = [inLens("coding"), inLens("home"), main].flatMap((scope) =>
      lensAwareKeys(scope).map((key) => JSON.stringify(key)),
    );
    expect(new Set(keys).size).toBe(keys.length);
  });

  test("rows of one lens never stand in for another's", () => {
    for (const key of lensAwareKeys(inLens("coding"))) {
      expect(isKeyInScope(key, inLens("coding"))).toBe(true);
      expect(isKeyInScope(key, inLens("home"))).toBe(false);
      expect(isKeyInScope(key, main)).toBe(false);
    }
  });

  test("a graph change reaches every lens of that graph, and only it", () => {
    const graph: QueryScope = [{ dashboardScope: "user-1", sandbox: null }];
    const other: QueryScope = [{ dashboardScope: "user-1", sandbox: "sbx_1" }];
    for (const key of lensAwareKeys(inLens("coding"))) {
      expect(isKeyInScope(key, graph)).toBe(true);
      expect(isKeyInScope(key, other)).toBe(false);
      expect(MEMORY_GRAPH_PREFIXES as readonly string[]).toContain(key[1]);
    }
  });
});

describe("recall keys", () => {
  const tuning: SearchTuning = {
    semanticWeight: 0.45,
    keywordWeight: 0.25,
    graphWeight: 0.3,
    hopDepth: 2,
    decayModel: "fademem",
    decayHalfLifeDays: 45,
  };
  const hash = (sent: SearchTuning) =>
    hashKey(workspaceKeys.context(main, "falcon", 8, true, sent));

  test("the same tuning is never asked twice, however it was built", () => {
    const { semanticWeight, ...rest } = tuning;
    expect(hash({ ...tuning })).toBe(hash(tuning));
    expect(hash({ ...rest, semanticWeight })).toBe(hash(tuning));
  });

  test("a change to any tuning value is another recall", () => {
    const changes: SearchTuning[] = [
      { semanticWeight: 0.5 },
      { keywordWeight: 0.5 },
      { graphWeight: 0.5 },
      { hopDepth: 3 },
      { decayModel: "act_r" },
      { decayHalfLifeDays: 90 },
    ];
    const hashes = changes.map((change) => hash({ ...tuning, ...change }));
    expect(new Set([hash(tuning), ...hashes]).size).toBe(changes.length + 1);
  });
});

describe("isKeyInScope", () => {
  test("matches only the same identity and sandbox", () => {
    const key = workspaceKeys.memoryPages(main, toMemoryPageQuery({}));
    expect(isKeyInScope(key, main)).toBe(true);
    expect(isKeyInScope(key, sandbox)).toBe(false);
    expect(
      isKeyInScope(key, [{ dashboardScope: "user-2", sandbox: null }]),
    ).toBe(false);
    expect(isKeyInScope(["openmemory", "memories"], main)).toBe(false);
  });
});
