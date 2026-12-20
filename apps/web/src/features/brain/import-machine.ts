import type {
  GraphImportPreviewResult,
  GraphImportResult,
} from "@openmemory/client";
import { and, assign, fromPromise, setup } from "xstate";
import { toErrorMessage } from "./dream-machine";

/**
 * Graph import / restore flow:
 * idle → parsing (validate JSON + server preview) → ready → importing → done,
 * with an `error` branch. Editing the draft from any settled state drops the
 * stale preview/result and returns to idle.
 */
export type ConflictPolicy = "skip" | "overwrite" | "semantic_merge";
export type ImportMode = "replace" | "merge";
export type ImportDraft = {
  confirmTenantId: string;
  conflictPolicy: ConflictPolicy;
  mode: ImportMode;
  payload: string;
};

export type GraphImportRequest = {
  confirmTenantId: string;
  conflictPolicy: ConflictPolicy;
  export: unknown;
  mode: ImportMode;
};

export type ImportMachineContext = {
  draft: ImportDraft;
  error: string | null;
  preview: GraphImportPreviewResult | null;
  request: GraphImportRequest | null;
  result: GraphImportResult | null;
};

export type ImportMachineEvent =
  | { patch: Partial<ImportDraft>; type: "EDIT" }
  | { type: "IMPORT" }
  | { type: "PREVIEW" }
  | { type: "RESET" };

export const INITIAL_IMPORT_DRAFT: ImportDraft = {
  confirmTenantId: "",
  conflictPolicy: "skip",
  mode: "merge",
  payload: "",
};

export const INVALID_JSON_MESSAGE = "Import payload must be valid JSON.";

export function buildImportRequest(
  draft: ImportDraft,
): { ok: true; request: GraphImportRequest } | { error: string; ok: false } {
  try {
    return {
      ok: true,
      request: {
        confirmTenantId: draft.confirmTenantId.trim(),
        conflictPolicy: draft.conflictPolicy,
        export: JSON.parse(draft.payload) as unknown,
        mode: draft.mode,
      },
    };
  } catch {
    return { error: INVALID_JSON_MESSAGE, ok: false };
  }
}

export function canPreviewDraft(draft: ImportDraft): boolean {
  return (
    draft.confirmTenantId.trim().length > 0 && draft.payload.trim().length > 0
  );
}

export const importMachine = setup({
  types: {
    context: {} as ImportMachineContext,
    events: {} as ImportMachineEvent,
  },
  actors: {
    preview: fromPromise<GraphImportPreviewResult, GraphImportRequest>(
      async () => {
        throw new Error("preview actor not provided");
      },
    ),
    runImport: fromPromise<GraphImportResult, GraphImportRequest>(async () => {
      throw new Error("runImport actor not provided");
    }),
  },
  actions: {
    // Editing the draft drops any stale preview, result, or error.
    applyEdit: assign(({ context, event }) => ({
      draft:
        event.type === "EDIT"
          ? { ...context.draft, ...event.patch }
          : context.draft,
      error: null,
      preview: null,
      request: null,
      result: null,
    })),
    prepareRequest: assign(({ context }) => {
      const built = buildImportRequest(context.draft);
      return {
        error: built.ok ? null : built.error,
        preview: null,
        request: built.ok ? built.request : null,
        result: null,
      };
    }),
    assignError: assign({
      error: ({ event }) =>
        toErrorMessage((event as { error?: unknown }).error),
    }),
  },
  guards: {
    canPreview: ({ context }) => canPreviewDraft(context.draft),
    validJson: ({ context }) => buildImportRequest(context.draft).ok,
    previewMatchesTenant: ({ context }) =>
      Boolean(context.preview) &&
      context.preview?.tenantId === context.draft.confirmTenantId.trim(),
  },
}).createMachine({
  id: "graphImport",
  context: {
    draft: INITIAL_IMPORT_DRAFT,
    error: null,
    preview: null,
    request: null,
    result: null,
  },
  initial: "idle",
  // PREVIEW parses the JSON synchronously: valid payloads enter `parsing`
  // (which requests the server preview), invalid ones go straight to `error`.
  on: {
    PREVIEW: [
      {
        target: ".parsing",
        guard: and(["canPreview", "validJson"]),
        actions: "prepareRequest",
      },
      { target: ".error", guard: "canPreview", actions: "prepareRequest" },
    ],
    EDIT: { target: ".idle", actions: "applyEdit" },
  },
  states: {
    idle: {},
    parsing: {
      // In-flight preview: ignore edits and repeat previews until it settles.
      on: { EDIT: {}, PREVIEW: {} },
      invoke: {
        src: "preview",
        input: ({ context }) => context.request as GraphImportRequest,
        onDone: {
          target: "ready",
          actions: assign({ preview: ({ event }) => event.output }),
        },
        onError: { target: "error", actions: "assignError" },
      },
    },
    ready: {
      on: {
        IMPORT: { target: "importing", guard: "previewMatchesTenant" },
      },
    },
    importing: {
      // Never abandon a server-side import mid-flight.
      on: { EDIT: {}, PREVIEW: {} },
      invoke: {
        src: "runImport",
        input: ({ context }) => context.request as GraphImportRequest,
        onDone: {
          target: "done",
          actions: assign({ result: ({ event }) => event.output }),
        },
        onError: { target: "error", actions: "assignError" },
      },
    },
    done: {
      on: {
        RESET: {
          target: "idle",
          actions: assign({
            draft: INITIAL_IMPORT_DRAFT,
            preview: null,
            request: null,
            result: null,
          }),
        },
      },
    },
    error: {
      on: {
        RESET: { target: "idle", actions: assign({ error: null }) },
      },
    },
  },
});
