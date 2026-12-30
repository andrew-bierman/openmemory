import {
  type GraphRevision,
  isOpenMemoryApiError,
  type Memory,
  type MemoryHistory,
} from "@openmemory/client";

/** Versions looked up behind the open one, at one request each. */
export const EARLIER_VERSION_LIMIT = 10;

export type EarlierVersions = {
  /** Newest first. */
  versions: Memory[];
  /** True when there are older ones past the limit. */
  hasMore: boolean;
};

/**
 * The versions `memory` replaced. An edit stores a new memory that points at
 * the old one, so the old text is not in the revisions of the new memory.
 */
export async function loadEarlierVersions(
  memory: Memory,
  getMemory: (id: string) => Promise<Memory>,
  limit = EARLIER_VERSION_LIMIT,
): Promise<EarlierVersions> {
  const versions: Memory[] = [];
  const seen = new Set([memory.id]);
  let nextId = memory.supersedesId;
  while (nextId && !seen.has(nextId)) {
    if (versions.length >= limit) {
      return { hasMore: true, versions };
    }
    seen.add(nextId);
    try {
      const version = await getMemory(nextId);
      versions.push(version);
      nextId = version.supersedesId;
    } catch (error) {
      // An import can leave out the older versions it points at.
      if (isOpenMemoryApiError(error) && error.status === 404) {
        break;
      }
      throw error;
    }
  }
  return { hasMore: false, versions };
}

const CAUSE_LABELS: Record<GraphRevision["cause"], string> = {
  dream_apply: "Changed by a dream",
  dream_revert: "Dream change undone",
  edge_update: "Link changed",
  import_edge: "Link replaced by an import",
  import_overwrite: "Overwritten by an import",
  import_semantic_merge: "Merged with an import",
  supersede: "Superseded by a newer version",
};

/** Plain words for why a state was archived. */
export function revisionCauseLabel(cause: string) {
  return Object.hasOwn(CAUSE_LABELS, cause)
    ? CAUSE_LABELS[cause as GraphRevision["cause"]]
    : "Changed";
}

export type HistoryEntry = {
  key: string;
  label: string;
  /** When it happened. */
  at: string;
  /** What the memory said until then, or at first for "First stored". */
  content: string;
  /** Set when this state is a memory of its own that can be opened. */
  memoryId?: string;
};

export type HistoryTimeline = {
  /** Newest first. */
  entries: HistoryEntry[];
  /** Changes to the memory's links, summed up. */
  linkChanges: { count: number; lastAt: string } | null;
  /** What was left out, if anything. */
  notes: string[];
};

export function buildHistoryTimeline(
  history: MemoryHistory,
  earlier: EarlierVersions,
): HistoryTimeline {
  // The API lists revisions oldest first.
  const revisions = [...history.revisions].reverse();
  const entries: HistoryEntry[] = [];
  let linkCount = 0;
  let lastLinkAt = "";
  for (const revision of revisions) {
    if (revision.kind === "edge") {
      linkCount += 1;
      lastLinkAt ||= revision.archivedAt;
      continue;
    }
    entries.push({
      at: revision.archivedAt,
      content: revision.record.content,
      key: `revision:${revision.id}`,
      label: revisionCauseLabel(revision.cause),
    });
  }
  entries.push({
    at: history.raw.createdAt,
    content: history.raw.content,
    key: "raw",
    label: "First stored",
  });
  for (const version of earlier.versions) {
    entries.push({
      at: version.supersededAt ?? version.updatedAt,
      content: version.content,
      key: `version:${version.id}`,
      label:
        version.status === "forgotten"
          ? "Earlier version, forgotten"
          : "Earlier version, replaced",
      memoryId: version.id,
    });
  }
  const notes: string[] = [];
  if (history.truncated) {
    notes.push(`Showing the newest ${history.revisions.length} changes.`);
  }
  if (earlier.hasMore) {
    notes.push(
      `Showing the newest ${earlier.versions.length} earlier versions. Inspect the last one to go further back.`,
    );
  }
  return {
    entries,
    linkChanges:
      linkCount > 0 ? { count: linkCount, lastAt: lastLinkAt } : null,
    notes,
  };
}
