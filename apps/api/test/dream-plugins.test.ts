import { describe, expect, test, vi } from "vitest";
import type { DreamRun } from "@openmemory/core";
import type { Env } from "../src/env";
import { analyzeDreamGraph } from "../src/dreaming";
import type { StoredPlugin } from "../src/memory-graph";
import { runDreamPlugins } from "../src/plugin-hooks";

const NOW = "2026-06-01T00:00:00.000Z";

function memory(
  id: string,
  content = "Prefers Cloudflare Workers for deploys.",
) {
  return {
    id,
    content,
    source: "test",
    tags: ["deploy"],
    entityIds: ["cloudflare"],
    metadata: {},
    type: "fact" as const,
    status: "active" as const,
    isLatest: true,
    confidence: 0.9,
    importance: 0.8,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

const storedPlugin: StoredPlugin = {
  id: "plg_dream",
  name: "Dreamer",
  runtime: "webhook",
  endpointUrl: "https://plugins.example.com/hook",
  hooks: ["on_dream"],
  enabled: true,
  signingSecret: "omps_unit_test_secret_value_0123456789abcdef",
  timeoutMs: 1_000,
  failureCount: 0,
};

function pluginGraph(plugins: StoredPlugin[] = [storedPlugin]) {
  return {
    listActivePluginsForHook: vi.fn(async () => plugins),
    recordPluginOutcome: vi.fn(async () => undefined),
  };
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const linkOperation = {
  kind: "link_memories",
  summary: "Link related deploy memories",
  confidence: 0.9,
  payload: {
    sourceId: "mem_a",
    targetId: "mem_b",
    relationship: "relates_to",
    weight: 0.8,
    rationale: "Both describe deploy preferences.",
  },
};

describe("runDreamPlugins", () => {
  test("converts valid operations into pending plugin-origin proposals", async () => {
    const graph = pluginGraph();
    let sentBody: string | undefined;
    const fetchImpl: typeof fetch = vi.fn(async (_url, init) => {
      sentBody = String(init?.body ?? "");
      return jsonResponse({ operations: [linkOperation] });
    });
    const { proposals, results } = await runDreamPlugins({
      env: {} as Env,
      graph,
      memories: [memory("mem_a"), memory("mem_b")],
      runId: "dream_1",
      now: NOW,
      fetchImpl,
    });

    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      ok: true,
      hook: "on_dream",
      pluginId: "plg_dream",
    });
    expect(proposals).toHaveLength(1);
    expect(proposals[0]).toMatchObject({
      kind: "link_memories",
      runId: "dream_1",
      status: "pending",
      origin: "plugin",
      confidence: 0.9,
      summary: "Link related deploy memories",
    });
    expect(proposals[0]?.id).toMatch(/^dprop_/);
    expect(graph.recordPluginOutcome).toHaveBeenCalledWith(
      "plg_dream",
      expect.objectContaining({ status: "ok" }),
    );
    // The payload sent only contains the in-scope memories.
    const sent = JSON.parse(sentBody ?? "{}") as {
      data: { memories: Array<{ id?: string }> };
    };
    expect(sent.data.memories.map((m) => m.id)).toEqual(["mem_a", "mem_b"]);
  });

  test("drops operations referencing memories outside the scope and dedupes", async () => {
    const graph = pluginGraph();
    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        operations: [
          linkOperation,
          linkOperation,
          {
            ...linkOperation,
            payload: { ...linkOperation.payload, targetId: "mem_unknown" },
          },
        ],
      }),
    );
    const { proposals } = await runDreamPlugins({
      env: {} as Env,
      graph,
      memories: [memory("mem_a"), memory("mem_b")],
      runId: "dream_1",
      now: NOW,
      fetchImpl,
    });
    expect(proposals).toHaveLength(1);
  });

  test("caps proposals at maxProposals", async () => {
    const graph = pluginGraph();
    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        operations: [
          linkOperation,
          {
            kind: "supersede_outdated",
            summary: "Supersede old fact",
            payload: {
              newerId: "mem_b",
              outdatedId: "mem_a",
              rationale: "Newer memory replaces the older one.",
            },
          },
        ],
      }),
    );
    const { proposals } = await runDreamPlugins({
      env: {} as Env,
      graph,
      memories: [memory("mem_a"), memory("mem_b")],
      runId: "dream_1",
      maxProposals: 1,
      now: NOW,
      fetchImpl,
    });
    expect(proposals).toHaveLength(1);
    expect(proposals[0]?.kind).toBe("link_memories");
  });

  test("fails open when the plugin throws, errors, or returns bad output", async () => {
    const memories = [memory("mem_a"), memory("mem_b")];
    for (const fetchImpl of [
      vi.fn(async () => {
        throw new Error("network down");
      }),
      vi.fn(async () => jsonResponse({ operations: [] }, 500)),
      vi.fn(async () => new Response("not json", { status: 200 })),
    ]) {
      const graph = pluginGraph();
      const { proposals, results } = await runDreamPlugins({
        env: {} as Env,
        graph,
        memories,
        runId: "dream_1",
        now: NOW,
        fetchImpl,
      });
      expect(proposals).toEqual([]);
      expect(results).toHaveLength(1);
      expect(results[0]?.ok).toBe(false);
    }
  });

  test("returns no proposals when the graph has no plugin methods", async () => {
    const { proposals, results } = await runDreamPlugins({
      env: {} as Env,
      graph: {},
      memories: [memory("mem_a")],
      runId: "dream_1",
      now: NOW,
    });
    expect(proposals).toEqual([]);
    expect(results).toEqual([]);
  });
});

describe("analyzeDreamGraph with on_dream plugins", () => {
  function analyzeGraph(memories: ReturnType<typeof memory>[]) {
    return {
      readDreamScope: vi.fn(async () => ({
        memories,
        edges: [],
        redundantIds: [],
      })),
      saveDreamRun: vi.fn(async (run: DreamRun) => run),
    };
  }

  test("merges plugin proposals alongside deterministic ones", async () => {
    const graph = analyzeGraph([memory("mem_a"), memory("mem_b")]);
    const plugin = pluginGraph();
    const fetchImpl = vi.fn(async () =>
      jsonResponse({ operations: [linkOperation] }),
    );

    const run = await analyzeDreamGraph({
      env: {} as Env,
      graph,
      plan: "free",
      request: {},
      now: NOW,
      plugins: { graph: plugin, fetchImpl },
    });

    const pluginProposal = run.proposals.find((p) => p.origin === "plugin");
    expect(pluginProposal).toMatchObject({
      kind: "link_memories",
      runId: run.id,
      status: "pending",
    });
    expect(run.summary.total).toBe(run.proposals.length);
    expect(graph.saveDreamRun).toHaveBeenCalledWith(run);
  });

  test("still completes when a plugin fetch throws", async () => {
    const graph = analyzeGraph([memory("mem_a"), memory("mem_b")]);
    const plugin = pluginGraph();
    const fetchImpl = vi.fn(async () => {
      throw new Error("boom");
    });

    const run = await analyzeDreamGraph({
      env: {} as Env,
      graph,
      plan: "free",
      request: {},
      now: NOW,
      plugins: { graph: plugin, fetchImpl },
    });

    expect(run.proposals.every((p) => p.origin !== "plugin")).toBe(true);
    expect(graph.saveDreamRun).toHaveBeenCalledWith(run);
  });
});
