import type { Memory, MemoryPage } from "@openmemory/client";
import { expect, test } from "vitest";
import { summarizeMemoryPages } from "./memory-pages";

test("flattens 10,000 rows in order, once each, in linear work", () => {
  const pageSize = 200;
  let idReads = 0;
  const row = (index: number) =>
    ({
      get id() {
        idReads += 1;
        return `mem_${index}`;
      },
    }) as Memory;
  // Each page repeats the last row of the one before, as a shifting cursor can.
  const pages = Array.from({ length: 50 }, (_, page) => ({
    items: Array.from({ length: pageSize + (page > 0 ? 1 : 0) }, (_, offset) =>
      row(page * pageSize + offset - (page > 0 ? 1 : 0)),
    ),
    nextCursor: page < 49 ? `cursor-${page}` : null,
    totalEstimate: 10_000,
  })) as unknown as MemoryPage[];

  const summary = summarizeMemoryPages({ pageParams: [], pages });
  expect(idReads).toBeLessThan(10_049 * 5);
  expect(summary.total).toBe(10_000);
  expect(summary.totalIsLowerBound).toBe(false);
  expect(summary.memories.map((memory) => memory.id)).toEqual(
    Array.from({ length: 10_000 }, (_, index) => `mem_${index}`),
  );
});
