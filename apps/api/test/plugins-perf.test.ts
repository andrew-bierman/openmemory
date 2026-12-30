import { describe, expect, test, vi } from "vitest";
import type { MemoryGraph, StoredPlugin } from "../src/memory-graph";
import {
  applyPluginLinks,
  applyRecallOutputs,
  buildSamplePayload,
  invokePluginHook,
  mergeRememberOutputs,
} from "../src/plugins";

function makePlugin(overrides: Partial<StoredPlugin> = {}): StoredPlugin {
  return {
    id: "plg_perf",
    name: "Perf Plugin",
    runtime: "webhook",
    endpointUrl: "https://plugins.example.com/hook",
    hooks: ["on_remember", "on_recall"],
    enabled: true,
    timeoutMs: 1_500,
    signingSecret: "whsec_perf_secret_1234567890",
    failureCount: 0,
    ...overrides,
  };
}

describe("modular plugin fast paths", () => {
  test("fails closed before signing when webhook URL is blocked or dispatcher is unconfigured", async () => {
    const signSpy = vi.spyOn(crypto.subtle, "sign");
    try {
      const blocked = await invokePluginHook(
        makePlugin({ endpointUrl: "http://127.0.0.1:8787/hook" }),
        "on_remember",
        buildSamplePayload("on_remember"),
        { env: {} },
      );
      expect(blocked.ok).toBe(false);
      expect(blocked.status).toBe("blocked");
      expect(signSpy).not.toHaveBeenCalled();

      const unconfigured = await invokePluginHook(
        makePlugin({
          runtime: "dynamic_worker",
          endpointUrl: undefined,
          workerScript: "enrich-v1",
        }),
        "on_remember",
        buildSamplePayload("on_remember"),
        { env: {}, tenantId: "tenant-1" },
      );
      expect(unconfigured.ok).toBe(false);
      expect(unconfigured.status).toBe("unconfigured");
      expect(unconfigured.httpStatus).toBe(501);
      expect(signSpy).not.toHaveBeenCalled();
    } finally {
      signSpy.mockRestore();
    }
  });

  test("deduplicates getMemory RPCs per unique targetId in applyPluginLinks", async () => {
    const getMemory = vi.fn(async (id: string) =>
      id === "mem_existing"
        ? ({ id } as Awaited<ReturnType<MemoryGraph["getMemory"]>>)
        : undefined,
    );
    const addEdge = vi.fn(
      async () => ({}) as Awaited<ReturnType<MemoryGraph["addEdge"]>>,
    );

    const applied = await applyPluginLinks(
      { getMemory, addEdge },
      "mem_source",
      [
        {
          pluginId: "plg_a",
          targetId: "mem_existing",
          relationship: "relates_to",
          weight: 0.7,
        },
        {
          pluginId: "plg_b",
          targetId: "mem_existing",
          relationship: "supports",
          weight: 0.8,
        },
        {
          pluginId: "plg_c",
          targetId: "mem_missing",
          relationship: "relates_to",
          weight: 0.5,
        },
        {
          pluginId: "plg_d",
          targetId: "mem_missing",
          relationship: "depends_on",
          weight: 0.5,
        },
        {
          pluginId: "plg_e",
          targetId: "mem_source",
          relationship: "relates_to",
          weight: 0.5,
        },
      ],
    );

    expect(applied).toBe(2);
    expect(getMemory).toHaveBeenCalledTimes(2);
    expect(addEdge).toHaveBeenCalledTimes(2);
  });

  test("preserves exact mergeRememberOutputs and applyRecallOutputs behavior", () => {
    const baseInput = {
      content: "Cloudflare Durable Objects",
      tags: ["Edge"],
      entityIds: ["ent_1"],
      metadata: { caller: true },
    };
    const noop = mergeRememberOutputs(baseInput, [
      { pluginId: "plg_err", ok: false },
    ]);
    expect(noop.input).toBe(baseInput);
    expect(noop.links).toEqual([]);

    const merged = mergeRememberOutputs(baseInput, [
      {
        pluginId: "plg_1",
        ok: true,
        output: {
          tags: ["edge", "storage"],
          entityIds: ["ent_1", "ent_2"],
          category: "infra",
          metadata: { confidence: 0.9 },
          links: [
            { targetId: "mem_2", relationship: "relates_to", weight: 0.6 },
            { targetId: "mem_2", relationship: "relates_to", weight: 0.9 },
          ],
        },
      },
    ]);
    expect(merged.input.tags).toEqual(["Edge", "storage"]);
    expect(merged.input.entityIds).toEqual(["ent_1", "ent_2"]);
    expect(merged.input.metadata).toEqual({
      caller: true,
      pluginEnrichment: {
        plg_1: { confidence: 0.9, category: "infra" },
      },
    });
    expect(merged.links).toHaveLength(1);

    const recallItems = [
      { id: "m1", content: "first", score: 0.9 },
      { id: "m2", content: "second", score: 0.8 },
    ];
    expect(applyRecallOutputs(recallItems, [])).toBe(recallItems);

    const reranked = applyRecallOutputs(recallItems, [
      {
        pluginId: "plg_rank",
        ok: true,
        output: {
          scoreAdjustments: [{ memoryId: "m2", delta: 0.2 }],
          annotations: [{ memoryId: "m2", note: "boosted" }],
        },
      },
    ]);
    expect(reranked.map((item) => item.id)).toEqual(["m2", "m1"]);
    expect(reranked[0]?.pluginAnnotations).toEqual([
      { pluginId: "plg_rank", note: "boosted" },
    ]);
  });
});
