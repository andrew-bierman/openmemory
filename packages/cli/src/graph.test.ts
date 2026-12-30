import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { type CliDeps, runCli } from "./cli";

type Seen = { method: string; path: string; body?: unknown };
let directory: string;
let out: string[];
let err: string[];
let seen: Seen[];

const baseUrl = "https://memory.example.test";

const server = (
  reply?: (
    method: string,
    path: string,
    body?: unknown,
  ) => Response | undefined,
): CliDeps => ({
  baseUrl,
  configDir: join(directory, "config"),
  home: directory,
  env: { OPENMEMORY_ACCESS_TOKEN: "test-token" },
  sleep: async () => {},
  out: (line) => out.push(line),
  err: (line) => err.push(line),
  fetch: async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const path = `${url.pathname}${url.search}`;
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    seen.push({ method, path, ...(body !== undefined ? { body } : {}) });
    const custom = reply?.(method, path, body);
    if (custom) return custom;
    return Response.json({ ok: true });
  },
});

const usage = async (args: string[], pattern: RegExp) => {
  expect(await runCli(args, server())).toBe(2);
  expect(err.join("\n")).toMatch(pattern);
  expect(seen).toEqual([]);
};

beforeEach(() => {
  const root = join(homedir(), ".cache", "openmemory-xhigh", "cli-graph-test");
  mkdirSync(root, { recursive: true });
  directory = mkdtempSync(join(root, "run-"));
  out = [];
  err = [];
  seen = [];
});

afterEach(() => rmSync(directory, { recursive: true, force: true }));

describe("context & profile", () => {
  test("context sends tuning, temporal as-of, and no-profile flags cleanly", async () => {
    const code = await runCli(
      [
        "context",
        "deployment",
        "runbook",
        "--limit",
        "5",
        "--lens",
        "ops",
        "--as-of",
        "2026-06-01",
        "--hop-depth",
        "3",
        "--decay",
        "act_r",
        "--half-life",
        "90",
        "--semantic-weight",
        "0.6",
        "--keyword-weight",
        "0.3",
        "--graph-weight",
        "0.4",
        "--no-profile",
        "--explain",
      ],
      server(() =>
        Response.json({
          query: "deployment runbook",
          memories: [{ id: "mem_1", content: "Run db migrate first." }],
          context:
            "Relevant memories\n1. (keyword, 0.91) [mem_1] Run db migrate first.",
        }),
      ),
    );
    expect(code).toBe(0);
    expect(seen).toEqual([
      {
        method: "POST",
        path: "/v1/context",
        body: {
          q: "deployment runbook",
          limit: 5,
          includeProfile: false,
          asOf: "2026-06-01T00:00:00.000Z",
          lens: "ops",
          explain: true,
          tuning: {
            hopDepth: 3,
            decayModel: "act_r",
            decayHalfLifeDays: 90,
            semanticWeight: 0.6,
            keywordWeight: 0.3,
            graphWeight: 0.4,
          },
        },
      },
    ]);
    expect(out[0]).toContain("Run db migrate first.");
  });

  test("recall forwards weight/half-life tuning and prints temporal validity windows", async () => {
    const code = await runCli(
      [
        "recall",
        "on-call rotation",
        "--half-life",
        "30",
        "--graph-weight",
        "0.5",
      ],
      server(() =>
        Response.json([
          {
            id: "mem_42",
            content: "Primary on-call is Alex.",
            type: "fact",
            score: 0.92,
            validFrom: "2026-01-01T00:00:00.000Z",
            validUntil: "2026-03-01T00:00:00.000Z",
            tags: ["ops"],
          },
        ]),
      ),
    );
    expect(code).toBe(0);
    expect(seen[0]?.body).toMatchObject({
      q: "on-call rotation",
      tuning: { decayHalfLifeDays: 30, graphWeight: 0.5 },
    });
    expect(out[0]).toContain("valid 2026-01-01..2026-03-01");
  });

  test("profile queries /v1/profile with optional lens and as-of and supports --json", async () => {
    const code = await runCli(
      ["profile", "--lens", "work", "--as-of", "2026-06-01"],
      server(() =>
        Response.json({
          summary: "Stable preferences: prefers Bun and TypeScript.",
        }),
      ),
    );
    expect(code).toBe(0);
    expect(seen).toEqual([
      {
        method: "GET",
        path: "/v1/profile?lens=work&asOf=2026-06-01T00%3A00%3A00.000Z",
      },
    ]);
    expect(out[0]).toContain("prefers Bun");
  });

  test.each([
    [["context"], /context needs a query/],
    [["context", "x", "--limit", "31"], /--limit must be a whole number/],
    [
      ["context", "x", "--half-life", "3"],
      /--half-life must be a whole number/,
    ],
    [["context", "x", "--semantic-weight", "1.5"], /--semantic-weight must be/],
    [["profile", "extra"], /Unexpected argument/],
    [["profile", "--lens", "BAD"], /--lens must be/],
  ])("%j is a usage error", (args, pattern) => usage(args, pattern));
});

describe("show, history, neighbors, link, lenses, stats", () => {
  test("show displays full memory details and reports missing ids", async () => {
    const ok = await runCli(
      ["show", "mem_1"],
      server(() =>
        Response.json({
          id: "mem_1",
          content: "Ship with Wrangler local integration tests.",
          type: "procedure",
          status: "active",
          confidence: 0.9,
          importance: 0.8,
          utilityQ: 0.85,
          accessCount: 4,
          tags: ["ci", "wrangler"],
          entityIds: ["wrangler"],
          validFrom: "2026-01-10T00:00:00.000Z",
          createdAt: "2026-01-10T00:00:00.000Z",
          updatedAt: "2026-02-01T00:00:00.000Z",
        }),
      ),
    );
    expect(ok).toBe(0);
    expect(seen[0]).toEqual({ method: "GET", path: "/v1/memories/mem_1" });
    expect(out[0]).toContain("[mem_1]");
    expect(out[0]).toContain("type=procedure");
    expect(out[0]).toContain("Q=0.85");
    expect(out[0]).toContain("valid from 2026-01-10");

    out = [];
    err = [];
    const missing = await runCli(
      ["show", "mem_404"],
      server(() => Response.json({ error: "not_found" }, { status: 404 })),
    );
    expect(missing).toBe(1);
    expect(err[0]).toContain("No memory mem_404.");
  });

  test("history prints revisions and passes --limit", async () => {
    const code = await runCli(
      ["history", "mem_2", "--limit", "10"],
      server(() =>
        Response.json({
          current: {
            id: "mem_2",
            content: "Migrated queue to Cloudflare Workflows.",
            type: "decision",
            status: "active",
          },
          raw: {
            id: "mem_2",
            content: "Migrated queue to Cloudflare Workflows.",
            type: "decision",
            status: "active",
          },
          revisions: [
            {
              id: 7,
              kind: "memory",
              cause: "supersede",
              refId: "mem_1",
              archivedAt: "2026-05-01T10:00:00.000Z",
              record: {},
            },
          ],
          truncated: false,
        }),
      ),
    );
    expect(code).toBe(0);
    expect(seen[0]).toEqual({
      method: "GET",
      path: "/v1/memories/mem_2/history?limit=10",
    });
    expect(out[0]).toContain("Revisions (1):");
    expect(out[0]).toContain("[memory:supersede] ref=mem_1");
  });

  test("neighbors renders directional edges and filters by --rel", async () => {
    const code = await runCli(
      ["neighbors", "mem_1", "--limit", "20", "--rel", "depends-on"],
      server(() =>
        Response.json({
          items: [
            {
              sourceId: "mem_1",
              targetId: "mem_2",
              relationship: "depends_on",
              weight: 0.88,
            },
            {
              sourceId: "mem_3",
              targetId: "mem_1",
              relationship: "relates_to",
              weight: 0.65,
            },
          ],
          truncated: true,
        }),
      ),
    );
    expect(code).toBe(0);
    expect(seen[0]).toEqual({
      method: "GET",
      path: "/v1/graph/mem_1/neighbors?format=page&limit=20",
    });
    expect(out[0]).toContain("--[depends_on w=0.88]--> mem_2");
    expect(out[0]).not.toContain("mem_3");
    expect(out[0]).toContain("truncated");
  });

  test("link creates typed temporal edges and handles missing endpoints", async () => {
    const code = await runCli(
      [
        "link",
        "mem_1",
        "mem_2",
        "--rel",
        "supports",
        "--weight",
        "0.9",
        "--valid-from",
        "2026-01-01",
        "--valid-until",
        "2026-12-31",
      ],
      server(() =>
        Response.json(
          {
            sourceId: "mem_1",
            targetId: "mem_2",
            relationship: "supports",
            weight: 0.9,
            validFrom: "2026-01-01T00:00:00.000Z",
            validUntil: "2026-12-31T00:00:00.000Z",
          },
          { status: 201 },
        ),
      ),
    );
    expect(code).toBe(0);
    expect(seen[0]).toEqual({
      method: "POST",
      path: "/v1/graph/edges",
      body: {
        sourceId: "mem_1",
        targetId: "mem_2",
        relationship: "supports",
        weight: 0.9,
        validFrom: "2026-01-01T00:00:00.000Z",
        validUntil: "2026-12-31T00:00:00.000Z",
      },
    });
    expect(out[0]).toContain("Linked mem_1 --[supports w=0.90]--> mem_2");

    err = [];
    const missing = await runCli(
      ["link", "mem_1", "mem_missing", "--rel", "relates_to"],
      server(() =>
        Response.json({ error: "memory_not_found" }, { status: 404 }),
      ),
    );
    expect(missing).toBe(1);
    expect(err[0]).toContain("Both memories must exist");
  });

  test("lenses and stats format graph overview and support --json", async () => {
    expect(
      await runCli(
        ["lenses"],
        server(() =>
          Response.json({
            lenses: [
              {
                id: "work",
                name: "Work",
                match: "any",
                consolidated: true,
                includeTags: ["work", "infra"],
              },
            ],
          }),
        ),
      ),
    ).toBe(0);
    expect(out[0]).toContain("work  Work");
    expect(out[0]).toContain("consolidated");
    expect(out[0]).toContain("+tags=work,infra");

    out = [];
    expect(
      await runCli(
        ["stats"],
        server(() =>
          Response.json({
            totalMemories: 120,
            activeMemories: 100,
            historicalMemories: 15,
            forgottenMemories: 5,
            totalEdges: 240,
            relationshipCount: 4,
            graphDensity: 0.0485,
            entityCount: 38,
            tagCount: 19,
            relationshipDistribution: [
              { relationship: "relates_to", count: 140, averageWeight: 0.72 },
              { relationship: "depends_on", count: 60, averageWeight: 0.85 },
            ],
          }),
        ),
      ),
    ).toBe(0);
    expect(out[0]).toContain(
      "100 active, 15 historical, 5 forgotten (120 total)",
    );
    expect(out[0]).toContain("240 edges across 4 relationship types");
    expect(out[0]).toContain("relates_to=140 (avg 0.72)");
  });

  test("rejects path-traversal memory ids across show, history, neighbors, link", async () => {
    for (const args of [
      ["show", ".."],
      ["history", "../other"],
      ["neighbors", ".."],
      ["link", "..", "mem_2", "--rel", "supports"],
    ]) {
      seen = [];
      err = [];
      expect(await runCli(args, server())).toBe(1);
      expect(err[0]).toContain("not a memory id");
      expect(seen).toEqual([]);
    }
  });

  test.each([
    [["show"], /show needs exactly one memory id/],
    [["history"], /history needs exactly one memory id/],
    [["neighbors"], /neighbors needs exactly one memory id/],
    [["neighbors", "mem_1", "--rel", "bogus"], /--rel must be one of/],
    [["link", "mem_1"], /link needs exactly two memory ids/],
    [["link", "mem_1", "mem_1", "--rel", "supports"], /two distinct/],
    [["link", "mem_1", "mem_2"], /link requires --rel/],
    [["link", "mem_1", "mem_2", "--rel", "nope"], /--rel must be one of/],
    [
      [
        "link",
        "mem_1",
        "mem_2",
        "--rel",
        "supports",
        "--valid-from",
        "2026-06-01",
        "--valid-until",
        "2026-01-01",
      ],
      /--valid-until must be after --valid-from/,
    ],
    [["lenses", "extra"], /Unexpected argument/],
    [["stats", "extra"], /Unexpected argument/],
  ])("%j is a usage error", (args, pattern) => usage(args, pattern));
});
