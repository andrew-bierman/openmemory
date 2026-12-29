import {
  type GraphRevision,
  type Memory,
  type MemoryHistory,
  OpenMemoryApiError,
} from "@openmemory/client";
import { describe, expect, test } from "bun:test";
import {
  buildHistoryTimeline,
  loadEarlierVersions,
  revisionCauseLabel,
} from "./memory-history-model";

function memory(id: string, overrides: Partial<Memory> = {}): Memory {
  return {
    content: `content of ${id}`,
    createdAt: "2026-12-01T00:00:00.000Z",
    entityIds: [],
    id,
    isLatest: true,
    status: "active",
    tags: [],
    type: "fact",
    updatedAt: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

function memoryRevision(
  id: number,
  cause: GraphRevision["cause"],
  content: string,
): GraphRevision {
  return {
    archivedAt: `2026-12-0${id}T00:00:00.000Z`,
    cause,
    id,
    kind: "memory",
    record: memory("mem_1", { content }),
  };
}

function edgeRevision(id: number): GraphRevision {
  return {
    archivedAt: `2026-12-0${id}T00:00:00.000Z`,
    cause: "edge_update",
    id,
    kind: "edge",
    record: {
      metadata: {},
      relationship: "relates_to",
      sourceId: "mem_1",
      targetId: "mem_9",
      weight: 0.5,
    },
  };
}

function history(overrides: Partial<MemoryHistory> = {}): MemoryHistory {
  return {
    current: memory("mem_1"),
    raw: memory("mem_1", { content: "raw" }),
    revisions: [],
    truncated: false,
    ...overrides,
  };
}

const NONE = { hasMore: false, versions: [] };

describe("revisionCauseLabel", () => {
  test("every memory cause reads as a sentence", () => {
    expect(revisionCauseLabel("supersede")).toBe(
      "Superseded by a newer version",
    );
    expect(revisionCauseLabel("import_overwrite")).toBe(
      "Overwritten by an import",
    );
    expect(revisionCauseLabel("import_semantic_merge")).toBe(
      "Merged with an import",
    );
    expect(revisionCauseLabel("dream_apply")).toBe("Changed by a dream");
    expect(revisionCauseLabel("dream_revert")).toBe("Dream change undone");
  });

  test("a cause this build does not know still has a label", () => {
    expect(revisionCauseLabel("something_new")).toBe("Changed");
    expect(revisionCauseLabel("toString")).toBe("Changed");
  });
});

describe("buildHistoryTimeline", () => {
  test("a memory that never changed has only its first state", () => {
    expect(buildHistoryTimeline(history(), NONE)).toEqual({
      entries: [
        {
          at: "2026-12-01T00:00:00.000Z",
          content: "raw",
          key: "raw",
          label: "First stored",
        },
      ],
      linkChanges: null,
      notes: [],
    });
  });

  test("lists revisions newest first, then the first state, then what it replaced", () => {
    const { entries } = buildHistoryTimeline(
      history({
        revisions: [
          memoryRevision(2, "import_overwrite", "second"),
          memoryRevision(3, "dream_apply", "third"),
        ],
      }),
      {
        hasMore: false,
        versions: [
          memory("mem_0", {
            status: "superseded",
            supersededAt: "2026-11-30T00:00:00.000Z",
          }),
          memory("mem_00", { status: "forgotten" }),
        ],
      },
    );
    expect(entries.map(({ content, label }) => [label, content])).toEqual([
      ["Changed by a dream", "third"],
      ["Overwritten by an import", "second"],
      ["First stored", "raw"],
      ["Earlier version, replaced", "content of mem_0"],
      ["Earlier version, forgotten", "content of mem_00"],
    ]);
    expect(entries.map((entry) => entry.memoryId)).toEqual([
      undefined,
      undefined,
      undefined,
      "mem_0",
      "mem_00",
    ]);
    expect(entries[3]?.at).toBe("2026-11-30T00:00:00.000Z");
    expect(new Set(entries.map((entry) => entry.key)).size).toBe(5);
  });

  test("sums up link changes instead of listing them", () => {
    const { entries, linkChanges } = buildHistoryTimeline(
      history({
        revisions: [
          edgeRevision(2),
          memoryRevision(3, "supersede", "x"),
          edgeRevision(4),
        ],
      }),
      NONE,
    );
    expect(entries.map((entry) => entry.key)).toEqual(["revision:3", "raw"]);
    expect(linkChanges).toEqual({
      count: 2,
      lastAt: "2026-12-04T00:00:00.000Z",
    });
  });

  test("says when something was left out", () => {
    const { notes } = buildHistoryTimeline(
      history({
        revisions: [memoryRevision(2, "supersede", "x"), edgeRevision(3)],
        truncated: true,
      }),
      { hasMore: true, versions: [memory("mem_0")] },
    );
    expect(notes).toHaveLength(2);
    expect(notes[0]).toBe("Showing the newest 2 changes.");
    expect(notes[1]?.startsWith("Showing the newest 1 earlier versions.")).toBe(
      true,
    );
  });

  test("does not reorder the cached response", () => {
    const revisions = [
      memoryRevision(2, "supersede", "a"),
      memoryRevision(3, "supersede", "b"),
    ];
    buildHistoryTimeline(history({ revisions }), NONE);
    expect(revisions.map((revision) => revision.id)).toEqual([2, 3]);
  });
});

describe("loadEarlierVersions", () => {
  const stored = new Map(
    [
      memory("v3", { supersedesId: "v2" }),
      memory("v2", { supersedesId: "v1" }),
      memory("v1"),
    ].map((item) => [item.id, item] as const),
  );
  const load = async (id: string) => {
    const found = stored.get(id);
    if (!found) {
      throw new OpenMemoryApiError("not_found", 404);
    }
    return found;
  };

  test("follows the versions back, newest first", async () => {
    const { hasMore, versions } = await loadEarlierVersions(
      memory("v4", { supersedesId: "v3" }),
      load,
    );
    expect(versions.map((version) => version.id)).toEqual(["v3", "v2", "v1"]);
    expect(hasMore).toBe(false);
  });

  test("asks for nothing when the memory replaced none", async () => {
    let calls = 0;
    const result = await loadEarlierVersions(memory("v1"), async (id) => {
      calls += 1;
      return load(id);
    });
    expect(result).toEqual({ hasMore: false, versions: [] });
    expect(calls).toBe(0);
  });

  test("stops at the limit and says there is more", async () => {
    const start = memory("v4", { supersedesId: "v3" });
    expect(await loadEarlierVersions(start, load, 2)).toMatchObject({
      hasMore: true,
      versions: [{ id: "v3" }, { id: "v2" }],
    });
    expect((await loadEarlierVersions(start, load, 3)).hasMore).toBe(false);
  });

  test("stops at a missing version and at a loop", async () => {
    expect(
      await loadEarlierVersions(memory("a", { supersedesId: "gone" }), load),
    ).toEqual({ hasMore: false, versions: [] });
    const looped = await loadEarlierVersions(
      memory("a", { supersedesId: "b" }),
      async (id) => memory(id, { supersedesId: "a" }),
    );
    expect(looped.versions.map((version) => version.id)).toEqual(["b"]);
  });

  test("passes on any other failure", async () => {
    await expect(
      loadEarlierVersions(memory("a", { supersedesId: "b" }), async () => {
        throw new OpenMemoryApiError("down", 503);
      }),
    ).rejects.toMatchObject({ status: 503 });
  });
});
