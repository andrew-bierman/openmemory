import type { Memory } from "@openmemory/client";
import { describe, expect, it } from "vitest";
import {
  countActiveTableFilters,
  formatSelectedMemoriesMarkdown,
  formatShortDate,
  formatSignalsTooltip,
} from "./memory-table-format";

function makeMemory(overrides: Partial<Memory>): Memory {
  return {
    content: "Default memory content",
    createdAt: "2026-06-15T10:00:00.000Z",
    entityIds: [],
    id: "mem-1",
    isLatest: true,
    status: "active",
    tags: [],
    type: "fact",
    updatedAt: "2026-06-15T10:00:00.000Z",
    ...overrides,
  };
}

describe("memory-table-format", () => {
  it("formats valid ISO dates and rejects invalid timestamps", () => {
    expect(formatShortDate("not-a-date")).toBe("Unknown");
    const formatted = formatShortDate("2026-06-15T12:00:00.000Z");
    expect(formatted).not.toBe("Unknown");
    expect(formatted.length).toBeGreaterThan(2);
  });

  it("summarizes tags and entities for the Signals tooltip", () => {
    expect(formatSignalsTooltip({ entityIds: [], tags: [] })).toBe(
      "No tags or entities linked",
    );
    expect(
      formatSignalsTooltip({ entityIds: ["e1"], tags: ["cloudflare"] }),
    ).toBe("1 tag (cloudflare) · 1 entity");
    expect(
      formatSignalsTooltip({
        entityIds: ["e1", "e2"],
        tags: ["a", "b", "c", "d", "e", "f"],
      }),
    ).toBe("6 tags (a, b, c, d +2) · 2 entities");
  });

  it("formats selected memories as Markdown in table order", () => {
    const memories = [
      makeMemory({
        content: "Use Durable Objects\nfor tenant isolation",
        id: "m1",
        tags: ["cloudflare", "architecture"],
        type: "decision",
      }),
      makeMemory({
        content: "Unselected memory",
        id: "m2",
        type: "note",
      }),
      makeMemory({
        content: "Vectorize handles semantic search",
        id: "m3",
        tags: ["t1", "t2", "t3", "t4", "t5"],
        type: "insight",
      }),
    ];
    expect(
      formatSelectedMemoriesMarkdown(memories, new Set(["m3", "m1"])),
    ).toBe(
      [
        "- **[decision]** Use Durable Objects for tenant isolation (#cloudflare, #architecture)",
        "- **[insight]** Vectorize handles semantic search (#t1, #t2, #t3, #t4 +1)",
      ].join("\n"),
    );
  });

  it("counts active non-default table filters", () => {
    expect(
      countActiveTableFilters({
        filter: "",
        statusFilter: "active",
        typeFilter: "all",
      }),
    ).toBe(0);
    expect(
      countActiveTableFilters({
        filter: "  ",
        statusFilter: "historical",
        typeFilter: "all",
      }),
    ).toBe(1);
    expect(
      countActiveTableFilters({
        filter: "graph",
        statusFilter: "forgotten",
        typeFilter: "decision",
      }),
    ).toBe(3);
  });
});
