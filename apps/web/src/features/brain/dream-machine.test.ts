import type {
  DreamApplyResult,
  DreamProposal,
  DreamRevertResult,
  DreamRun,
} from "@openmemory/client";
import { describe, expect, test } from "vitest";
import { createActor, fromPromise, waitFor } from "xstate";
import {
  type AnalyzeInput,
  dreamMachine,
  pendingProposalIds,
} from "./dream-machine";

const NOW = "2026-12-20T00:00:00.000Z";

function proposal(
  id: string,
  status: DreamProposal["status"] = "pending",
): DreamProposal {
  return {
    confidence: 0.9,
    createdAt: NOW,
    id,
    kind: "link_memories",
    origin: "deterministic",
    payload: {
      rationale: "shared entity",
      relationship: "relates_to",
      sourceId: "a",
      targetId: "b",
      weight: 0.6,
    },
    runId: "run-1",
    status,
    summary: `Link ${id}`,
  };
}

function run(status: DreamRun["status"] = "pending"): DreamRun {
  return {
    aiUsed: false,
    analyzedMemoryCount: 4,
    createdAt: NOW,
    id: "run-1",
    proposals: [
      proposal("op-1"),
      proposal("op-2"),
      proposal("op-3", "rejected"),
    ],
    status,
    summary: { applied: 0, pending: 2, rejected: 1, reverted: 0, total: 3 },
    useAi: false,
  };
}

function startActor(
  overrides: {
    analyze?: (input: AnalyzeInput) => Promise<DreamRun>;
    apply?: (input: {
      proposalIds: string[];
      runId: string;
    }) => Promise<DreamApplyResult>;
    revert?: (input: { runId: string }) => Promise<DreamRevertResult>;
  } = {},
  lens: string | null = null,
) {
  const calls = {
    analyze: [] as AnalyzeInput[],
    apply: [] as Array<{ proposalIds: string[]; runId: string }>,
    revert: [] as Array<{ runId: string }>,
  };
  const machine = dreamMachine.provide({
    actors: {
      analyze: fromPromise(async ({ input }) => {
        calls.analyze.push(input);
        return (overrides.analyze ?? (async () => run()))(input);
      }),
      apply: fromPromise(async ({ input }) => {
        calls.apply.push(input);
        return (
          overrides.apply ??
          (async () => ({
            appliedProposalIds: input.proposalIds,
            createdMemoryIds: [],
            run: run("applied"),
            supersededMemoryIds: [],
            updatedMemoryIds: [],
          }))
        )(input);
      }),
      revert: fromPromise(async ({ input }) => {
        calls.revert.push(input);
        return (
          overrides.revert ??
          (async () => ({
            deletedMemoryIds: [],
            restoredMemoryIds: [],
            revertedProposalIds: ["op-1"],
            run: run("reverted"),
            updatedMemoryIds: [],
          }))
        )(input);
      }),
    },
  });
  const actor = createActor(machine, { input: { lens, useAi: false } });
  actor.start();
  return { actor, calls };
}

describe("dreamMachine", () => {
  test("starts idle with empty context", () => {
    const { actor } = startActor();
    const snapshot = actor.getSnapshot();
    expect(snapshot.value).toBe("idle");
    expect(snapshot.context).toEqual({
      activeRun: null,
      error: null,
      lastResult: null,
      lens: null,
      nonDestructive: true,
      selectedOpIds: [],
      useAi: false,
    });
  });

  test("analyzes with the useAi flag and preselects pending proposals", async () => {
    const { actor, calls } = startActor();
    actor.send({ type: "SET_USE_AI", value: true });
    actor.send({ nonDestructive: true, type: "ANALYZE" });
    expect(actor.getSnapshot().value).toBe("analyzing");
    const snapshot = await waitFor(actor, (s) => s.matches("reviewing"));
    expect(calls.analyze).toEqual([
      { lens: null, nonDestructive: true, useAi: true },
    ]);
    expect(snapshot.context.activeRun?.id).toBe("run-1");
    expect(snapshot.context.selectedOpIds).toEqual(["op-1", "op-2"]);
  });

  test("rewrites memories only when asked, and never inside a lens", async () => {
    const everything = startActor();
    everything.actor.send({ nonDestructive: false, type: "ANALYZE" });
    await waitFor(everything.actor, (s) => s.matches("reviewing"));
    everything.actor.send({ nonDestructive: true, type: "ANALYZE" });
    await waitFor(everything.actor, (s) => s.matches("reviewing"));
    expect(
      everything.calls.analyze.map((input) => input.nonDestructive),
    ).toEqual([false, true]);

    const inLens = startActor({}, "coding");
    inLens.actor.send({ nonDestructive: false, type: "ANALYZE" });
    await waitFor(inLens.actor, (s) => s.matches("reviewing"));
    expect(inLens.calls.analyze).toEqual([
      { lens: "coding", nonDestructive: true, useAi: false },
    ]);
  });

  test("an analysis that returns after the machine stopped cannot be applied", async () => {
    let finish = (_run: DreamRun) => {};
    const { actor, calls } = startActor(
      {
        analyze: () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      },
      "coding",
    );
    actor.send({ nonDestructive: true, type: "ANALYZE" });
    await Promise.resolve();
    actor.stop();
    finish(run());
    await Promise.resolve();
    actor.send({ type: "APPLY" });
    expect(actor.getSnapshot().context.activeRun).toBeNull();
    expect(calls.apply).toEqual([]);
  });

  test("toggles operation selection and guards empty applies", async () => {
    const { actor } = startActor();
    actor.send({ nonDestructive: true, type: "ANALYZE" });
    await waitFor(actor, (s) => s.matches("reviewing"));
    actor.send({ opId: "op-1", type: "TOGGLE_OP" });
    expect(actor.getSnapshot().context.selectedOpIds).toEqual(["op-2"]);
    actor.send({ opId: "op-2", type: "TOGGLE_OP" });
    expect(actor.getSnapshot().context.selectedOpIds).toEqual([]);
    actor.send({ type: "APPLY" });
    expect(actor.getSnapshot().value).toBe("reviewing");
    actor.send({ opId: "op-2", type: "TOGGLE_OP" });
    expect(actor.getSnapshot().context.selectedOpIds).toEqual(["op-2"]);
  });

  test("applies only the selected operations", async () => {
    const { actor, calls } = startActor();
    actor.send({ nonDestructive: true, type: "ANALYZE" });
    await waitFor(actor, (s) => s.matches("reviewing"));
    actor.send({ opId: "op-1", type: "TOGGLE_OP" });
    actor.send({ type: "APPLY" });
    const snapshot = await waitFor(actor, (s) => s.matches("applied"));
    expect(calls.apply).toEqual([{ proposalIds: ["op-2"], runId: "run-1" }]);
    expect(snapshot.context.activeRun?.status).toBe("applied");
    expect(snapshot.context.lastResult).toMatchObject({
      appliedProposalIds: ["op-2"],
    });
    expect(snapshot.context.selectedOpIds).toEqual([]);
  });

  test("reverts an applied run back to idle", async () => {
    const { actor, calls } = startActor();
    actor.send({ nonDestructive: true, type: "ANALYZE" });
    await waitFor(actor, (s) => s.matches("reviewing"));
    actor.send({ type: "APPLY" });
    await waitFor(actor, (s) => s.matches("applied"));
    actor.send({ runId: "run-1", type: "REVERT" });
    expect(actor.getSnapshot().value).toBe("reverting");
    const snapshot = await waitFor(actor, (s) => s.matches("idle"));
    expect(calls.revert).toEqual([{ runId: "run-1" }]);
    expect(snapshot.context.activeRun).toBeNull();
    expect(snapshot.context.lastResult).toMatchObject({
      revertedProposalIds: ["op-1"],
    });
  });

  test("reverts a journal run directly from idle", async () => {
    const { actor, calls } = startActor();
    actor.send({ runId: "run-9", type: "REVERT" });
    await waitFor(actor, (s) => s.matches("idle"));
    expect(calls.revert).toEqual([{ runId: "run-9" }]);
  });

  test("ignores journal reverts while a review is open", async () => {
    const { actor, calls } = startActor();
    actor.send({ nonDestructive: true, type: "ANALYZE" });
    await waitFor(actor, (s) => s.matches("reviewing"));
    actor.send({ runId: "run-9", type: "REVERT" });
    expect(actor.getSnapshot().matches("reviewing")).toBe(true);
    expect(calls.revert).toEqual([]);
  });

  test("clears a stale error when a revert succeeds", async () => {
    const { actor } = startActor({
      analyze: async () => {
        throw new Error("boom");
      },
    });
    actor.send({ nonDestructive: true, type: "ANALYZE" });
    await waitFor(actor, (s) => s.matches("error"));
    actor.send({ runId: "run-9", type: "REVERT" });
    const snapshot = await waitFor(actor, (s) => s.matches("idle"));
    expect(snapshot.context.error).toBeNull();
  });

  test("captures errors and recovers with RESET or a fresh ANALYZE", async () => {
    let fail = true;
    const { actor } = startActor({
      analyze: async () => {
        if (fail) {
          throw new Error("Workers AI unavailable");
        }
        return run();
      },
    });
    actor.send({ nonDestructive: true, type: "ANALYZE" });
    let snapshot = await waitFor(actor, (s) => s.matches("error"));
    expect(snapshot.context.error).toBe("Workers AI unavailable");
    actor.send({ type: "RESET" });
    snapshot = actor.getSnapshot();
    expect(snapshot.value).toBe("idle");
    expect(snapshot.context.error).toBeNull();

    actor.send({ nonDestructive: true, type: "ANALYZE" });
    await waitFor(actor, (s) => s.matches("error"));
    fail = false;
    actor.send({ nonDestructive: true, type: "ANALYZE" });
    snapshot = await waitFor(actor, (s) => s.matches("reviewing"));
    expect(snapshot.context.error).toBeNull();
  });

  test("apply failures land in error with the message", async () => {
    const { actor } = startActor({
      apply: async () => {
        throw new Error("Write quota exceeded");
      },
    });
    actor.send({ nonDestructive: true, type: "ANALYZE" });
    await waitFor(actor, (s) => s.matches("reviewing"));
    actor.send({ type: "APPLY" });
    const snapshot = await waitFor(actor, (s) => s.matches("error"));
    expect(snapshot.context.error).toBe("Write quota exceeded");
  });

  test("discarding a review returns to idle", async () => {
    const { actor } = startActor();
    actor.send({ nonDestructive: true, type: "ANALYZE" });
    await waitFor(actor, (s) => s.matches("reviewing"));
    actor.send({ type: "DISCARD" });
    const snapshot = actor.getSnapshot();
    expect(snapshot.value).toBe("idle");
    expect(snapshot.context.activeRun).toBeNull();
  });

  test("pendingProposalIds ignores settled proposals", () => {
    expect(pendingProposalIds(run())).toEqual(["op-1", "op-2"]);
  });
});
