import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { parseColabPatch, runImportColabPatch } from "./colab-patch";

const TEST_CACHE_DIR = path.join(
  homedir(),
  ".cache",
  "openmemory-cli-colab-test",
);

afterEach(() => {
  rmSync(TEST_CACHE_DIR, { recursive: true, force: true });
});

describe("colab patch import", () => {
  const samplePatch = {
    version: 1,
    bulkEdgesPayload: {
      edges: [
        {
          sourceId: "mem_1",
          targetId: "mem_2",
          relationship: "relates_to",
          weight: 0.91,
          metadata: { origin: "colab_ml_latent" },
        },
      ],
    },
    reviewQueue: {
      mergeCandidates: [
        {
          sourceId: "mem_1",
          targetId: "mem_2",
          similarity: 0.94,
          kind: "merge_duplicate",
        },
      ],
      contradictionCandidates: [
        {
          sourceId: "mem_1",
          targetId: "mem_3",
          similarity: 0.81,
          kind: "contradiction_flag",
        },
      ],
    },
    tunedConfig: {
      version: 1,
      preset: "custom",
      retrieval: { semanticWeight: 0.5, keywordWeight: 0.25, graphWeight: 0.25 },
    },
  };

  test("parseColabPatch validates version and edges", () => {
    expect(() => parseColabPatch("{bad")).toThrow(/not valid JSON/);
    expect(() => parseColabPatch('{"version":2}')).toThrow(/version: 1/);
    const parsed = parseColabPatch(JSON.stringify(samplePatch));
    expect(parsed.bulkEdgesPayload.edges).toHaveLength(1);
  });

  test("runImportColabPatch applies edges, writes --out-config, and summarizes review queue", async () => {
    mkdirSync(TEST_CACHE_DIR, { recursive: true });
    const patchPath = path.join(TEST_CACHE_DIR, "patch.json");
    const outConfig = path.join(TEST_CACHE_DIR, "lab-config.json");
    writeFileSync(patchPath, JSON.stringify(samplePatch), "utf8");

    const sentBatches: unknown[] = [];
    const api = {
      async addGraphEdgesBulk(edges: unknown[]) {
        sentBatches.push(edges);
        return { added: edges.length, skippedMissing: 0 };
      },
    };

    const dry = await runImportColabPatch(api, patchPath, {
      dryRun: true,
      outConfig,
    });
    expect(sentBatches).toHaveLength(0);
    expect(dry.text).toContain("Dry run: 1 latent edge(s)");

    const applied = await runImportColabPatch(api, patchPath, { outConfig });
    expect(sentBatches).toHaveLength(1);
    expect(applied.data.added).toBe(1);
    expect(applied.text).toContain("Imported 1 latent edge(s)");
    expect(applied.text).toContain("[merge 0.94] mem_1 <-> mem_2");
    expect(applied.text).toContain("[contradiction 0.81] mem_1 <-> mem_3");
    expect(JSON.parse(readFileSync(outConfig, "utf8"))).toEqual(
      samplePatch.tunedConfig,
    );
  });

  test("chunks edges into 100-item batches and rejects missing files", async () => {
    mkdirSync(TEST_CACHE_DIR, { recursive: true });
    const patchPath = path.join(TEST_CACHE_DIR, "large-patch.json");
    const edges = Array.from({ length: 150 }, (_, index) => ({
      sourceId: `mem_${index}`,
      targetId: `mem_${index + 1}`,
      relationship: "relates_to",
    }));
    writeFileSync(
      patchPath,
      JSON.stringify({ version: 1, bulkEdgesPayload: { edges } }),
      "utf8",
    );

    const batchSizes: number[] = [];
    const api = {
      async addGraphEdgesBulk(batch: unknown[]) {
        batchSizes.push(batch.length);
        return { added: batch.length, skippedMissing: 0 };
      },
    };

    const res = await runImportColabPatch(api, patchPath);
    expect(batchSizes).toEqual([100, 50]);
    expect(res.data.added).toBe(150);

    await expect(
      runImportColabPatch(api, path.join(TEST_CACHE_DIR, "missing.json")),
    ).rejects.toThrow(/Cannot read Colab patch/);
  });
});
