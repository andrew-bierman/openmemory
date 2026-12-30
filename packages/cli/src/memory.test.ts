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

const stored = { id: "mem_1", content: "Uses bun", type: "fact" };
const hits = [
  {
    id: "mem_1",
    content: "Uses bun",
    type: "preference",
    tags: ["tools"],
    score: 0.8123,
  },
];

const server = (
  respond: (request: Seen) => Response = ({ method, path }) =>
    path === "/v1/memories"
      ? Response.json(stored, { status: 201 })
      : path === "/v1/recall"
        ? Response.json(hits)
        : method === "DELETE"
          ? Response.json({ id: "mem_1" })
          : Response.json({}),
): CliDeps => ({
  baseUrl: "https://memory.example.test",
  configDir: join(directory, "config"),
  home: directory,
  env: { OPENMEMORY_ACCESS_TOKEN: "test-access-value" },
  sleep: async () => {},
  out: (line) => out.push(line),
  err: (line) => err.push(line),
  fetch: async (input, init) => {
    const request = {
      method: init?.method ?? "GET",
      path: new URL(String(input)).pathname,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    };
    seen.push(request);
    return respond(request);
  },
});

beforeEach(() => {
  const root = join(homedir(), ".cache", "openmemory-cli-test");
  mkdirSync(root, { recursive: true });
  directory = mkdtempSync(join(root, "memory-"));
  out = [];
  err = [];
  seen = [];
});
afterEach(() => rmSync(directory, { recursive: true, force: true }));

const usage = async (args: string[], message: RegExp) => {
  expect(await runCli(args, server())).toBe(2);
  expect(err.join("\n")).toMatch(message);
  expect(seen).toEqual([]);
};

describe("remember", () => {
  test("posts the text with every option as the API names it", async () => {
    const code = await runCli(
      [
        "remember",
        "Uses",
        "bun",
        "--type",
        "preference",
        "--tag",
        "tools",
        "--tag",
        "dev",
        "--confidence",
        "0.9",
        "--importance",
        "0",
        "--valid-from",
        "2026-01-31",
        "--valid-until",
        "2026-02-01T10:00:00+02:00",
      ],
      server(),
    );
    expect(code).toBe(0);
    expect(seen).toEqual([
      {
        method: "POST",
        path: "/v1/memories",
        body: {
          content: "Uses bun",
          type: "preference",
          tags: ["tools", "dev"],
          confidence: 0.9,
          importance: 0,
          validFrom: "2026-01-31T00:00:00.000Z",
          validUntil: "2026-02-01T08:00:00.000Z",
          source: "cli",
        },
      },
    ]);
    expect(out).toEqual(["Stored mem_1: Uses bun"]);
  });

  test("reads the text from stdin and prints the memory with --json", async () => {
    const code = await runCli(["remember", "-", "--json"], {
      ...server(),
      stdin: async () => "  from a pipe\n",
    });
    expect(code).toBe(0);
    expect((seen[0].body as { content: string }).content).toBe("from a pipe");
    expect(JSON.parse(out[0])).toEqual(stored);
  });

  test.each([
    [["remember"], /needs the text/],
    [["remember", "  "], /empty/],
    [["remember", "x", "--type", "rumor"], /--type must be one of/],
    [["remember", "x", "--confidence", "1.5"], /--confidence must be/],
    [["remember", "x", "--importance", "high"], /--importance must be/],
    [["remember", "x", "--valid-from", "soon"], /--valid-from must be a date/],
    [["remember", "x", "--valid-from", "2026-02-30"], /--valid-from must be/],
    [
      [
        "remember",
        "x",
        "--valid-from",
        "2026-02-01",
        "--valid-until",
        "2026-01-01",
      ],
      /must be after/,
    ],
    [
      [
        "remember",
        "x",
        "--valid-from",
        "2026-02-01",
        "--valid-until",
        "2026-02-01T00:00:00Z",
      ],
      /must be after/,
    ],
    [["remember", "x", "--tag", " "], /--tag must be/],
    [["remember", "x", "--nope"], /Unknown option/],
  ])("%j is a usage error that sends nothing", (args, message) =>
    usage(args, message),
  );

  test("a rejected memory is an error with the server's reason", async () => {
    const code = await runCli(
      ["remember", "x"],
      server(() =>
        Response.json(
          { error: "validation", message: "bad content" },
          { status: 422 },
        ),
      ),
    );
    expect(code).toBe(1);
    expect(err[0]).toContain("bad content (HTTP 422)");
  });

  test("a reply without an id is reported as possibly stored", async () => {
    const code = await runCli(
      ["remember", "x"],
      server(() => Response.json({}, { status: 201 })),
    );
    expect(code).toBe(1);
    expect(err[0]).toContain("no memory id");
    expect(seen).toHaveLength(1);
  });
});

describe("recall", () => {
  test("posts the query with every option as the API names it", async () => {
    const code = await runCli(
      [
        "recall",
        "package",
        "manager",
        "--limit",
        "5",
        "--tag",
        "tools",
        "--lens",
        "work",
        "--as-of",
        "2026-01-31T00:00:00Z",
        "--include-historical",
      ],
      server(),
    );
    expect(code).toBe(0);
    expect(seen).toEqual([
      {
        method: "POST",
        path: "/v1/recall",
        body: {
          q: "package manager",
          limit: 5,
          tags: ["tools"],
          includeHistorical: true,
          asOf: "2026-01-31T00:00:00.000Z",
          lens: "work",
        },
      },
    ]);
    expect(out).toEqual([
      "[mem_1] Uses bun\n  (preference, score 0.81, tags tools)",
    ]);
  });

  test("sends only the query by default, and --json prints the results", async () => {
    expect(await runCli(["recall", "bun", "--json"], server())).toBe(0);
    expect(seen[0].body).toEqual({ q: "bun" });
    expect(JSON.parse(out[0])).toEqual(hits);
  });

  test("forwards --hop-depth, --decay, and --explain and formats breakdown", async () => {
    const code = await runCli(
      [
        "recall",
        "bun",
        "--hop-depth",
        "2",
        "--decay",
        "act_r",
        "--explain",
      ],
      server(() =>
        Response.json([
          {
            id: "mem_1",
            content: "Uses bun",
            type: "preference",
            score: 0.81,
            tags: ["tools"],
            breakdown: {
              vector: 0.72,
              bm25: 0.45,
              ppr: 0.31,
              utilityQ: 0.65,
            },
          },
        ]),
      ),
    );
    expect(code).toBe(0);
    expect(seen).toEqual([
      {
        method: "POST",
        path: "/v1/recall",
        body: {
          q: "bun",
          explain: true,
          tuning: { hopDepth: 2, decayModel: "act_r" },
        },
      },
    ]);
    expect(out).toEqual([
      "[mem_1] Uses bun\n  (preference, score 0.81, [vec=0.72 bm25=0.45 ppr=0.31 Q=0.65], tags tools)",
    ]);
  });

  test("rejects invalid --hop-depth or --decay", async () => {
    expect(await runCli(["recall", "bun", "--hop-depth", "4"], server())).toBe(
      2,
    );
    expect(await runCli(["recall", "bun", "--decay", "bogus"], server())).toBe(
      2,
    );
  });

  test("ignores malformed breakdown payloads without throwing", async () => {
    const code = await runCli(
      ["recall", "bun", "--explain"],
      server(() =>
        Response.json([
          {
            id: "mem_1",
            content: "Uses bun",
            type: "preference",
            score: 0.81,
            breakdown: { vector: "invalid" },
          },
        ]),
      ),
    );
    expect(code).toBe(0);
    expect(out).toEqual(["[mem_1] Uses bun\n  (preference, score 0.81)"]);
  });

  test("no results is success", async () => {
    const code = await runCli(
      ["recall", "bun"],
      server(() => Response.json([])),
    );
    expect(code).toBe(0);
    expect(out).toEqual(["No matching memories found."]);
  });

  test("server text cannot drive the terminal", async () => {
    await runCli(
      ["recall", "bun"],
      server(() => Response.json([{ id: "mem_1", content: "a\u001B[2Jb" }])),
    );
    expect(out[0]).not.toContain("\u001B");
  });

  test("a reply that is not a list is an error", async () => {
    const code = await runCli(
      ["recall", "bun"],
      server(() => Response.json({ memories: [] })),
    );
    expect(code).toBe(1);
    expect(err[0]).toContain("Unexpected reply");
    expect(out).toEqual([]);
  });

  test.each([
    [[null]],
    [[{ content: "Uses bun" }]],
    [[{ id: 5, content: "Uses bun" }]],
    [[{ id: "", content: "Uses bun" }]],
    [[{ id: "../mem_1", content: "Uses bun" }]],
    [[{ id: "mem/1", content: "Uses bun" }]],
    [[{ id: "mem_1" }]],
    [[{ id: "mem_1", content: 5 }]],
  ])("a malformed result row %j is an error", async (rows) => {
    const code = await runCli(
      ["recall", "bun"],
      server(() => Response.json(rows)),
    );
    expect(code).toBe(1);
    expect(err[0]).toContain(
      "Unexpected reply from https://memory.example.test/v1/recall (HTTP 200)",
    );
    expect(out).toEqual([]);
  });

  test("a valid result row is still returned", async () => {
    const row = { id: "mem_1", content: "Uses bun", extra: 5 };
    const code = await runCli(
      ["recall", "bun", "--json"],
      server(() => Response.json([row])),
    );
    expect(code).toBe(0);
    expect(JSON.parse(out[0])).toEqual([row]);
  });

  test("a result whose optional fields are of another type is still printed", async () => {
    const code = await runCli(
      ["recall", "bun"],
      server(() =>
        Response.json([
          {
            id: "mem_1",
            content: "Uses bun",
            type: 5,
            score: "high",
            tags: "tools",
          },
        ]),
      ),
    );
    expect(code).toBe(0);
    expect(out).toEqual(["[mem_1] Uses bun\n  (5)"]);
  });

  test.each([
    [["recall"], /needs a query/],
    [["recall", "x", "--limit", "51"], /--limit must be a whole number/],
    [["recall", "x", "--limit", "0"], /--limit must be a whole number/],
    [["recall", "x", "--lens", "Work Lens"], /--lens must be/],
    [["recall", "x", "--as-of", "yesterday"], /--as-of must be a date/],
  ])("%j is a usage error that sends nothing", (args, message) =>
    usage(args, message),
  );

  test("an exhausted daily quota stops with the server's message", async () => {
    const code = await runCli(
      ["recall", "x"],
      server(() =>
        Response.json(
          { error: "daily_limit_exceeded", message: "No recalls left today" },
          { status: 429 },
        ),
      ),
    );
    expect(code).toBe(1);
    expect(err[0]).toContain("No recalls left today");
    expect(seen).toHaveLength(1);
  });

  test("a missing lens is named", async () => {
    const code = await runCli(
      ["recall", "x", "--lens", "gone"],
      server(() =>
        Response.json(
          { error: "lens_not_found", message: "No lens has this id." },
          { status: 404 },
        ),
      ),
    );
    expect(code).toBe(1);
    expect(err[0]).toContain("No lens has this id.");
  });
});

describe("forget", () => {
  test("deletes the memory and sends the reason", async () => {
    const code = await runCli(
      ["forget", "mem_1", "--reason", "outdated"],
      server(),
    );
    expect(code).toBe(0);
    expect(seen).toEqual([
      {
        method: "DELETE",
        path: "/v1/memories/mem_1",
        body: { reason: "outdated" },
      },
    ]);
    expect(out).toEqual(["Forgot mem_1."]);
  });

  test("without a reason sends no body, and --json says what happened", async () => {
    expect(await runCli(["forget", "mem_1", "--json"], server())).toBe(0);
    expect(seen[0].body).toBeUndefined();
    expect(JSON.parse(out[0])).toEqual({ id: "mem_1", forgotten: true });
  });

  test("an unknown id is an error", async () => {
    const code = await runCli(
      ["forget", "mem_9"],
      server(() => Response.json({ error: "not_found" }, { status: 404 })),
    );
    expect(code).toBe(1);
    expect(err[0]).toBe("openmemory: No memory mem_9.");
  });

  test("an id that could address another route is refused", async () => {
    expect(await runCli(["forget", ".."], server())).toBe(1);
    expect(err[0]).toContain("not a memory id");
    expect(seen).toEqual([]);
  });

  test.each([
    [["forget"], /at least one memory id/],
    [["forget", "a", "--reason", ""], /--reason must be/],
    [["forget", "a", "--reason", "x".repeat(501)], /--reason must be/],
  ])("%j is a usage error that sends nothing", (args, message) =>
    usage(args, message),
  );

  test("bulk forgets multiple ids via POST /v1/memories/forget with deduplication", async () => {
    const code = await runCli(
      ["forget", "mem_1", "mem_2", "mem_1", "--reason", "batch cleanup"],
      server(() =>
        Response.json({
          forgotten: ["mem_1"],
          alreadyForgotten: ["mem_2"],
          notFound: [],
          safetySnapshot: { status: "created", snapshotId: "snap_abc" },
        }),
      ),
    );
    expect(code).toBe(0);
    expect(seen).toEqual([
      {
        method: "POST",
        path: "/v1/memories/forget",
        body: { ids: ["mem_1", "mem_2"], reason: "batch cleanup" },
      },
    ]);
    expect(out[0]).toBe(
      "Forgot 1 memory (1 already forgotten) Safety snapshot: snap_abc.",
    );
  });

  test("bulk forgets ids piped on stdin when given -", async () => {
    const code = await runCli(
      ["forget", "-"],
      {
        ...server(() =>
          Response.json({
            forgotten: ["mem_a", "mem_b"],
            alreadyForgotten: [],
            notFound: ["mem_c"],
          }),
        ),
        stdin: async () => "mem_a\nmem_b mem_c\n",
      },
    );
    expect(code).toBe(0);
    expect(seen[0]).toEqual({
      method: "POST",
      path: "/v1/memories/forget",
      body: { ids: ["mem_a", "mem_b", "mem_c"] },
    });
    expect(out[0]).toBe("Forgot 2 memories (1 not found).");
  });

  test("a refused token names the scope", async () => {
    const code = await runCli(
      ["forget", "mem_1"],
      server(() =>
        Response.json({ required_scope: "memory:write" }, { status: 403 }),
      ),
    );
    expect(code).toBe(1);
    expect(err[0]).toContain("memory:write");
  });
});

describe("reinforce", () => {
  test("posts helpful feedback and prints updated utilityQ", async () => {
    const code = await runCli(
      ["reinforce", "mem_1", "--helpful", "--weight", "0.4"],
      server(() =>
        Response.json({
          id: "mem_1",
          content: "Bun is fast",
          utilityQ: 0.85,
          accessCount: 2,
        }),
      ),
    );
    expect(code).toBe(0);
    expect(seen[0]).toMatchObject({
      method: "POST",
      path: "/v1/memories/mem_1/feedback",
      body: { helpful: true, weight: 0.4 },
    });
    expect(out[0]).toContain("utilityQ=0.85");
  });

  test("posts unhelpful feedback with --unhelpful", async () => {
    expect(await runCli(["reinforce", "mem_1", "--unhelpful"], server())).toBe(
      0,
    );
    expect(seen[0].body).toEqual({ helpful: false });
  });

  test.each([
    [["reinforce"], /exactly one memory id/],
    [["reinforce", "mem_1", "--helpful", "--unhelpful"], /not both/],
    [["reinforce", "mem_1", "--weight", "0.01"], /between 0\.05 and 1/],
  ])("%j is a usage error", (args, message) => usage(args, message));
});

test("help lists the core commands", async () => {
  expect(await runCli(["--help"], server())).toBe(0);
  for (const command of [
    "remember <text|->",
    "recall <query...>",
    "forget <id>",
    "reinforce <id>",
  ])
    expect(out[0]).toContain(command);
});
