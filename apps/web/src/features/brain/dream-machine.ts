import type {
  DreamApplyResult,
  DreamRevertResult,
  DreamRun,
} from "@openmemory/client";
import { assign, fromPromise, setup } from "xstate";

/**
 * Dreaming / Graph-Weaver flow:
 * idle → analyzing → reviewing → applying → applied, with reverting and error
 * branches. Network work runs in injected promise actors so tests (and the
 * React panel) can supply their own implementations via `provide`.
 */
export type DreamMachineContext = {
  activeRun: DreamRun | null;
  error: string | null;
  lastResult: DreamApplyResult | DreamRevertResult | null;
  /** The lens a run stays inside, or `null` for all memories. */
  lens: string | null;
  /** The run may only add to the graph; stored memories stay as they are. */
  nonDestructive: boolean;
  selectedOpIds: string[];
  useAi: boolean;
};

export type DreamMachineEvent =
  | { nonDestructive: boolean; type: "ANALYZE" }
  | { type: "APPLY" }
  | { type: "DISCARD" }
  | { type: "RESET" }
  | { runId: string; type: "REVERT" }
  | { opIds: readonly string[]; type: "SET_SELECTED_OPS" }
  | { type: "SET_USE_AI"; value: boolean }
  | { opId: string; type: "TOGGLE_OP" };

export type DreamMachineInput = { lens?: string | null; useAi?: boolean };

export type AnalyzeInput = Pick<
  DreamMachineContext,
  "lens" | "nonDestructive" | "useAi"
>;

type ApplyInput = { proposalIds: string[]; runId: string };

/** Pending proposals are the only ones a user can still include. */
export function pendingProposalIds(run: DreamRun): string[] {
  return run.proposals
    .filter((proposal) => proposal.status === "pending")
    .map((proposal) => proposal.id);
}

export function toErrorMessage(caught: unknown): string {
  if (caught instanceof Error && caught.message) {
    return caught.message;
  }
  return typeof caught === "string" && caught ? caught : "Dream run failed.";
}

export const dreamMachine = setup({
  types: {
    context: {} as DreamMachineContext,
    events: {} as DreamMachineEvent,
    input: {} as DreamMachineInput,
  },
  actors: {
    analyze: fromPromise<DreamRun, AnalyzeInput>(async () => {
      throw new Error("analyze actor not provided");
    }),
    apply: fromPromise<DreamApplyResult, ApplyInput>(async () => {
      throw new Error("apply actor not provided");
    }),
    revert: fromPromise<DreamRevertResult, { runId: string }>(async () => {
      throw new Error("revert actor not provided");
    }),
  },
  actions: {
    assignError: assign({
      error: ({ event }) =>
        toErrorMessage((event as { error?: unknown }).error),
    }),
    clearError: assign({ error: null }),
    // Rewriting a memory would change it for every other lens too.
    startAnalysis: assign({
      error: null,
      nonDestructive: ({ context, event }) =>
        context.lens !== null ||
        event.type !== "ANALYZE" ||
        event.nonDestructive,
    }),
  },
  guards: {
    hasSelection: ({ context }) => context.selectedOpIds.length > 0,
  },
}).createMachine({
  id: "dream",
  context: ({ input }) => ({
    activeRun: null,
    error: null,
    lastResult: null,
    lens: input?.lens ?? null,
    nonDestructive: true,
    selectedOpIds: [],
    useAi: input?.useAi ?? false,
  }),
  initial: "idle",
  on: {
    SET_USE_AI: {
      actions: assign({ useAi: ({ event }) => event.value }),
    },
  },
  states: {
    idle: {
      on: {
        ANALYZE: { target: "analyzing", actions: "startAnalysis" },
        REVERT: { target: "reverting", actions: "clearError" },
      },
    },
    analyzing: {
      invoke: {
        src: "analyze",
        input: ({ context }) => ({
          lens: context.lens,
          nonDestructive: context.nonDestructive,
          useAi: context.useAi,
        }),
        onDone: {
          target: "reviewing",
          actions: assign({
            activeRun: ({ event }) => event.output,
            selectedOpIds: ({ event }) => pendingProposalIds(event.output),
          }),
        },
        onError: { target: "error", actions: "assignError" },
      },
    },
    reviewing: {
      on: {
        TOGGLE_OP: {
          actions: assign({
            selectedOpIds: ({ context, event }) =>
              context.selectedOpIds.includes(event.opId)
                ? context.selectedOpIds.filter((id) => id !== event.opId)
                : [...context.selectedOpIds, event.opId],
          }),
        },
        SET_SELECTED_OPS: {
          actions: assign({
            selectedOpIds: ({ context, event }) => {
              if (!context.activeRun) {
                return [];
              }
              const valid = new Set(pendingProposalIds(context.activeRun));
              const next: string[] = [];
              const seen = new Set<string>();
              for (const id of event.opIds) {
                if (valid.has(id) && !seen.has(id)) {
                  seen.add(id);
                  next.push(id);
                }
              }
              return next;
            },
          }),
        },
        APPLY: { target: "applying", guard: "hasSelection" },
        DISCARD: {
          target: "idle",
          actions: assign({ activeRun: null, selectedOpIds: [] }),
        },
        ANALYZE: { target: "analyzing", actions: "startAnalysis" },
      },
    },
    applying: {
      invoke: {
        src: "apply",
        input: ({ context }) => ({
          proposalIds: context.selectedOpIds,
          runId: context.activeRun?.id ?? "",
        }),
        onDone: {
          target: "applied",
          actions: assign({
            activeRun: ({ event }) => event.output.run,
            lastResult: ({ event }) => event.output,
            selectedOpIds: [],
          }),
        },
        onError: { target: "error", actions: "assignError" },
      },
    },
    applied: {
      on: {
        ANALYZE: { target: "analyzing", actions: "startAnalysis" },
        REVERT: { target: "reverting", actions: "clearError" },
        RESET: {
          target: "idle",
          actions: assign({ activeRun: null, selectedOpIds: [] }),
        },
      },
    },
    reverting: {
      invoke: {
        src: "revert",
        input: ({ event }) => ({
          runId: event.type === "REVERT" ? event.runId : "",
        }),
        onDone: {
          target: "idle",
          actions: assign({
            activeRun: null,
            lastResult: ({ event }) => event.output,
            selectedOpIds: [],
          }),
        },
        onError: { target: "error", actions: "assignError" },
      },
    },
    error: {
      on: {
        ANALYZE: { target: "analyzing", actions: "startAnalysis" },
        REVERT: { target: "reverting", actions: "clearError" },
        RESET: {
          target: "idle",
          actions: [
            "clearError",
            assign({ activeRun: null, selectedOpIds: [] }),
          ],
        },
      },
    },
  },
});
