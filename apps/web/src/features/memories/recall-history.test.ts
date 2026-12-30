import { describe, expect, test } from "vitest";
import {
  appendRecallHistory,
  MAX_RECALL_HISTORY,
  parseRecallHistory,
  recallHistoryStorageKey,
} from "./recall-history";

describe("recall-history", () => {
  test("parseRecallHistory trims, deduplicates case-insensitively, and caps length", () => {
    const raw = JSON.stringify([
      "  recent   decisions ",
      "",
      42,
      "RECENT DECISIONS",
      "deploy checklist",
      "graph architecture",
      "q3 roadmap",
      "incident notes",
      "auth flow",
      "overflow item",
    ]);
    expect(parseRecallHistory(raw)).toEqual([
      "recent decisions",
      "deploy checklist",
      "graph architecture",
      "q3 roadmap",
      "incident notes",
      "auth flow",
    ]);
    expect(parseRecallHistory(raw)).toHaveLength(MAX_RECALL_HISTORY);
  });

  test("parseRecallHistory handles null, malformed JSON, and non-arrays safely", () => {
    expect(parseRecallHistory(null)).toEqual([]);
    expect(parseRecallHistory("{not-json")).toEqual([]);
    expect(parseRecallHistory('{"a":1}')).toEqual([]);
  });

  test("appendRecallHistory moves repeated queries to the front and ignores blanks", () => {
    expect(appendRecallHistory(["alpha", "beta"], "   ")).toEqual([
      "alpha",
      "beta",
    ]);
    expect(appendRecallHistory(["alpha", "beta", "gamma"], "BETA")).toEqual([
      "BETA",
      "alpha",
      "gamma",
    ]);
    const filled = ["q1", "q2", "q3", "q4", "q5", "q6"];
    expect(appendRecallHistory(filled, "q7")).toEqual([
      "q7",
      "q1",
      "q2",
      "q3",
      "q4",
      "q5",
    ]);
  });

  test("recallHistoryStorageKey separates accounts, tenants and servers", () => {
    const hosted = { apiBaseUrl: "https://a.example", localTenantId: null };
    const keys = [
      recallHistoryStorageKey({ ...hosted, userId: "alice" }),
      recallHistoryStorageKey({ ...hosted, userId: "bob" }),
      recallHistoryStorageKey({
        ...hosted,
        apiBaseUrl: "https://b.example",
        userId: "alice",
      }),
      recallHistoryStorageKey({
        ...hosted,
        localTenantId: "alice",
        userId: null,
      }),
    ];
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).not.toContain(null);
  });

  test("recallHistoryStorageKey keeps nothing without a known owner", () => {
    expect(
      recallHistoryStorageKey({
        apiBaseUrl: "https://a.example",
        localTenantId: null,
        userId: null,
      }),
    ).toBeNull();
  });
});
