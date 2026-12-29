import { describe, expect, test } from "bun:test";
import type { Memory } from "@openmemory/client";
import {
  buildMemorySearchIndex,
  highlightSegments,
  parseSearchTerms,
  searchMemoryIndex,
} from "./memory-fuzzy";

function memory(overrides: Partial<Memory> = {}): Memory {
  return {
    content: "",
    createdAt: "2026-01-01T00:00:00.000Z",
    entityIds: [],
    id: "mem_1",
    isLatest: true,
    status: "active",
    tags: [],
    type: "fact",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("parseSearchTerms", () => {
  test("splits on whitespace and lowercases", () => {
    expect(parseSearchTerms("  Needle Signal ")).toEqual(["needle", "signal"]);
  });

  test("an empty query has no terms", () => {
    expect(parseSearchTerms("   ")).toEqual([]);
  });
});

describe("searchMemoryIndex", () => {
  const memories = [
    memory({
      content: "The needle-signal memory tracks pagination",
      id: "mem_exact",
      tags: ["batch-1"],
      type: "fact",
      updatedAt: "2026-01-02T00:00:00.000Z",
    }),
    memory({
      content: "A decision about needles and signals",
      id: "mem_decision",
      tags: ["needle-tag"],
      type: "decision",
      updatedAt: "2026-01-03T00:00:00.000Z",
    }),
    memory({
      content: "Unrelated note about coffee",
      id: "mem_other",
      tags: ["brew"],
      type: "note",
      updatedAt: "2026-01-04T00:00:00.000Z",
    }),
  ];
  const index = buildMemorySearchIndex(memories);

  test("an exact substring outranks a fuzzy match", () => {
    const results = searchMemoryIndex(index, "needle-signal");
    expect(results[0]?.memory.id).toBe("mem_exact");
  });

  test("matches are case insensitive", () => {
    const results = searchMemoryIndex(index, "NEEDLE-SIGNAL");
    expect(results[0]?.memory.id).toBe("mem_exact");
  });

  test("a tag match finds the memory", () => {
    const results = searchMemoryIndex(index, "needle-tag");
    expect(results.map((result) => result.memory.id)).toContain("mem_decision");
  });

  test("a type match finds the memory", () => {
    const results = searchMemoryIndex(index, "decision");
    expect(results.map((result) => result.memory.id)).toEqual(["mem_decision"]);
  });

  test("every term has to match", () => {
    const results = searchMemoryIndex(index, "needle coffee");
    expect(results).toHaveLength(0);
  });

  test("a subsequence match still finds the memory", () => {
    const results = searchMemoryIndex(index, "ndsig");
    expect(results.map((result) => result.memory.id)).toContain("mem_exact");
  });

  test("an empty query returns nothing", () => {
    expect(searchMemoryIndex(index, "   ")).toHaveLength(0);
  });

  test("the limit caps the number of results", () => {
    expect(searchMemoryIndex(index, "memory", 1)).toHaveLength(1);
  });

  test("equal scores are broken by the fresher memory", () => {
    const sameScore = buildMemorySearchIndex([
      memory({
        content: "same words",
        id: "mem_old",
        updatedAt: "2026-01-01T00:00:00.000Z",
      }),
      memory({
        content: "same words",
        id: "mem_new",
        updatedAt: "2026-02-01T00:00:00.000Z",
      }),
    ]);
    const results = searchMemoryIndex(sameScore, "same");
    expect(results.map((result) => result.memory.id)).toEqual([
      "mem_new",
      "mem_old",
    ]);
  });

  test("the highlight ranges point at the matched text", () => {
    const results = searchMemoryIndex(index, "needle-signal");
    const ranges = results[0]?.ranges ?? [];
    expect(ranges).toHaveLength(1);
    const [range] = ranges;
    expect(range).toBeDefined();
    expect(memories[0]?.content.slice(range![0], range![1])).toBe(
      "needle-signal",
    );
  });
});

describe("highlightSegments", () => {
  test("splits the text into matched and unmatched parts", () => {
    expect(highlightSegments("a needle here", [[2, 8]])).toEqual([
      { match: false, start: 0, text: "a " },
      { match: true, start: 2, text: "needle" },
      { match: false, start: 8, text: " here" },
    ]);
  });

  test("no ranges means one unmatched segment", () => {
    expect(highlightSegments("plain", [])).toEqual([
      { match: false, start: 0, text: "plain" },
    ]);
  });

  test("empty text has no segments", () => {
    expect(highlightSegments("", [])).toEqual([]);
  });
});

describe("search performance", () => {
  test("searching 10,000 memories stays fast", () => {
    const many = Array.from({ length: 10_000 }, (_, index) =>
      memory({
        content: `Memory ${index} about the needle signal and pagination`,
        id: `mem_${index}`,
        tags: [`batch-${index % 7}`],
        updatedAt: `2026-01-01T00:00:00.${String(index % 1000).padStart(3, "0")}Z`,
      }),
    );
    const index = buildMemorySearchIndex(many);
    const queries = [
      "needle",
      "needle signal",
      "mem 4242",
      "pagination about",
      "batch-3",
      "nothing matches this",
    ];
    const started = performance.now();
    for (const query of queries) {
      searchMemoryIndex(index, query, 20);
    }
    const elapsed = performance.now() - started;
    expect(elapsed).toBeLessThan(1000);
  });
});
