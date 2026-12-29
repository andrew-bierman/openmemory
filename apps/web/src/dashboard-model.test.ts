import type {
  GraphEdge,
  GraphStats,
  Memory,
  ReadinessSnapshot,
} from "@openmemory/client";
import { describe, expect, test } from "vitest";
import {
  filterNeighborhoodGraph,
  getActivitySummary,
  getDashboardMetrics,
  getGraphHealthSummary,
  getGraphImportPreviewSummary,
  getGraphOperationsSummary,
  getIndexReadinessSummary,
  getKnowledgeMap,
  getLifecycleDistributionFromStats,
  getMemoryLabel,
  getMemoryNeighborDetails,
  getReadinessSummary,
  getRecentActivity,
  getRelationshipDistribution,
  getRelationshipReadinessSummary,
  getSelectedNodeRelationships,
  getSourceIngestSummary,
  getTypeDistribution,
  getTypeDistributionFromCounts,
  getTypeDistributionSummary,
} from "./dashboard-model";

describe("dashboard model", () => {
  test("derives dashboard metrics from graph stats when present", () => {
    const stats: GraphStats = {
      totalMemories: 12,
      activeMemories: 9,
      historicalMemories: 2,
      forgottenMemories: 1,
      totalEdges: 21,
      relationshipCount: 4,
      relationshipDistribution: [
        {
          relationship: "shares_entity",
          label: "Shares entity",
          category: "similarity",
          count: 12,
          averageWeight: 0.5,
        },
      ],
      graphDensity: 0.29,
      entityCount: 18,
      tagCount: 7,
      generatedAt: "2026-07-01T12:00:00.000Z",
    };

    expect(getDashboardMetrics(stats, [oauthConnection])).toEqual({
      activeMemories: 9,
      totalMemories: 12,
      historicalMemories: 2,
      totalEdges: 21,
      relationshipCount: 4,
      entityCount: 18,
      tagCount: 7,
      oauthConnections: 1,
    });
  });

  test("reports zero counts instead of loading memories when stats are missing", () => {
    expect(getDashboardMetrics(null, [])).toEqual({
      activeMemories: 0,
      totalMemories: 0,
      historicalMemories: 0,
      totalEdges: 0,
      relationshipCount: 0,
      entityCount: 0,
      tagCount: 0,
      oauthConnections: 0,
    });
  });

  test("builds a seven-day activity series against a stable clock", () => {
    const activity = getRecentActivity(
      memories,
      new Date("2026-07-01T12:00:00.000Z"),
    );

    expect(activity).toHaveLength(7);
    expect(activity.map((point) => point.key)).toEqual([
      "2026-06-25",
      "2026-06-26",
      "2026-06-27",
      "2026-06-28",
      "2026-06-29",
      "2026-06-30",
      "2026-07-01",
    ]);
    expect(activity.map((point) => point.count)).toEqual([0, 0, 0, 0, 0, 3, 1]);
    expect(activity.at(-2)?.percent).toBe(100);
    expect(activity.at(-1)?.percent).toBe(33);
  });

  test.each([
    ["2026-03-10T23:30:00.000Z", "2026-03-04"],
    ["2026-11-03T00:30:00.000Z", "2026-10-28"],
  ])(
    "covers seven distinct days across a clock change: %s",
    (now, firstDay) => {
      const previousZone = process.env.TZ;
      process.env.TZ = "America/New_York";
      try {
        const start = Date.parse(firstDay);
        expect(
          getRecentActivity([], new Date(now)).map((point) => point.key),
        ).toEqual(
          Array.from({ length: 7 }, (_, index) =>
            new Date(start + index * 86_400_000).toISOString().slice(0, 10),
          ),
        );
      } finally {
        if (previousZone === undefined) delete process.env.TZ;
        else process.env.TZ = previousZone;
      }
    },
  );

  test("skips memories with malformed createdAt instead of throwing", () => {
    const activity = getRecentActivity(
      [
        ...memories,
        memory({ id: "bad-date", content: "Broken", createdAt: "not-a-date" }),
        memory({ id: "empty-date", content: "Empty", createdAt: "" }),
      ],
      new Date("2026-07-01T12:00:00.000Z"),
    );
    expect(activity.map((point) => point.count)).toEqual([0, 0, 0, 0, 0, 3, 1]);
    expect(() =>
      getRecentActivity(memories, new Date(Number.NaN)),
    ).not.toThrow();
  });

  test("summarizes capture cadence for chart sidebars", () => {
    const activity = getRecentActivity(
      memories,
      new Date("2026-07-01T12:00:00.000Z"),
    );

    expect(getActivitySummary(activity)).toEqual({
      activeDays: 2,
      peakCount: 3,
      peakLabel: "Tue",
      total: 4,
    });
  });

  test("sorts type distribution by count then label", () => {
    expect(getTypeDistribution(memories)).toEqual([
      { label: "decision", count: 1, percent: 100 },
      { label: "fact", count: 1, percent: 100 },
      { label: "insight", count: 1, percent: 100 },
      { label: "preference", count: 1, percent: 100 },
    ]);
  });

  test("summarizes type distribution for chart sidebars", () => {
    expect(getTypeDistributionSummary(getTypeDistribution(memories))).toEqual({
      leadingCount: 1,
      leadingLabel: "decision",
      leadingShare: 25,
      total: 4,
    });
  });

  test("ranks server-side type counts and drops empty types", () => {
    expect(
      getTypeDistributionFromCounts([
        { count: 2, type: "fact" },
        { count: 0, type: "episode" },
        { count: 4, type: "decision" },
        { count: 2, type: "insight" },
      ]),
    ).toEqual([
      { label: "decision", count: 4, percent: 100 },
      { label: "fact", count: 2, percent: 50 },
      { label: "insight", count: 2, percent: 50 },
    ]);
  });

  test("summarizes memory lifecycle from graph stats counts", () => {
    expect(
      getLifecycleDistributionFromStats({
        activeMemories: 3,
        forgottenMemories: 1,
        historicalMemories: 0,
      } as GraphStats),
    ).toEqual([
      { label: "active", count: 3, percent: 100 },
      { label: "historical", count: 0, percent: 0 },
      { label: "forgotten", count: 1, percent: 33 },
    ]);
  });

  test("summarizes graph health from dashboard metrics", () => {
    expect(
      getGraphHealthSummary({
        activeMemories: 4,
        totalMemories: 4,
        totalEdges: 5,
        relationshipCount: 3,
        entityCount: 6,
        tagCount: 10,
        oauthConnections: 0,
        historicalMemories: 0,
      }),
    ).toEqual({
      edgeDensity: 1.3,
      signalCoverage: 80,
      status: "Well linked",
    });
  });

  test("summarizes relationship readiness from graph metrics", () => {
    expect(
      getRelationshipReadinessSummary({
        activeMemories: 4,
        totalMemories: 4,
        totalEdges: 5,
        relationshipCount: 3,
        entityCount: 6,
        tagCount: 10,
        oauthConnections: 0,
        historicalMemories: 0,
      }),
    ).toEqual({
      relationshipDiversity: 60,
      status: "Typed graph",
    });
  });

  test("summarizes graph operations pressure for dashboard review", () => {
    expect(
      getGraphOperationsSummary({
        activeMemories: 240,
        totalMemories: 260,
        totalEdges: 720,
        relationshipCount: 6,
        entityCount: 220,
        tagCount: 30,
        oauthConnections: 2,
        historicalMemories: 0,
      }),
    ).toEqual({
      averageDegree: 3,
      benchmarkSize: 240,
      relationshipTypes: 6,
      status: "Benchmark ready",
      traversalBudget: "large fixture",
    });
  });

  test("summarizes index readiness from graph stats counts", () => {
    expect(
      getIndexReadinessSummary({
        activeMemories: 3,
        forgottenMemories: 1,
        historicalMemories: 1,
      } as GraphStats),
    ).toEqual({
      currentMemories: 3,
      currentShare: 75,
      staleMemories: 1,
      status: "Needs repair",
    });

    expect(
      getIndexReadinessSummary(null, {
        ...readiness,
        semanticIndex: {
          ...readiness.semanticIndex,
          expectedVectors: 8,
          repairRecommended: true,
          staleVectorCandidates: 2,
          status: "needs_repair",
        },
      }),
    ).toEqual({
      currentMemories: 8,
      currentShare: 80,
      staleMemories: 2,
      status: "Needs repair",
    });
  });

  test("summarizes completed source ingestion for the ingest view", () => {
    expect(
      getSourceIngestSummary({
        sourceId: "src_docs",
        chunkCount: 3,
        memories: memories.slice(0, 3),
        edges: edges.slice(0, 2),
      }),
    ).toEqual({
      chunkCount: 3,
      edgeCount: 2,
      leadingType: "decision",
      memoryCount: 3,
      sourceId: "src_docs",
      typeCount: 3,
    });
  });

  test("summarizes graph import preview decisions", () => {
    expect(getGraphImportPreviewSummary(null)).toEqual({
      changedDuplicates: 0,
      duplicateMemories: 0,
      edgesImported: 0,
      memoriesImported: 0,
      memoriesMerged: 0,
      memoriesOverwritten: 0,
      memoriesSkipped: 0,
      newMemories: 0,
      status: "Waiting for preview",
      tone: "neutral",
    });

    expect(
      getGraphImportPreviewSummary({
        tenantId: "local-user",
        mode: "merge",
        conflictPolicy: "skip",
        version: 1,
        previewedAt: "2026-07-18T00:00:00.000Z",
        incoming: { memories: 3, edges: 2 },
        existing: {
          memories: 4,
          edges: 6,
          tags: 7,
          entities: 8,
          ingestionJobs: 0,
        },
        impact: {
          memoriesImported: 1,
          memoriesSkipped: 2,
          memoriesOverwritten: 0,
          edgesImported: 2,
          wouldDelete: {
            memories: 0,
            edges: 0,
            tags: 0,
            entities: 0,
            ingestionJobs: 0,
          },
          wouldReplace: false,
        },
        conflicts: {
          duplicateMemoryIds: ["mem_a", "mem_b"],
          duplicateMemoryIdsTruncated: false,
          changedMemoryIds: ["mem_a"],
          changedMemoryIdsTruncated: false,
          unchangedMemoryIds: ["mem_b"],
          unchangedMemoryIdsTruncated: false,
          fieldConflicts: [{ id: "mem_a", fields: ["content", "tags"] }],
          fieldConflictsTruncated: false,
        },
        candidates: {
          newMemoryIds: ["mem_c"],
          newMemoryIdsTruncated: false,
        },
      }),
    ).toMatchObject({
      changedDuplicates: 1,
      duplicateMemories: 2,
      memoriesImported: 1,
      memoriesSkipped: 2,
      newMemories: 1,
      status: "Changed duplicates will be skipped",
      tone: "warn",
    });

    expect(
      getGraphImportPreviewSummary({
        tenantId: "local-user",
        mode: "merge",
        conflictPolicy: "overwrite",
        version: 1,
        previewedAt: "2026-07-18T00:00:00.000Z",
        incoming: { memories: 1, edges: 0 },
        existing: {
          memories: 4,
          edges: 6,
          tags: 7,
          entities: 8,
          ingestionJobs: 0,
        },
        impact: {
          memoriesImported: 0,
          memoriesSkipped: 0,
          memoriesOverwritten: 1,
          edgesImported: 0,
          wouldDelete: {
            memories: 0,
            edges: 0,
            tags: 0,
            entities: 0,
            ingestionJobs: 0,
          },
          wouldReplace: false,
        },
        conflicts: {
          duplicateMemoryIds: ["mem_a"],
          duplicateMemoryIdsTruncated: false,
          changedMemoryIds: ["mem_a"],
          changedMemoryIdsTruncated: false,
          unchangedMemoryIds: [],
          unchangedMemoryIdsTruncated: false,
          fieldConflicts: [{ id: "mem_a", fields: ["metadata"] }],
          fieldConflictsTruncated: false,
        },
        candidates: {
          newMemoryIds: [],
          newMemoryIdsTruncated: false,
        },
      }),
    ).toMatchObject({
      memoriesOverwritten: 1,
      status: "Changed duplicates will be overwritten",
      tone: "good",
    });

    expect(
      getGraphImportPreviewSummary({
        tenantId: "local-user",
        mode: "merge",
        conflictPolicy: "semantic_merge",
        version: 1,
        previewedAt: "2026-07-18T00:00:00.000Z",
        incoming: { memories: 1, edges: 0 },
        existing: {
          memories: 4,
          edges: 6,
          tags: 7,
          entities: 8,
          ingestionJobs: 0,
        },
        impact: {
          memoriesImported: 0,
          memoriesSkipped: 0,
          memoriesOverwritten: 0,
          memoriesMerged: 1,
          edgesImported: 0,
          wouldDelete: {
            memories: 0,
            edges: 0,
            tags: 0,
            entities: 0,
            ingestionJobs: 0,
          },
          wouldReplace: false,
        },
        conflicts: {
          duplicateMemoryIds: ["mem_a"],
          duplicateMemoryIdsTruncated: false,
          changedMemoryIds: ["mem_a"],
          changedMemoryIdsTruncated: false,
          unchangedMemoryIds: [],
          unchangedMemoryIdsTruncated: false,
          fieldConflicts: [{ id: "mem_a", fields: ["content"] }],
          fieldConflictsTruncated: false,
        },
        candidates: {
          newMemoryIds: [],
          newMemoryIdsTruncated: false,
        },
      }),
    ).toMatchObject({
      memoriesMerged: 1,
      status: "Changed duplicates will be merged",
      tone: "good",
    });

    expect(
      getGraphImportPreviewSummary({
        tenantId: "local-user",
        mode: "replace",
        conflictPolicy: "skip",
        version: 1,
        previewedAt: "2026-07-18T00:00:00.000Z",
        incoming: { memories: 1, edges: 0 },
        existing: {
          memories: 4,
          edges: 6,
          tags: 7,
          entities: 8,
          ingestionJobs: 0,
        },
        impact: {
          memoriesImported: 1,
          memoriesSkipped: 0,
          memoriesOverwritten: 0,
          edgesImported: 0,
          wouldDelete: {
            memories: 4,
            edges: 6,
            tags: 7,
            entities: 8,
            ingestionJobs: 0,
          },
          wouldReplace: true,
        },
        conflicts: {
          duplicateMemoryIds: [],
          duplicateMemoryIdsTruncated: false,
          changedMemoryIds: [],
          changedMemoryIdsTruncated: false,
          unchangedMemoryIds: [],
          unchangedMemoryIdsTruncated: false,
          fieldConflicts: [],
          fieldConflictsTruncated: false,
        },
        candidates: {
          newMemoryIds: ["mem_new"],
          newMemoryIdsTruncated: false,
        },
      }),
    ).toMatchObject({
      memoriesImported: 1,
      status: "Replace will delete current graph",
      tone: "danger",
    });
  });

  test("summarizes operations readiness from binding and warning state", () => {
    expect(getReadinessSummary(null)).toMatchObject({
      rerankStatus: "Unknown",
    });

    expect(getReadinessSummary(readiness)).toEqual({
      configuredBindings: 10,
      graphStatus: "Typed graph",
      mcpStatus: "Discoverable",
      productionReady: true,
      rerankStatus: "AI rerank",
      totalBindings: 10,
      warningCount: 0,
    });

    expect(
      getReadinessSummary({
        ...readiness,
        graph: {
          ...readiness.graph,
          relationshipTypes: 0,
          totalEdges: 0,
        },
        warnings: ["semantic_index_not_fully_configured"],
      }),
    ).toMatchObject({
      graphStatus: "Needs edges",
      productionReady: false,
      warningCount: 1,
    });
    expect(
      getReadinessSummary({
        ...readiness,
        rerank: {
          configured: false,
          workersAiConfigured: false,
          timeoutMs: 900,
          status: "disabled",
        },
      }),
    ).toMatchObject({
      rerankStatus: "Deterministic",
    });
    expect(
      getReadinessSummary({
        ...readiness,
        rerank: {
          ...readiness.rerank,
          status: "misconfigured",
          workersAiConfigured: false,
        },
      }),
    ).toMatchObject({
      rerankStatus: "Needs AI",
    });
  });

  test("filters knowledge map by content, tags, entities, and memory type", () => {
    const graph = getKnowledgeMap(memories, edges, null, {
      search: "cloudflare",
      type: "decision",
    });

    expect(graph.nodes.map((node) => node.id)).toEqual(["mem_arch"]);
    expect(graph.links).toEqual([]);
  });

  test("keeps selected memory visible even when filters exclude it", () => {
    const graph = getKnowledgeMap(memories, edges, "mem_rag", {
      search: "cloudflare",
      type: "decision",
    });

    expect(graph.nodes.map((node) => node.id)).toEqual(["mem_rag", "mem_arch"]);
    expect(graph.nodes[0]?.isSelected).toBe(true);
    expect(graph.links.map((link) => link.relationship)).toContain("supports");
  });

  test("falls back to shared signals without duplicating explicit edges", () => {
    const graph = getKnowledgeMap(memories, edges, null);

    expect(graph.nodes).toHaveLength(3);
    expect(
      graph.links.filter((link) => link.relationship === "supports"),
    ).toHaveLength(1);
    expect(
      graph.links.some((link) => link.relationship === "shared-signal"),
    ).toBe(true);
  });

  test("filters knowledge map links by relationship while preserving visible nodes", () => {
    const graph = getKnowledgeMap(memories, edges, null, {
      relationship: "supports",
      search: "",
      type: "all",
    });

    expect(graph.nodes.map((node) => node.id)).toEqual([
      "mem_ui",
      "mem_rag",
      "mem_arch",
    ]);
    expect(graph.links.map((link) => link.relationship)).toEqual(["supports"]);
  });

  test("summarizes visible graph relationships by count", () => {
    const graph = getKnowledgeMap(memories, edges, null);

    expect(getRelationshipDistribution(graph.links)).toEqual([
      { label: "informs", count: 1, percent: 100 },
      { label: "shared-signal", count: 1, percent: 100 },
      { label: "supports", count: 1, percent: 100 },
    ]);
  });

  test("describes relationships touching the selected graph node", () => {
    const graph = getKnowledgeMap(memories, edges, "mem_rag");

    expect(
      getSelectedNodeRelationships(graph).map((relationship) => ({
        direction: relationship.direction,
        relationship: relationship.relationship,
        memoryId: relationship.memory.id,
      })),
    ).toEqual([
      {
        direction: "outgoing",
        relationship: "informs",
        memoryId: "mem_ui",
      },
      {
        direction: "incoming",
        relationship: "supports",
        memoryId: "mem_arch",
      },
    ]);
  });

  test("prioritizes explicit selected relationships over fallback graph signals", () => {
    const graph = getKnowledgeMap(memories, edges, "mem_arch");

    expect(
      getSelectedNodeRelationships(graph).map(
        (relationship) => relationship.relationship,
      ),
    ).toEqual(["supports", "shared-signal"]);
  });

  test("resolves relationships by explicit selectedMemoryId without baking selection into graph topology", () => {
    const graph = getKnowledgeMap(memories, edges, null);

    expect(getSelectedNodeRelationships(graph)).toEqual([]);
    expect(getSelectedNodeRelationships(graph, null)).toEqual([]);
    expect(getSelectedNodeRelationships(graph, "mem_missing")).toEqual([]);
    expect(
      getSelectedNodeRelationships(graph, "mem_rag").map((relationship) => ({
        direction: relationship.direction,
        relationship: relationship.relationship,
        memoryId: relationship.memory.id,
      })),
    ).toEqual([
      {
        direction: "outgoing",
        relationship: "informs",
        memoryId: "mem_ui",
      },
      {
        direction: "incoming",
        relationship: "supports",
        memoryId: "mem_arch",
      },
    ]);
  });

  test("resolves memory neighbor details without leaking raw edge ids first", () => {
    const details = getMemoryNeighborDetails(memories[0], edges, memories);

    expect(
      details.map((detail) => ({
        direction: detail.direction,
        memoryId: detail.relatedMemory?.id ?? detail.relatedMemoryId,
        relationship: detail.edge.relationship,
        weight: detail.edge.weight,
      })),
    ).toEqual([
      {
        direction: "outgoing",
        memoryId: "mem_rag",
        relationship: "supports",
        weight: 0.8,
      },
      {
        direction: "outgoing",
        memoryId: "mem_missing",
        relationship: "ignored",
        weight: 0.5,
      },
    ]);
  });

  test("truncates long memory labels for graph cards and canvas labels", () => {
    expect(getMemoryLabel(memories[0])).toBe("OpenMemory uses D...");
    expect(getMemoryLabel({ content: "Short label" })).toBe("Short label");
  });

  test("renders 50+ memories and all real persisted edges without 18-node or 34-edge caps", () => {
    const manyMemories: Memory[] = Array.from({ length: 60 }, (_, index) =>
      memory({
        id: `mem_${String(index).padStart(3, "0")}`,
        content: `Graph memory node ${index}`,
        type: "fact",
        tags: [],
        entityIds: [],
        createdAt: `2026-07-01T00:${String(index).padStart(2, "0")}:00.000Z`,
      }),
    );
    const manyEdges: GraphEdge[] = Array.from({ length: 55 }, (_, index) => ({
      sourceId: `mem_${String(index).padStart(3, "0")}`,
      targetId: `mem_${String(index + 1).padStart(3, "0")}`,
      relationship: "supports",
      weight: 0.85,
      metadata: {},
    }));

    const graph = getKnowledgeMap(manyMemories, manyEdges, null);

    expect(graph.nodes).toHaveLength(60);
    expect(graph.links).toHaveLength(55);
    expect(graph.links.every((link) => link.relationship === "supports")).toBe(
      true,
    );

    const limitedGraph = getKnowledgeMap(manyMemories, manyEdges, null, {
      maxNodes: 25,
      search: "",
      type: "all",
    });
    expect(limitedGraph.nodes).toHaveLength(25);
  });

  test("keeps all 500 memories as nodes; a render cap is explicit and reported", () => {
    // Regression for the Brain once showing ~18 nodes on a large account.
    const fiveHundred: Memory[] = Array.from({ length: 500 }, (_, index) =>
      memory({
        id: `mem_${String(index).padStart(4, "0")}`,
        content: `Large account memory ${index}`,
        type: index % 2 === 0 ? "fact" : "decision",
        status: index % 10 === 0 ? "superseded" : "active",
        isLatest: index % 10 !== 0,
        tags: [`topic-${index % 25}`],
        entityIds: [],
        updatedAt: new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(),
      }),
    );
    const chainEdges: GraphEdge[] = fiveHundred.slice(1).map((node, index) => ({
      sourceId: fiveHundred[index]?.id ?? "",
      targetId: node.id,
      relationship: "supports",
      weight: 0.5,
      metadata: {},
    }));

    const graph = getKnowledgeMap(fiveHundred, chainEdges, null);
    expect(graph.nodes).toHaveLength(500);
    expect(graph.matchingNodes).toBe(500);
    expect(new Set(graph.nodes.map((node) => node.id)).size).toBe(500);
    expect(
      graph.links.filter((link) => link.relationship === "supports"),
    ).toHaveLength(499);

    const capped = getKnowledgeMap(fiveHundred, chainEdges, null, {
      maxNodes: 200,
      search: "",
      type: "all",
    });
    expect(capped.nodes).toHaveLength(200);
    expect(capped.matchingNodes).toBe(500);
    // The cap keeps the most recently updated memories.
    expect(capped.nodes[0]?.id).toBe("mem_0499");

    const filtered = getKnowledgeMap(fiveHundred, chainEdges, null, {
      maxNodes: Number.POSITIVE_INFINITY,
      search: "",
      type: "decision",
    });
    expect(filtered.nodes).toHaveLength(250);
  });

  test("bounds synthetic shared-signal links per node and ignores type-only overlap", () => {
    const sameTypeNoTags: Memory[] = Array.from({ length: 10 }, (_, index) =>
      memory({
        id: `mem_type_${index}`,
        content: `Untagged fact ${index}`,
        type: "fact",
        tags: [],
        entityIds: [],
        createdAt: `2026-07-01T01:0${index}:00.000Z`,
      }),
    );
    expect(getKnowledgeMap(sameTypeNoTags, [], null).links).toEqual([]);

    const sharedTagCluster: Memory[] = Array.from({ length: 30 }, (_, index) =>
      memory({
        id: `mem_tag_${index}`,
        content: `Tagged memory ${index}`,
        type: "fact",
        tags: ["cloudflare"],
        entityIds: [],
        createdAt: `2026-07-01T02:${String(index).padStart(2, "0")}:00.000Z`,
      }),
    );
    const clustered = getKnowledgeMap(sharedTagCluster, [], null);
    expect(clustered.nodes).toHaveLength(30);
    expect(clustered.links.length).toBeGreaterThan(0);
    expect(clustered.links.length).toBeLessThanOrEqual(30);
    const degreeByNode = new Map<string, number>();
    for (const link of clustered.links) {
      expect(link.relationship).toBe("shared-signal");
      degreeByNode.set(
        link.source.id,
        (degreeByNode.get(link.source.id) ?? 0) + 1,
      );
      degreeByNode.set(
        link.target.id,
        (degreeByNode.get(link.target.id) ?? 0) + 1,
      );
    }
    for (const degree of degreeByNode.values()) {
      expect(degree).toBeLessThanOrEqual(2);
    }
  });
});

const memories: Memory[] = [
  memory({
    id: "mem_arch",
    content:
      "OpenMemory uses Durable Objects as the graph authority on Cloudflare.",
    tags: ["architecture", "cloudflare"],
    entityIds: ["cloudflare", "durable-objects"],
    type: "decision",
    createdAt: "2026-06-30T10:00:00.000Z",
  }),
  memory({
    id: "mem_rag",
    content:
      "Recall combines graph traversal and Vectorize semantic retrieval.",
    tags: ["rag", "vectorize"],
    entityIds: ["vectorize"],
    type: "insight",
    createdAt: "2026-06-30T11:00:00.000Z",
  }),
  memory({
    id: "mem_ui",
    content:
      "The control plane uses shadcn, TanStack, charts, and a graph explorer.",
    tags: ["ui", "shadcn", "architecture"],
    entityIds: ["tanstack"],
    type: "preference",
    createdAt: "2026-06-30T12:00:00.000Z",
  }),
  memory({
    id: "mem_old",
    content: "Forgotten memories do not appear in the active graph.",
    tags: ["archive"],
    entityIds: ["archive"],
    type: "fact",
    status: "forgotten",
    isLatest: false,
    createdAt: "2026-07-01T09:00:00.000Z",
  }),
];

const edges: GraphEdge[] = [
  {
    sourceId: "mem_arch",
    targetId: "mem_rag",
    relationship: "supports",
    weight: 0.8,
    metadata: {},
  },
  {
    sourceId: "mem_rag",
    targetId: "mem_ui",
    relationship: "informs",
    weight: 0.7,
    metadata: {},
  },
  {
    sourceId: "mem_arch",
    targetId: "mem_missing",
    relationship: "ignored",
    weight: 0.5,
    metadata: {},
  },
];

const oauthConnection = {
  clientId: "client_1",
  name: "Claude Desktop",
  scopes: ["memory:read"],
  redirectUris: ["http://localhost/callback"],
  disabled: false,
};

const readiness: ReadinessSnapshot = {
  service: "openmemory-api",
  generatedAt: "2026-07-17T12:00:00.000Z",
  tenant: {
    id: "local-user",
    source: "local-header",
    localDevelopment: true,
  },
  graph: {
    activeMemories: 240,
    totalMemories: 260,
    totalEdges: 720,
    relationshipTypes: 6,
    graphDensity: 0.03,
    entityCount: 220,
    tagCount: 30,
  },
  relationships: {
    catalogSize: 12,
    top: [],
  },
  bindings: {
    analytics: true,
    authDb: true,
    durableObjects: true,
    memoryExtractionQueue: true,
    memoryExtractionWorkflow: true,
    r2Exports: true,
    sourceIngestionQueue: true,
    sourceIngestionWorkflow: true,
    vectorize: true,
    workersAi: true,
  },
  auth: {
    mode: "local-development-header",
    betterAuthUrl: "http://127.0.0.1:8787",
    socialProviders: {
      github: {
        configured: false,
        hasClientId: false,
        hasClientSecret: false,
        status: "missing",
      },
      google: {
        configured: false,
        hasClientId: false,
        hasClientSecret: false,
        status: "missing",
      },
    },
  },
  mcp: {
    endpoint: "http://127.0.0.1:8787/mcp",
    authorizationServer:
      "http://127.0.0.1:8787/.well-known/oauth-authorization-server/api/auth",
    protectedResource:
      "http://127.0.0.1:8787/.well-known/oauth-protected-resource/mcp",
    tools: ["remember", "recall", "profile", "forget"],
  },
  rateLimit: {
    enabled: true,
    limitPerMinute: 600,
  },
  exports: {
    r2Configured: true,
  },
  semanticIndex: {
    checkedVectorSample: 25,
    configured: true,
    expectedVectors: 240,
    missingVectorSample: [],
    repairRecommended: false,
    staleVectorCandidates: 0,
    staleVectorSample: [],
    status: "current",
    vectorizeConfigured: true,
    workersAiConfigured: true,
  },
  rerank: {
    configured: true,
    workersAiConfigured: true,
    model: "@cf/test/reranker",
    timeoutMs: 900,
    status: "enabled",
  },
  warnings: [],
};

function memory(
  input: Partial<Memory> & Pick<Memory, "id" | "content">,
): Memory {
  const createdAt = input.createdAt ?? "2026-06-30T10:00:00.000Z";
  return {
    tags: [],
    entityIds: [],
    type: "fact",
    status: "active",
    isLatest: true,
    updatedAt: createdAt,
    createdAt,
    ...input,
  };
}

describe("filterNeighborhoodGraph", () => {
  const m1 = memory({ id: "m1", content: "Center" });
  const m2 = memory({ id: "m2", content: "Hop 1" });
  const m3 = memory({ id: "m3", content: "Hop 2" });
  const m4 = memory({ id: "m4", content: "Unrelated" });
  const baseGraph = getKnowledgeMap(
    [m1, m2, m3, m4],
    [
      {
        sourceId: "m1",
        targetId: "m2",
        relationship: "supports",
        weight: 1,
        metadata: {},
      },
      {
        sourceId: "m2",
        targetId: "m3",
        relationship: "supports",
        weight: 1,
        metadata: {},
      },
    ],
    "m1",
  );

  test("returns full graph when hops=0 or centerId is missing", () => {
    expect(filterNeighborhoodGraph(baseGraph, "m1", 0).nodes).toHaveLength(4);
    expect(filterNeighborhoodGraph(baseGraph, null, 1).nodes).toHaveLength(4);
    expect(
      filterNeighborhoodGraph(baseGraph, "missing", 1).nodes,
    ).toHaveLength(4);
  });

  test("isolates 1-hop and 2-hop neighborhoods around centerId", () => {
    const hop1 = filterNeighborhoodGraph(baseGraph, "m1", 1);
    expect(hop1.nodes.map((node) => node.id)).toEqual(["m1", "m2"]);
    expect(hop1.links).toHaveLength(1);

    const hop2 = filterNeighborhoodGraph(baseGraph, "m1", 2);
    expect(hop2.nodes.map((node) => node.id)).toEqual(["m1", "m2", "m3"]);
    expect(hop2.links).toHaveLength(2);
  });
});
