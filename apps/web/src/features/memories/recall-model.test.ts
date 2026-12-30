import { type Memory, OpenMemoryApiError } from "@openmemory/client";
import { describe, expect, test } from "vitest";
import {
  estimateTokenCount,
  formatContextWithCitations,
  formatRelativeDateInput,
  isRecallLimitError,
  normalizeTraceScoreWidth,
  REASON_LABELS,
  sourceLabel,
} from "./recall-model";

function memoryWithContent(content: string): Memory {
  const now = "2026-06-30T10:00:00.000Z";
  return {
    id: "mem_1",
    content,
    tags: [],
    entityIds: [],
    type: "fact",
    status: "active",
    isLatest: true,
    createdAt: now,
    updatedAt: now,
  };
}

describe("recall-model", () => {
  test("sourceLabel collapses whitespace, truncates at 48 chars, and falls back to id", () => {
    expect(sourceLabel(memoryWithContent("  Uses   bun\nfor   tests  "))).toBe(
      "Uses bun for tests",
    );
    expect(sourceLabel(memoryWithContent("   \n\t  "))).toBe("mem_1");
    const long = "a".repeat(60);
    const label = sourceLabel(memoryWithContent(long));
    expect(label).toHaveLength(48);
    expect(label.endsWith("…")).toBe(true);
  });

  test("isRecallLimitError matches daily_recall_limit_exceeded only", () => {
    expect(
      isRecallLimitError(
        new OpenMemoryApiError("Limit reached", 429, {
          code: "daily_recall_limit_exceeded",
        }),
      ),
    ).toBe(true);
    expect(
      isRecallLimitError(
        new OpenMemoryApiError("Rate limited", 429, { code: "rate_limited" }),
      ),
    ).toBe(false);
    expect(isRecallLimitError(new Error("boom"))).toBe(false);
  });

  test("REASON_LABELS maps all search reason variants", () => {
    expect(REASON_LABELS).toEqual({
      graph: "Linked",
      keyword: "Keywords",
      semantic: "Meaning",
    });
  });

  test("estimateTokenCount returns 0 for blanks and ~4 chars/token otherwise", () => {
    expect(estimateTokenCount(undefined)).toBe(0);
    expect(estimateTokenCount("   ")).toBe(0);
    expect(estimateTokenCount("hi")).toBe(1);
    expect(estimateTokenCount("a".repeat(400))).toBe(100);
  });

  test("formatRelativeDateInput produces UTC YYYY-MM-DD offsets", () => {
    const now = new Date("2026-06-30T15:00:00.000Z");
    expect(formatRelativeDateInput(7, now)).toBe("2026-06-23");
    expect(formatRelativeDateInput(30, now)).toBe("2026-05-31");
  });

  test("formatContextWithCitations appends numbered markdown citations", () => {
    const mem = memoryWithContent("  Uses   Cloudflare Workers\n");
    expect(formatContextWithCitations("Summary text", [mem])).toBe(
      "Summary text\n\n### Sources\n1. [fact] Uses Cloudflare Workers",
    );
    expect(formatContextWithCitations("Summary text", [])).toBe("Summary text");
    expect(formatContextWithCitations("   ", [mem])).toBe("");
  });

  test("normalizeTraceScoreWidth clamps proportional widths to [8, 100]", () => {
    expect(normalizeTraceScoreWidth(0.9, 0.9)).toBe(100);
    expect(normalizeTraceScoreWidth(0.45, 0.9)).toBe(50);
    expect(normalizeTraceScoreWidth(0, 0.9)).toBe(8);
    expect(normalizeTraceScoreWidth(Number.NaN, 0.9)).toBe(8);
  });
});
