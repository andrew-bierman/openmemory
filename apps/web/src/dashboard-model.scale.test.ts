import type { GraphEdge, Memory } from "@openmemory/client";
import { describe, expect, test } from "vitest";
import {
  getKnowledgeMap,
  getMemoryLabel,
  getRelationshipDistribution,
  getSelectedNodeRelationships,
  type KnowledgeGraph,
  sortMemoriesByDate,
} from "./dashboard-model";

const MINUTE_MS = 60_000;
const START_MS = Date.UTC(2026, 0, 1);
const HUB_DEGREE = 1200;
const memoryId = (index: number) => `mem_${String(index).padStart(6, "0")}`;

/** Update times are a permutation of the index, so input is not presorted. */
function buildMemories(count: number, tags: string[] = []): Memory[] {
  return Array.from({ length: count }, (_, index) => {
    const at = new Date(
      START_MS + ((index * 7919) % count) * MINUTE_MS,
    ).toISOString();
    return {
      content: `Memory number ${index} with a body`,
      createdAt: at,
      entityIds: [],
      id: memoryId(index),
      isLatest: true,
      status: "active",
      tags,
      type: index % 4 === 0 ? "decision" : "fact",
      updatedAt: at,
    };
  });
}

function edge(source: number, target: number, relationship: string): GraphEdge {
  return {
    createdAt: "2026-01-01T00:00:00.000Z",
    metadata: {},
    relationship,
    sourceId: memoryId(source),
    targetId: memoryId(target),
    weight: 0.7,
  };
}

/** A chain, a hub (node 0), exact duplicates and edges to unloaded nodes. */
function buildEdges(count: number): GraphEdge[] {
  const edges: GraphEdge[] = [];
  for (let index = 1; index < count; index += 1) {
    edges.push(edge(index - 1, index, "follows"));
  }
  const hubDegree = Math.min(HUB_DEGREE, count - 1);
  for (let index = 1; index <= hubDegree; index += 1) {
    edges.push(
      index % 2 === 0
        ? edge(0, index, "relates_to")
        : edge(index, 0, "supports"),
    );
  }
  for (let index = 0; index < 300; index += 1) {
    edges.push(edge(index, index + 1, "follows"));
    edges.push(edge(index, count + index, "dangling"));
    edges.push(edge(count + index, index, "dangling"));
  }
  return edges;
}

/** Loaded, de-duplicated links straight from the edge list. */
function expectedLinks(edges: GraphEdge[], ids: ReadonlySet<string>) {
  const loaded = edges.filter(
    (item) => ids.has(item.sourceId) && ids.has(item.targetId),
  );
  return [
    ...new Set(
      loaded.map(
        (item) => `${item.sourceId}>${item.relationship}>${item.targetId}`,
      ),
    ),
  ].sort();
}

const linkNames = (graph: KnowledgeGraph) =>
  graph.links
    .map((link) => `${link.source.id}>${link.relationship}>${link.target.id}`)
    .sort();

/** Runs `work` while counting calls to one method of a built-in. */
function countCalls(owner: object, method: string, work: () => void) {
  const target = owner as Record<string, (...args: unknown[]) => unknown>;
  const original = target[method];
  let calls = 0;
  target[method] = function counted(this: unknown, ...args: unknown[]) {
    calls += 1;
    return original.apply(this, args);
  };
  try {
    work();
  } finally {
    target[method] = original;
  }
  return calls;
}

/** Counts `id` / `sourceId` / `targetId` reads across all rows. */
function countReads<Row extends object>(rows: Row[], keys: string[]) {
  const counter = { reads: 0 };
  const counted = rows.map(
    (row) =>
      new Proxy(row, {
        get(target, key, receiver) {
          if (keys.includes(String(key))) {
            counter.reads += 1;
          }
          return Reflect.get(target, key, receiver);
        },
      }),
  );
  return { counted, counter };
}

describe.each([1500, 5000])("knowledge map with %i memories", (count) => {
  const memories = buildMemories(count);
  const edges = buildEdges(count);
  const graph = getKnowledgeMap(memories, edges, null);

  test("keeps every node, newest first", () => {
    expect(graph.nodes).toHaveLength(count);
    expect(graph.matchingNodes).toBe(count);
    const expected = memories
      .map((memory) => `${memory.updatedAt} ${memory.id}`)
      .sort()
      .reverse();
    expect(
      graph.nodes.map((node) => `${node.memory.updatedAt} ${node.id}`),
    ).toEqual(expected);
  });

  test("keeps every loaded edge once and drops dangling ones", () => {
    const ids = new Set(memories.map((memory) => memory.id));
    const expected = expectedLinks(edges, ids);
    expect(expected).toHaveLength(count - 1 + HUB_DEGREE);
    expect(linkNames(graph)).toEqual(expected);
    expect(getRelationshipDistribution(graph.links)).toEqual([
      { count: count - 1, label: "follows", percent: 100 },
      ...["relates_to", "supports"].map((label) => ({
        count: HUB_DEGREE / 2,
        label,
        percent: Math.round((HUB_DEGREE / 2 / (count - 1)) * 100),
      })),
    ]);
  });

  test("caps to the newest nodes and reports exactly what it hid", () => {
    const maxNodes = 1000;
    const capped = getKnowledgeMap(memories, edges, null, {
      maxNodes,
      search: "",
      type: "all",
    });
    const kept = graph.nodes.slice(0, maxNodes).map((node) => node.id);
    expect(capped.nodes.map((node) => node.id)).toEqual(kept);
    expect(capped.matchingNodes).toBe(count);
    expect(linkNames(capped)).toEqual(expectedLinks(edges, new Set(kept)));

    // The hidden count is measured after the filters, not over everything.
    const decisions = getKnowledgeMap(memories, edges, null, {
      maxNodes: 100,
      search: "",
      type: "decision",
    });
    expect(decisions.nodes).toHaveLength(100);
    expect(decisions.matchingNodes).toBe(Math.ceil(count / 4));
  });

  test("gives the same graph for equal input and leaves the input alone", () => {
    const before = memories.map((memory) => memory.id);
    const again = getKnowledgeMap(
      structuredClone(memories),
      structuredClone(edges),
      null,
    );
    expect(again).toEqual(graph);
    expect(memories.map((memory) => memory.id)).toEqual(before);
  });

  test("lists every relationship of a selected hub", () => {
    const selected = getKnowledgeMap(memories, edges, memoryId(0));
    const names = getSelectedNodeRelationships(selected).map(
      (item) => `${item.direction} ${item.relationship} ${item.memory.id}`,
    );
    const expected = [`outgoing follows ${memoryId(1)}`];
    for (let index = 1; index <= HUB_DEGREE; index += 1) {
      expected.push(
        index % 2 === 0
          ? `outgoing relates_to ${memoryId(index)}`
          : `incoming supports ${memoryId(index)}`,
      );
    }
    expect(names.sort()).toEqual(expected.sort());
  });
});

describe("knowledge map work grows linearly", () => {
  test("parses each date once", () => {
    const memories = buildMemories(5000);
    expect(
      countCalls(Date, "parse", () => getKnowledgeMap(memories, [], null)),
    ).toBe(5000);
  });

  test("reads each memory and edge id a fixed number of times", () => {
    const count = 5000;
    const memories = countReads(buildMemories(count), ["id"]);
    const edges = countReads(buildEdges(count), ["sourceId", "targetId"]);
    getKnowledgeMap(memories.counted, edges.counted, memoryId(count - 1));
    expect(memories.counter.reads).toBeGreaterThanOrEqual(count);
    expect(memories.counter.reads).toBeLessThan(count * 10);
    expect(edges.counter.reads).toBeGreaterThanOrEqual(
      edges.counted.length * 2,
    );
    expect(edges.counter.reads).toBeLessThan(edges.counted.length * 10);
  });

  test("one tag shared by every node does not compare every pair", () => {
    const count = 5000;
    const memories = buildMemories(count, ["everyone"]);
    let graph: KnowledgeGraph = { links: [], nodes: [] };
    const lookups = countCalls(Map.prototype, "get", () => {
      graph = getKnowledgeMap(memories, [], null);
    });
    // All pairs would be 12.5 million lookups.
    expect(lookups).toBeLessThan(count * 20);

    const degree = new Map<string, number>();
    for (const link of graph.links) {
      for (const id of [link.source.id, link.target.id]) {
        degree.set(id, (degree.get(id) ?? 0) + 1);
      }
    }
    expect(degree.size).toBeGreaterThanOrEqual(count - 1);
    expect([...degree.values()].every((value) => value <= 2)).toBe(true);
  });

  test("labels long memories without cleaning their whole body", () => {
    const long = `Deploy  notes for the API\n${"word ".repeat(20_000)}`;
    let scanned = 0;
    // Stands in for the content string and records how much text is taken.
    const content = {
      replace(pattern: RegExp, replacement: string) {
        scanned += long.length;
        return long.replace(pattern, replacement);
      },
      slice(start: number, end?: number) {
        const part = long.slice(start, end);
        scanned += part.length;
        return part;
      },
    } as unknown as string;
    expect(getMemoryLabel({ content })).toBe("Deploy notes for ...");
    expect(scanned).toBeGreaterThan(0);
    expect(scanned).toBeLessThan(1000);
  });
});

test("labels match a full clean-up whatever the whitespace", () => {
  const gap = " \n\t".repeat(300);
  const contents = [
    "",
    gap,
    "short",
    `${gap}text after a long gap`,
    `a${gap}b`,
    `a${gap}b and then a longer tail`,
    `${"x".repeat(17)}${gap}`,
    `${"x".repeat(18)}${gap}`,
    `${"x".repeat(18)}${gap}y`,
    `${"x".repeat(19)}${gap}y`,
  ];
  for (const content of contents) {
    const clean = content.split(/\s+/).filter(Boolean).join(" ");
    expect(getMemoryLabel({ content })).toBe(
      clean.length <= 18 ? clean : `${clean.slice(0, 17)}...`,
    );
  }
});

test("date sort breaks ties as asked and puts bad dates at the epoch", () => {
  const [first, second, third] = buildMemories(3);
  const rows = [
    { ...first, createdAt: "2026-02-01T00:00:00.000Z", id: "b" },
    { ...second, createdAt: "2026-02-01T00:00:00.000Z", id: "a" },
    { ...third, createdAt: "not a date", id: "c" },
  ];
  const ids = (sorted: Memory[]) => sorted.map((memory) => memory.id);
  const byId = (left: Memory, right: Memory) => left.id.localeCompare(right.id);
  expect(ids(sortMemoriesByDate(rows, "createdAt", "asc", byId))).toEqual([
    "c",
    "a",
    "b",
  ]);
  expect(ids(sortMemoriesByDate(rows, "createdAt", "desc"))).toEqual([
    "b",
    "a",
    "c",
  ]);
});
