import { describe, expect, test } from "vitest";
import { importBenchmarkFixture } from "./benchmark";
import {
  classifyBrainRegion,
  getMemoryLabPreset,
  MEMORY_LAB_PRESETS,
} from "./memory-config";
import {
  CreateMemorySchema,
  isMetadataWithinByteLimit,
  MAX_METADATA_BYTES,
  normalizeGraphRelationship,
} from "./memory-schemas";
import {
  pluginWorkerScriptPrefix,
  sanitizePluginMetadata,
  toPluginMemorySnapshot,
  validatePluginEndpointUrl,
} from "./plugins";

describe("@openmemory/core hot-path invariants", () => {
  test("isMetadataWithinByteLimit enforces exact UTF-8 byte boundary with fast paths", () => {
    expect(isMetadataWithinByteLimit({})).toBe(true);
    expect(isMetadataWithinByteLimit({ note: "short ascii" })).toBe(true);

    // JSON overhead for {"a":""} is 8 bytes.
    const exactAscii = "a".repeat(MAX_METADATA_BYTES - 8);
    expect(isMetadataWithinByteLimit({ a: exactAscii })).toBe(true);
    expect(isMetadataWithinByteLimit({ a: `${exactAscii}b` })).toBe(false);

    // 3-byte UTF-8 char ('€'): 333_331 * 3 + 8 = 1_000_001 > 1_000_000 even though length < 1_000_000.
    expect(isMetadataWithinByteLimit({ a: "€".repeat(333_330) })).toBe(true);
    expect(isMetadataWithinByteLimit({ a: "€".repeat(333_331) })).toBe(false);

    expect(() =>
      CreateMemorySchema.parse({
        content: "hello",
        metadata: { a: "€".repeat(333_331) },
      }),
    ).toThrow(/metadata must be at most/);
  });

  test("uniqueTags and normalizeGraphRelationship preserve canonical fast paths and edge cases", () => {
    expect(CreateMemorySchema.parse({ content: "x", tags: [] }).tags).toEqual(
      [],
    );
    expect(
      CreateMemorySchema.parse({ content: "x", tags: [" solo "] }).tags,
    ).toEqual(["solo"]);
    expect(
      CreateMemorySchema.parse({ content: "x", tags: ["a", "b", "a"] }).tags,
    ).toEqual(["a", "b"]);

    expect(normalizeGraphRelationship("supports")).toBe("supports");
    expect(normalizeGraphRelationship("  Depends-On  ")).toBe("depends_on");
    expect(() => normalizeGraphRelationship("not_a_relation")).toThrow();
  });

  test("plugins snapshot, metadata sanitizer, URL guard, and cached worker prefix preserve invariants", async () => {
    const snap = toPluginMemorySnapshot({
      id: "mem_1",
      content: "hello",
      type: "decision",
    });
    expect(snap.type).toBe("decision");
    expect(snap.contentTruncated).toBe(false);

    const invalidTypeSnap = toPluginMemorySnapshot({
      content: "hello",
      type: "unknown_type",
    });
    expect(invalidTypeSnap.type).toBeUndefined();

    const sanitized = sanitizePluginMetadata(
      JSON.parse(
        '{"good":"ok","utf8":"héllo €","nested":{"nope":true},"__proto__":"bad"}',
      ) as Record<string, unknown>,
    );
    expect(sanitized.metadata).toEqual({ good: "ok", utf8: "héllo €" });
    expect(sanitized.truncated).toBe(true);

    expect(
      validatePluginEndpointUrl("https://hooks.example.com/memory").ok,
    ).toBe(true);
    expect(
      validatePluginEndpointUrl("https://hooks.example.com:8443/memory").ok,
    ).toBe(true);
    expect(
      validatePluginEndpointUrl("https://hooks.example.com:9000/memory"),
    ).toEqual({ ok: false, reason: "url_port_forbidden" });
    expect(validatePluginEndpointUrl("https://[::1]/hook")).toEqual({
      ok: false,
      reason: "url_private_address",
    });
    expect(
      validatePluginEndpointUrl("http://[::1]:8787/hook", {
        allowLocalhost: true,
      }).ok,
    ).toBe(true);
    expect(
      validatePluginEndpointUrl("https://[64:ff9b::10.0.0.1]/hook"),
    ).toEqual({ ok: false, reason: "url_private_address" });

    const first = await pluginWorkerScriptPrefix("tenant-alpha");
    const second = await pluginWorkerScriptPrefix("tenant-alpha");
    expect(first).toBe(second);
    expect(first).toMatch(/^omp-[0-9a-f]{16}-$/);
    expect(await pluginWorkerScriptPrefix("tenant-beta")).not.toBe(first);
  });

  test("getMemoryLabPreset returns isolated mutable clones and classifyBrainRegion handles fast & padded types", () => {
    const first = getMemoryLabPreset("coding");
    first.capture.defaultTags.push("mutated");
    first.capture.enabledTypes.push("episode");
    first.retrieval.hopDepth = 3;

    const second = getMemoryLabPreset("coding");
    expect(second.capture.defaultTags).toEqual(["architecture", "code"]);
    expect(second.retrieval.hopDepth).toBe(1);
    expect(MEMORY_LAB_PRESETS.coding.config.capture.defaultTags).toEqual([
      "architecture",
      "code",
    ]);

    expect(classifyBrainRegion("episode")).toBe("episodic");
    expect(classifyBrainRegion("decision")).toBe("procedural");
    expect(classifyBrainRegion("fact")).toBe("semantic");
    expect(classifyBrainRegion("  INSIGHT  ")).toBe("episodic");
    expect(classifyBrainRegion(" PREFERENCE ")).toBe("procedural");
  });

  test("importBenchmarkFixture handles string and object distractors identically without redundant parses", () => {
    const imported = importBenchmarkFixture({
      name: "perf-bench",
      importedAt: "2026-06-01T00:00:00.000Z",
      memories: [
        {
          key: "Target Key #1",
          content: "Primary target fact",
          tags: ["core"],
          type: "fact",
        },
      ],
      distractors: [
        "Plain string distractor",
        {
          key: "Obj Distractor",
          content: "Structured distractor",
          tags: ["noise"],
          type: "episode",
          confidence: 0.6,
          importance: 0.4,
        },
      ],
      cases: [{ query: "primary target", targetKey: "Target Key #1" }],
      edges: [
        {
          sourceKey: "Target Key #1",
          targetKey: "Obj Distractor",
          relationship: "relates_to",
        },
      ],
    });
    expect(imported.graphExport.memories).toHaveLength(3);
    expect(imported.graphExport.memories[1]?.id).toBe(
      "mem_benchmark_distractor_1",
    );
    expect(imported.graphExport.memories[1]?.tags).toEqual(["distractor"]);
    expect(imported.graphExport.memories[2]?.id).toBe(
      "mem_benchmark_obj_distractor",
    );
    expect(imported.graphExport.memories[2]?.confidence).toBe(0.6);
    expect(imported.graphExport.edges).toHaveLength(1);
  });
});
