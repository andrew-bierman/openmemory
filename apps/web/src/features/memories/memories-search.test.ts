import { describe, expect, test } from "vitest";
import {
  MEMORY_TABLE_PAGE_SIZE,
  parseDateParam,
  parseMemorySort,
  parseMemoryStatusParam,
  pickMemoriesSearch,
  serializeMemorySort,
  toAsOfIsoTimestamp,
  toMemoryPageQuery,
  validateMemoriesSearch,
} from "./memories-search";

describe("validateMemoriesSearch", () => {
  test("keeps valid filters and drops defaults and junk", () => {
    expect(
      validateMemoriesSearch({
        memorySearch: "graph",
        memorySort: "signals.desc",
        memoryStatus: "superseded",
        memoryType: "decision",
        recallAsOf: "2026-03-10",
        recallQuery: "  ",
        stray: "value",
      }),
    ).toEqual({
      memorySearch: "graph",
      memorySort: "signals.desc",
      memoryStatus: "superseded",
      memoryType: "decision",
      recallAsOf: "2026-03-10",
      recallQuery: undefined,
    });
  });

  test("validates recallAsOf dates and formats asOf timestamps", () => {
    expect(parseDateParam("2026-02-29")).toBeUndefined();
    expect(parseDateParam("not-a-date")).toBeUndefined();
    expect(parseDateParam("2026-03-10")).toBe("2026-03-10");
    expect(toAsOfIsoTimestamp("2026-03-10")).toBe("2026-03-10T23:59:59.999Z");
    expect(toAsOfIsoTimestamp(undefined)).toBeUndefined();
  });

  test("rejects columns the server cannot sort by", () => {
    expect(validateMemoriesSearch({ memorySort: "content.asc" })).toMatchObject(
      { memorySort: undefined },
    );
    expect(validateMemoriesSearch({ memorySort: "status.desc" })).toMatchObject(
      { memorySort: undefined },
    );
    expect(validateMemoriesSearch({ memorySort: "type.up" })).toMatchObject({
      memorySort: undefined,
    });
  });

  test("leaves the default `active` status and `all` type out of the URL", () => {
    expect(
      validateMemoriesSearch({ memoryStatus: "active", memoryType: "all" }),
    ).toMatchObject({ memoryStatus: undefined, memoryType: undefined });
    expect(parseMemoryStatusParam("everything")).toBeUndefined();
    expect(parseMemoryStatusParam(42)).toBeUndefined();
    expect(parseMemoryStatusParam("all")).toBe("all");
  });

  test("pickMemoriesSearch carries the status filter", () => {
    expect(
      pickMemoriesSearch({ memoryStatus: "forgotten", memoryType: "fact" }),
    ).toEqual({
      memorySearch: undefined,
      memorySort: undefined,
      memoryStatus: "forgotten",
      memoryType: "fact",
      recallQuery: undefined,
    });
  });
});

describe("memory sort params", () => {
  test("round-trips table sorting through the URL", () => {
    expect(parseMemorySort(undefined)).toEqual([
      { desc: true, id: "updatedAt" },
    ]);
    expect(parseMemorySort("type.asc")).toEqual([{ desc: false, id: "type" }]);
    expect(serializeMemorySort([{ desc: true, id: "updatedAt" }])).toBe(
      undefined,
    );
    expect(serializeMemorySort([{ desc: false, id: "updatedAt" }])).toBe(
      "updatedAt.asc",
    );
    expect(serializeMemorySort([{ desc: true, id: "content" }])).toBe(
      undefined,
    );
  });
});

describe("toMemoryPageQuery", () => {
  test("defaults to active memories, newest update first", () => {
    expect(toMemoryPageQuery({})).toEqual({
      limit: MEMORY_TABLE_PAGE_SIZE,
      order: "desc",
      q: undefined,
      sort: "updated",
      status: "active",
      type: undefined,
    });
  });

  test("maps URL filters and sort to server params", () => {
    expect(
      toMemoryPageQuery({
        memorySearch: "  durable objects ",
        memorySort: "signals.asc",
        memoryStatus: "historical",
        memoryType: "insight",
        recallQuery: "ignored",
      }),
    ).toEqual({
      limit: MEMORY_TABLE_PAGE_SIZE,
      order: "asc",
      q: "durable objects",
      sort: "signals",
      status: "historical",
      type: "insight",
    });
    expect(toMemoryPageQuery({ memorySort: "type.desc" })).toMatchObject({
      order: "desc",
      sort: "type",
    });
  });

  test("normalizes trimmed filter params and rejects malformed sort strings", () => {
    expect(
      validateMemoriesSearch({
        memorySort: "signals.desc.extra",
        memoryType: "  all  ",
        recallAsOf: "2024-02-29",
      }),
    ).toEqual({
      memorySearch: undefined,
      memorySort: undefined,
      memoryStatus: undefined,
      memoryType: undefined,
      recallAsOf: "2024-02-29",
      recallQuery: undefined,
    });

    expect(
      validateMemoriesSearch({
        memoryType: "  fact  ",
      }).memoryType,
    ).toBe("fact");

    expect(serializeMemorySort([])).toBeUndefined();
  });
});
