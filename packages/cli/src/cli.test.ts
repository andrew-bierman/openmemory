import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { type CliDeps, parseBaseUrl, parsePlan, runCli } from "./cli";

const baseUrl = "https://memory.example.test";
let directory: string;
let out: string[];
let err: string[];
let posted: { path: string; body: Record<string, unknown> }[];

const deps = (overrides: CliDeps = {}): CliDeps => ({
  baseUrl,
  configDir: join(directory, "config"),
  home: directory,
  env: { OPENMEMORY_ACCESS_TOKEN: "test-access-value" },
  sleep: async () => {},
  run: () => undefined,
  confirm: undefined,
  out: (line) => out.push(line),
  err: (line) => err.push(line),
  fetch: async (input, init) => {
    const { pathname } = new URL(String(input));
    if (init?.method !== "POST") return Response.json({ ok: true });
    posted.push({ path: pathname, body: JSON.parse(String(init.body)) });
    const id = `mem_${posted.length}`;
    return Response.json(
      pathname === "/v1/sources"
        ? { sourceId: "src_1", chunkCount: 1, memories: [{ id }], edges: [] }
        : { id },
      { status: 201 },
    );
  },
  ...overrides,
});
const cli = (args: string[], overrides?: CliDeps) =>
  runCli(args, deps(overrides));

beforeEach(() => {
  const root = join(homedir(), ".cache", "openmemory-cli-test");
  mkdirSync(root, { recursive: true });
  directory = mkdtempSync(join(root, "cli-"));
  out = [];
  err = [];
  posted = [];
});
afterEach(() => rmSync(directory, { recursive: true, force: true }));

function writeInstructions() {
  mkdirSync(join(directory, ".claude"));
  writeFileSync(join(directory, ".claude", "CLAUDE.md"), "Prefer small PRs.\n");
}

describe("usage", () => {
  test("help and version succeed on stdout; no command is a usage error", async () => {
    expect(await cli(["--help"])).toBe(0);
    expect(out[0]).toContain("Usage: openmemory");
    expect(await cli(["ingest", "--help"])).toBe(0);
    expect(await cli(["--version"])).toBe(0);
    expect(out.at(-1)).toMatch(/^\d+\.\d+\.\d+$/);
    out = [];
    expect(await cli([])).toBe(2);
    expect(out).toEqual([]);
  });

  test.each([
    [["frobnicate"], "Unknown command"],
    [["ingest"], "ingest needs"],
    [["ingest", "x", "--bogus"], "--bogus"],
    [["ingest", "x", "--concurrency", "0"], "--concurrency"],
    [["ingest", "x", "--concurrency", "17"], "--concurrency"],
    [["login", "extra"], "Unexpected argument"],
    [["login", "--port", "80"], "--browser"],
    [["backfill", "--source", "threads,mail"], 'Unknown source "mail"'],
    [["backfill", "--since", "2026-02-30"], "--since"],
    [["backfill", "--limit", "1.5"], "--limit"],
    [["backfill", "--from", "a", "--since", "2026-01-01"], "--from"],
    [["undo"], "undo needs"],
    [["dream", "sleep"], 'Unknown dream command "sleep"'],
    [["dream", "apply"], "needs a run id"],
    [["dream", "revert"], "needs a run id"],
    [["dream", "apply", "dream_1", "dream_2"], "Unexpected argument"],
    [["dream", "runs", "--dry-run"], "--dry-run does not apply"],
    [["dream", "--proposal", "x"], "--proposal does not apply"],
    [["dream", "--max-proposals", "51"], "--max-proposals"],
    [["dream", "--lens", "Not a lens"], "--lens"],
    [["dream", "--lens", ""], "--lens"],
    [["undo", "x", "--backfill"], "undo needs"],
    [["status", "--url", "http://memory.example.test"], "https"],
  ])("%j exits 2", async (args, message) => {
    expect(await cli(args)).toBe(2);
    expect(err.join("\n")).toContain(message);
    expect(posted).toEqual([]);
  });

  test("remember accepts a padded 80-character tag and trims it", async () => {
    const tag = ` ${"a".repeat(80)} `;
    expect(await cli(["remember", "x", "--tag", tag])).toBe(0);
    expect(posted).toHaveLength(1);
    expect(posted[0]?.body.tags).toEqual(["a".repeat(80)]);
  });

  test.each([
    ["blank", ["--tag", "   "], "--tag must be"],
    ["81 characters", ["--tag", "a".repeat(81)], "--tag must be"],
    [
      "81 characters after trim",
      ["--tag", ` ${"a".repeat(81)} `],
      "--tag must be",
    ],
    [
      "51 tags",
      Array.from({ length: 51 }, (_, index) => [
        "--tag",
        `tag-${index}`,
      ]).flat(),
      "at most 50 tags",
    ],
  ])(
    "remember rejects a %s as a usage error without uploading",
    async (_name, tagArgs, message) => {
      expect(await cli(["remember", "x", ...tagArgs])).toBe(2);
      expect(err.join("\n")).toContain(message);
      expect(posted).toEqual([]);
    },
  );

  test("the server must be a bare https origin, or http on loopback", () => {
    expect(parseBaseUrl("https://a.test/")).toBe("https://a.test");
    expect(parseBaseUrl("http://127.0.0.1:8787")).toBe("http://127.0.0.1:8787");
    for (const bad of [
      "http://a.test",
      "https://u:p@a.test",
      "https://a.test/path",
      "https://a.test/?q=1",
      "file:///etc/passwd",
      "nope",
    ])
      expect(() => parseBaseUrl(bad)).toThrow();
  });
});

describe("status", () => {
  test("without a sign-in names the command to run", async () => {
    expect(await cli(["status"], { env: {} })).toBe(1);
    expect(err.join("\n")).toContain("openmemory login");
  });

  test("--json prints one JSON document", async () => {
    expect(await cli(["status", "--json"])).toBe(0);
    expect(out).toHaveLength(1);
    expect(JSON.parse(out[0] ?? "")).toMatchObject({ ok: true, baseUrl });
  });
});

describe("ingest", () => {
  test("reads stdin, tags items and skips them on a rerun", async () => {
    const stdin = async () => '{"content":"Heron is staging"}\n';
    expect(await cli(["ingest", "-", "--tag", "a", "--json"], { stdin })).toBe(
      0,
    );
    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({
      path: "/v1/memories",
      body: { content: "Heron is staging", tags: ["a"] },
    });
    expect(await cli(["ingest", "-", "--tag", "a", "--json"], { stdin })).toBe(
      0,
    );
    expect(JSON.parse(out[1] ?? "")).toMatchObject({ imported: 0, skipped: 1 });
    expect(posted).toHaveLength(1);
  });

  test("adding a path sends only the new one, and undo takes one back", async () => {
    const paths = ["a", "b", "c"].map((name) => {
      const path = join(directory, `${name}.md`);
      writeFileSync(path, `Note ${name}\n`);
      return path;
    });
    expect(await cli(["ingest", ...paths.slice(0, 2)])).toBe(0);
    expect(await cli(["ingest", ...paths, "--json"])).toBe(0);
    expect(posted.map(({ body }) => body.title)).toEqual([
      "a.md",
      "b.md",
      "c.md",
    ]);
    expect(JSON.parse(out.at(-1) ?? "")).toMatchObject({
      total: 3,
      imported: 1,
      skipped: 2,
    });
    expect(await cli(["undo", paths[1] ?? "", "--json"])).toBe(0);
    expect(JSON.parse(out.at(-1) ?? "")).toMatchObject({ forgotten: 1 });
    expect(await cli(["ingest", ...paths])).toBe(0);
    expect(posted.at(-1)?.body.title).toBe("b.md");
    expect(posted).toHaveLength(4);
  });

  test("another account on the same server gets its own upload", async () => {
    const file = join(directory, "m.jsonl");
    writeFileSync(file, '{"content":"x"}\n');
    const as = (sub: string) => ({
      env: {
        OPENMEMORY_ACCESS_TOKEN: `h.${Buffer.from(JSON.stringify({ sub })).toString("base64url")}.s`,
      },
    });
    for (const sub of ["one", "two", "one", "two"])
      expect(await cli(["ingest", file], as(sub))).toBe(0);
    expect(posted).toHaveLength(2);
  });

  test("a rejected item makes the exit code 1", async () => {
    const file = join(directory, "m.jsonl");
    writeFileSync(file, '{"content":"x"}\n');
    const fetch = async () =>
      Response.json({ error: "invalid" }, { status: 400 });
    expect(await cli(["ingest", file, "--json"], { fetch })).toBe(1);
    expect(JSON.parse(out[0] ?? "")).toMatchObject({ failed: 1 });
  });
});

describe("backfill", () => {
  const args = ["backfill", "--source", "instructions"];

  test("uploads nothing without a terminal, a yes or --yes", async () => {
    writeInstructions();
    expect(await cli(args)).toBe(2);
    expect(err.join("\n")).toContain("--yes");
    expect(await cli(args, { confirm: async () => false })).toBe(1);
    expect(posted).toEqual([]);
    expect(await cli([...args, "--yes"])).toBe(0);
    expect(posted.map(({ path }) => path)).toEqual(["/v1/sources"]);
  });

  test("the question names the destination and the count", async () => {
    writeInstructions();
    const asked: string[] = [];
    const confirm = async (question: string) => {
      asked.push(question);
      return true;
    };
    expect(await cli(args, { confirm })).toBe(0);
    expect(asked).toEqual([`Upload 1 items from this machine to ${baseUrl}?`]);
  });

  test("--dry-run asks nothing and writes nothing", async () => {
    writeInstructions();
    const plan = join(directory, "plan.jsonl");
    expect(await cli([...args, "--dry-run", "--out", plan])).toBe(0);
    expect(posted).toEqual([]);
    expect(existsSync(plan)).toBe(false);
    expect(existsSync(join(directory, "config"))).toBe(false);
  });

  test("--out writes a private review file that --from uploads as edited", async () => {
    writeInstructions();
    const plan = join(directory, "plan.jsonl");
    writeFileSync(plan, "old");
    chmodSync(plan, 0o644);
    expect(await cli([...args, "--out", plan])).toBe(0);
    expect(posted).toEqual([]);
    expect(statSync(plan).mode & 0o777).toBe(0o600);
    writeFileSync(
      plan,
      readFileSync(plan, "utf8").replace("small PRs", "tiny PRs"),
    );
    expect(await cli(["backfill", "--from", plan, "--yes"])).toBe(0);
    expect(posted).toHaveLength(1);
    expect(String(posted[0]?.body.content)).toContain("tiny PRs");
  });

  test("imports a markdown vault once, with frontmatter tags and wikilinks", async () => {
    const vault = join(directory, "vault");
    mkdirSync(join(vault, "projects"), { recursive: true });
    writeFileSync(
      join(vault, "projects", "Alpha.md"),
      "---\ntitle: Alpha project\ntags: [work]\n---\n# Alpha\n\nShip it. See [[Beta]].\n",
    );
    const args = [
      "backfill",
      "--source",
      "vault",
      "--vault",
      vault,
      "--yes",
    ];
    expect(await cli(args)).toBe(0);
    expect(posted).toHaveLength(1);
    expect(posted[0]?.path).toBe("/v1/sources");
    expect(posted[0]?.body).toMatchObject({
      title: "Alpha project",
      tags: ["backfill", "backfill:vault", "project:projects", "work"],
      metadata: { path: "projects/Alpha.md", links: "Beta" },
    });
    // The ledger skips the same note on a rerun.
    expect(await cli(args)).toBe(0);
    expect(posted).toHaveLength(1);
  });

  test("reports an empty history as success", async () => {
    expect(await cli([...args, "--yes"])).toBe(0);
    expect(out).toEqual(["Nothing to backfill."]);
  });

  test("a review file cannot write to the terminal", () => {
    const escape = JSON.stringify("\u001B]0;pwn\u0007");
    try {
      parsePlan(`{"kind":"memory","content":"x","type":${escape}}`);
      throw new Error("accepted");
    } catch (error) {
      expect((error as Error).message).toContain("unknown type");
      expect((error as Error).message).not.toMatch(/\p{Cc}/u);
    }
  });

  test("a broken review file fails with its line number", () => {
    const good = '{"kind":"memory","content":"x"}';
    expect(parsePlan(`${good}\n\n`)).toHaveLength(1);
    expect(
      parsePlan(`${good}\n{"kind":"memory","content":"y","identity":"i"}\n`),
    ).toHaveLength(2);
    for (const bad of [
      "{",
      "[]",
      "null",
      '{"content":"x"}',
      '{"kind":"memory","content":" "}',
      '{"kind":"source","content":"x"}',
      '{"kind":"memory","content":"x","type":"rumor"}',
      '{"kind":"memory","content":"x","tags":"a"}',
      '{"kind":"memory","content":"x","tags":[1]}',
      '{"kind":"memory","content":"x","tags":[" "]}',
      JSON.stringify({
        kind: "memory",
        content: "x",
        tags: [`${"a".repeat(81)} `],
      }),
      JSON.stringify({
        kind: "memory",
        content: "x",
        tags: Array(51).fill("a"),
      }),
      '{"kind":"memory","content":"x","metadata":[]}',
      '{"kind":"memory","content":"x","identity":1}',
      '{"kind":"memory","content":"x","identity":""}',
      '{"kind":"memory","content":"x","identity":"  "}',
    ])
      expect(() => parsePlan(`${good}\n${bad}`)).toThrow("line 2");
  });

  test("a malformed plan tag array is refused before anything is uploaded", async () => {
    const cases = [
      ['{"kind":"memory","content":"x","tags":"a"}', "tags must be an array"],
      ['{"kind":"memory","content":"x","tags":[1]}', "each tag"],
      ['{"kind":"memory","content":"x","tags":["  "]}', "each tag"],
      [
        JSON.stringify({
          kind: "memory",
          content: "x",
          tags: [`${"a".repeat(81)} `],
        }),
        "each tag",
      ],
      [
        JSON.stringify({
          kind: "memory",
          content: "x",
          tags: Array(51).fill("a"),
        }),
        "more than 50 tags",
      ],
    ];
    for (const [line, problem] of cases) {
      const plan = join(directory, "plan.jsonl");
      writeFileSync(plan, `${line}\n`);
      expect(await cli(["backfill", "--from", plan, "--yes"])).toBe(1);
      expect(err.join("\n")).toContain(`${plan}: line 1: ${problem}`);
      expect(posted).toEqual([]);
      err = [];
    }
  });

  // Items that share an identity are uploaded once, so a blank one would drop
  // every line after the first without saying so.
  test("a blank identity is refused before anything is uploaded", async () => {
    const plan = join(directory, "plan.jsonl");
    writeFileSync(
      plan,
      '{"kind":"memory","content":"one","identity":""}\n{"kind":"memory","content":"two","identity":" "}\n',
    );
    expect(await cli(["backfill", "--from", plan, "--yes"])).toBe(1);
    expect(err.join("\n")).toContain(
      `${plan}: line 1: identity must be a non-empty string`,
    );
    expect(posted).toEqual([]);
  });
});

describe("undo", () => {
  const notes = (names: string[]) =>
    names.map((name) => {
      const path = join(directory, `${name}.md`);
      writeFileSync(path, `Note ${name}\n`);
      return path;
    });
  const forgetter = () => {
    const paths: string[] = [];
    return {
      paths,
      fetch: async (input: string | URL, init?: RequestInit) => {
        if (init?.method === "DELETE")
          paths.push(new URL(String(input)).pathname);
        return Response.json({ ok: true });
      },
    };
  };

  test("forgets nothing when one of the paths has no ledger", async () => {
    const [a, b] = notes(["a", "b"]);
    expect(await cli(["ingest", a, b])).toBe(0);
    const never = join(directory, "never.md");
    const { paths, fetch } = forgetter();
    expect(await cli(["undo", a, never], { fetch })).toBe(1);
    expect(err.join("\n")).toContain("Nothing to undo: no ledger at");
    expect(paths).toEqual([]);
    expect(await cli(["undo", a, b, "--json"], { fetch })).toBe(0);
    expect(JSON.parse(out.at(-1) ?? "")).toMatchObject({ forgotten: 2 });
    expect(paths).toHaveLength(2);
  });

  test("names the missing backfill ledger", async () => {
    expect(await cli(["undo", "--backfill"])).toBe(1);
    expect(err.join("\n")).toContain("Nothing to undo: no ledger at");
  });
});

describe("the server that was signed in to", () => {
  const save = () => {
    mkdirSync(join(directory, "config"));
    writeFileSync(
      join(directory, "config", "credentials.json"),
      JSON.stringify({
        baseUrl: "https://self.example.test",
        clientId: "c",
        accessToken: "a",
        refreshToken: "r",
        expiresAt: Date.now() + 3_600_000,
      }),
    );
  };

  test("is the default, so logout revokes where the token came from", async () => {
    save();
    const urls: string[] = [];
    const overrides: CliDeps = {
      baseUrl: undefined,
      env: {},
      fetch: async (input) => {
        urls.push(String(input));
        return Response.json({ ok: true });
      },
    };
    expect(await cli(["status"], overrides)).toBe(0);
    expect(await cli(["logout", "--json"], overrides)).toBe(0);
    expect(JSON.parse(out.at(-1) ?? "")).toEqual({
      removed: true,
      revoked: true,
    });
    expect(new Set(urls.map((url) => new URL(url).origin))).toEqual(
      new Set(["https://self.example.test"]),
    );
  });

  test("never lends its token to another server", async () => {
    save();
    const fetch = async () => {
      throw new Error("must not be called");
    };
    expect(await cli(["status"], { env: {}, fetch })).toBe(1);
  });
});

describe("collect", () => {
  test("writes digests under the home cache and uploads nothing", async () => {
    writeInstructions();
    expect(await cli(["collect", "--source", "instructions"])).toBe(0);
    expect(
      readFileSync(
        join(directory, ".cache/openmemory-backfill/digests/instructions.txt"),
        "utf8",
      ),
    ).toContain("CLAUDE.md");
    expect(posted).toEqual([]);
  });
});

describe("dream", () => {
  const proposals = [
    {
      id: "dprop_1",
      kind: "merge_duplicate",
      status: "pending",
      summary: "Mark mem_1 as a duplicate of mem_2; both stay stored.",
    },
    {
      id: "dprop_2",
      kind: "link_memories",
      status: "pending",
      summary: "Link mem_3\u001B[31m to mem_4.",
    },
  ];
  const workRun = {
    id: "dream_1",
    status: "pending",
    lens: "work",
    nonDestructive: true,
    analyzedMemoryCount: 4,
    createdAt: "2026-12-25T00:00:00.000Z",
    proposals,
  };
  let requests: { method: string; path: string; body?: unknown }[];
  beforeEach(() => {
    requests = [];
  });
  const server = (
    run: Record<string, unknown> = workRun,
    // Replaces fields of the apply and revert replies.
    result: Record<string, unknown> = {},
  ): CliDeps => ({
    fetch: async (input, init) => {
      const { pathname, search } = new URL(String(input));
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      requests.push({ method, path: `${pathname}${search}`, body });
      if (pathname.endsWith("/apply")) {
        const appliedProposalIds = body.proposalIds ?? ["dprop_1", "dprop_2"];
        return Response.json({
          run: { ...run, status: "applied" },
          appliedProposalIds,
          createdMemoryIds: [],
          ...result,
        });
      }
      if (pathname.endsWith("/revert")) {
        return Response.json({
          run: { ...run, status: "reverted" },
          revertedProposalIds: ["dprop_1"],
          deletedMemoryIds: [],
          ...result,
        });
      }
      if (pathname === "/v1/dream/runs") return Response.json([run]);
      if (body?.lens === "nope") {
        return Response.json(
          { error: "lens_not_found", message: "No lens has this id." },
          { status: 404 },
        );
      }
      if (method === "GET" && !pathname.endsWith("/dream_1")) {
        return Response.json({ error: "not_found" }, { status: 404 });
      }
      return Response.json(run, { status: method === "POST" ? 201 : 200 });
    },
  });
  const writes = () => requests.filter(({ path }) => !path.includes("analyze"));

  test.each([[["dream"]], [["dream", "analyze"]], [["dream", "--dry-run"]]])(
    "%j proposes inside the lens and applies nothing",
    async (args) => {
      const options = ["--lens", "work", "--max-proposals", "9"];
      expect(await cli([...args, ...options], server())).toBe(0);
      expect(requests).toEqual([
        {
          method: "POST",
          path: "/v1/dream/analyze",
          body: { lens: "work", maxProposals: 9, nonDestructive: true },
        },
      ]);
      expect(out[0]).toContain("lens work");
      expect(out[0]).toContain("Nothing was applied");
      expect(out[0]).toContain("openmemory dream apply dream_1");
      // Text from the server cannot drive the terminal.
      expect(out[0]).not.toContain("\u001B");
    },
  );

  test("without a lens it still never asks for a rewrite", async () => {
    const run = { ...workRun, lens: undefined };
    expect(await cli(["dream", "--ai", "--json"], server(run))).toBe(0);
    expect(requests[0]?.body).toEqual({ useAi: true, nonDestructive: true });
    expect(JSON.parse(out[0] ?? "")).toMatchObject({ id: "dream_1" });
  });

  test("a server that ignores the scope is an error", async () => {
    for (const run of [
      { ...workRun, lens: undefined },
      { ...workRun, nonDestructive: false },
      { ...workRun, nonDestructive: undefined },
    ]) {
      expect(await cli(["dream", "--lens", "work"], server(run))).toBe(1);
    }
    expect(err[0]).toContain("ignored the requested scope");
    expect(err[2]).toContain("Update the server");
    expect(writes()).toEqual([]);
  });

  test("an unknown lens or run is named", async () => {
    expect(await cli(["dream", "--lens", "nope"], server())).toBe(1);
    expect(err[0]).toContain("No lens has this id");
    expect(await cli(["dream", "apply", "dream_9"], server())).toBe(1);
    expect(err[1]).toContain("No dream run dream_9");
    expect(await cli(["dream", "apply", ".."], server())).toBe(2);
    expect(requests.some(({ path }) => path.endsWith("/apply"))).toBe(false);
  });

  test("lists runs, scoped by lens", async () => {
    const args = ["dream", "runs", "--lens", "work", "--limit", "5"];
    expect(await cli(args, server())).toBe(0);
    expect(requests[0]?.path).toBe("/v1/dream/runs?lens=work&limit=5");
    expect(out[0]).toContain("dream_1");
    expect(out[0]).toContain("2 proposals");
  });

  test("applies all or some proposals of a run", async () => {
    expect(await cli(["dream", "apply", "dream_1"], server())).toBe(0);
    expect(requests.at(-1)).toEqual({
      method: "POST",
      path: "/v1/dream/runs/dream_1/apply",
      body: {},
    });
    expect(out[0]).toContain("Applied 2 of 2");
    const some = ["dream", "apply", "dream_1", "--proposal", "dprop_2"];
    expect(await cli(some, server())).toBe(0);
    expect(requests.at(-1)?.body).toEqual({ proposalIds: ["dprop_2"] });
    expect(out[1]).toContain("Applied 1 of 1");
    expect(await cli([...some.slice(0, 4), "dprop_9"], server())).toBe(1);
    expect(err[0]).toContain("dprop_9");
  });

  test("reverts a run", async () => {
    expect(await cli(["dream", "revert", "dream_1"], server())).toBe(0);
    expect(requests.at(-1)?.path).toBe("/v1/dream/runs/dream_1/revert");
    expect(out[0]).toContain("Reverted 1");
  });

  // The write already went out, so an unreadable reply must say what is
  // unknown instead of failing on a missing field.
  test.each([
    ["apply", { appliedProposalIds: undefined }],
    ["apply", { createdMemoryIds: "mem_1" }],
    ["revert", { revertedProposalIds: null }],
    ["revert", { deletedMemoryIds: [1] }],
  ])(
    "an unreadable %s reply says the outcome is unknown",
    async (action, bad) => {
      expect(
        await cli(["dream", action, "dream_1"], server(workRun, bad)),
      ).toBe(1);
      expect(err.at(-1)).toContain("could not be read");
      expect(err.at(-1)).toContain("dashboard");
      expect(err.at(-1)).not.toMatch(/is not an object|is not a function/);
    },
  );

  test("a run list or a run this version cannot read is an error", async () => {
    const notAList = server();
    notAList.fetch = async () => Response.json({ runs: [] });
    expect(await cli(["dream", "runs"], notAList)).toBe(1);
    expect(err[0]).toContain("Unexpected reply");
    for (const run of [
      { ...workRun, proposals: [{}] },
      { ...workRun, proposals: [{ id: "dprop_1" }] },
      { ...workRun, lens: null },
      { ...workRun, createdAt: undefined },
      { ...workRun, status: 3 },
      { ...workRun, analyzedMemoryCount: "4" },
    ]) {
      expect(await cli(["dream"], server(run))).toBe(1);
      expect(err.at(-1)).toContain("Update the server");
    }
  });

  test("a dry run, another lens and a rewriting run change nothing", async () => {
    for (const action of ["apply", "revert"]) {
      const args = ["dream", action, "dream_1"];
      expect(await cli([...args, "--dry-run"], server())).toBe(0);
      expect(out.at(-1)).toContain("Dry run");
      expect(await cli([...args, "--lens", "personal"], server())).toBe(1);
      expect(err.at(-1)).toContain("not lens personal");
      const rewriting = server({ ...workRun, nonDestructive: false });
      expect(await cli(args, rewriting)).toBe(1);
      expect(err.at(-1)).toContain("dashboard");
    }
    expect(requests.every(({ method }) => method === "GET")).toBe(true);
  });
});
