import { describe, expect, test } from "vitest";
import {
  clampMemoryLists,
  enrichMemoryInput,
  entityId,
  extractMemorySignals,
  MEMORY_ENTITY_LIMIT,
  MEMORY_TAG_LIMIT,
  mergeCapped,
  mergeUnique,
} from "../src/memory-signals";

describe("memory signal extraction", () => {
  test("normalizes entity ids for graph linking", () => {
    expect(entityId(" Graph Indexing / OpenMemory ")).toBe(
      "graph-indexing-openmemory",
    );
  });

  test("extracts titlecase entities, acronyms, hashtags, and domain tags", () => {
    const signals = extractMemorySignals(
      "Boris maintains Graph Indexing for RAG and OAuth in Cloudflare. #Architecture",
    );

    expect(signals.entityIds).toEqual(
      expect.arrayContaining(["boris", "graph-indexing", "rag"]),
    );
    expect(signals.entityIds).not.toContain("architecture");
    expect(signals.tags).toEqual(
      expect.arrayContaining(["architecture", "cloudflare", "rag", "oauth"]),
    );
  });

  test("does not treat common sentence starters as entities", () => {
    const signals = extractMemorySignals(
      "The Graph Indexing pipeline updates recall.",
    );

    expect(signals.entityIds).not.toContain("the");
    expect(signals.entityIds).toContain("graph-indexing");
  });

  test("extracts deterministic relationship candidates", () => {
    const signals = extractMemorySignals(
      "Graph Indexing depends on RAG. Vectorize supports Graph Indexing.",
    );

    expect(signals.relationships).toContainEqual(
      expect.objectContaining({
        sourceEntityId: "graph-indexing",
        targetEntityId: "rag",
        relationship: "depends_on",
      }),
    );
    expect(signals.relationships).toContainEqual(
      expect.objectContaining({
        sourceEntityId: "vectorize",
        targetEntityId: "graph-indexing",
        relationship: "supports",
      }),
    );
  });

  test("merges unique values while preserving first occurrence order", () => {
    expect(mergeUnique([" graph ", "rag", "graph", "", "mcp"])).toEqual([
      "graph",
      "rag",
      "mcp",
    ]);
  });

  test("keeps omitted tags undefined while preserving extracted tags for merge", () => {
    const enriched = enrichMemoryInput(
      { content: "Graph Indexing supports RAG recall." },
      { preserveOmittedTags: true },
    );

    expect(enriched.tags).toBeUndefined();
    const metadata = enriched.metadata as Record<string, unknown>;
    const extraction = metadata.extraction as Record<string, unknown>;
    expect(extraction.tags).toEqual(expect.arrayContaining(["graph", "rag"]));
  });

  test("enriches input without overwriting explicit tags, entities, or metadata", () => {
    const enriched = enrichMemoryInput({
      content: "Graph Indexing supports RAG recall.",
      tags: ["manual"],
      entityIds: ["custom-entity"],
      metadata: { sourceId: "doc-1" },
    });

    expect(enriched.tags).toEqual(
      expect.arrayContaining(["manual", "graph", "rag"]),
    );
    expect(enriched.entityIds).toEqual(
      expect.arrayContaining(["custom-entity", "graph-indexing", "rag"]),
    );
    const metadata = enriched.metadata as Record<string, unknown>;
    expect(metadata.sourceId).toBe("doc-1");
    const extraction = metadata.extraction as Record<string, unknown>;
    expect(extraction).toMatchObject({
      strategy: "deterministic-v1",
    });
  });
});

describe("tag normalization", () => {
  test("dedupes case variants while preserving the first spelling", () => {
    expect(mergeUnique([" Graph ", "graph", "GRAPH", "rag", "RAG"])).toEqual([
      "Graph",
      "rag",
    ]);
  });

  test("caller and extracted tags differing only by case become one tag", () => {
    const enriched = enrichMemoryInput({
      content: "Graph indexing uses #graph and RAG.",
      tags: ["Graph", "RAG"],
    });
    expect(enriched.tags).toEqual(expect.arrayContaining(["Graph", "RAG"]));
    expect(enriched.tags).not.toContain("graph");
    expect(enriched.tags).not.toContain("rag");
    expect(new Set(enriched.tags?.map((tag) => tag.toLowerCase())).size).toBe(
      enriched.tags?.length,
    );
  });

  test("handles empty content and punctuation-only entityId gracefully", () => {
    expect(entityId(" --- /// !!! ")).toBe("");
    expect(enrichMemoryInput({ content: "" })).toEqual({ content: "" });
    expect(enrichMemoryInput({ content: "   ", tags: ["keep"] })).toEqual({
      content: "   ",
      tags: ["keep"],
    });
  });

  test("mergeCapped and clampMemoryLists enforce tag and entity limits", () => {
    expect(mergeCapped(["MCP", "rag"], ["mcp", "graph", "api"], 3)).toEqual([
      "MCP",
      "rag",
      "graph",
    ]);

    const clamped = clampMemoryLists({
      id: "mem_1",
      tags: Array.from({ length: 60 }, (_, i) => `t${i}`),
      entityIds: Array.from({ length: 60 }, (_, i) => `e${i}`),
    });
    expect(clamped.tags).toHaveLength(MEMORY_TAG_LIMIT);
    expect(clamped.entityIds).toHaveLength(MEMORY_ENTITY_LIMIT);
    expect(clamped.id).toBe("mem_1");
  });

  test("extracts all seven relationship kinds and skips cleanly when no relationship verb is present", () => {
    const noRel = extractMemorySignals(
      "Alice reviewed Cloudflare API documentation yesterday.",
    );
    expect(noRel.relationships).toEqual([]);
    expect(noRel.tags).toEqual(expect.arrayContaining(["cloudflare", "api"]));

    const allKinds = extractMemorySignals(
      [
        "Alpha requires Beta.",
        "Beta enables Gamma.",
        "Gamma prevents Delta.",
        "Delta supersedes Epsilon.",
        "Epsilon builds on Zeta.",
        "Zeta calls Eta.",
        "Eta optimizes Theta.",
      ].join(" "),
    );
    expect(allKinds.relationships.map((rel) => rel.relationship).sort()).toEqual(
      [
        "blocks",
        "depends_on",
        "extends",
        "improves",
        "replaces",
        "supports",
        "uses",
      ],
    );
  });
});
