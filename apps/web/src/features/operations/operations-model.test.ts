import type { ReadinessSnapshot } from "@openmemory/client";
import { describe, expect, test } from "vitest";
import {
  filterBindings,
  formatReadinessDiagnosticsJson,
  summarizeBindings,
} from "./operations-model";

const SNAPSHOT = {
  auth: {
    betterAuthUrl: "https://openmemory.example.com/api/auth",
    mode: "hosted",
    socialProviders: { github: "configured", google: "disabled" },
  },
  bindings: {
    ai: true,
    d1: true,
    vectorize: false,
  },
  graph: {
    totalEdges: 12,
  },
  mcp: {
    authorizationServer: "https://openmemory.example.com/.well-known/oauth",
    endpoint: "https://openmemory.example.com/mcp",
    protectedResource: "https://openmemory.example.com/.well-known/resource",
    tools: ["recall", "remember"],
  },
  rerank: {
    model: "bge-reranker",
    status: "ready",
    timeoutMs: 1500,
    workersAiConfigured: true,
  },
  semanticIndex: {
    checkedVectorSample: 10,
    expectedVectors: 10,
    missingVectorSample: [],
    repairRecommended: false,
    staleVectorCandidates: 0,
    staleVectorSample: [],
    status: "current",
  },
  tenant: {
    id: "tenant-1",
    source: "session",
  },
  warnings: ["vectorize_missing"],
} as unknown as ReadinessSnapshot;

describe("operations-model", () => {
  test("summarizes and filters binding statuses cleanly", () => {
    expect(summarizeBindings(null)).toEqual({
      configured: 0,
      entries: [],
      missing: 0,
      total: 0,
    });

    const summary = summarizeBindings(SNAPSHOT.bindings);
    expect(summary.configured).toBe(2);
    expect(summary.missing).toBe(1);
    expect(summary.total).toBe(3);

    expect(filterBindings(summary.entries, "all").map((e) => e.key)).toEqual([
      "ai",
      "d1",
      "vectorize",
    ]);
    expect(
      filterBindings(summary.entries, "configured").map((e) => e.key),
    ).toEqual(["ai", "d1"]);
    expect(
      filterBindings(summary.entries, "missing").map((e) => e.key),
    ).toEqual(["vectorize"]);
  });

  test("formats readiness diagnostics JSON only when snapshot is loaded", () => {
    expect(formatReadinessDiagnosticsJson(null)).toBeUndefined();
    const text = formatReadinessDiagnosticsJson(SNAPSHOT);
    expect(text).toBeDefined();
    const parsed = JSON.parse(text ?? "{}");
    expect(parsed.mcp.toolCount).toBe(2);
    expect(parsed.bindings).toEqual(SNAPSHOT.bindings);
    expect(parsed.warnings).toEqual(["vectorize_missing"]);
  });
});
