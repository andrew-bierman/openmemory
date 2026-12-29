import { describe, expect, test } from "bun:test";
import { runDream } from "./dream";
import type { Api, DreamRun } from "./ingest/index";
import { CliError } from "./types";

function makeRun(overrides: Partial<DreamRun> = {}): DreamRun {
  return {
    analyzedMemoryCount: 12,
    createdAt: "2026-12-20T00:00:00.000Z",
    id: "drm_1",
    nonDestructive: true,
    proposals: [
      {
        id: "prop_1",
        kind: "link_memories",
        status: "pending",
        summary: "Link bun and openmemory",
      },
      {
        id: "prop_2",
        kind: "distill_procedure",
        status: "applied",
        summary: "Distill deploy checklist",
      },
    ],
    status: "pending",
    ...overrides,
  };
}

function makeApi(overrides: Partial<Api> = {}): Api {
  return {
    analyzeDream: async () => makeRun(),
    applyDream: async () => ({
      appliedProposalIds: ["prop_1"],
      createdMemoryIds: ["mem_new"],
      run: makeRun({ status: "applied" }),
    }),
    getDream: async () => makeRun(),
    listDreams: async () => [makeRun()],
    revertDream: async () => ({
      revertedProposalIds: ["prop_2"],
    }),
    ...overrides,
  } as unknown as Api;
}

describe("runDream", () => {
  test("formats analyze proposals and empty runs", async () => {
    const withProposals = await runDream(makeApi(), "analyze", {});
    expect(withProposals.text).toContain("12 memories analyzed in all memories");
    expect(withProposals.text).toContain("openmemory dream apply drm_1");

    const empty = await runDream(
      makeApi({
        analyzeDream: async () => makeRun({ lens: "work", proposals: [] }),
      }),
      "analyze",
      { lens: "work" },
    );
    expect(empty.text).toBe(
      "12 memories analyzed in lens work. Nothing to propose.",
    );
  });

  test("formats runs list and empty list", async () => {
    const listed = await runDream(makeApi(), "runs", {});
    expect(listed.text).toContain("drm_1");
    expect(listed.text).toContain("2 proposals");

    const empty = await runDream(
      makeApi({ listDreams: async () => [] }),
      "runs",
      {},
    );
    expect(empty.text).toBe("No dream runs.");
  });

  test("rejects missing runId, lens mismatch, and destructive runs", async () => {
    await expect(runDream(makeApi(), "apply", { runId: "   " })).rejects.toThrow(
      new CliError("Dream run id is required."),
    );

    await expect(
      runDream(makeApi(), "apply", { runId: "drm_1", lens: "personal" }),
    ).rejects.toThrow("covers all memories, not lens personal");

    await expect(
      runDream(
        makeApi({
          getDream: async () => makeRun({ nonDestructive: false }),
        }),
        "apply",
        { runId: "drm_1" },
      ),
    ).rejects.toThrow("rewrites memories");
  });

  test("validates pending vs applied proposal ids and supports dryRun", async () => {
    await expect(
      runDream(makeApi(), "apply", {
        runId: "drm_1",
        proposalIds: ["prop_2"],
      }),
    ).rejects.toThrow("Not a pending proposal of this run: prop_2");

    await expect(
      runDream(makeApi(), "revert", {
        runId: "drm_1",
        proposalIds: ["prop_1"],
      }),
    ).rejects.toThrow("Not an applied proposal of this run: prop_1");

    const dry = await runDream(makeApi(), "apply", {
      runId: "drm_1",
      proposalIds: ["prop_1"],
      dryRun: true,
    });
    expect(dry.text).toContain("Dry run: 1 proposals to apply");
    expect(dry.data).toMatchObject({ dryRun: true, action: "apply" });
  });

  test("applies with partial refusal note and reverts", async () => {
    const applied = await runDream(
      makeApi({
        applyDream: async () => ({
          appliedProposalIds: [],
          createdMemoryIds: [],
          run: makeRun({ status: "applied" }),
        }),
      }),
      "apply",
      { runId: "drm_1" },
    );
    expect(applied.text).toContain("Applied 0 of 1 proposals");
    expect(applied.text).toContain(
      "1 no longer fit the graph and were rejected.",
    );

    const reverted = await runDream(makeApi(), "revert", { runId: "drm_1" });
    expect(reverted.text).toBe("Reverted 1 proposals in all memories.");
  });
});
