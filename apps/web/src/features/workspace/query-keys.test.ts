import type { Memory, MemoryPage } from "@openmemory/client";
import { describe, expect, test } from "vitest";
import { toMemoryPageQuery } from "../memories/memories-search";
import { summarizeMemoryPages } from "./memory-pages";
import {
  isKeyInScope,
  MEMORY_GRAPH_PREFIXES,
  type QueryScope,
  workspaceKeys,
} from "./query-keys";

const main: QueryScope = [{ dashboardScope: "user-1", sandbox: null }];
const sandbox: QueryScope = [{ dashboardScope: "user-1", sandbox: "sbx_1" }];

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
      { dashboardScope: "user-1", sandbox: null },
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
