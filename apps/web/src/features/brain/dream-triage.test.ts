import type { DreamProposal, DreamRun } from "@openmemory/client";
import { describe, expect, test } from "vitest";
import {
  buildDreamRunAuditMarkdown,
  countProposalsByKind,
  filterDreamProposals,
  filterDreamRunsByStatus,
  getProposalMemoryLinks,
  getProposalRationale,
  getProposalSimilarity,
  selectHighConfidenceProposalIds,
  sortDreamProposals,
  summarizeDreamProposals,
} from "./dream-triage";

const NOW = "2026-12-20T00:00:00.000Z";

const MERGE_PROPOSAL: DreamProposal = {
  confidence: 0.94,
  createdAt: NOW,
  id: "op-merge",
  kind: "merge_duplicate",
  origin: "deterministic",
  payload: {
    duplicateId: "mem-dup",
    keepId: "mem-keep",
    mergedEntityIds: [],
    mergedTags: ["code"],
    rationale: "Near-identical deployment schedule wording",
    similarity: 0.96,
  },
  runId: "run-1",
  status: "pending",
  summary: "Merge duplicate Falcon deploy memory",
};

const LINK_PROPOSAL: DreamProposal = {
  confidence: 0.68,
  createdAt: NOW,
  id: "op-link",
  kind: "link_memories",
  origin: "deterministic",
  payload: {
    rationale: "Link Wrangler config with deploy checklist",
    relationship: "related_to",
    sourceId: "mem-a",
    targetId: "mem-b",
    weight: 0.72,
  },
  runId: "run-1",
  status: "pending",
  summary: "Link Wrangler config with deploy checklist",
};

const SUPERSEDE_PROPOSAL: DreamProposal = {
  confidence: 0.85,
  createdAt: NOW,
  id: "op-sup",
  kind: "supersede_outdated",
  origin: "workers_ai",
  payload: {
    newerId: "mem-new",
    outdatedId: "mem-old",
    rationale: "Newer Bun version supersedes older release note",
  },
  runId: "run-1",
  status: "pending",
  summary: "Supersede outdated Bun version note",
};

const DISTILL_PROPOSAL: DreamProposal = {
  confidence: 0.81,
  createdAt: NOW,
  id: "op-distill",
  kind: "distill_procedure",
  origin: "workers_ai",
  payload: {
    confidence: 0.81,
    content: "Run lint then typecheck before merging.",
    importance: 0.8,
    rationale: "Repeated across 5 episodes",
    sourceIds: ["mem-1", "mem-2", "mem-1", "mem-3", "mem-4", "mem-5"],
    tags: ["ci"],
  },
  runId: "run-1",
  status: "pending",
  summary: "Distill CI pre-merge procedure",
};

function makeRun(id: string, status: DreamRun["status"]): DreamRun {
  return {
    aiUsed: false,
    analyzedMemoryCount: 10,
    createdAt: NOW,
    id,
    proposals: [],
    status,
    summary: { applied: 0, pending: 0, rejected: 0, reverted: 0, total: 0 },
    useAi: false,
  };
}

describe("dream-triage", () => {
  test("getProposalMemoryLinks extracts labeled unique memory references per kind", () => {
    expect(getProposalMemoryLinks(MERGE_PROPOSAL)).toEqual([
      { id: "mem-keep", role: "Keep" },
      { id: "mem-dup", role: "Duplicate" },
    ]);
    expect(getProposalMemoryLinks(LINK_PROPOSAL)).toEqual([
      { id: "mem-a", role: "Source" },
      { id: "mem-b", role: "Target" },
    ]);
    expect(getProposalMemoryLinks(SUPERSEDE_PROPOSAL)).toEqual([
      { id: "mem-new", role: "Newer" },
      { id: "mem-old", role: "Outdated" },
    ]);
    expect(getProposalMemoryLinks(DISTILL_PROPOSAL)).toEqual([
      { id: "mem-1", role: "Source 1" },
      { id: "mem-2", role: "Source 2" },
      { id: "mem-3", role: "Source 4" },
    ]);
  });

  test("getProposalRationale omits rationale identical to summary and strips merge language in non-destructive mode", () => {
    expect(getProposalRationale(MERGE_PROPOSAL)).toBe(
      "Near-identical deployment schedule wording",
    );
    expect(getProposalRationale(LINK_PROPOSAL)).toBeNull();
    const destructiveDuplicate: DreamProposal = {
      ...MERGE_PROPOSAL,
      payload: {
        ...MERGE_PROPOSAL.payload,
        rationale:
          "Near-duplicate content (100% lexical overlap); preserve richer/newer record and merge tags/entities.",
      },
    };
    expect(getProposalRationale(destructiveDuplicate, false)).toContain(
      "merge tags/entities",
    );
    expect(getProposalRationale(destructiveDuplicate, true)).toBe(
      "Near-duplicate content (100% lexical overlap)",
    );
    const mergeOnlyDuplicate: DreamProposal = {
      ...MERGE_PROPOSAL,
      payload: {
        ...MERGE_PROPOSAL.payload,
        rationale: "Merge duplicate tags and entities.",
      },
    };
    expect(getProposalRationale(mergeOnlyDuplicate, true)).toBeNull();
  });

  test("getProposalSimilarity returns finite similarity for merges only", () => {
    expect(getProposalSimilarity(MERGE_PROPOSAL)).toBe(0.96);
    expect(getProposalSimilarity(LINK_PROPOSAL)).toBeNull();
  });

  test("countProposalsByKind and filterDreamProposals handle kind and text queries", () => {
    const proposals = [MERGE_PROPOSAL, LINK_PROPOSAL, SUPERSEDE_PROPOSAL];
    expect(countProposalsByKind(proposals)).toEqual(
      new Map([
        ["merge_duplicate", 1],
        ["link_memories", 1],
        ["supersede_outdated", 1],
      ]),
    );
    expect(
      filterDreamProposals(proposals, {
        kind: "merge_duplicate",
        query: "",
      }).map((item) => item.id),
    ).toEqual(["op-merge"]);
    expect(
      filterDreamProposals(proposals, { kind: "all", query: "mem-old" }).map(
        (item) => item.id,
      ),
    ).toEqual(["op-sup"]);
    expect(
      filterDreamProposals(proposals, { kind: "all", query: "schedule" }).map(
        (item) => item.id,
      ),
    ).toEqual(["op-merge"]);
  });

  test("selectHighConfidenceProposalIds picks items at or above threshold", () => {
    const proposals = [MERGE_PROPOSAL, LINK_PROPOSAL, SUPERSEDE_PROPOSAL];
    expect(selectHighConfidenceProposalIds(proposals)).toEqual([
      "op-merge",
      "op-sup",
    ]);
    expect(selectHighConfidenceProposalIds(proposals, 0.9)).toEqual([
      "op-merge",
    ]);
  });

  test("filterDreamRunsByStatus filters runs by status or returns all", () => {
    const runs = [
      makeRun("r1", "applied"),
      makeRun("r2", "pending"),
      makeRun("r3", "reverted"),
    ];
    expect(filterDreamRunsByStatus(runs, "all").map((r) => r.id)).toEqual([
      "r1",
      "r2",
      "r3",
    ]);
    expect(filterDreamRunsByStatus(runs, "applied").map((r) => r.id)).toEqual([
      "r1",
    ]);
  });

  test("sortDreamProposals orders by confidence desc, asc, or operation kind", () => {
    const proposals = [
      LINK_PROPOSAL,
      MERGE_PROPOSAL,
      SUPERSEDE_PROPOSAL,
      DISTILL_PROPOSAL,
    ];
    expect(
      sortDreamProposals(proposals, "confidence_desc").map((p) => p.id),
    ).toEqual(["op-merge", "op-sup", "op-distill", "op-link"]);
    expect(
      sortDreamProposals(proposals, "confidence_asc").map((p) => p.id),
    ).toEqual(["op-link", "op-distill", "op-sup", "op-merge"]);
    expect(sortDreamProposals(proposals, "kind").map((p) => p.kind)).toEqual([
      "distill_procedure",
      "link_memories",
      "merge_duplicate",
      "supersede_outdated",
    ]);
  });

  test("summarizeDreamProposals and buildDreamRunAuditMarkdown produce accurate audit stats", () => {
    const proposals = [MERGE_PROPOSAL, LINK_PROPOSAL, SUPERSEDE_PROPOSAL];
    expect(
      summarizeDreamProposals(proposals, new Set(["op-merge", "op-sup"])),
    ).toEqual({
      aiCount: 1,
      highConfidenceCount: 2,
      meanConfidencePct: 82,
      selectedCount: 2,
      total: 3,
    });

    const run: DreamRun = {
      ...makeRun("run-audit", "pending"),
      aiUsed: true,
      nonDestructive: true,
      proposals,
    };
    const md = buildDreamRunAuditMarkdown(run, {
      distill_procedure: "add a procedure",
      link_memories: "link",
      merge_duplicate: "mark as duplicate",
      supersede_outdated: "mark as outdated",
    });
    expect(md).toContain("Dream Run Audit (`run-audit`)");
    expect(md).toContain("mean confidence 82%");
    expect(md).toContain("mark as duplicate · 94%");
    expect(md).toContain("Keep: `mem-keep`");
  });
});
