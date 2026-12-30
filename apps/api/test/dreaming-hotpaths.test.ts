import { type DreamRun, type MemoryRecord, PLAN_LIMITS } from "@openmemory/core";
import { describe, expect, test, vi } from "vitest";
import { revertAndIndexDreamRun } from "../src/dream-lifecycle";
import { runDeterministicDreamPass } from "../src/dreaming";
import {
  compareMemoriesNewestFirst,
  detectSupersessionCandidate,
  extractFeatures,
  sortMemoriesNewestFirst,
} from "../src/dreaming-features";
import type { Env } from "../src/env";

function makeMemory(
  id: string,
  content: string,
  overrides: Partial<MemoryRecord> = {},
): MemoryRecord {
  return {
    id,
    content,
    source: "api",
    tags: [],
    metadata: {},
    type: "fact",
    status: "active",
    isLatest: true,
    confidence: 0.9,
    importance: 0.7,
    entityIds: [],
    createdAt: "2026-06-01T00:00:00.000Z",
    updatedAt: "2026-06-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("dreaming hot-path invariants", () => {
  test("ASCII normalizedContent fast path matches regex fallback including long tokens and Unicode", () => {
    const ascii = extractFeatures(
      makeMemory("m1", "Deploy   Postgres-16_replica, now!"),
    );
    expect(ascii.normalizedContent).toBe("deploy postgres 16 replica now");

    const longWord = "a".repeat(72);
    const withLong = extractFeatures(makeMemory("m2", `Prefix ${longWord}!`));
    expect(withLong.normalizedContent).toBe(`prefix ${longWord}`);

    const unicode = extractFeatures(makeMemory("m3", "Café — résumé 2026!"));
    expect(unicode.normalizedContent).toBe("café résumé 2026");
  });

  test("sortMemoriesNewestFirst matches compareMemoriesNewestFirst ordering", () => {
    const list = [
      makeMemory("mem_b", "one", { updatedAt: "2026-06-02T00:00:00.000Z" }),
      makeMemory("mem_a", "two", { updatedAt: "2026-06-02T00:00:00.000Z" }),
      makeMemory("mem_c", "three", { updatedAt: "2026-06-05T00:00:00.000Z" }),
      makeMemory("mem_d", "four", { updatedAt: "2026-05-01T00:00:00.000Z" }),
    ];
    expect(sortMemoriesNewestFirst(list).map((m) => m.id)).toEqual(
      [...list].sort(compareMemoriesNewestFirst).map((m) => m.id),
    );
  });

  test("detectSupersessionCandidate skips unrelated recent pairs without missing transitions", () => {
    const older = makeMemory(
      "m1",
      "Payments worker uses PostgreSQL primary cluster.",
      {
        createdAt: "2026-06-01T00:00:00.000Z",
        updatedAt: "2026-06-01T00:00:00.000Z",
      },
    );
    const recentSimilar = makeMemory(
      "m2",
      "Payments worker reads PostgreSQL primary cluster.",
      {
        createdAt: "2026-06-05T00:00:00.000Z",
        updatedAt: "2026-06-05T00:00:00.000Z",
      },
    );
    expect(
      detectSupersessionCandidate(
        older,
        recentSimilar,
        extractFeatures(older),
        extractFeatures(recentSimilar),
      ),
    ).toBeUndefined();

    const replacement = makeMemory(
      "m3",
      "Payments worker switched to PostgreSQL read replicas.",
      {
        createdAt: "2026-06-06T00:00:00.000Z",
        updatedAt: "2026-06-06T00:00:00.000Z",
      },
    );
    expect(
      detectSupersessionCandidate(
        older,
        replacement,
        extractFeatures(older),
        extractFeatures(replacement),
      )?.newer.id,
    ).toBe("m3");
  });

  test("deterministic pass distills episode clusters and weaves links deterministically", () => {
    const proposals = runDeterministicDreamPass(
      [
        makeMemory("ep_1", "Run canary health check before deploy release", {
          type: "episode",
          tags: ["release"],
          createdAt: "2026-06-01T00:00:00.000Z",
        }),
        makeMemory("ep_2", "Verify canary latency metrics after deploy release", {
          type: "episode",
          tags: ["release"],
          createdAt: "2026-06-02T00:00:00.000Z",
        }),
        makeMemory("ep_3", "Promote canary traffic during deploy release", {
          type: "episode",
          tags: ["release"],
          createdAt: "2026-06-03T00:00:00.000Z",
        }),
      ],
      [],
      { runId: "drm_perf_1", now: "2026-06-04T00:00:00.000Z" },
    );
    expect(proposals.some((p) => p.kind === "distill_procedure")).toBe(true);
  });

  test("revertAndIndexDreamRun overlaps getDreamRun and countDreamRevertRemovals", async () => {
    const started: string[] = [];
    let releaseRun: (() => void) | undefined;
    let releaseCount: (() => void) | undefined;
    const runGate = new Promise<void>((resolve) => {
      releaseRun = resolve;
    });
    const countGate = new Promise<void>((resolve) => {
      releaseCount = resolve;
    });

    const run: DreamRun = {
      id: "drm_1",
      status: "applied",
      useAi: false,
      aiUsed: false,
      nonDestructive: false,
      analyzedMemoryCount: 2,
      proposals: [
        {
          id: "dpr_1",
          runId: "drm_1",
          kind: "merge_duplicate",
          status: "applied",
          origin: "deterministic",
          confidence: 0.9,
          summary: "Merge",
          payload: {
            keepId: "m1",
            duplicateId: "m2",
            mergedTags: [],
            mergedEntityIds: [],
            rationale: "duplicate",
          },
          createdAt: "2026-06-01T00:00:00.000Z",
        },
      ],
      summary: { total: 1, pending: 0, applied: 1, rejected: 0, reverted: 0 },
      createdAt: "2026-06-01T00:00:00.000Z",
    };

    const graph = {
      getDreamRun: vi.fn(async () => {
        started.push("getDreamRun");
        releaseCount?.();
        await runGate;
        return run;
      }),
      countDreamRevertRemovals: vi.fn(async () => {
        started.push("countRemovals");
        await countGate;
        expect(started).toContain("getDreamRun");
        expect(started).toContain("countRemovals");
        releaseRun?.();
        return 0;
      }),
      consumeWriteQuota: vi.fn(async () => ({
        allowed: true,
        activeMemories: 2,
        dailyWrites: 1,
      })),
      revertDreamRun: vi.fn(async () => ({
        run: { ...run, status: "reverted" as const },
        restoredMemoryIds: [],
        deletedMemoryIds: [],
      })),
      applyDreamRun: vi.fn(),
      getIngestionGeneration: vi.fn(async () => 0),
      getMemory: vi.fn(async () => undefined),
    };

    await revertAndIndexDreamRun({
      env: {} as Env,
      tenantId: "t1",
      graph: graph as unknown as Parameters<
        typeof revertAndIndexDreamRun
      >[0]["graph"],
      plan: "pro",
      limits: PLAN_LIMITS.pro,
      run,
    });

    expect(graph.getDreamRun).toHaveBeenCalledTimes(1);
    expect(graph.countDreamRevertRemovals).toHaveBeenCalledTimes(1);
  });
});
