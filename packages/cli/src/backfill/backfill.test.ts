import { itemKey } from "../ingest/items";
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { CliError, type IngestItem } from "../types";
import { SECRETS } from "./fixtures";
import {
  BACKFILL_SOURCES,
  type BackfillSource,
  collect,
  planBackfill,
} from "./index";
import { githubLogin } from "./github";
import { describeUse, programOf } from "./shell";

let home: string;
let logs: string[];
const log = (line: string) => logs.push(line);

beforeEach(() => {
  const root = join(homedir(), ".cache/openmemory-cli-test");
  mkdirSync(root, { recursive: true });
  home = mkdtempSync(join(root, "backfill-"));
  logs = [];
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const thread = (fields: Record<string, unknown> = {}) => ({
  harness: "codex",
  cwd: "/home/me/Code/shop",
  started_at: "2026-03-01T10:00:00Z",
  title: "Checkout",
  preview: "Fix the checkout bug",
  last_reply: "Fixed it and added a test",
  ...fields,
});
const repo = (fields: Record<string, unknown> = {}) => ({
  name: "shop",
  description: "A small shop",
  primaryLanguage: { name: "TypeScript" },
  createdAt: "2024-05-01T00:00:00Z",
  pushedAt: "2026-04-01T00:00:00Z",
  isFork: false,
  isArchived: false,
  isPrivate: true,
  repositoryTopics: [{ name: "commerce" }],
  ...fields,
});
const pr = (fields: Record<string, unknown> = {}) => ({
  repository: { nameWithOwner: "octo/shop" },
  title: "Add a cart",
  closedAt: "2026-02-01T00:00:00Z",
  ...fields,
});

type World = {
  threads?: unknown[] | string;
  repos?: unknown[] | string;
  prs?: unknown[] | string;
  login?: string;
};

function runner(world: World, calls: string[][] = []) {
  const text = (value: unknown[] | string | undefined) =>
    Array.isArray(value) ? JSON.stringify(value) : value;
  return (command: string[]) => {
    calls.push(command);
    const name = command.slice(0, 3).join(" ");
    if (name === "atuin threads list")
      return Array.isArray(world.threads)
        ? world.threads.map((row) => JSON.stringify(row)).join("\n")
        : world.threads;
    if (name === "gh api user") return world.login;
    if (name === "gh repo list") return text(world.repos);
    if (name === "gh search prs") return text(world.prs);
    throw new Error(`Unexpected command: ${command.join(" ")}`);
  };
}

const full: World = {
  login: "octo\n",
  threads: [thread()],
  repos: [repo()],
  prs: [pr()],
};

function writeHome(path: string, content: string) {
  const file = join(home, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
  utimesSync(file, new Date("2026-01-05"), new Date("2026-01-05"));
}

type Command = { command: string; times?: number; agent?: boolean };
function writeHistory(commands: Command[], day = "2025-06-01") {
  const file = join(home, ".local/share/atuin/history.db");
  mkdirSync(dirname(file), { recursive: true });
  const db = new Database(file);
  db.run("pragma journal_mode=wal");
  // Test data need not survive a crash, and a busy disk can stall for seconds.
  db.run("pragma synchronous=off");
  db.run(
    "create table if not exists history (timestamp integer, command text, cwd text, hostname text, deleted_at integer, author_kind integer)",
  );
  const insert = db.prepare("insert into history values (?, ?, ?, ?, null, ?)");
  db.transaction(() => {
    for (const { command, times = 1, agent } of commands)
      for (let i = 0; i < times; i++)
        insert.run(
          BigInt(Date.parse(day)) * 1_000_000n,
          command,
          "/home/me/Code/shop",
          "laptop:me",
          agent ? 2 : null,
        );
  })();
  insert.finalize();
  db.close();
  return file;
}

const plan = (
  world: World,
  options: Partial<Parameters<typeof planBackfill>[0]> = {},
) =>
  planBackfill({
    home,
    run: runner(world),
    now: Date.parse("2026-06-15T12:00:00Z"),
    log,
    ...options,
  });

describe("threads", () => {
  test("makes one dated, standalone episode per session", async () => {
    const { items, counts } = await plan(full, { sources: ["threads"] });
    expect(items).toEqual([
      {
        kind: "memory",
        type: "episode",
        identity: "thread 2026-03-01T10:00:00Z codex ~/Code/shop",
        content:
          "On 2026-03-01, the user started a codex agent session in ~/Code/shop (project shop).\nSession title: Checkout\nThe user asked: Fix the checkout bug\nThe agent's last reply: Fixed it and added a test",
        tags: ["backfill", "backfill:threads", "project:shop"],
        metadata: {
          source: "backfill",
          collector: "threads",
          observed_at: "2026-03-01",
          harness: "codex",
          cwd: "~/Code/shop",
          project: "shop",
        },
      },
    ]);
    expect(counts).toEqual({
      threads: 1,
      shell: 0,
      github: 0,
      instructions: 0,
      vault: 0,
    });
  });

  test("applies the human filter and copes with missing fields", async () => {
    const { items } = await plan(
      {
        threads: [
          ...Array.from({ length: 4 }, () => thread({ preview: "Poll CI" })),
          thread({ preview: "Run one heartbeat pass" }),
          thread({ preview: "" }),
          thread({ cwd: "/home/me", title: null, last_reply: undefined }),
        ],
      },
      { sources: ["threads"] },
    );
    expect(items).toHaveLength(1);
    expect(items[0]?.content).toContain("session in ~.");
    expect(items[0]?.content).toContain("No outcome was recorded");
    expect(items[0]?.tags).toContain("project:general");
  });

  test("uploads a session once, after its last reply has settled", async () => {
    const at = (now: string, last_reply: string) =>
      plan(
        { threads: [thread({ last_reply })] },
        { sources: ["threads"], now: Date.parse(now) },
      );
    expect((await at("2026-03-01T12:00:00Z", "Looking")).items).toEqual([]);
    const [first] = (await at("2026-03-03T12:00:00Z", "Looking")).items;
    const [later] = (await at("2026-03-09T12:00:00Z", "Done")).items;
    expect(first?.content).not.toBe(later?.content);
    expect(itemKey(first!)).toBe(itemKey(later!));
  });

  test("tells apart sessions started together, and waits for active ones", async () => {
    const { items } = await plan(
      {
        threads: [
          thread({ atuin_id: "one", preview: "First ask" }),
          thread({ atuin_id: "two", preview: "Second ask" }),
          thread({ atuin_id: "three", updated_at: "2026-06-15T11:00:00Z" }),
        ],
      },
      { sources: ["threads"] },
    );
    expect(items.map(({ identity }) => identity).sort()).toEqual([
      "thread one",
      "thread two",
    ]);
    expect(new Set(items.map(itemKey)).size).toBe(2);
  });

  test("skips and counts malformed rows", async () => {
    const lines = [
      "{not json",
      "null",
      "[]",
      JSON.stringify(thread({ started_at: undefined })),
      JSON.stringify(thread({ started_at: "2026-02-30T00:00:00Z" })),
      JSON.stringify(thread({ preview: { text: "x" } })),
      JSON.stringify(thread({ harness: 3 })),
      JSON.stringify(thread()),
    ].join("\n");
    const { items } = await plan({ threads: lines }, { sources: ["threads"] });
    expect(items).toHaveLength(1);
    expect(logs).toEqual(["threads: skipped 7 malformed rows"]);
  });

  test("bounds long sessions and marks the cut", async () => {
    const { items } = await plan(
      {
        threads: [
          thread({
            title: "t ".repeat(500),
            preview: "ask ".repeat(5000),
            last_reply: "done ".repeat(5000),
            cwd: `/home/me/Code/${"deep/".repeat(200)}`,
          }),
        ],
      },
      { sources: ["threads"] },
    );
    expect(items[0]!.content.length).toBeLessThan(2000);
    expect(items[0]!.content.match(/\[truncated\]/g)).toHaveLength(4);
  });

  test("a cut never hides a secret", async () => {
    const { items, redacted } = await plan(
      {
        threads: [
          thread({ preview: `${"x ".repeat(5000)}${SECRETS["GitHub token"]}` }),
        ],
      },
      { sources: ["threads"] },
    );
    expect(items).toEqual([]);
    expect(redacted).toBe(1);
  });
});

describe("github", () => {
  test("makes a fact per repository and an episode per repository and month", async () => {
    const { items } = await plan(
      {
        ...full,
        repos: [repo(), repo({ name: "copy", isFork: true })],
        prs: [
          pr(),
          pr({ title: "Add search", closedAt: "2026-03-01T00:00:00Z" }),
          pr({ title: "First commit", closedAt: "2025-01-01T00:00:00Z" }),
        ],
      },
      { sources: ["github"] },
    );
    expect(items.map(({ content }) => content)).toEqual([
      "The user (GitHub octo) has the private TypeScript GitHub repository octo/shop, created 2024-05-01.\nDescription: A small shop\nTopics: commerce",
      "In 2026-03, the user (GitHub octo) merged 1 pull request in octo/shop. Titles, newest first:\n- 2026-03-01 Add search",
      "In 2026-02, the user (GitHub octo) merged 1 pull request in octo/shop. Titles, newest first:\n- 2026-02-01 Add a cart",
      "In 2025-01, the user (GitHub octo) merged 1 pull request in octo/shop. Titles, newest first:\n- 2025-01-01 First commit",
    ]);
    expect(items.map((item) => item.kind === "memory" && item.type)).toEqual([
      "fact",
      "episode",
      "episode",
      "episode",
    ]);
    for (const item of items) expect(item.tags).toContain("project:shop");
  });

  test("bounds a busy month and says how much is missing", async () => {
    const { items } = await plan(
      {
        ...full,
        repos: [repo({ description: "long ".repeat(2000) })],
        prs: Array.from({ length: 300 }, (_, i) =>
          pr({ title: `Change ${i} ${"word ".repeat(40)}` }),
        ),
      },
      { sources: ["github"] },
    );
    for (const { content } of items) expect(content.length).toBeLessThan(2000);
    expect(items[1]!.content).toMatch(/\[truncated: \d+ more not listed\]$/);
    expect(items[0]!.content).toContain("[truncated]");
  });

  test("waits for a month to finish, so its summary never changes", async () => {
    const world: World = {
      ...full,
      prs: [pr(), pr({ title: "Today", closedAt: "2026-06-14T00:00:00Z" })],
    };
    const options = { sources: ["github"] as BackfillSource[] };
    const { items } = await plan(world, options);
    expect(JSON.stringify(items)).not.toContain("Today");
    // A date inside the month still covers the whole month.
    const since = await plan(world, { ...options, since: "2026-02-20" });
    expect(since.items).toEqual(items);
  });

  test("leaves out a pull request with a secret and keeps the rest", async () => {
    const { items, redacted } = await plan(
      { ...full, prs: [pr(), pr({ title: `Use ${SECRETS["OpenAI key"]}` })] },
      { sources: ["github"] },
    );
    expect(redacted).toBe(1);
    expect(items[1]!.content).toContain("Add a cart");
    expect(items[1]!.content).toContain("[truncated: 1 more not listed]");
  });

  test("skips malformed rows and survives a failed search", async () => {
    const mixed = await plan(
      {
        ...full,
        repos: [repo(), null, { name: 3 }, repo({ name: "../x" })],
        prs: [pr(), {}, pr({ closedAt: null })],
      },
      { sources: ["github"] },
    );
    expect(mixed.items).toHaveLength(2);
    expect(logs).toEqual([
      "github: skipped 3 malformed repository rows",
      "github: skipped 2 malformed pull request rows",
    ]);
    const failed = await plan(
      { ...full, prs: undefined },
      { sources: ["github"] },
    );
    expect(failed.items).toHaveLength(1);
    expect(failed.skipped).toEqual([
      "github: the pull request search failed, so only repositories were read",
    ]);
  });

  test("checks a username before it reaches gh", async () => {
    const calls: string[][] = [];
    for (const githubUser of [
      "--web",
      "a b",
      "a--b",
      "a-",
      "",
      "a".repeat(40),
      "a\nb",
    ])
      await expect(
        plan(full, {
          githubUser,
          run: runner(full, calls),
          sources: ["github"],
        }),
      ).rejects.toThrow(CliError);
    expect(calls).toEqual([]);
    expect(githubLogin(() => undefined, "octo-cat")).toBe("octo-cat");
    expect(githubLogin(() => undefined, "octo_acme")).toBe("octo_acme");
    expect(githubLogin(() => "--web\n")).toBeUndefined();
  });
});

describe("shell", () => {
  const usual = [
    { command: "git status", times: 120 },
    { command: "FOO='a b' sudo nice -n 5 /usr/bin/bun test", times: 15 },
    { command: "hunter2horse", times: 2 },
    { command: "agent-only", times: 50, agent: true },
  ];

  test("names machines and programs, never command lines", async () => {
    writeHistory(usual);
    const { items } = await plan({}, { sources: ["shell"] });
    expect(items.map(({ content }) => content).sort()).toEqual([
      "Command-line programs the user runs most, from shell history recorded since 2025-06-01 without agent-run commands. 100 or more commands: git. 10 or more commands: bun.",
      "Machines in the user's shell history, recorded since 2025-06-01, by number of commands run there. 100 or more commands: laptop.",
    ]);
  });

  test("stays byte-identical as ordinary use continues", async () => {
    writeHistory(usual);
    const before = await plan({}, { sources: ["shell"] });
    writeHistory([{ command: "git log", times: 30 }], "2026-06-01");
    const after = await plan({}, { sources: ["shell"] });
    expect(after.items).toEqual(before.items);
  });

  test("leaves the history directory exactly as it was", async () => {
    const file = writeHistory(usual);
    for (const suffix of ["-wal", "-shm"])
      rmSync(file + suffix, { force: true });
    const bytes = readFileSync(file);
    await plan({}, { sources: ["shell"] });
    expect(readdirSync(dirname(file))).toEqual(["history.db"]);
    expect(readFileSync(file).equals(bytes)).toBe(true);
  });

  test("reads the program out of a command line", () => {
    expect(programOf('A="x y" B=1 env time ./bin/tool --x')).toBe("tool");
    expect(programOf("cd;ls")).toBe("cd");
    for (const command of ["", "$(x)", "'quoted name'", "# note", "A=1"])
      expect(programOf(command)).toBeUndefined();
  });

  test("raises the floor instead of cutting a long list by rank", () => {
    const counts = new Map<string, number>([["git", 200]]);
    for (let i = 0; i < 60; i++) counts.set(`tool${i}`, 11);
    expect(describeUse(counts)).toBe("100 or more commands: git.");
  });
});

describe("instructions", () => {
  test("uploads each file as a source without its secrets", async () => {
    writeHome(
      ".claude/CLAUDE.md",
      `# Rules\nWatch the token budget\n${SECRETS["environment variable"]}\nWrite to jo@example.com`,
    );
    writeHome(".gemini/GEMINI.md", "Be brief");
    const { items, redacted } = await plan({}, { sources: ["instructions"] });
    expect(items).toHaveLength(2);
    expect(items).toContainEqual({
      kind: "source",
      title: "~/.claude/CLAUDE.md",
      content:
        "# Rules\nWatch the token budget\n[removed by OpenMemory backfill]\nWrite to [email]",
      tags: ["backfill", "backfill:instructions", "project:agent-instructions"],
      metadata: {
        source: "backfill",
        collector: "instructions",
        observed_at: "2026-01-05",
        path: "~/.claude/CLAUDE.md",
      },
    });
    expect(redacted).toBe(1);
  });

  test("splits a huge file within every plan's cap and survives an unreadable one", async () => {
    writeHome(".claude/CLAUDE.md", "word ".repeat(120_000));
    mkdirSync(join(home, ".codex/AGENTS.md"), { recursive: true });
    const { items } = await plan({}, { sources: ["instructions"] });
    expect(items.length).toBeGreaterThan(1);
    for (const { content } of items)
      expect(content.length).toBeLessThanOrEqual(32_000);
    const joined = items.map(({ content }) => content).join("");
    expect(joined.split("word")).toHaveLength(120_001);
    expect(logs).toEqual(["instructions: could not read ~/.codex/AGENTS.md"]);
  });
});

describe("the plan as a whole", () => {
  function fill() {
    writeHistory([{ command: "git status", times: 20 }]);
    writeHome(".claude/CLAUDE.md", "Be brief");
  }

  test("is the same on every run, whatever order the tools print", async () => {
    fill();
    const threads = [thread(), thread({ preview: "Another ask" })];
    const prs = [pr(), pr({ title: "Same moment" })];
    const first = await plan({ ...full, threads, prs });
    const second = await plan({
      ...full,
      threads: [...threads].reverse(),
      prs: [...prs].reverse(),
    });
    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
    expect(first.counts).toEqual({
      threads: 2,
      shell: 2,
      github: 2,
      instructions: 1,
      vault: 0,
    });
  });

  test("explains every source it could not read", async () => {
    const { items, skipped } = await plan({});
    expect(items).toEqual([]);
    expect(skipped).toEqual([
      "threads: atuin is missing or has no agent threads",
      "shell: no Atuin history database",
      "github: gh is missing or not logged in",
      "instructions: no agent instruction files found",
      "vault: no --vault directory given",
    ]);
    writeHome(
      ".local/share/atuin/history.db",
      "not a database, just some text",
    );
    expect((await plan({}, { sources: ["shell"] })).skipped).toEqual([
      "shell: the Atuin history database could not be read",
    ]);
    expect(
      (await plan({ login: "octo", repos: "oops" }, { sources: ["github"] }))
        .skipped,
    ).toHaveLength(1);
  });

  test("since filters sessions and pull requests, limit keeps the newest", async () => {
    const calls: string[][] = [];
    const world: World = {
      ...full,
      threads: [
        thread(),
        thread({ preview: "Old ask", started_at: "2025-01-01T00:00:00Z" }),
      ],
      prs: [pr(), pr({ title: "Old", closedAt: "2026-01-02T00:00:00Z" })],
    };
    const options = { sources: ["threads", "github"] as BackfillSource[] };
    const recent = await plan(world, {
      ...options,
      since: "2026-02-01",
      run: runner(world, calls),
    });
    const text = recent.items.map(({ content }) => content).join("\n");
    expect(text).not.toContain("Old");
    expect(text).toContain("In 2026-02, the user");
    expect(calls.at(-1)).toContain(">=2026-02-01");

    const all = await plan(world, options);
    const limited = await plan(world, { ...options, limit: 2 });
    expect(limited.items).toEqual(all.items.slice(0, 2));
    expect(limited.counts).toEqual({
      threads: 1,
      shell: 0,
      github: 1,
      instructions: 0,
      vault: 0,
    });
    await expect(plan(world, { since: "2026-02-30" })).rejects.toThrow(
      CliError,
    );
    await expect(plan(world, { limit: -1 })).rejects.toThrow(CliError);
  });

  test.each(Object.entries(SECRETS))(
    "%s reaches no field of any item",
    async (_name, secret) => {
      const inside = `see ${secret}`;
      writeHome(".claude/CLAUDE.md", `Be brief\n${secret}`);
      writeHistory([
        { command: "git status", times: 20 },
        { command: secret, times: 20 },
        { command: `${secret} run`, times: 20 },
      ]);
      const { items } = await plan({
        login: "octo",
        threads: [
          thread(),
          ...["harness", "cwd", "title", "preview", "last_reply"].map((field) =>
            thread({
              // Distinct, or the repeat filter would drop them first.
              preview: `Ask about ${field}`,
              [field]: field === "cwd" ? `/srv/${secret}` : inside,
            }),
          ),
          thread({ preview: "Ask again", cwd: `/home/me/Code/${secret}` }),
        ],
        repos: [
          repo(),
          repo({ name: secret }),
          repo({ description: inside }),
          repo({ primaryLanguage: { name: secret } }),
          repo({ repositoryTopics: [{ name: secret }] }),
        ],
        prs: [
          pr(),
          pr({ title: inside }),
          pr({ repository: { nameWithOwner: `octo/${secret}` } }),
        ],
      });
      // JSON escapes would hide a multi-line or quoted secret, so walk the strings.
      const values: string[] = [];
      JSON.stringify(items, (_key, value) => {
        if (typeof value === "string") values.push(value);
        return value;
      });
      const everything = values.join("\n");
      for (const line of secret.split("\n"))
        expect(everything).not.toContain(line);
      // The clean neighbours are still there.
      expect(items.map((item: IngestItem) => item.tags?.[1])).toEqual(
        expect.arrayContaining(
          BACKFILL_SOURCES.filter((source) => source !== "vault").map(
            (source) => `backfill:${source}`,
          ),
        ),
      );
    },
  );

  test("text that only mentions a token survives", async () => {
    const { items, redacted } = await plan({
      ...full,
      threads: [thread({ preview: "Why does the token expire early?" })],
      prs: [pr({ title: "Refresh the access token sooner" })],
    });
    expect(redacted).toBe(0);
    const text = items.map(({ content }) => content).join("\n");
    expect(text).toContain("Why does the token expire early?");
    expect(text).toContain("Refresh the access token sooner");
  });
});

describe("collect", () => {
  test("writes private digests in the documented formats", async () => {
    writeHistory([{ command: "git status", times: 2 }]);
    writeHome(".claude/CLAUDE.md", "Be brief");
    const out = join(home, "digests");
    await collect({ out, home, run: runner(full), log });
    expect(readdirSync(out).sort()).toEqual([
      "github-prs.txt",
      "github-repos.txt",
      "instructions.txt",
      "shell-habits.txt",
      "threads-misc-01.jsonl",
    ]);
    const read = (name: string) => readFileSync(join(out, name), "utf8");
    expect(read("github-prs.txt")).toBe(
      "## octo/shop (1 merged PRs)\n- 2026-02-01 Add a cart\n",
    );
    expect(read("github-repos.txt")).toBe(
      "shop | created 2024-05-01 | pushed 2026-04-01 | TypeScript | private | commerce | A small shop\n",
    );
    expect(read("instructions.txt")).toBe(`${home}/.claude/CLAUDE.md\n`);
    expect(read("shell-habits.txt")).toBe(
      "# hosts\nlaptop:me: 2\n# most-used commands\n2x  git status\n# cwd hotspots\n2 ~/Code/shop\n",
    );
    expect(JSON.parse(read("threads-misc-01.jsonl"))).toEqual({
      date: "2026-03-01",
      harness: "codex",
      cwd: "~/Code/shop",
      title: "Checkout",
      ask: "Fix the checkout bug",
      outcome: "Fixed it and added a test",
    });
    expect(statSync(out).mode & 0o777).toBe(0o700);
    for (const name of readdirSync(out))
      expect(statSync(join(out, name)).mode & 0o777).toBe(0o600);
  });

  test("tightens an old digest and runs only the sources asked for", async () => {
    const out = join(home, "digests");
    mkdirSync(out);
    const file = join(out, "instructions.txt");
    writeFileSync(file, "old");
    chmodSync(file, 0o644);
    await collect({
      out,
      home,
      sources: ["instructions"],
      run: () => {
        throw new Error("no command expected");
      },
      log,
    });
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readdirSync(out)).toEqual(["instructions.txt"]);
  });

  test("skips what is unavailable", async () => {
    const out = join(home, "digests");
    await collect({ out, home, run: () => undefined, log });
    expect(logs).toEqual([
      "skip threads: atuin threads unavailable",
      "skip shell: no atuin history.db",
      "skip github: gh unavailable or not logged in",
      "instructions: 0 files listed",
    ]);
    expect(existsSync(join(out, "github-repos.txt"))).toBe(false);
  });
});
