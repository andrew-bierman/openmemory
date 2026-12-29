import { type Memory, OpenMemoryApiError } from "@openmemory/client";
import { describe, expect, test } from "vitest";
import {
  isRecallLimitError,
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
});
