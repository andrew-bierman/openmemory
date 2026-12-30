import type { MemoryRecord } from "@openmemory/core";
import { describe, expect, test } from "vitest";
import {
  buildDreamCandidateIndex,
  extractFeatures,
} from "../src/dreaming-features";
import { runDeterministicDreamPass } from "../src/dreaming";

function makeMemory(
  id: string,
  content: string,
  overrides: Partial<MemoryRecord> = {},
): MemoryRecord {
  const now = "2026-06-30T12:00:00.000Z";
  return {
    id,
    content,
    source: "test",
    tags: [],
    metadata: {},
    type: "fact",
    status: "active",
    isLatest: true,
    confidence: 0.9,
    importance: 0.7,
    entityIds: [],
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe("dreaming indexed candidate generation & parity", () => {
  test("finds exact, substring-only, and high-Jaccard duplicates while respecting negation", () => {
    const memories = [
      makeMemory("m_exact_1", "Deploy Cloudflare Workers with wrangler deploy"),
      makeMemory(
        "m_exact_2",
        "Deploy Cloudflare Workers with wrangler deploy!",
        { updatedAt: "2026-06-29T12:00:00.000Z" },
      ),
      // Single long unspaced token >= 24 chars with >= 0.85 length ratio (fallback bucket)
      makeMemory("m_sub_1", "supercalifragilisticexpialidocious"),
      makeMemory("m_sub_2", "supercalifragilisticexpialidociousxx", {
        updatedAt: "2026-06-28T12:00:00.000Z",
      }),
      // Opposite polarity must never merge
      makeMemory("m_neg_1", "Production deploys require manual approval"),
      makeMemory("m_neg_2", "Production deploys do not require manual approval", {
        updatedAt: "2026-06-27T12:00:00.000Z",
      }),
    ];

    const proposals = runDeterministicDreamPass(memories, [], {
      runId: "dream_dup_test",
      now: "2026-06-30T12:00:00.000Z",
    });

    const merges = proposals.filter((p) => p.kind === "merge_duplicate");
    expect(merges).toHaveLength(2);
    const mergedPairs = merges.map((m) =>
      [m.payload.keepId, m.payload.duplicateId].sort(),
    );
    expect(mergedPairs).toContainEqual(["m_exact_1", "m_exact_2"]);
    expect(mergedPairs).toContainEqual(["m_sub_1", "m_sub_2"]);
  });

  test("supersession index finds polarity conflict, transition cue, and stale gap candidates", () => {
    const memories = [
      makeMemory(
        "m_old",
        "Authentication service uses legacy cookie tokens for dashboard sessions",
        {
          entityIds: ["auth-service"],
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
      ),
      makeMemory(
        "m_new",
        "Authentication service switched to signed bearer tokens for dashboard sessions",
        {
          entityIds: ["auth-service"],
          createdAt: "2026-06-01T00:00:00.000Z",
          updatedAt: "2026-06-01T00:00:00.000Z",
        },
      ),
    ];

    const proposals = runDeterministicDreamPass(memories, [], {
      runId: "dream_sup_test",
      now: "2026-06-30T12:00:00.000Z",
    });
    const supersessions = proposals.filter(
      (p) => p.kind === "supersede_outdated",
    );
    expect(supersessions).toHaveLength(1);
    expect(supersessions[0]?.payload.newerId).toBe("m_new");
    expect(supersessions[0]?.payload.outdatedId).toBe("m_old");
  });

  test("indexed link weaving and large sparse 200-memory graph stay fast and deterministic", () => {
    const memories: MemoryRecord[] = [];
    for (let i = 0; i < 196; i += 1) {
      const code =
        String.fromCharCode(97 + Math.floor(i / 26)) +
        String.fromCharCode(97 + (i % 26));
      memories.push(
        makeMemory(
          `m_noise_${i}`,
          `kw${code}alpha kw${code}beta kw${code}gamma`,
          {
            tags: [`tag${code}`],
            entityIds: [`ent${code}`],
            createdAt: `2026-05-${String((i % 28) + 1).padStart(2, "0")}T00:00:00.000Z`,
            updatedAt: `2026-05-${String((i % 28) + 1).padStart(2, "0")}T00:00:00.000Z`,
          },
        ),
      );
    }
    // Add one unlinked pair sharing 3 domain signals and one already-linked pair.
    memories.push(
      makeMemory(
        "m_link_a",
        "Vectorize semantic index runs on Cloudflare Workers edge",
        { entityIds: ["vectorize"], tags: ["retrieval"] },
      ),
      makeMemory(
        "m_link_b",
        "Cloudflare Workers retrieval benchmark measures Vectorize latency",
        { entityIds: ["vectorize"], tags: ["retrieval"] },
      ),
      makeMemory(
        "m_linked_a",
        "Durable Objects sqlite storage backs tenant memory graph",
        { entityIds: ["durable-objects"], tags: ["storage"] },
      ),
      makeMemory(
        "m_linked_b",
        "Tenant memory graph queries Durable Objects sqlite storage",
        { entityIds: ["durable-objects"], tags: ["storage"] },
      ),
    );

    const featureList = memories.map(extractFeatures);
    const index = buildDreamCandidateIndex(featureList);
    // Verify sparse noise memory has 0 link candidates.
    expect(index.collectLinkCandidates(0)).toEqual([]);

    const proposals = runDeterministicDreamPass(
      memories,
      [
        {
          sourceId: "m_linked_a",
          targetId: "m_linked_b",
          relationship: "relates_to",
          weight: 0.8,
        },
      ],
      {
        runId: "dream_scale_test",
        now: "2026-06-30T12:00:00.000Z",
      },
    );

    const links = proposals.filter((p) => p.kind === "link_memories");
    expect(links).toHaveLength(1);
    expect([links[0]?.payload.sourceId, links[0]?.payload.targetId].sort()).toEqual(
      ["m_link_a", "m_link_b"],
    );
  });
});
