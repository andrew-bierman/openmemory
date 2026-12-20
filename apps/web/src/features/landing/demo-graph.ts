import type { Brain3DLink, Brain3DNode } from "../../brain-graph-3d";
import {
  BRAIN_LOBE_META,
  classifyMemoryLobe,
} from "../../brain-atlas-geometry";

type DemoMemory = readonly [type: string, title: string, tags: string[]];

/** A small, made-up memory graph for the signed-out landing hero. */
const DEMO_MEMORIES: readonly DemoMemory[] = [
  ["preference", "Prefers Bun over npm", ["tooling"]],
  ["preference", "Dark mode everywhere", ["ui"]],
  ["preference", "Small, focused PRs", ["workflow"]],
  ["preference", "TypeScript strict mode", ["tooling"]],
  ["decision", "Deploy on Cloudflare Workers", ["infra"]],
  ["decision", "SQLite per tenant", ["infra"]],
  ["decision", "OAuth 2.1 for MCP", ["auth"]],
  ["decision", "TanStack Start for the web app", ["web"]],
  ["decision", "Gitmoji commit subjects", ["workflow"]],
  ["fact", "API lives at /v1", ["api"]],
  ["fact", "Vectorize index: 768 dims", ["search"]],
  ["fact", "BM25 + vector hybrid recall", ["search"]],
  ["fact", "Free tier: 250 memories", ["billing"]],
  ["fact", "Team workspaces share read-only", ["teams"]],
  ["fact", "Exports are plain JSON", ["data"]],
  ["episode", "Shipped Brain Atlas", ["launch"]],
  ["episode", "Fixed dream undo bug", ["bugfix"]],
  ["episode", "Benchmarked recall latency", ["perf"]],
  ["episode", "Pairing session on graph import", ["graph"]],
  ["episode", "Migrated auth to Better Auth", ["auth"]],
  ["insight", "Recall improves with 2-hop links", ["search"]],
  ["insight", "Decay keeps context fresh", ["memory"]],
  ["insight", "Feedback votes tune ranking", ["memory"]],
  ["insight", "Dreaming merges duplicates", ["memory"]],
  ["procedure", "Release: verify, build, deploy", ["workflow"]],
  ["procedure", "Rotate API tokens monthly", ["security"]],
  ["procedure", "Add an MCP client in 3 steps", ["mcp"]],
  ["procedure", "Self-host with wrangler deploy", ["infra"]],
  ["profile", "Full-stack TypeScript engineer", ["about"]],
  ["profile", "Works across Claude, Cursor, Codex", ["about"]],
];

const DEMO_EDGES: ReadonlyArray<readonly [number, number, string]> = [
  [0, 3, "related_to"],
  [4, 5, "depends_on"],
  [4, 27, "supports"],
  [5, 10, "uses"],
  [6, 19, "derived_from"],
  [7, 15, "supports"],
  [8, 2, "related_to"],
  [9, 11, "related_to"],
  [10, 11, "extends"],
  [11, 20, "supports"],
  [12, 13, "related_to"],
  [14, 27, "supports"],
  [15, 17, "related_to"],
  [16, 23, "derived_from"],
  [17, 20, "supports"],
  [18, 5, "uses"],
  [20, 21, "related_to"],
  [21, 22, "related_to"],
  [22, 23, "related_to"],
  [24, 8, "uses"],
  [24, 2, "uses"],
  [25, 6, "depends_on"],
  [26, 6, "uses"],
  [26, 29, "supports"],
  [28, 0, "related_to"],
  [28, 3, "related_to"],
  [29, 26, "related_to"],
  [1, 28, "related_to"],
  [19, 25, "related_to"],
  [13, 14, "related_to"],
];

const DEMO_UPDATED_AT = "2026-12-01T00:00:00.000Z";

export const DEMO_NODES: Brain3DNode[] = DEMO_MEMORIES.map(
  ([type, title, tags], index) => {
    const degree = DEMO_EDGES.filter(
      ([source, target]) => source === index || target === index,
    ).length;
    return {
      color: BRAIN_LOBE_META[classifyMemoryLobe({ tags, type })].color,
      degree,
      id: `demo-${index}`,
      isLatest: true,
      label: title,
      radius: 3 + degree,
      region: type,
      status: "active",
      tags,
      title,
      type,
      updatedAt: DEMO_UPDATED_AT,
    };
  },
);

export const DEMO_LINKS: Brain3DLink[] = DEMO_EDGES.map(
  ([source, target, relationship]) => ({
    key: `demo-${source}:demo-${target}:${relationship}`,
    relationship,
    source: `demo-${source}`,
    target: `demo-${target}`,
    weight: 0.7,
  }),
);
