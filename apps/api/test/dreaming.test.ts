import {
  createDreamProposalId,
  createDreamRunId,
  DreamRunSchema,
  GRAPH_RELATIONSHIPS,
  type MemoryRecord,
  PLAN_LIMITS,
} from "@openmemory/core";
import { describe, expect, test, vi } from "vitest";
import type { Env } from "../src/env";
import {
  analyzeDreamGraph,
  DREAM_AI_MODEL,
  MAX_DREAM_AI_MEMORIES,
  runDeterministicDreamPass,
  runWorkersAiDreamPass,
  summarizeDreamProposals,
} from "../src/dreaming";
import { createAndIndexMemory } from "../src/memory-lifecycle";
import {
  autoLinkSemanticNeighbors,
  semanticTenantPartition,
} from "../src/semantic-index";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class MockDurableObject {
    protected ctx: unknown;
    protected env: unknown;
    constructor(ctx: unknown, env: unknown) {
      this.ctx = ctx;
      this.env = env;
    }
  },
}));

const { MemoryGraph } = await import("../src/memory-graph");

type SqlDriver = {
  exec(sql: string): void;
  all<T>(sql: string, bindings: unknown[]): T[];
  run(sql: string, bindings: unknown[]): void;
};

type BunSqliteModule = {
  Database: new (path: string) => {
    exec(sql: string): void;
    query(sql: string): {
      all(...bindings: unknown[]): unknown[];
      run(...bindings: unknown[]): void;
    };
  };
};

type NodeSqliteModule = {
  DatabaseSync: new (path: string) => {
    exec(sql: string): void;
    prepare(sql: string): {
      all(...bindings: unknown[]): unknown[];
      run(...bindings: unknown[]): void;
    };
  };
};

async function createSqliteDriver(): Promise<SqlDriver> {
  const bunModuleName = "bun:sqlite";
  try {
    const bunSqlite = (await import(bunModuleName)) as BunSqliteModule;
    const db = new bunSqlite.Database(":memory:");
    return {
      exec: (sql) => db.exec(sql),
      all: <T>(sql: string, bindings: unknown[]) =>
        db.query(sql).all(...bindings) as T[],
      run: (sql, bindings) => {
        db.query(sql).run(...bindings);
      },
    };
  } catch {
    const nodeModuleName = "node:sqlite";
    const nodeSqlite = (await import(nodeModuleName)) as NodeSqliteModule;
    const db = new nodeSqlite.DatabaseSync(":memory:");
    return {
      exec: (sql) => db.exec(sql),
      all: <T>(sql: string, bindings: unknown[]) =>
        db.prepare(sql).all(...bindings) as T[],
      run: (sql, bindings) => {
        db.prepare(sql).run(...bindings);
      },
    };
  }
}

async function createLocalMemoryGraph() {
  const driver = await createSqliteDriver();
  const sqlApi = {
    exec<T = Record<string, unknown>>(query: string, ...bindings: unknown[]) {
      const trimmed = query.trim();
      const lower = trimmed.toLowerCase();
      if (
        bindings.length === 0 &&
        !lower.startsWith("select") &&
        !lower.startsWith("pragma") &&
        !lower.startsWith("with")
      ) {
        driver.exec(trimmed);
        return { toArray: () => [] as T[] };
      }
      if (
        lower.startsWith("select") ||
        lower.startsWith("pragma") ||
        lower.startsWith("with")
      ) {
        const rows = driver.all<T>(trimmed, bindings);
        return { toArray: () => rows };
      }
      driver.run(trimmed, bindings);
      return { toArray: () => [] as T[] };
    },
  };

  let initPromise: Promise<void> = Promise.resolve();
  const ctx = {
    blockConcurrencyWhile(fn: () => Promise<void>) {
      initPromise = fn();
      return initPromise;
    },
    storage: {
      sql: sqlApi,
      transactionSync<T>(closure: () => T): T {
        driver.exec("begin immediate");
        try {
          const result = closure();
          driver.exec("commit");
          return result;
        } catch (error) {
          driver.exec("rollback");
          throw error;
        }
      },
    },
  };

  const graph = new MemoryGraph(ctx as never, {});
  await initPromise;
  return { graph, sql: sqlApi };
}

function makeMemory(
  id: string,
  content: string,
  overrides: Partial<MemoryRecord> = {},
): MemoryRecord {
  const timestamp = overrides.createdAt ?? "2026-06-01T10:00:00.000Z";
  return {
    id,
    content,
    source: "api",
    tags: [],
    metadata: {},
    type: "fact",
    status: "active",
    isLatest: true,
    confidence: 0.85,
    importance: 0.6,
    entityIds: [],
    createdAt: timestamp,
    updatedAt: overrides.updatedAt ?? timestamp,
    ...overrides,
  };
}

describe("zero-LLM semantic auto-linking", () => {
  test("filters by score threshold, self-id, active/latest status, existing edges, and caps at 3 relates_to links", async () => {
    const { graph } = await createLocalMemoryGraph();
    const target = await graph.createMemory({
      content: "Cloudflare Durable Object SQLite stores the tenant graph.",
      tags: ["cloudflare"],
    });
    const neighborA = await graph.createMemory({
      content: "Per-tenant Durable Object SQLite isolates memory shards.",
      tags: ["sqlite"],
    });
    const neighborB = await graph.createMemory({
      content: "Vectorize indexes active memory embeddings per tenant.",
      tags: ["vectorize"],
    });
    const neighborC = await graph.createMemory({
      content: "Workers AI produces dense embeddings for semantic recall.",
      tags: ["workers-ai"],
    });
    const neighborD = await graph.createMemory({
      content: "Extra fourth match should be capped at 3 links.",
      tags: ["extra"],
    });
    const existingLinked = await graph.createMemory({
      content: "Already linked neighbor should not receive duplicate edge.",
      tags: ["linked"],
    });
    const forgottenNeighbor = await graph.createMemory({
      content: "Forgotten memory must never be auto-linked.",
      tags: ["forgotten"],
    });
    await graph.forgetMemory(forgottenNeighbor.id, { reason: "test" });
    await graph.addEdge({
      sourceId: existingLinked.id,
      targetId: target.id,
      relationship: "supports",
      metadata: {},
    });

    const vectorQuery = vi.fn(async () => ({
      matches: [
        { score: 0.99, metadata: { memoryId: target.id } }, // self - ignored
        { score: 0.97, metadata: { memoryId: existingLinked.id } }, // existing edge - ignored
        { score: 0.96, metadata: { memoryId: forgottenNeighbor.id } }, // forgotten - ignored
        { score: 0.98, metadata: { memoryId: neighborA.id } }, // kept (clamped to 0.95)
        { score: 0.86, metadata: { memoryId: neighborB.id } }, // kept
        { score: 0.78, metadata: { memoryId: neighborC.id } }, // kept (boundary 0.78)
        { score: 0.81, metadata: { memoryId: neighborD.id } }, // kept over 0.78, pushes C to 4th -> capped at 3!
        { score: 0.779, metadata: { memoryId: "mem_below_threshold" } }, // below 0.78 - ignored
      ],
    }));

    const env = {
      EMBEDDING_MODEL: "@cf/test/embed",
      MEMORY_VECTORS: {
        query: vectorQuery,
      },
    } as unknown as Env;

    const createdEdges = await autoLinkSemanticNeighbors(
      env,
      "tenant-autolink",
      graph,
      target,
      [0.2, 0.4, 0.8],
      { generation: 0 },
    );

    expect(vectorQuery).toHaveBeenCalledWith([0.2, 0.4, 0.8], {
      topK: 6,
      filter: { tenantId: semanticTenantPartition("tenant-autolink", 0) },
      returnMetadata: "all",
    });
    expect(createdEdges).toHaveLength(3);
    expect(createdEdges.map((edge) => edge.targetId)).toEqual([
      neighborA.id,
      neighborB.id,
      neighborD.id,
    ]);
    expect(createdEdges[0]).toMatchObject({
      sourceId: target.id,
      targetId: neighborA.id,
      relationship: "relates_to",
      weight: 0.95,
      metadata: expect.objectContaining({
        origin: "semantic_autolink",
        cosineScore: 0.98,
      }),
    });
    expect(createdEdges[1]).toMatchObject({
      relationship: "relates_to",
      weight: 0.86,
      metadata: expect.objectContaining({
        origin: "semantic_autolink",
        cosineScore: 0.86,
      }),
    });
  });

  test("reuses embedding from indexMemory with zero extra AI calls and never fails writes when Vectorize query throws", async () => {
    const { graph } = await createLocalMemoryGraph();
    const existing = await graph.createMemory({
      content: "Release checklist uses canary verification.",
      tags: ["release"],
    });

    const aiRun = vi.fn(async () => ({ data: [[0.5, 0.5, 0.5]] }));
    const vectorUpsert = vi.fn(async () => {});
    const vectorQuery = vi
      .fn()
      .mockResolvedValueOnce({
        matches: [{ score: 0.84, metadata: { memoryId: existing.id } }],
      })
      .mockRejectedValueOnce(new Error("vectorize temporarily unavailable"));

    const env = {
      EMBEDDING_MODEL: "@cf/test/embed",
      MEMORY_GRAPHS: {
        idFromName: () => "tenant-id",
        get: () => graph,
      },
      AI: { run: aiRun },
      MEMORY_VECTORS: {
        upsert: vectorUpsert,
        query: vectorQuery,
      },
    } as unknown as Env;

    const first = await createAndIndexMemory({
      env,
      tenantId: "tenant-1",
      graph,
      input: {
        content: "Deployment protocol verifies canary health metrics.",
        tags: ["deploy"],
      },
      plan: "pro",
      limits: PLAN_LIMITS.pro,
    });

    // Exactly 1 Workers AI embedding call — auto-link reused the computed embedding
    expect(aiRun).toHaveBeenCalledTimes(1);
    expect(
      first.edges.some(
        (edge) =>
          edge.relationship === "relates_to" &&
          edge.targetId === existing.id &&
          (edge.metadata as Record<string, unknown>).origin ===
            "semantic_autolink",
      ),
    ).toBe(true);

    // Second write: Vectorize query throws, but memory creation succeeds cleanly
    const second = await createAndIndexMemory({
      env,
      tenantId: "tenant-1",
      graph,
      input: {
        content: "Rollback procedure restores prior worker bundle.",
        tags: ["rollback"],
      },
      plan: "pro",
      limits: PLAN_LIMITS.pro,
    });

    expect(aiRun).toHaveBeenCalledTimes(2);
    expect(second.memory.id).toMatch(/^mem_/);
    expect(await graph.getMemory(second.memory.id)).toBeDefined();
  });
});

describe("deterministic dreaming pass", () => {
  test("proposes merge_duplicate, supersede_outdated, distill_procedure, and link_memories", () => {
    const runId = createDreamRunId();
    const memories: MemoryRecord[] = [
      // Duplicate pair (high Jaccard >= 0.72)
      makeMemory(
        "mem_dup_old",
        "Deploy pipeline runs typecheck and vitest before Wrangler publish",
        {
          tags: ["deploy"],
          entityIds: ["wrangler"],
          createdAt: "2026-05-01T00:00:00.000Z",
        },
      ),
      makeMemory(
        "mem_dup_new",
        "Deploy pipeline runs typecheck and vitest before Wrangler publish in production",
        {
          tags: ["deploy", "ci"],
          entityIds: ["wrangler", "vitest"],
          createdAt: "2026-06-10T00:00:00.000Z",
        },
      ),
      // Outdated vs newer with conflicting polarity + replacement wording
      makeMemory(
        "mem_cache_old",
        "Billing service uses Redis cluster for session tokens.",
        {
          type: "decision",
          tags: ["billing", "cache"],
          entityIds: ["billing-service"],
          createdAt: "2026-01-15T00:00:00.000Z",
        },
      ),
      makeMemory(
        "mem_cache_new",
        "Billing service no longer uses Redis cluster and switched to Durable Object SQLite for session tokens.",
        {
          type: "decision",
          tags: ["billing", "cache"],
          entityIds: ["billing-service"],
          createdAt: "2026-06-12T00:00:00.000Z",
        },
      ),
      // Cluster of 3 related episodes -> distill_procedure
      makeMemory(
        "mem_ep_1",
        "Incident drill: captured D1 Time Travel bookmark before schema migration.",
        {
          type: "episode",
          tags: ["d1-migrations", "runbook"],
          entityIds: ["d1"],
          createdAt: "2026-06-01T09:00:00.000Z",
        },
      ),
      makeMemory(
        "mem_ep_2",
        "Incident drill: verified drizzle migration ordering in local D1 before remote apply.",
        {
          type: "episode",
          tags: ["d1-migrations", "runbook"],
          entityIds: ["d1"],
          createdAt: "2026-06-05T09:00:00.000Z",
        },
      ),
      makeMemory(
        "mem_ep_3",
        "Incident drill: validated post-migration health check against D1 auth tables.",
        {
          type: "episode",
          tags: ["d1-migrations", "runbook"],
          entityIds: ["d1"],
          createdAt: "2026-06-09T09:00:00.000Z",
        },
      ),
      // Unlinked pair sharing >= 2 domain signals -> link_memories
      makeMemory(
        "mem_weave_a",
        "OAuth token exchange requires PKCE verification and redirect allowlists.",
        {
          type: "fact",
          tags: ["oauth", "security"],
          entityIds: ["oauth-provider"],
          createdAt: "2026-06-02T00:00:00.000Z",
        },
      ),
      makeMemory(
        "mem_weave_b",
        "MCP client registration enforces strict PKCE verification and redirect allowlists.",
        {
          type: "decision",
          tags: ["oauth", "security"],
          entityIds: ["oauth-provider"],
          createdAt: "2026-06-03T00:00:00.000Z",
        },
      ),
    ];

    const proposals = runDeterministicDreamPass(memories, [], {
      runId,
      maxProposals: 30,
    });

    const mergeProposal = proposals.find(
      (proposal) => proposal.kind === "merge_duplicate",
    );
    expect(mergeProposal).toBeDefined();
    expect(mergeProposal?.payload).toMatchObject({
      keepId: "mem_dup_new",
      duplicateId: "mem_dup_old",
    });
    if (mergeProposal?.kind === "merge_duplicate") {
      expect(mergeProposal.payload.mergedTags).toEqual(
        expect.arrayContaining(["deploy", "ci"]),
      );
      expect(mergeProposal.payload.mergedEntityIds).toEqual(
        expect.arrayContaining(["wrangler", "vitest"]),
      );
    }

    const supersedeProposal = proposals.find(
      (proposal) => proposal.kind === "supersede_outdated",
    );
    expect(supersedeProposal).toBeDefined();
    expect(supersedeProposal?.payload).toMatchObject({
      newerId: "mem_cache_new",
      outdatedId: "mem_cache_old",
    });

    const distillProposal = proposals.find(
      (proposal) => proposal.kind === "distill_procedure",
    );
    expect(distillProposal).toBeDefined();
    if (distillProposal?.kind === "distill_procedure") {
      expect(distillProposal.payload.sourceIds).toEqual(
        expect.arrayContaining(["mem_ep_1", "mem_ep_2", "mem_ep_3"]),
      );
      expect(distillProposal.payload.content).toContain("Procedure");
    }

    const linkProposal = proposals.find(
      (proposal) =>
        proposal.kind === "link_memories" &&
        ((proposal.payload.sourceId === "mem_weave_a" &&
          proposal.payload.targetId === "mem_weave_b") ||
          (proposal.payload.sourceId === "mem_weave_b" &&
            proposal.payload.targetId === "mem_weave_a")),
    );
    expect(linkProposal).toBeDefined();
    if (linkProposal?.kind === "link_memories") {
      expect(GRAPH_RELATIONSHIPS).toContain(linkProposal.payload.relationship);
    }
  });
});

describe("Workers AI dreaming pass validation & resilience", () => {
  test("validates proposals strictly, drops hallucinated memory IDs and invalid relationships, and caps prompt context at 24 memories", async () => {
    const memories = Array.from({ length: 30 }, (_, index) =>
      makeMemory(
        `mem_${index + 1}`,
        `Operational note ${index + 1} covering subsystem ${index % 5}.`,
        {
          tags: [`sub-${index % 5}`],
          createdAt: new Date(Date.UTC(2026, 5, 1, 0, index)).toISOString(),
        },
      ),
    );

    // Newest 24 memories are mem_7..mem_30
    const aiRun = vi.fn(async (_model: string, input: { prompt: string }) => {
      const promptMemoryLines = input.prompt
        .split("\n")
        .filter((line) => line.startsWith("- id=mem_"));
      expect(promptMemoryLines.length).toBeLessThanOrEqual(
        MAX_DREAM_AI_MEMORIES,
      );

      return {
        response: JSON.stringify({
          proposals: [
            // Valid link_memories
            {
              kind: "link_memories",
              confidence: 0.88,
              payload: {
                sourceId: "mem_30",
                targetId: "mem_29",
                relationship: "supports",
                weight: 0.8,
                rationale: "Grounded valid link.",
              },
            },
            // Hallucinated memory ID -> MUST be dropped
            {
              kind: "link_memories",
              payload: {
                sourceId: "mem_30",
                targetId: "mem_hallucinated_999",
                relationship: "relates_to",
                rationale: "Invented target id.",
              },
            },
            // Invalid relationship -> MUST be dropped
            {
              kind: "link_memories",
              payload: {
                sourceId: "mem_30",
                targetId: "mem_28",
                relationship: "totally_made_up_edge",
                rationale: "Invalid relationship.",
              },
            },
            // Distill with hallucinated sourceId -> MUST be dropped
            {
              kind: "distill_procedure",
              payload: {
                sourceIds: ["mem_30", "mem_does_not_exist"],
                content: "Fake procedure from hallucinated source.",
                rationale: "Bad provenance.",
              },
            },
            // Valid distill_procedure
            {
              kind: "distill_procedure",
              payload: {
                sourceIds: ["mem_30", "mem_25"],
                content:
                  "Standard procedure for subsystem verification and deployment.",
                tags: ["ops"],
                rationale: "Grounded in two active memories.",
              },
            },
          ],
        }),
      };
    });

    const env = {
      EMBEDDING_MODEL: "@cf/test/embed",
      AI: { run: aiRun },
    } as unknown as Env;

    const result = await runWorkersAiDreamPass(env, memories, [], {
      runId: createDreamRunId(),
    });

    expect(aiRun).toHaveBeenCalledWith(
      DREAM_AI_MODEL,
      expect.objectContaining({ max_tokens: 900 }),
    );
    expect(result.aiUsed).toBe(true);
    expect(result.aiModel).toBe(DREAM_AI_MODEL);
    expect(result.droppedProposals).toBe(3);
    expect(result.proposals).toHaveLength(2);
    expect(result.proposals.map((proposal) => proposal.kind)).toEqual([
      "link_memories",
      "distill_procedure",
    ]);
    expect(
      result.proposals.every((proposal) => proposal.origin === "workers_ai"),
    ).toBe(true);
  });

  test("falls back cleanly to deterministic proposals on Workers AI timeout", async () => {
    const { graph } = await createLocalMemoryGraph();
    await graph.createMemory({
      content:
        "Cloudflare Worker deploys use Wrangler with strict verification checks.",
      tags: ["deploy", "cloudflare"],
      entityIds: ["cloudflare-worker", "wrangler"],
    });
    await graph.createMemory({
      content:
        "Cloudflare Worker deploys use Wrangler with strict verification checks today.",
      tags: ["deploy", "ci"],
      entityIds: ["cloudflare-worker", "wrangler"],
    });

    const hangingAi = vi.fn(
      () =>
        new Promise((resolve) => {
          setTimeout(() => resolve({ response: "{}" }), 5_000);
        }),
    );

    const env = {
      EMBEDDING_MODEL: "@cf/test/embed",
      AI: { run: hangingAi },
    } as unknown as Env;

    const run = await analyzeDreamGraph({
      env,
      graph,
      plan: "pro",
      request: { useAi: true },
      aiTimeoutMs: 25,
    });

    expect(run.useAi).toBe(true);
    expect(run.aiUsed).toBe(false);
    expect(run.aiFallbackReason).toBe("timeout");
    expect(run.proposals.length).toBeGreaterThan(0);
    expect(run.proposals[0]?.kind).toBe("merge_duplicate");
  });
});

describe("reversible dream journal apply -> revert round-trip", () => {
  test("atomically applies all four proposal kinds and reverts back to exact prior graph state", async () => {
    const { graph } = await createLocalMemoryGraph();

    const keep = await graph.createMemory({
      content: "Always run bun verify before deploying OpenMemory API.",
      tags: ["deploy"],
      entityIds: ["openmemory-api"],
      type: "fact",
    });
    const duplicate = await graph.createMemory({
      content: "Always run bun verify before deploying OpenMemory API!",
      tags: ["ci"],
      entityIds: ["bun"],
      type: "fact",
    });
    const outdated = await graph.createMemory({
      content: "Auth tokens are stored in temporary memory cache.",
      tags: ["auth"],
      entityIds: ["auth-tokens"],
      type: "decision",
    });
    const newer = await graph.createMemory({
      content: "Auth tokens are persisted in D1 via Better Auth.",
      tags: ["auth"],
      entityIds: ["auth-tokens"],
      type: "decision",
    });
    const ep1 = await graph.createMemory({
      content: "Deploy step 1: check D1 migration checksums.",
      tags: ["release"],
      type: "episode",
    });
    const ep2 = await graph.createMemory({
      content: "Deploy step 2: run local Wrangler integration tests.",
      tags: ["release"],
      type: "episode",
    });
    const ep3 = await graph.createMemory({
      content: "Deploy step 3: verify /health/ready after Worker rollout.",
      tags: ["release"],
      type: "episode",
    });

    const preMemories = await graph.listMemories(100, true);
    const preEdges = await graph.listEdges(100, 0, true);

    const runId = createDreamRunId();
    const now = new Date().toISOString();
    const proposals = [
      {
        id: createDreamProposalId(),
        runId,
        kind: "link_memories" as const,
        status: "pending" as const,
        origin: "deterministic" as const,
        confidence: 0.82,
        summary: "Link newer auth decision to deploy check.",
        payload: {
          sourceId: newer.id,
          targetId: keep.id,
          relationship: "relates_to" as const,
          weight: 0.75,
          rationale: "Related deployment & auth invariants.",
        },
        createdAt: now,
      },
      {
        id: createDreamProposalId(),
        runId,
        kind: "merge_duplicate" as const,
        status: "pending" as const,
        origin: "deterministic" as const,
        confidence: 0.95,
        summary: "Merge duplicate deploy memory.",
        payload: {
          keepId: keep.id,
          duplicateId: duplicate.id,
          mergedTags: ["deploy", "ci"],
          mergedEntityIds: ["openmemory-api", "bun"],
          similarity: 0.95,
          rationale: "Near-identical wording.",
        },
        createdAt: now,
      },
      {
        id: createDreamProposalId(),
        runId,
        kind: "supersede_outdated" as const,
        status: "pending" as const,
        origin: "deterministic" as const,
        confidence: 0.88,
        summary: "Supersede outdated auth decision.",
        payload: {
          newerId: newer.id,
          outdatedId: outdated.id,
          rationale: "Newer decision replaces legacy cache design.",
        },
        createdAt: now,
      },
      {
        id: createDreamProposalId(),
        runId,
        kind: "distill_procedure" as const,
        status: "pending" as const,
        origin: "deterministic" as const,
        confidence: 0.86,
        summary: "Distill release checklist procedure.",
        payload: {
          sourceIds: [ep1.id, ep2.id, ep3.id],
          content:
            "Procedure (release): Verify D1 migration checksums, run local Wrangler integration tests, and confirm /health/ready.",
          tags: ["release", "checklist"],
          importance: 0.88,
          confidence: 0.86,
          rationale: "Consolidated 3 release episodes.",
        },
        createdAt: now,
      },
    ];

    const saved = await graph.saveDreamRun(
      DreamRunSchema.parse({
        id: runId,
        status: "pending",
        useAi: false,
        aiUsed: false,
        analyzedMemoryCount: preMemories.length,
        proposals,
        summary: summarizeDreamProposals(proposals),
        createdAt: now,
      }),
    );
    expect(saved.status).toBe("pending");
    expect(saved.proposals).toHaveLength(4);

    // Apply all proposals atomically
    const applied = await graph.applyDreamRun(runId);
    expect(applied).toBeDefined();
    expect(applied?.run.status).toBe("applied");
    expect(applied?.appliedProposalIds).toHaveLength(4);
    expect(applied?.createdMemoryIds).toHaveLength(1);
    expect(applied?.supersededMemoryIds).toEqual(
      expect.arrayContaining([duplicate.id, outdated.id]),
    );

    const createdProcedureId = applied?.createdMemoryIds[0] ?? "";
    const createdProcedure = await graph.getMemory(createdProcedureId);
    expect(createdProcedure).toMatchObject({
      type: "procedure",
      status: "active",
      isLatest: true,
    });

    // Verify derived_from edges exist
    const procedureNeighbors = await graph.getNeighbors(createdProcedureId);
    expect(
      procedureNeighbors.filter((edge) => edge.relationship === "derived_from"),
    ).toHaveLength(3);

    // Verify duplicate & outdated were superseded, and keep gained merged tags
    const keepAfterApply = await graph.getMemory(keep.id);
    expect(keepAfterApply?.tags).toEqual(
      expect.arrayContaining(["deploy", "ci"]),
    );
    expect(keepAfterApply?.entityIds).toEqual(
      expect.arrayContaining(["openmemory-api", "bun"]),
    );

    const dupAfterApply = await graph.getMemory(duplicate.id);
    expect(dupAfterApply?.status).toBe("superseded");
    expect(dupAfterApply?.isLatest).toBe(false);
    expect(dupAfterApply?.supersededAt).toBeTruthy();
    expect(dupAfterApply?.validUntil).toBeTruthy();

    const outdatedAfterApply = await graph.getMemory(outdated.id);
    expect(outdatedAfterApply?.status).toBe("superseded");
    expect(outdatedAfterApply?.isLatest).toBe(false);

    // Verify distilled procedure is searchable via FTS5
    const procSearch = await graph.search({
      q: "D1 migration checksums Wrangler integration",
      limit: 5,
    });
    expect(procSearch.some((item) => item.id === createdProcedureId)).toBe(
      true,
    );

    // Now 1-click Undo -> revertDreamRun
    const reverted = await graph.revertDreamRun(runId);
    expect(reverted).toBeDefined();
    expect(reverted?.run.status).toBe("reverted");
    expect(reverted?.revertedProposalIds).toHaveLength(4);
    expect(reverted?.restoredMemoryIds).toEqual(
      expect.arrayContaining([duplicate.id, outdated.id]),
    );
    expect(reverted?.deletedMemoryIds).toEqual([createdProcedureId]);

    // Distilled procedure & its edges are completely gone
    expect(await graph.getMemory(createdProcedureId)).toBeUndefined();
    expect(await graph.getNeighbors(createdProcedureId)).toEqual([]);

    // Superseded memories are restored to active/isLatest=true with cleared supersededAt/validUntil
    const dupAfterRevert = await graph.getMemory(duplicate.id);
    expect(dupAfterRevert?.status).toBe("active");
    expect(dupAfterRevert?.isLatest).toBe(true);
    expect(dupAfterRevert?.supersededAt).toBeUndefined();
    expect(dupAfterRevert?.validUntil).toBeUndefined();

    const outdatedAfterRevert = await graph.getMemory(outdated.id);
    expect(outdatedAfterRevert?.status).toBe("active");
    expect(outdatedAfterRevert?.isLatest).toBe(true);
    expect(outdatedAfterRevert?.supersededAt).toBeUndefined();
    expect(outdatedAfterRevert?.validUntil).toBeUndefined();

    // Keep memory restored to exact original tags & entities
    const keepAfterRevert = await graph.getMemory(keep.id);
    expect(keepAfterRevert?.tags).toEqual(keep.tags);
    expect(keepAfterRevert?.entityIds).toEqual(keep.entityIds);

    // Exact graph edge & memory count restored
    const postMemories = await graph.listMemories(100, true);
    const postEdges = await graph.listEdges(100, 0, true);
    expect(postMemories.map((m) => m.id).sort()).toEqual(
      preMemories.map((m) => m.id).sort(),
    );
    expect(postEdges).toEqual(preEdges);

    // FTS5 stays synced: restored outdated memory is searchable, deleted procedure is not
    const postSearch = await graph.search({
      q: "temporary memory cache auth tokens",
      limit: 5,
    });
    expect(postSearch.some((item) => item.id === outdated.id)).toBe(true);
    expect(postSearch.some((item) => item.id === createdProcedureId)).toBe(
      false,
    );
  });
});
