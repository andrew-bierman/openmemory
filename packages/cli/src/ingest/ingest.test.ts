import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, hostname } from "node:os";
import { join } from "node:path";
import { parseState, recordKey } from "../../../../scripts/memory-import";
import {
  CliError,
  type FetchLike,
  type IngestItem,
  type MemoryItem,
  type Runtime,
} from "../types";
import {
  createApi,
  defaultLedgerPath,
  itemKey,
  loadItems,
  parseRecords,
  runIngest,
  undoIngest,
} from "./index";
import { documentItems } from "./items";

const testRoot = join(homedir(), ".cache", "openmemory-cli-test");
let root: string;
beforeAll(() => {
  mkdirSync(testRoot, { recursive: true });
  root = mkdtempSync(join(testRoot, "ingest-"));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const directory = () => mkdtempSync(join(root, "case-"));
const memory = (content: string): MemoryItem => ({ kind: "memory", content });
const read = (path: string) => readFileSync(path, "utf8");

type Call = {
  method: string;
  path: string;
  headers: Headers;
  body: Record<string, unknown>;
  init: RequestInit;
};

function setup(
  handler: (call: Call, index: number) => Response | Promise<Response>,
  baseUrl = "https://memory.test",
) {
  const calls: Call[] = [];
  const errors: string[] = [];
  let slept = 0;
  let clock = Date.parse("2026-01-01T00:00:00Z");
  const fetch: FetchLike = async (input, init = {}) => {
    const call: Call = {
      method: init.method ?? "GET",
      path: String(input).slice(baseUrl.length),
      headers: new Headers(init.headers),
      body: init.body ? JSON.parse(String(init.body)) : {},
      init,
    };
    calls.push(call);
    return handler(call, calls.length - 1);
  };
  const runtime: Runtime = {
    baseUrl,
    configDir: join(root, "config"),
    fetch,
    env: {},
    now: () => clock,
    sleep: async (ms) => {
      slept += ms;
      clock += ms;
    },
    out: () => {},
    err: (line) => errors.push(line),
  };
  return {
    runtime,
    calls,
    errors,
    api: createApi(runtime, async () => "token"),
    slept: () => slept,
  };
}

const json = (status: number, body: unknown, headers?: HeadersInit) =>
  Response.json(body, { status, headers });
const created = (id: string) => json(201, { id });
/** Stores everything; the id is derived from the content. */
const accept = (call: Call) => created(`mem_${call.body.content}`);
const reset = () => {
  throw Object.assign(new TypeError("socket closed"), { code: "ECONNRESET" });
};
async function failure(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (error) {
    return error as Error;
  }
  throw new Error("expected a rejection");
}

describe("parseRecords and itemKey", () => {
  test("trims, folds unknown fields and accepts procedure", () => {
    expect(
      parseRecords(
        '\uFEFF{"content":" a ","type":"procedure","importance":1,"source":"x","metadata":{"source":"y"}}\r\n\n{"content":"b","tags":["t"]}\n',
      ),
    ).toEqual([
      {
        kind: "memory",
        content: "a",
        type: "procedure",
        metadata: { importance: 1, source: "y" },
      },
      { kind: "memory", content: "b", tags: ["t"] },
    ]);
  });

  test.each([
    ["{nope", "not valid JSON"],
    ["null", "must be a JSON object"],
    ['{"content":" "}', "non-empty"],
    ['{"content":"x","type":"rumor"}', "unknown type rumor"],
    ['{"content":"x","tags":"a"}', "tags must be an array"],
    ['{"content":"x","tags":[""]}', "each tag"],
    [JSON.stringify({ content: "x", tags: ["a".repeat(81)] }), "each tag"],
    [JSON.stringify({ content: "x", tags: Array(51).fill("a") }), "50 tags"],
    ['{"content":"x","metadata":[1]}', "metadata must be an object"],
    [JSON.stringify({ content: "x".repeat(200_001) }), "longer than 200000"],
  ])("rejects a bad record with its line number: %#", (line, problem) => {
    const run = () => parseRecords(`{"content":"ok"}\n\n${line}`);
    expect(run).toThrow(CliError);
    expect(run).toThrow("line 3: ");
    expect(run).toThrow(problem);
  });

  // The API trims a tag, then needs 1 to 80 characters, and dedupes the result.
  test.each([
    ['{"content":"x","tags":["  "]}', "each tag"],
    [
      JSON.stringify({ content: "x", tags: [`${"a".repeat(81)} `] }),
      "each tag",
    ],
  ])("rejects a tag the API would reject once trimmed: %#", (line, problem) => {
    expect(() => parseRecords(line)).toThrow(problem);
  });

  test("normalizes tags the way the API does", () => {
    const padded = ` ${"a".repeat(80)} `;
    expect(
      parseRecords(
        JSON.stringify({ content: "x", tags: [" t", "t ", padded] }),
      ),
    ).toEqual([{ kind: "memory", content: "x", tags: ["t", "a".repeat(80)] }]);
  });

  test("memory keys match the script; source keys are separate", () => {
    const content = "Andrew  uses\nRex";
    expect(itemKey(memory(content))).toBe(recordKey({ content }));
    const source = (title: string, text: string): IngestItem => ({
      kind: "source",
      title,
      content: text,
    });
    const keys = [
      itemKey(memory("ab")),
      itemKey(source("a", "b")),
      itemKey(source("ab", "")),
      itemKey(source("", "ab")),
    ];
    expect(new Set(keys).size).toBe(4);
  });
});

describe("loadItems", () => {
  test("walks in order and skips dot-directories, node_modules and links", async () => {
    const dir = directory();
    for (const name of [".git", "node_modules", "sub"]) {
      mkdirSync(join(dir, name));
      writeFileSync(join(dir, name, "inner.md"), name);
    }
    writeFileSync(join(dir, "z.txt"), "z");
    writeFileSync(join(dir, "a.JSONL"), '{"content":"record"}');
    writeFileSync(join(dir, "skip.png"), "x");
    writeFileSync(join(dir, "empty.md"), " \n");
    symlinkSync(join(dir, "z.txt"), join(dir, "link.md"));
    symlinkSync(dir, join(dir, "loop"));

    const items = await loadItems([dir, join(dir, "z.txt")], { tags: ["t"] });
    expect(items).toEqual([
      { kind: "memory", content: "record", tags: ["t"] },
      { kind: "source", title: "sub/inner.md", content: "sub", tags: ["t"] },
      { kind: "source", title: "z.txt", content: "z", tags: ["t"] },
    ]);
  });

  test("merges --tag values after trimming and rejects a blank one", async () => {
    const stdin = async () => '{"content":"x","tags":["t"]}';
    expect(await loadItems(["-"], { stdin, tags: [" t ", "u"] })).toEqual([
      { kind: "memory", content: "x", tags: ["t", "u"] },
    ]);
    expect(
      (await failure(loadItems(["-"], { stdin, tags: ["   "] }))).message,
    ).toContain("each tag");
  });

  test("reads stdin as JSONL and names the input in errors", async () => {
    const stdin = async () => '{"content":"x"}';
    expect(await loadItems(["-"], { stdin })).toMatchObject([{ content: "x" }]);
    const path = join(directory(), "bad.jsonl");
    writeFileSync(path, "{}");
    expect((await failure(loadItems([path], {}))).message).toBe(
      `${path}: line 1: content must be a non-empty string`,
    );
  });

  test("rejects binary, missing and empty input", async () => {
    const dir = directory();
    writeFileSync(join(dir, "nul.txt"), "a\0b");
    writeFileSync(join(dir, "latin1.log"), new Uint8Array([0x61, 0xe9, 0x62]));
    for (const [path, message] of [
      [join(dir, "nul.txt"), "Not a UTF-8"],
      [join(dir, "latin1.log"), "Not a UTF-8"],
      [join(dir, "gone.md"), "No such file"],
      [directory(), "Nothing to ingest"],
    ] as const) {
      const error = await failure(loadItems([path], {}));
      expect(error).toBeInstanceOf(CliError);
      expect(error.message).toContain(message);
    }
  });

  const chatExport = JSON.stringify([
    {
      uuid: "u1",
      name: "Garden",
      created_at: "2026-01-01T00:00:00Z",
      chat_messages: [
        { sender: "human", text: "When do I plant?" },
        { sender: "assistant", text: "In May." },
      ],
    },
    { uuid: "u2", name: "Empty", chat_messages: [] },
  ]);
  const chatItem = {
    kind: "source",
    title: "Garden",
    content: "User: When do I plant?\n\nAssistant: In May.",
    identity: "claude:u1:1",
  };

  test("reads a chat export given directly, whatever its name", async () => {
    const path = join(directory(), "claude-2026.JSON");
    writeFileSync(path, chatExport);
    const notes: string[] = [];
    expect(
      await loadItems([path], {
        tags: ["history", "claude-export"],
        log: (line) => notes.push(line),
      }),
    ).toMatchObject([{ ...chatItem, tags: ["claude-export", "history"] }]);
    expect(notes).toEqual([
      `${path}: 1 Claude conversation, 1 skipped (malformed or without text from you)`,
    ]);
  });

  test("reads a ChatGPT export and says what it left out", async () => {
    const turn = (role: string, text: string, parent: string | null) => ({
      parent,
      message: {
        author: { role },
        content: { content_type: "text", parts: [text] },
      },
    });
    const conversation = (id: string) => ({
      conversation_id: id,
      title: "Deploy",
      current_node: "b",
      mapping: {
        a: turn("user", `How do I deploy ${id}?\npassword: hunter2`, null),
        b: turn("assistant", "Run the script.", "a"),
      },
    });
    const path = join(directory(), "conversations.json");
    writeFileSync(
      path,
      JSON.stringify([conversation("c1"), conversation("c2")]),
    );
    const notes: string[] = [];
    const items = await loadItems([path], { log: (line) => notes.push(line) });
    expect(items).toMatchObject([
      { title: "Deploy", tags: ["chatgpt-export"], identity: "chatgpt:c1:1" },
      { title: "Deploy", tags: ["chatgpt-export"], identity: "chatgpt:c2:1" },
    ]);
    expect(items.map((item) => item.content).join("\n")).not.toContain(
      "hunter2",
    );
    expect(notes).toEqual([
      `${path}: 2 ChatGPT conversations, 2 passages removed because of a possible secret`,
    ]);
  });

  test("a directory walk reads conversations.json and no other JSON", async () => {
    const dir = directory();
    mkdirSync(join(dir, "export"));
    mkdirSync(join(dir, "project"));
    writeFileSync(join(dir, "export", "conversations.json"), chatExport);
    writeFileSync(join(dir, "export", "users.json"), chatExport);
    writeFileSync(join(dir, "project", "conversations.json"), "{nope");
    writeFileSync(join(dir, "a.md"), "a");
    const notes: string[] = [];
    expect(
      await loadItems([dir], { log: (line) => notes.push(line) }),
    ).toMatchObject([{ title: "a.md" }, chatItem]);
    expect(notes).toHaveLength(2);
    expect(notes[1]).toContain("not a ChatGPT or Claude");
    expect(notes[1]).toContain("skipped");
  });

  test("refuses other JSON given directly", async () => {
    for (const text of ['{"name":"package"}', "[]", "{nope"]) {
      const path = join(directory(), "package.json");
      writeFileSync(path, text);
      const error = await failure(loadItems([path], {}));
      expect(error).toBeInstanceOf(CliError);
      expect(error.message).toContain(`${path}: not a ChatGPT or Claude`);
    }
  });

  test("a rerun of a chat export skips what is stored", async () => {
    const dir = directory();
    const path = join(dir, "conversations.json");
    writeFileSync(path, chatExport);
    const { runtime, api, calls } = setup(() =>
      json(201, { sourceId: "s", memories: [{ id: "m1" }] }),
    );
    const ledgerPath = join(dir, "ledger");
    const run = async () =>
      runIngest(runtime, api, await loadItems([path], { log: () => {} }), {
        ledgerPath,
      });
    expect(await run()).toMatchObject({ imported: 1, skipped: 0 });
    expect(await run()).toMatchObject({ imported: 0, skipped: 1 });
    expect(calls.map((call) => call.path)).toEqual(["/v1/sources"]);
    // The identity is only for the ledger.
    expect(calls[0]?.body).not.toHaveProperty("identity");
  });

  test("splits long documents without losing text", () => {
    const paragraphs = documentItems("doc.md", "aaaa\n\nbbb\n\ncc", 11);
    expect(paragraphs.map(({ content }) => content)).toEqual([
      "aaaa\n\nbbb\n\n",
      "cc",
    ]);
    expect(paragraphs[1]?.title).toBe("doc.md (part 2)");
    expect(
      documentItems("d", "aaaaaa\nbbbbbb", 10).map((item) => item.content),
    ).toEqual(["aaaaaa\n", "bbbbbb"]);

    const emoji = "😀".repeat(20);
    const parts = documentItems("d", emoji, 7).map((item) => item.content);
    expect(parts.join("")).toBe(emoji);
    expect(parts.every((part) => !/\p{Surrogate}/u.test(part))).toBe(true);
    expect(parts.every((part) => part.length <= 7)).toBe(true);

    const [long] = documentItems(`${"d/".repeat(150)}name.md`, "x");
    expect(long?.title.length).toBe(200);
    expect(long?.title.endsWith("name.md")).toBe(true);
  });
});

describe("api", () => {
  test("sends the documented requests", async () => {
    const { api, calls } = setup((call) => {
      if (call.method === "GET") return json(200, { ready: true });
      if (call.method === "DELETE") {
        return call.path.endsWith("gone")
          ? json(404, { error: "not_found" })
          : json(200, { id: "x" });
      }
      return call.path === "/v1/sources"
        ? json(201, { sourceId: "s", memories: [{ id: "m1" }, { id: "m2" }] })
        : created("m0");
    });
    expect(await api.createMemory({ ...memory("x"), tags: ["t"] })).toEqual([
      "m0",
    ]);
    expect(
      await api.createSource({ kind: "source", title: "T", content: "c" }),
    ).toEqual(["m1", "m2"]);
    expect(await api.forget("a:b", "why")).toBe("forgotten");
    expect(await api.forget("gone", "why")).toBe("missing");
    expect(await api.readiness()).toEqual({ ready: true });
    await failure(api.forget("..", "why"));

    expect(calls.map(({ method, path }) => `${method} ${path}`)).toEqual([
      "POST /v1/memories",
      "POST /v1/sources",
      "DELETE /v1/memories/a%3Ab",
      "DELETE /v1/memories/gone",
      "GET /v1/readiness",
    ]);
    expect(calls[0]?.body).toEqual({
      content: "x",
      tags: ["t"],
      source: "cli",
    });
    expect(calls[2]?.body).toEqual({ reason: "why" });
    for (const { headers, init } of calls) {
      expect(headers.get("authorization")).toBe("Bearer token");
      expect(init.redirect).toBe("manual");
      expect(init.signal).toBeInstanceOf(AbortSignal);
    }
  });

  test("parallel 401s share one refresh, and a second 401 is fatal", async () => {
    const { runtime } = setup((call) =>
      call.headers.get("authorization") === "Bearer new"
        ? created("m")
        : json(401, { error: "unauthorized" }),
    );
    const rejected: unknown[] = [];
    const api = createApi(runtime, async (options) => {
      if (!options?.rejected) return "old";
      rejected.push(options.rejected);
      return "new";
    });
    await Promise.all([
      api.createMemory(memory("a")),
      api.createMemory(memory("b")),
    ]);
    expect(rejected).toEqual(["old"]);

    const refused = setup(() => json(401, { error: "unauthorized" }));
    const error = await failure(refused.api.createMemory(memory("a")));
    expect(error.message).toContain("Log in again");
    expect(refused.calls).toHaveLength(2);
  });

  test("waits out throttles and 503, honouring Retry-After up to a cap", async () => {
    const { api, slept, calls } = setup((_, index) => {
      if (index === 0) {
        return json(
          429,
          { error: "plan_rate_limited" },
          { "retry-after": "7" },
        );
      }
      if (index === 1) {
        return json(429, { error: "rate_limited", retryAfterSeconds: 5 });
      }
      if (index === 2) {
        return json(503, { error: "maintenance" }, { "retry-after": "9999" });
      }
      return created("m");
    });
    expect(await api.createMemory(memory("a"))).toEqual(["m"]);
    expect(slept()).toBe(7_000 + 5_000 + 120_000);
    expect(calls).toHaveLength(4);
  });

  test("retries idempotent requests after any failure", async () => {
    const { api, calls } = setup((_, index) =>
      index === 0 ? reset() : index === 1 ? json(502, {}) : json(200, {}),
    );
    expect(await api.forget("m", "why")).toBe("forgotten");
    expect(calls).toHaveLength(3);
  });

  test("a 404 that is not the API's own is fatal, never missing", async () => {
    const { api } = setup(() => new Response("<html>", { status: 404 }));
    expect((await failure(api.forget("m", "why"))).message).toContain(
      "No OpenMemory API",
    );
  });
});

describe("runIngest", () => {
  test("uploads once, records ids and skips on the next run", async () => {
    const ledgerPath = join(directory(), "nested", "ledger");
    const { runtime, api, calls } = setup(accept);
    const items = [memory("a"), memory("A"), memory("b")];
    expect(await runIngest(runtime, api, items, { ledgerPath })).toEqual({
      total: 3,
      skipped: 1,
      imported: 2,
      failed: 0,
    });
    expect(await runIngest(runtime, api, items, { ledgerPath })).toMatchObject({
      skipped: 3,
      imported: 0,
    });
    expect(calls).toHaveLength(2);
    expect(statSync(ledgerPath).mode & 0o777).toBe(0o600);
    expect(existsSync(`${ledgerPath}.lock`)).toBe(false);
    // The old script reads the same ledger.
    expect(parseState(read(ledgerPath))).toContainEqual({
      key: recordKey({ content: "a" }),
      id: "mem_a",
    });
  });

  test("a dry run sends and writes nothing", async () => {
    const ledgerPath = join(directory(), "none", "ledger");
    const { runtime, api, calls } = setup(accept);
    expect(
      await runIngest(runtime, api, [memory("a")], {
        ledgerPath,
        dryRun: true,
      }),
    ).toEqual({ total: 1, skipped: 0, imported: 0, failed: 0 });
    expect(calls).toHaveLength(0);
    expect(existsSync(join(ledgerPath, ".."))).toBe(false);
  });

  test("reads old lines and a torn last line", async () => {
    const ledgerPath = join(directory(), "ledger");
    const [a, b, c, d] = ["a", "b", "c", "d"].map((x) => itemKey(memory(x)));
    writeFileSync(ledgerPath, `${a}\n${b} mem_b\n${c} mem_`);
    const items = ["a", "b", "c", "d"].map(memory);
    const { runtime, api, errors } = setup(accept);
    expect(await runIngest(runtime, api, items, { ledgerPath })).toMatchObject({
      skipped: 3,
      imported: 1,
    });
    expect(read(ledgerPath)).toBe(
      `${a}\n${b} mem_b\n${c} mem_ ?\n#server=https://memory.test\n${d} mem_d\n`,
    );
    expect(errors.join(",")).toContain("does not record which server");

    writeFileSync(ledgerPath, `${a} mem_a\n${b?.slice(0, 9)}`);
    expect(await runIngest(runtime, api, items, { ledgerPath })).toMatchObject({
      skipped: 1,
      imported: 3,
    });
  });

  test("entries belong to one server", async () => {
    const ledgerPath = join(directory(), "ledger");
    const one = setup(accept, "https://one.test");
    const two = setup(accept, "https://two.test");
    const items = [memory("a")];
    const run = ({ runtime, api }: typeof one) =>
      runIngest(runtime, api, items, { ledgerPath });
    expect((await run(one)).imported).toBe(1);
    expect((await run(two)).imported).toBe(1);
    expect((await run(one)).imported).toBe(0);
    expect((await run(two)).imported).toBe(0);

    await undoIngest(one.runtime, one.api, { ledgerPath });
    expect((await run(two)).imported).toBe(0);
    expect((await run(one)).imported).toBe(1);
  });

  test("entries belong to one graph: Main or one sandbox", async () => {
    const ledgerPath = join(directory(), "ledger");
    const main = setup(accept);
    const sandbox = setup(accept);
    sandbox.runtime.sandboxId = "abcdefghij12";
    const other = setup(accept);
    other.runtime.sandboxId = "zzzzzzzzzz99";
    const items = [memory("a")];
    const run = ({ runtime, api }: typeof main, account?: string) =>
      runIngest(runtime, api, items, { ledgerPath, account });
    for (const account of [undefined, "user-1"]) {
      expect((await run(sandbox, account)).imported).toBe(1);
      expect((await run(main, account)).imported).toBe(1);
      expect((await run(other, account)).imported).toBe(1);
      expect((await run(sandbox, account)).imported).toBe(0);
      expect((await run(main, account)).imported).toBe(0);
    }

    await undoIngest(sandbox.runtime, sandbox.api, { ledgerPath });
    expect((await run(main)).imported).toBe(0);
    expect((await run(sandbox)).imported).toBe(1);
  });

  test("entries written without a server line stay in Main", async () => {
    const items = [memory("a"), memory("b")];
    for (const account of [undefined, "user-1"]) {
      const ledgerPath = join(directory(), "ledger");
      writeFileSync(ledgerPath, `${itemKey(memory("a"))} old-id\n`);
      const sandbox = setup(accept);
      sandbox.runtime.sandboxId = "abcdefghij12";
      const main = setup(accept);
      const run = ({ runtime, api }: typeof main) =>
        runIngest(runtime, api, items, { ledgerPath, account });

      expect((await run(sandbox)).imported).toBe(2);
      expect((await run(main)).imported).toBe(1);
    }
  });

  test("a rejected item fails alone and its message is made printable", async () => {
    const ledgerPath = join(directory(), "ledger");
    const { runtime, api, calls, errors } = setup((call) =>
      call.body.content === "b\u001B[31m"
        ? json(400, { error: "bad", message: "too \u001B]0;big\u0007" })
        : created("m"),
    );
    const items = ["a", "b\u001B[31m", "c"].map(memory);
    expect(await runIngest(runtime, api, items, { ledgerPath })).toMatchObject({
      imported: 2,
      failed: 1,
    });
    expect(calls).toHaveLength(3);
    expect(errors.join("")).toContain("too");
    expect(errors.join("")).not.toMatch(/\p{Cc}/u);
    expect(read(ledgerPath)).not.toContain(itemKey(items[1] as MemoryItem));
  });

  test.each<[string, { resetAt?: string }]>([
    ["daily_write_limit_exceeded", { resetAt: "2026-01-02T00:00:00.000Z" }],
    ["memory_limit_exceeded", {}],
  ])("%s stops the run and leaves the rest pending", async (error, extra) => {
    const ledgerPath = join(directory(), "ledger");
    let full = true;
    const { runtime, api, calls, slept } = setup((call, index) =>
      full && index > 0
        ? json(429, {
            error,
            message: "Limit reached.",
            limitRequestUrl: "https://ask.test/",
            ...extra,
          })
        : accept(call),
    );
    const items = ["a", "b", "c", "d"].map(memory);
    const options = { ledgerPath, concurrency: 1 };
    const summary = await runIngest(runtime, api, items, options);
    expect(summary).toMatchObject({ imported: 1, failed: 0 });
    expect(summary.stopped).toContain("Limit reached.");
    expect(summary.stopped).toContain("https://ask.test/");
    if (extra.resetAt) expect(summary.stopped).toContain(extra.resetAt);
    expect(calls).toHaveLength(2);
    expect(slept()).toBe(0);

    full = false;
    expect(await runIngest(runtime, api, items, options)).toMatchObject({
      skipped: 1,
      imported: 3,
    });
  });

  test("an ambiguous upload is never sent again, and is reported", async () => {
    for (const ambiguous of [
      reset,
      () => json(502, {}),
      () => json(504, {}),
      () => json(500, { error: "internal_error" }),
      () => new Response("<html>login</html>"),
      () => {
        throw new DOMException("timed out", "TimeoutError");
      },
    ]) {
      const ledgerPath = join(directory(), "ledger");
      const { runtime, api, calls, errors } = setup(ambiguous);
      const items = [memory("a")];
      expect(
        await runIngest(runtime, api, items, { ledgerPath }),
      ).toMatchObject({ imported: 0, failed: 1 });
      expect(errors.join(",")).toContain("may have been stored");
      errors.length = 0;
      expect(
        await runIngest(runtime, api, items, { ledgerPath }),
      ).toMatchObject({ skipped: 1, failed: 0 });
      expect(errors.join(",")).toContain("may or may not have been stored");
      expect(calls).toHaveLength(1);
      expect(read(ledgerPath)).toContain(`${itemKey(memory("a"))} ?\n`);
    }
  });

  test("several ambiguous uploads in a row stop the run", async () => {
    const { runtime, api, calls } = setup(reset);
    const summary = await runIngest(
      runtime,
      api,
      ["a", "b", "c", "d", "e"].map(memory),
      { ledgerPath: join(directory(), "ledger"), concurrency: 1 },
    );
    expect(summary.failed).toBe(3);
    expect(summary.stopped).toContain("in a row");
    expect(calls).toHaveLength(3);
  });

  test("an unreachable server is retried, then stops with items pending", async () => {
    const ledgerPath = join(directory(), "ledger");
    const { runtime, api, calls } = setup(() => {
      throw Object.assign(new TypeError("no"), { code: "ECONNREFUSED" });
    });
    const summary = await runIngest(runtime, api, [memory("a"), memory("b")], {
      ledgerPath,
      concurrency: 1,
    });
    expect(summary).toMatchObject({ imported: 0, failed: 0 });
    expect(summary.stopped).toContain("Cannot reach");
    expect(calls).toHaveLength(6);
    expect(existsSync(ledgerPath)).toBe(false);
  });

  test("a missing scope, a redirect and a token failure are fatal", async () => {
    const run = (
      { runtime, api }: ReturnType<typeof setup>,
      ledgerPath = join(directory(), "ledger"),
    ) =>
      failure(
        runIngest(runtime, api, [memory("a"), memory("b")], {
          ledgerPath,
          concurrency: 1,
        }),
      );
    const scope = setup(() =>
      json(403, { error: "invalid_scope", required_scope: "memory:write" }),
    );
    expect((await run(scope)).message).toContain("memory:write");
    expect(scope.calls).toHaveLength(1);

    const redirect = setup(() => Response.redirect("https://evil.test/", 302));
    expect((await run(redirect)).message).toContain("redirects");
    expect(redirect.calls).toHaveLength(1);

    const token = setup(accept);
    const original = new CliError("log in first");
    token.api = createApi(token.runtime, () => Promise.reject(original));
    const path = join(directory(), "ledger");
    expect(await run(token, path)).toBe(original);
    expect(token.calls).toHaveLength(0);
    expect(existsSync(`${path}.lock`)).toBe(false);
  });

  test("caps concurrency at 16 and defaults to 4", async () => {
    for (const [concurrency, expected] of [
      [undefined, 4],
      [99, 16],
      [0, 1],
    ] as const) {
      let active = 0;
      let peak = 0;
      const { runtime, api } = setup(async (call) => {
        peak = Math.max(peak, ++active);
        await Bun.sleep(1);
        active--;
        return accept(call);
      });
      const items = Array.from({ length: 40 }, (_, i) => memory(`m${i}`));
      const ledgerPath = join(directory(), "ledger");
      await runIngest(runtime, api, items, { ledgerPath, concurrency });
      expect(peak).toBe(expected);
    }
  });

  test("a second run on the same ledger is refused", async () => {
    const ledgerPath = join(directory(), "ledger");
    const { runtime, api, calls } = setup(async (call) => {
      await Bun.sleep(20);
      return accept(call);
    });
    const first = runIngest(runtime, api, [memory("a")], { ledgerPath });
    const error = await failure(
      runIngest(runtime, api, [memory("a")], { ledgerPath }),
    );
    expect(error.message).toContain("Another run");
    expect((await first).imported).toBe(1);
    expect(calls).toHaveLength(1);
  });

  test("a killed run's lock is taken over and its uploads in flight are unclear", async () => {
    const dir = directory();
    const ledgerPath = join(dir, "ledger");
    const child = Bun.spawn(["true"]);
    await child.exited;
    const [a, b] = [itemKey(memory("a")), itemKey(memory("b"))];
    const lock = (host: string) =>
      `${JSON.stringify({ pid: child.pid, host, server: "https://memory.test" })}\n+${a}\n+${b}\n-${b}\n`;
    const { runtime, api, calls } = setup(accept);
    const items = [memory("a"), memory("b")];

    writeFileSync(`${ledgerPath}.lock`, lock("another-machine"));
    await failure(runIngest(runtime, api, items, { ledgerPath }));
    expect(calls).toHaveLength(0);

    writeFileSync(`${ledgerPath}.lock`, lock(hostname()));
    expect(await runIngest(runtime, api, items, { ledgerPath })).toMatchObject({
      skipped: 1,
      imported: 1,
    });
    expect(read(ledgerPath)).toContain(`${a} ?\n`);
    expect(readdirSync(dir)).toEqual(["ledger"]);
  });
});

describe("undoIngest", () => {
  test("drops what is gone and keeps failures and entries without ids", async () => {
    const ledgerPath = join(directory(), "ledger");
    const keys = ["a", "b", "c", "d", "e"].map((x) => itemKey(memory(x)));
    const lines = [
      `${keys[0]} ok1 ok2`,
      `${keys[1]} gone`,
      `${keys[2]} ok3 bad`,
      `${keys[3]}`,
      `${keys[4]} ?`,
    ];
    writeFileSync(ledgerPath, `${lines.join("\n")}\n`);
    const { runtime, api, calls } = setup(({ path }) =>
      path.endsWith("gone")
        ? json(404, { error: "not_found" })
        : path.endsWith("bad")
          ? json(400, {})
          : json(200, {}),
    );
    const zero = { forgotten: 0, missing: 0, failed: 0 };
    expect(
      await undoIngest(runtime, api, { ledgerPath, dryRun: true }),
    ).toEqual({ total: 5, withoutId: 2, ...zero });
    expect(calls).toHaveLength(0);

    expect(await undoIngest(runtime, api, { ledgerPath })).toEqual({
      total: 5,
      forgotten: 1,
      missing: 1,
      failed: 1,
      withoutId: 2,
    });
    expect(read(ledgerPath)).toBe(`${lines.slice(2).join("\n")}\n`);
  });

  test("keeps the rest after a fatal error", async () => {
    const ledgerPath = join(directory(), "ledger");
    const lines = Array.from(
      { length: 20 },
      (_, i) => `${itemKey(memory(`m${i}`))} mem_${i}`,
    );
    writeFileSync(ledgerPath, `${lines.join("\n")}\n`);
    const { runtime, api } = setup((_, index) =>
      index < 5 ? json(200, {}) : json(403, { error: "invalid_scope" }),
    );
    await failure(undoIngest(runtime, api, { ledgerPath }));
    expect(parseState(read(ledgerPath))).toHaveLength(15);
    expect(existsSync(`${ledgerPath}.lock`)).toBe(false);
  });

  test("keeps the ledger when the account knows none of the ids", async () => {
    const ledgerPath = join(directory(), "ledger");
    const text = `${itemKey(memory("a"))} mem_a\n${itemKey(memory("b"))} mem_b\n`;
    writeFileSync(ledgerPath, text);
    const { runtime, api, errors } = setup(() =>
      json(404, { error: "not_found" }),
    );
    expect(await undoIngest(runtime, api, { ledgerPath })).toMatchObject({
      forgotten: 0,
      missing: 2,
    });
    expect(read(ledgerPath)).toBe(text);
    expect(errors.join("\n")).toContain("signed in to the account");
  });

  test("says so when forgets failed, instead of blaming the account", async () => {
    const ledgerPath = join(directory(), "ledger");
    const text = `${itemKey(memory("a"))} mem_a\n${itemKey(memory("b"))} mem_b\n`;
    writeFileSync(ledgerPath, text);
    const { runtime, api, errors } = setup(({ path }) =>
      path.endsWith("mem_a")
        ? json(404, { error: "not_found" })
        : json(400, { error: "bad_request" }),
    );
    expect(await undoIngest(runtime, api, { ledgerPath })).toMatchObject({
      forgotten: 0,
      missing: 1,
      failed: 1,
    });
    expect(read(ledgerPath)).toBe(text);
    expect(errors.join("\n")).toContain("1 could not be forgotten");
    expect(errors.join("\n")).not.toContain("signed in to the account");
  });

  test("a missing ledger is an error", async () => {
    const { runtime, api } = setup(accept);
    const ledgerPath = join(directory(), "none");
    expect(
      await failure(undoIngest(runtime, api, { ledgerPath })),
    ).toBeInstanceOf(CliError);
  });
});

test("defaultLedgerPath", () => {
  const { runtime } = setup(accept);
  const other = { ...runtime, baseUrl: "https://other.test" };
  expect(defaultLedgerPath(["x/m.jsonl"], runtime)).toBe("x/m.jsonl.imported");
  const path = defaultLedgerPath(["notes", "b.jsonl"], runtime);
  expect(path.startsWith(join(runtime.configDir, "ledgers"))).toBe(true);
  expect(defaultLedgerPath(["./b.jsonl", "notes/"], runtime)).toBe(path);
  expect(defaultLedgerPath(["notes", "b.jsonl"], other)).not.toBe(path);
  expect(defaultLedgerPath(["notes"], runtime)).not.toBe(path);
});

test("interrupt, resume and undo against a real server", async () => {
  const dir = directory();
  const stored = new Map<string, string>();
  let next = 0;
  let interruptAt = 6;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const { pathname } = new URL(request.url);
      if (request.headers.get("authorization") !== "Bearer live") {
        return json(401, { error: "unauthorized" });
      }
      const body = (await request.json()) as { content: string };
      if (request.method === "DELETE") {
        const id = decodeURIComponent(pathname.split("/").at(-1) ?? "");
        return stored.delete(id)
          ? json(200, { id })
          : json(404, { error: "not_found" });
      }
      const ids = pathname === "/v1/sources" ? 2 : 1;
      const memories = Array.from({ length: ids }, () => {
        const id = `mem_${next++}`;
        stored.set(id, body.content);
        return { id };
      });
      if (next >= interruptAt) {
        interruptAt = Number.POSITIVE_INFINITY;
        process.emit("SIGINT");
      }
      await Bun.sleep(5);
      return json(201, ids === 1 ? memories[0] : { memories });
    },
  });
  try {
    writeFileSync(join(dir, "doc.md"), "# Title\n\nText");
    writeFileSync(
      join(dir, "records.jsonl"),
      Array.from({ length: 30 }, (_, i) => `{"content":"m${i}"}`).join("\n"),
    );
    const errors: string[] = [];
    const runtime: Runtime = {
      baseUrl: `http://127.0.0.1:${server.port}/`,
      configDir: join(dir, "config"),
      fetch,
      env: {},
      now: Date.now,
      sleep: Bun.sleep,
      out: () => {},
      err: (line) => errors.push(line),
    };
    const api = createApi(runtime, async (options) =>
      options?.rejected ? "live" : "stale",
    );
    const items = await loadItems([dir], {});
    expect(items).toHaveLength(31);
    const ledgerPath = defaultLedgerPath([dir], runtime);

    const first = await runIngest(runtime, api, items, { ledgerPath });
    expect(first.stopped).toContain("Interrupted");
    expect(first.imported).toBeGreaterThan(0);
    expect(first.imported).toBeLessThan(31);

    const second = await runIngest(runtime, api, items, { ledgerPath });
    expect(second).toEqual({
      total: 31,
      skipped: first.imported,
      imported: 31 - first.imported,
      failed: 0,
    });
    expect(stored.size).toBe(32);

    expect(await undoIngest(runtime, api, { ledgerPath })).toEqual({
      total: 31,
      forgotten: 31,
      missing: 0,
      failed: 0,
      withoutId: 0,
    });
    expect(stored.size).toBe(0);
    expect(read(ledgerPath)).toBe("");
  } finally {
    await server.stop(true);
  }
});
