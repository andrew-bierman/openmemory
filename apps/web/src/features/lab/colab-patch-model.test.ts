import { describe, expect, test } from "bun:test";
import { parseColabPatchJson } from "./colab-patch-model";

describe("parseColabPatchJson", () => {
  test("parses edges, reviewQueue, and tunedConfig", () => {
    const parsed = parseColabPatchJson(
      JSON.stringify({
        version: 1,
        bulkEdgesPayload: {
          edges: [
            {
              sourceId: "mem_1",
              targetId: "mem_2",
              relationship: "relates_to",
              weight: 0.9,
            },
          ],
        },
        reviewQueue: {
          mergeCandidates: [
            {
              sourceId: "mem_1",
              targetId: "mem_2",
              similarity: 0.94,
              kind: "merge_duplicate",
            },
          ],
          contradictionCandidates: [
            {
              sourceId: "mem_1",
              targetId: "mem_3",
              similarity: 0.81,
              kind: "contradiction_flag",
            },
          ],
        },
        tunedConfig: { version: 1, preset: "custom" },
        bestMrr: 0.92,
      }),
    );

    expect(parsed.edges).toHaveLength(1);
    expect(parsed.mergeCandidates).toHaveLength(1);
    expect(parsed.contradictionCandidates).toHaveLength(1);
    expect(parsed.bestMrr).toBe(0.92);
  });

  test("rejects invalid JSON and missing fields", () => {
    expect(() => parseColabPatchJson("{")).toThrow(/valid JSON/);
    expect(() => parseColabPatchJson('{"version":2}')).toThrow(/version: 1/);
    expect(() => parseColabPatchJson('{"version":1}')).toThrow(
      /bulkEdgesPayload\.edges/,
    );
  });
});
