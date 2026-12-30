import {
  type GraphExportPayload,
  GraphExportPayloadSchema,
  LensIdSchema,
  LensInputSchema,
  type PluginSnapshotEntry,
  PluginSnapshotEntrySchema,
} from "@openmemory/core";
import { z } from "zod";
import { type GraphImportMode, RouteError } from "./graph-import";
import type { GraphSnapshotRecord, MemoryGraph } from "./memory-graph";
import { isRecord } from "./utils";

/**
 * Automatic snapshots within this window are reused instead of retaken, but
 * only when the graph has not changed since and the trigger is debounceable.
 */
export const AUTO_SNAPSHOT_DEBOUNCE_MS = 60_000;
/** Time budget for a safety snapshot before the operation proceeds without one. */
export const SAFETY_SNAPSHOT_TIMEOUT_MS = 10_000;
/** Dream applies with at least this many proposals take a safety snapshot. */
export const DREAM_SNAPSHOT_PROPOSAL_THRESHOLD = 10;
/** Import/restore payload bounds enforced by `GraphExportPayloadSchema`. */
export const MAX_RESTORABLE_MEMORIES = 10_000;
export const MAX_RESTORABLE_EDGES = 50_000;

export const SAFETY_SNAPSHOT_HEADER = "x-openmemory-safety-snapshot";
export const SAFETY_SNAPSHOT_WARNING_HEADER =
  "x-openmemory-safety-snapshot-warning";

export const TEXT_ENCODER = new TextEncoder();

export type SafetySnapshotTrigger =
  | "import_replace"
  | "snapshot_restore"
  | "dream_apply"
  | "tenant_purge"
  | "sandbox_promote"
  | "bulk_forget";

export type SafetySnapshotOutcome =
  | {
      status: "created" | "reused";
      snapshotId: string;
      createdAt: string;
    }
  | {
      status: "skipped";
      reason: "sandbox" | "empty_graph" | "nothing_to_forget";
    }
  | {
      status: "failed";
      warning:
        | "snapshot_storage_unavailable"
        | "snapshot_write_failed"
        | "snapshot_timeout"
        | "snapshot_not_restorable";
    };

export type SnapshotGraph = Pick<
  MemoryGraph,
  | "exportGraph"
  | "recordSnapshot"
  | "listSnapshots"
  | "getSnapshot"
  | "deleteSnapshotRecord"
  | "findRecentAutoSnapshot"
  | "getGraphVersion"
  | "exportPluginConfigs"
  | "exportLenses"
  | "getUsageSnapshot"
>;

export type PublicSnapshot = Omit<
  GraphSnapshotRecord,
  "r2Key" | "graphVersion"
>;

export function toPublicSnapshot(record: GraphSnapshotRecord): PublicSnapshot {
  const { r2Key: _r2Key, graphVersion: _graphVersion, ...rest } = record;
  return rest;
}

/** The stored rows of `MemoryGraph.exportLenses`. */
export const LensSnapshotSchema = z.object({
  lenses: z.array(
    z.object({
      id: LensIdSchema,
      rules_json: z.string().refine((value) => {
        try {
          return LensInputSchema.safeParse(JSON.parse(value)).success;
        } catch {
          return false;
        }
      }, "not the rules of a lens"),
      created_at: z.string(),
      updated_at: z.string(),
    }),
  ),
  assignments: z.array(
    z.object({
      lens_id: LensIdSchema,
      memory_id: z.string().min(1),
      included: z.number(),
      derived: z.number(),
      created_at: z.string(),
    }),
  ),
});

export type LensSnapshot = z.infer<typeof LensSnapshotSchema>;

export type SnapshotContents = {
  graphExport: GraphExportPayload;
  /** Plugin registrations, or `null` for snapshots taken without them. */
  plugins: PluginSnapshotEntry[] | null;
  /** Lenses, or `null` for snapshots taken without them. */
  lenses: LensSnapshot | null;
};

export type ParsedSnapshot =
  | ({ ok: true } & SnapshotContents)
  | { ok: false; message: string };

/** The shape a stored snapshot must have for a restore to accept it. */
export function parseSnapshot(raw: unknown): ParsedSnapshot {
  const parsed = GraphExportPayloadSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      message:
        "The stored snapshot is not a restorable OpenMemory graph export.",
    };
  }
  // Older snapshots have neither section.
  const { plugins: rawPlugins, lenses: rawLenses } = isRecord(raw) ? raw : {};
  const plugins = PluginSnapshotEntrySchema.array()
    .optional()
    .safeParse(rawPlugins);
  if (!plugins.success) {
    return {
      ok: false,
      message: "The stored snapshot has an invalid plugin section.",
    };
  }
  const lenses = LensSnapshotSchema.optional().safeParse(rawLenses);
  if (!lenses.success) {
    return {
      ok: false,
      message: "The stored snapshot has an invalid lens section.",
    };
  }
  return {
    ok: true,
    graphExport: parsed.data,
    plugins: plugins.data ?? null,
    lenses: lenses.data ?? null,
  };
}

/**
 * Drops edges that point to a memory the graph no longer holds. Restore rejects
 * them, and no route can delete one, so keeping them would block the graph.
 */
export function withoutDanglingEdges<
  T extends {
    memories: Array<{ id: string }>;
    edges: Array<{ sourceId: string; targetId: string }>;
  },
>(graphExport: T, alsoPresent: Iterable<string> = []): T {
  if (graphExport.edges.length === 0) return graphExport;
  const ids = new Set<string>();
  for (const memory of graphExport.memories) ids.add(memory.id);
  for (const id of alsoPresent) ids.add(id);
  return {
    ...graphExport,
    edges: graphExport.edges.filter(
      (edge) => ids.has(edge.sourceId) && ids.has(edge.targetId),
    ),
  };
}

/**
 * An import's edges with those it could never place left out. A merge can also
 * link to a memory the target graph already holds; a replace cannot.
 */
export async function withPlaceableEdges(
  graph: Pick<MemoryGraph, "exportGraph">,
  graphExport: GraphExportPayload,
  mode: GraphImportMode,
): Promise<GraphExportPayload> {
  const selfContained = withoutDanglingEdges(graphExport);
  if (
    mode === "replace" ||
    selfContained.edges.length === graphExport.edges.length
  ) {
    return selfContained;
  }
  const live = await readGraphExport(graph);
  return withoutDanglingEdges(
    graphExport,
    live.memories.map(({ id }) => id),
  );
}

/** `exportGraph`, with a clear error for a graph over the Durable Object RPC cap. */
export async function readGraphExport(graph: Pick<MemoryGraph, "exportGraph">) {
  return withinRpcCap(() => graph.exportGraph());
}

export async function withinRpcCap<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (!/limited to 32\s?MiB/i.test(String(error))) throw error;
    throw new RouteError(
      409,
      "graph_too_large",
      "This graph holds more than 32 MiB of data, which is the most that can be exported, snapshotted or forked. Nothing was changed.",
      undefined,
      error,
    );
  }
}

/**
 * Why this snapshot is outside what restore accepts from any account, or `null`.
 * A restore must also fit the caller's plan (daily writes, memories, edges),
 * which is not checked here.
 */
export function unrestorableReason(snapshot: {
  memories: unknown[];
  edges: unknown[];
  plugins: unknown[];
}): string | null {
  if (snapshot.memories.length > MAX_RESTORABLE_MEMORIES) {
    return `The graph holds ${snapshot.memories.length} memories including history, and a restore accepts at most ${MAX_RESTORABLE_MEMORIES}.`;
  }
  if (snapshot.edges.length > MAX_RESTORABLE_EDGES) {
    return `The graph holds ${snapshot.edges.length} edges, and a restore accepts at most ${MAX_RESTORABLE_EDGES}.`;
  }
  return parseSnapshot(snapshot).ok
    ? null
    : "Some stored records would fail restore validation.";
}

export function assertRestorableSize(graphExport: {
  memories: unknown[];
  edges: unknown[];
}) {
  if (
    graphExport.memories.length > MAX_RESTORABLE_MEMORIES ||
    graphExport.edges.length > MAX_RESTORABLE_EDGES
  ) {
    throw new RouteError(
      409,
      "graph_too_large",
      `Sandboxes can be seeded from graphs up to ${MAX_RESTORABLE_MEMORIES} memories and ${MAX_RESTORABLE_EDGES} edges.`,
    );
  }
}

export type EdgeKey = {
  sourceId: string;
  relationship: string;
  targetId: string;
};

function edgeKey(edge: EdgeKey) {
  // Length-prefixed composite key is collision-free and avoids JSON.stringify overhead.
  return `${edge.sourceId.length}:${edge.sourceId}|${edge.relationship.length}:${edge.relationship}|${edge.targetId}`;
}

/**
 * Keeps only memories and edges created or changed in the sandbox after it
 * was forked, so promote never replays the parent's own (possibly older)
 * copies back into it. Seeded rows keep their parent timestamps, which are
 * at or before `forkedAt`. Forgets and supersessions bump `updatedAt`, so
 * they are included and surface as conflicts. `untimed` names the changes the
 * timestamps do not show, such as imported rows. Background extraction updates
 * tags, entities, and metadata without bumping `updatedAt`, so enriching a
 * seeded memory does not by itself make it a sandbox change.
 */
export function changedSinceFork<
  T extends {
    memories: Array<{ id: string; createdAt: string; updatedAt: string }>;
    edges: Array<EdgeKey & { createdAt: string; updatedAt: string }>;
  },
>(
  graphExport: T,
  forkedAt: string | null,
  untimed: { memoryIds: string[]; edges: EdgeKey[] } = {
    memoryIds: [],
    edges: [],
  },
): T {
  if (!forkedAt) return graphExport;
  const since = Date.parse(forkedAt);
  if (!Number.isFinite(since)) return graphExport;
  const changed = (row: { createdAt: string; updatedAt: string }) =>
    Date.parse(row.createdAt) > since || Date.parse(row.updatedAt) > since;
  const memoryIds =
    untimed.memoryIds.length > 0 ? new Set(untimed.memoryIds) : null;
  const edgeKeys =
    untimed.edges.length > 0
      ? new Set(untimed.edges.map(edgeKey))
      : null;
  return {
    ...graphExport,
    memories: graphExport.memories.filter(
      (memory) => (memoryIds !== null && memoryIds.has(memory.id)) || changed(memory),
    ),
    edges: graphExport.edges.filter(
      (edge) => (edgeKeys !== null && edgeKeys.has(edgeKey(edge))) || changed(edge),
    ),
  };
}

export function logSnapshotError(
  event: string,
  error: unknown,
  extra: Record<string, unknown> = {},
) {
  console.error(
    JSON.stringify({
      event,
      ...extra,
      message: error instanceof Error ? error.message : "unknown_error",
    }),
  );
}
