import { describe, expect, test } from "vitest";
import {
  ContextSchema,
  CreateMemorySchema,
  createDreamProposalId,
  createDreamRunId,
  createMemoryId,
  DreamAnalyzeRequestSchema,
  DreamApplyRequestSchema,
  DreamRunSchema,
  GRAPH_RELATIONSHIPS,
  GraphEdgeRecordSchema,
  GraphEdgeSchema,
  GraphExportPayloadSchema,
  GraphRelationshipCatalog,
  getGraphRelationshipDefinition,
  IngestConversationSchema,
  IngestSourceSchema,
  importBenchmarkFixture,
  LensInputSchema,
  MEMORY_TYPES,
  MemoryFeedbackSchema,
  MemoryRecordSchema,
  MemoryTypeSchema,
  normalizeGraphRelationship,
  normalizeTenantId,
  SearchBreakdownSchema,
  SearchSchema,
  SearchTuningSchema,
  UpdateMemorySchema,
} from ".";

describe("core contracts", () => {
  test("rejects a validity window that ends before or when it starts", () => {
    const window = (validFrom: string, validUntil: string) => ({
      content: "Rotates the signing key",
      validFrom,
      validUntil,
    });
    for (const schema of [CreateMemorySchema, UpdateMemorySchema]) {
      const inverted = schema.safeParse(
        window("2030-01-01T00:00:00.000Z", "2020-01-01T00:00:00.000Z"),
      );
      expect(inverted.success).toBe(false);
      expect(inverted.error?.issues[0]?.path).toEqual(["validUntil"]);
      // An empty window is as unreachable as an inverted one.
      expect(
        schema.safeParse(
          window("2030-01-01T00:00:00.000Z", "2030-01-01T00:00:00.000Z"),
        ).success,
      ).toBe(false);
      expect(
        schema.safeParse(
          window("2030-01-01T00:00:00.000Z", "2030-01-01T00:00:00.001Z"),
        ).success,
      ).toBe(true);
      // One bound alone cannot conflict.
      expect(
        schema.safeParse({ content: "x", validUntil: "2020-01-01T00:00:00Z" })
          .success,
      ).toBe(true);
    }
  });

  test("creates memory ids with the expected prefix", () => {
    expect(createMemoryId()).toMatch(/^mem_/);
  });

  test("normalizes tenant ids for durable object names", () => {
    expect(normalizeTenantId(" Team Alpha / User 42 ")).toBe(
      "team-alpha---user-42",
    );
  });

  test("rejects empty memory content", () => {
    expect(() => CreateMemorySchema.parse({ content: "" })).toThrow();
  });

  test("rejects whitespace-only memory content on create and update", () => {
    for (const content of ["   ", "\n\t ", "\u00A0\u2003"]) {
      expect(() => CreateMemorySchema.parse({ content })).toThrow();
      expect(() => UpdateMemorySchema.parse({ content })).toThrow();
    }
    expect(CreateMemorySchema.parse({ content: "  keep  " }).content).toBe(
      "  keep  ",
    );
  });

  test("applies search defaults", () => {
    expect(SearchSchema.parse({ q: "typescript" })).toEqual({
      q: "typescript",
      limit: 10,
      tags: [],
      includeHistorical: false,
      includeForgotten: false,
    });
    expect(
      SearchSchema.parse({
        q: "typescript",
        explain: true,
        tuning: {
          semanticWeight: 0.5,
          keywordWeight: 0.3,
          graphWeight: 0.2,
          hopDepth: 3,
          decayModel: "act_r",
          decayHalfLifeDays: 60,
        },
      }),
    ).toEqual({
      q: "typescript",
      limit: 10,
      tags: [],
      includeHistorical: false,
      includeForgotten: false,
      explain: true,
      tuning: {
        semanticWeight: 0.5,
        keywordWeight: 0.3,
        graphWeight: 0.2,
        hopDepth: 3,
        decayModel: "act_r",
        decayHalfLifeDays: 60,
      },
    });
  });

  test("rejects whitespace-only search queries on search and context", () => {
    for (const q of ["   ", "\n\t ", "\u00A0\u2003"]) {
      expect(() => SearchSchema.parse({ q })).toThrow();
      expect(() => ContextSchema.parse({ q })).toThrow();
    }
    expect(
      SearchSchema.parse({
        q: "  typescript  ",
        tags: ["  ops  ", "ops"],
        includeHistorical: true,
        includeForgotten: true,
        limit: 50,
      }),
    ).toEqual({
      q: "  typescript  ",
      limit: 50,
      tags: ["ops"],
      includeHistorical: true,
      includeForgotten: true,
    });
    expect(() =>
      ContextSchema.parse({ q: "Atlas", includeHistorical: false }),
    ).not.toThrow();
  });

  test("normalizes input tags while preserving case and unicode", () => {
    expect(
      CreateMemorySchema.parse({
        content: "Tagged memory",
        tags: ["  Work  ", "Work", "École", "😀", "work"],
      }).tags,
    ).toEqual(["Work", "École", "😀", "work"]);
    expect(CreateMemorySchema.parse({ content: "Untagged" }).tags).toEqual([]);
    expect(
      UpdateMemorySchema.parse({ content: "Updated", tags: [" a ", "a"] }).tags,
    ).toEqual(["a"]);
    expect(
      UpdateMemorySchema.parse({ content: "Updated" }).tags,
    ).toBeUndefined();
    expect(
      LensInputSchema.parse({
        includeTags: [" Red ", "Red"],
        excludeTags: ["  blue  "],
      }),
    ).toMatchObject({ includeTags: ["Red"], excludeTags: ["blue"] });
    for (const blank of [" ", "\n\t ", "\u00A0\u2003"]) {
      expect(() =>
        CreateMemorySchema.parse({ content: "Tagged", tags: [blank] }),
      ).toThrow();
      expect(() =>
        UpdateMemorySchema.parse({ content: "Tagged", tags: [blank] }),
      ).toThrow();
      expect(() => SearchSchema.parse({ q: "Atlas", tags: [blank] })).toThrow();
    }
    expect(() =>
      CreateMemorySchema.parse({ content: "Tagged", tags: null }),
    ).toThrow();
    expect(() =>
      SearchSchema.parse({ q: "Atlas", tags: undefined }),
    ).not.toThrow();
    expect(() =>
      importBenchmarkFixture({
        version: 1,
        memories: [{ key: "m", content: "Memory" }],
        cases: [{ query: "   ", targetKey: "m" }],
      }),
    ).toThrow();
  });

  test("validates conversation transcript ingestion contracts", () => {
    const parsed = IngestConversationSchema.parse({
      conversationId: "chat-123",
      messages: [
        {
          role: "user",
          content: "Remember that Atlas launch moved to Tuesday.",
        },
        {
          role: "assistant",
          content: "Saved the Atlas launch decision.",
        },
      ],
    });

    expect(parsed).toMatchObject({
      conversationId: "chat-123",
      source: "conversation",
      chunkSize: 1600,
      overlap: 180,
      tags: [],
    });
    expect(parsed.messages).toHaveLength(2);
  });

  test("rejects ingestion overlap greater than half of chunkSize", () => {
    expect(() =>
      IngestSourceSchema.parse({
        content: "Document body",
        chunkSize: 400,
        overlap: 201,
      }),
    ).toThrow(/overlap must be less than or equal to half of chunkSize/);
    expect(() =>
      IngestConversationSchema.parse({
        conversationId: "chat-123",
        messages: [{ role: "user", content: "Hello" }],
        chunkSize: 401,
        overlap: 201,
      }),
    ).toThrow(/overlap must be less than or equal to half of chunkSize/);
    expect(() =>
      IngestSourceSchema.parse({
        content: "Document body",
        chunkSize: 1600,
        overlap: 1600,
      }),
    ).toThrow(/overlap must be less than or equal to half of chunkSize/);
  });

  test("accepts ingestion overlap equal to floor(chunkSize / 2) and preserves other validation", () => {
    expect(
      IngestSourceSchema.parse({ content: "Document body" }),
    ).toMatchObject({ chunkSize: 1600, overlap: 180 });
    expect(
      IngestSourceSchema.parse({
        content: "Document body",
        chunkSize: 400,
        overlap: 200,
      }),
    ).toMatchObject({ chunkSize: 400, overlap: 200 });
    expect(
      IngestConversationSchema.parse({
        conversationId: "chat-123",
        messages: [{ role: "user", content: "Hello" }],
        chunkSize: 401,
        overlap: 200,
      }),
    ).toMatchObject({ chunkSize: 401, overlap: 200 });

    expect(() =>
      IngestSourceSchema.parse({
        content: "Document body",
        chunkSize: 399,
        overlap: 0,
      }),
    ).toThrow();
    expect(() =>
      IngestSourceSchema.parse({
        content: "Document body",
        chunkSize: 400,
        overlap: -1,
      }),
    ).toThrow();
    expect(() =>
      IngestSourceSchema.parse({
        content: "Document body",
        chunkSize: 400,
        overlap: 1.5,
      }),
    ).toThrow();
  });

  test("normalizes graph relationships into the canonical taxonomy", () => {
    expect(normalizeGraphRelationship("Shares Entity")).toBe("shares_entity");
    expect(
      GraphEdgeSchema.parse({
        sourceId: "a",
        targetId: "b",
        relationship: "next-chunk",
        metadata: {},
      }).relationship,
    ).toBe("next_chunk");
  });

  test("rejects an edge that joins nothing or never holds", () => {
    const edge = { sourceId: "a", targetId: "b", relationship: "supports" };
    const start = "2026-01-01T00:00:00.000Z";
    const end = "2026-02-01T00:00:00.000Z";
    const issuePaths = (input: object) =>
      GraphEdgeSchema.safeParse({ ...edge, ...input }).error?.issues.map(
        (issue) => issue.path.join("."),
      );

    expect(issuePaths({ validFrom: start, validUntil: end })).toBeUndefined();
    expect(issuePaths({ validUntil: start })).toBeUndefined();
    expect(issuePaths({ targetId: "a" })).toEqual(["targetId"]);
    expect(issuePaths({ validFrom: end, validUntil: start })).toEqual([
      "validUntil",
    ]);
    expect(issuePaths({ validFrom: start, validUntil: start })).toEqual([
      "validUntil",
    ]);
    expect(issuePaths({ sourceId: "a".repeat(201) })).toEqual(["sourceId"]);
  });

  test("still reads stored edges that new input may not contain", () => {
    const stored = {
      sourceId: "a",
      targetId: "a",
      relationship: "supports",
      weight: 0.5,
      validFrom: "2026-02-01T00:00:00.000Z",
      validUntil: "2026-01-01T00:00:00.000Z",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    expect(GraphEdgeRecordSchema.safeParse(stored).success).toBe(true);
  });

  test("rejects graph relationships outside the launch taxonomy", () => {
    expect(() => normalizeGraphRelationship("maybe_related")).toThrow();
  });

  test("exports graph relationship definitions for API and UI consumers", () => {
    expect(GraphRelationshipCatalog.length).toBeGreaterThan(8);
    expect(getGraphRelationshipDefinition("updates")).toMatchObject({
      category: "versioning",
      defaultWeight: 1,
      direction: "forward",
    });
  });

  test("imports MemoryBench-style fixtures into a graph export payload", () => {
    const imported = importBenchmarkFixture(
      {
        version: 1,
        name: "launch-recall",
        memories: [
          {
            key: "maya-review",
            query: "Maya TypeScript review preference",
            content: "Maya prefers concise TypeScript code reviews.",
            tags: ["people", "reviews"],
            type: "preference",
            importance: 0.9,
            metadata: { cohort: "golden" },
          },
          {
            key: "atlas-launch",
            query: "Atlas launch date",
            content: "Atlas launch moved to Tuesday.",
            tags: ["projects"],
            type: "decision",
          },
        ],
        distractors: [
          "Maya likes long-form prose in book club notes.",
          {
            key: "atlas-coffee",
            content: "Atlas coffee chat moved to Thursday.",
            tags: ["distractor"],
          },
        ],
        cases: [
          {
            query: "Maya TypeScript review preference",
            targetKey: "maya-review",
          },
        ],
        edges: [
          {
            sourceKey: "maya-review",
            targetKey: "atlas-launch",
            relationship: "supports",
          },
        ],
      },
      { importedAt: "2026-07-18T00:00:00.000Z" },
    );

    expect(() =>
      GraphExportPayloadSchema.parse(imported.graphExport),
    ).not.toThrow();
    expect(imported.graphExport.memories).toHaveLength(4);
    expect(imported.graphExport.edges).toEqual([
      expect.objectContaining({
        sourceId: "mem_benchmark_maya_review",
        targetId: "mem_benchmark_atlas_launch",
        relationship: "supports",
        weight: getGraphRelationshipDefinition("supports").defaultWeight,
      }),
    ]);
    expect(imported.cases).toEqual([
      {
        query: "Maya TypeScript review preference",
        targetKey: "maya-review",
        targetId: "mem_benchmark_maya_review",
      },
    ]);
    expect(imported.graphExport.memories[0]).toMatchObject({
      id: "mem_benchmark_maya_review",
      source: "memorybench",
      metadata: {
        benchmarkName: "launch-recall",
        benchmarkKey: "maya-review",
        benchmarkRole: "target",
        benchmarkQuery: "Maya TypeScript review preference",
        cohort: "golden",
      },
    });
  });

  test("rejects benchmark fixtures with dangling case or edge references", () => {
    expect(() =>
      importBenchmarkFixture({
        version: 1,
        memories: [{ key: "known", content: "Known memory." }],
        cases: [{ query: "unknown", targetKey: "missing" }],
      }),
    ).toThrow(/unknown targetKey/);

    expect(() =>
      importBenchmarkFixture({
        version: 1,
        memories: [{ key: "known", content: "Known memory." }],
        edges: [
          {
            sourceKey: "known",
            targetKey: "missing",
            relationship: "supports",
          },
        ],
      }),
    ).toThrow(/unknown keys/);
  });

  test("rejects benchmark fixture keys that collapse to the same graph id", () => {
    expect(() =>
      importBenchmarkFixture({
        version: 1,
        memories: [
          { key: "Maya Review", content: "Known memory." },
          { key: "maya-review", content: "Duplicate slug." },
        ],
      }),
    ).toThrow(/duplicate ids/);
  });

  test("supports tri-memory procedure type, bi-temporal asOf, and reinforcement telemetry", () => {
    expect(MEMORY_TYPES).toContain("procedure");
    expect(MemoryTypeSchema.parse("procedure")).toBe("procedure");
    expect(
      CreateMemorySchema.parse({
        content: "Verify D1 migration ordering before running remote apply.",
        type: "procedure",
      }).type,
    ).toBe("procedure");

    const asOf = "2026-06-15T12:00:00.000Z";
    expect(SearchSchema.parse({ q: "Atlas", asOf }).asOf).toBe(asOf);
    expect(ContextSchema.parse({ q: "Atlas", asOf }).asOf).toBe(asOf);
    expect(MemoryFeedbackSchema.parse({ helpful: true, weight: 0.3 })).toEqual({
      helpful: true,
      weight: 0.3,
    });

    const parsedRecord = MemoryRecordSchema.parse({
      id: "mem_1",
      content: "Run checks before shipping.",
      source: "api",
      tags: ["ops"],
      metadata: {},
      type: "procedure",
      status: "active",
      isLatest: true,
      confidence: 0.9,
      importance: 0.85,
      validFrom: "2026-01-01T00:00:00.000Z",
      validUntil: "2026-12-31T00:00:00.000Z",
      supersededAt: "2026-06-01T00:00:00.000Z",
      accessCount: 4,
      lastAccessedAt: "2026-06-10T00:00:00.000Z",
      utilityQ: 0.91,
      entityIds: [],
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-06-10T00:00:00.000Z",
    });
    expect(parsedRecord.utilityQ).toBe(0.91);
    expect(parsedRecord.accessCount).toBe(4);
  });

  test("exports canonical relates_to and derived_from relationships plus dream schemas", () => {
    expect(GRAPH_RELATIONSHIPS).toContain("relates_to");
    expect(GRAPH_RELATIONSHIPS).toContain("derived_from");
    expect(normalizeGraphRelationship("Relates To")).toBe("relates_to");
    expect(normalizeGraphRelationship("derived-from")).toBe("derived_from");

    expect(DreamAnalyzeRequestSchema.parse({})).toEqual({
      useAi: false,
      maxMemories: 100,
      maxProposals: 25,
      nonDestructive: false,
    });
    expect(DreamAnalyzeRequestSchema.parse({ lens: "work" })).toMatchObject({
      lens: "work",
      nonDestructive: true,
    });
    for (const refused of [
      { lens: "work", nonDestructive: false },
      { lens: "Not a lens" },
      { lens: "" },
    ]) {
      expect(DreamAnalyzeRequestSchema.safeParse(refused).success).toBe(false);
    }
    expect(DreamApplyRequestSchema.parse({})).toEqual({});

    const runId = createDreamRunId();
    const proposalId = createDreamProposalId();
    const now = "2026-06-15T12:00:00.000Z";
    const run = DreamRunSchema.parse({
      id: runId,
      status: "pending",
      useAi: false,
      aiUsed: false,
      analyzedMemoryCount: 2,
      proposals: [
        {
          id: proposalId,
          runId,
          kind: "link_memories",
          status: "pending",
          origin: "deterministic",
          confidence: 0.85,
          summary: "Link related memories.",
          payload: {
            sourceId: "mem_1",
            targetId: "mem_2",
            relationship: "relates_to",
            weight: 0.8,
            rationale: "Shared domain tags.",
          },
          createdAt: now,
        },
      ],
      summary: { total: 1, pending: 1, applied: 0, rejected: 0, reverted: 0 },
      createdAt: now,
    });
    expect(run.id).toMatch(/^dream_/);
    expect(run.proposals[0]?.id).toMatch(/^dprop_/);
  });

  test("validates SearchTuningSchema, SearchBreakdownSchema, and SearchSchema tuning/explain bounds", () => {
    const validTuning = SearchTuningSchema.parse({
      semanticWeight: 0.7,
      keywordWeight: 0.4,
      graphWeight: 0.3,
      hopDepth: 3,
      decayModel: "act_r",
      decayHalfLifeDays: 60,
    });
    expect(validTuning.hopDepth).toBe(3);

    expect(SearchTuningSchema.safeParse({ hopDepth: 0 }).success).toBe(false);
    expect(SearchTuningSchema.safeParse({ hopDepth: 4 }).success).toBe(false);
    expect(SearchTuningSchema.safeParse({ decayModel: "linear" }).success).toBe(
      false,
    );
    expect(
      SearchTuningSchema.safeParse({ decayHalfLifeDays: 6 }).success,
    ).toBe(false);

    const parsedSearch = SearchSchema.parse({
      q: "bun test",
      explain: true,
      tuning: validTuning,
    });
    expect(parsedSearch.explain).toBe(true);
    expect(parsedSearch.tuning?.decayModel).toBe("act_r");

    const breakdown = SearchBreakdownSchema.parse({
      vector: 0.8,
      bm25: 0.5,
      ppr: 0.25,
      directRelevance: 0.75,
      relevance: 0.82,
      freshness: 0.9,
      activation: 0.85,
      utilityQ: 0.65,
      prior: 0.5,
    });
    expect(breakdown.utilityQ).toBe(0.65);
    expect(
      SearchBreakdownSchema.safeParse({ ...breakdown, vector: 1.2 }).success,
    ).toBe(false);

    expect(
      MemoryFeedbackSchema.safeParse({ helpful: true, weight: 0.04 }).success,
    ).toBe(false);
    expect(
      MemoryFeedbackSchema.safeParse({ helpful: false, weight: 0.5 }).success,
    ).toBe(true);
  });
});
