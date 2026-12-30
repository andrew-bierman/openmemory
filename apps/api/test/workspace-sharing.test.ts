import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, expect, test, vi } from "vitest";
import type { Env } from "../src/env";
import {
  createSharedMemory,
  listSharedMemories,
  readSharedMemory,
  revokeSharedMemory,
} from "../src/workspace-sharing";
import { createLocalMemoryGraph } from "./support/local-memory-graph";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class MockDurableObject {
    protected ctx: unknown;
    protected env: unknown;
    constructor(ctx: unknown, env: unknown) {
      this.ctx = ctx;
      this.env = env;
    }
  },
}));

const { MemoryGraph } = await import("../src/memory-graph");
type Graph = InstanceType<typeof MemoryGraph>;

// Real migrations, real membership checks and real owner graphs: the directory
// SQL and the share grants are what decide every outcome below.
function database() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys=ON");
  const dir = new URL("../drizzle/", import.meta.url);
  for (const name of readdirSync(dir)
    .filter((file) => file.endsWith(".sql"))
    .sort())
    sqlite.exec(readFileSync(new URL(name, dir), "utf8"));
  return sqlite;
}

function d1(sqlite: DatabaseSync) {
  return {
    prepare(sql: string) {
      let args: (string | number | null)[] = [];
      const statement = {
        bind(...values: (string | number | null)[]) {
          args = values;
          return statement;
        },
        async first() {
          return sqlite.prepare(sql).get(...args) ?? null;
        },
        async raw() {
          const prepared = sqlite.prepare(sql) as ReturnType<
            DatabaseSync["prepare"]
          > & { setReturnArrays(enabled: boolean): void };
          prepared.setReturnArrays(true);
          return prepared.all(...args) as unknown as unknown[][];
        },
        async all() {
          return { results: sqlite.prepare(sql).all(...args) };
        },
        async run() {
          const result = sqlite.prepare(sql).run(...args);
          return { meta: { changes: Number(result.changes) }, results: [] };
        },
      };
      return statement;
    },
  };
}

let sqlite: DatabaseSync;
let graphs: Map<string, Graph>;
let env: Env;

function addMember(id: string, userId: string, workspaceId = "team") {
  sqlite
    .prepare(
      "INSERT INTO workspace_member(id,workspace_id,user_id,email,role,status,accepted_at,created_at,updated_at) VALUES(?,?,?,?,'member','active',1,1,1)",
    )
    .run(id, workspaceId, userId, `${userId}@example.com`);
}
const removeMember = (id: string) =>
  sqlite.prepare("DELETE FROM workspace_member WHERE id=?").run(id);
const directory = () =>
  sqlite
    .prepare(
      "SELECT share_id,owner_user_id,workspace_id,memory_id FROM workspace_share_directory ORDER BY share_id",
    )
    .all();

beforeEach(async () => {
  sqlite = database();
  for (const id of ["boss", "owner", "reader", "outsider"])
    sqlite
      .prepare(
        "INSERT INTO user(id,name,email,email_verified,created_at,updated_at) VALUES(?,?,?,0,1,1)",
      )
      .run(id, id, `${id}@example.com`);
  for (const [id, owner] of [
    ["team", "boss"],
    ["other", "outsider"],
  ])
    sqlite
      .prepare(
        "INSERT INTO workspace(id,owner_user_id,name,created_at,updated_at) VALUES(?,?,?,1,1)",
      )
      .run(id, owner, id);
  addMember("owner-1", "owner");
  addMember("reader-1", "reader");
  addMember("reader-other", "reader", "other");
  graphs = new Map();
  for (const id of ["owner", "reader", "outsider"])
    graphs.set(id, (await createLocalMemoryGraph(MemoryGraph)).graph);
  env = {
    AUTH_DB: d1(sqlite),
    MEMORY_GRAPHS: {
      idFromName: (id: string) => id,
      get: (id: string) => graphs.get(id),
    },
  } as unknown as Env;
});

const ownerGraph = () => graphs.get("owner") as Graph;

async function share(content: string, extra: Record<string, unknown> = {}) {
  const memory = await ownerGraph().createMemory({ content, ...extra });
  return createSharedMemory(env, "owner", "team", {
    memoryId: memory.id,
    requestId: `intent-${memory.id}`,
  });
}

/** Run `during` while the first graph grant read of a shared read is in flight. */
function interleave(during: () => unknown) {
  const graph = ownerGraph();
  const read = graph.readMemoryShare.bind(graph);
  const spy = vi
    .spyOn(graph, "readMemoryShare")
    .mockImplementationOnce(async (shareId, workspaceId) => {
      const grant = await read(shareId, workspaceId);
      expect(grant).toBeDefined();
      await during();
      return grant;
    });
  return spy;
}

test("shared reads project only selected content and explicit owner attribution", async () => {
  const created = await share("selected launch plan", {
    tags: ["launch"],
    metadata: { secret: "private" },
    source: "private-source",
    entityIds: ["secret-entity"],
  });
  const item = await readSharedMemory(env, "reader", "team", created.shareId);
  expect(item).toEqual({
    shareId: created.shareId,
    workspaceId: "team",
    ownerUserId: "owner",
    memoryId: created.memoryId,
    content: "selected launch plan",
    type: "fact",
    tags: ["launch"],
  });
  expect(
    await readSharedMemory(env, "reader", "team", "missing"),
  ).toBeUndefined();
  // Membership in another workspace does not expose a team share there.
  expect(
    await readSharedMemory(env, "reader", "other", created.shareId),
  ).toBeUndefined();
  await expect(
    readSharedMemory(env, "outsider", "team", created.shareId),
  ).rejects.toMatchObject({ status: 404 });
});

test("share creation selects only the authenticated owner's graph and checks membership", async () => {
  const memory = await ownerGraph().createMemory({ content: "mine" });
  const input = { memoryId: memory.id, requestId: "intent" };
  // Another member cannot share a memory that only exists in the owner's graph.
  await expect(
    createSharedMemory(env, "reader", "team", input),
  ).rejects.toThrow("share_unavailable");
  await expect(
    createSharedMemory(env, "outsider", "team", input),
  ).rejects.toMatchObject({ status: 404 });
  expect(directory()).toEqual([]);
  const created = await createSharedMemory(env, "owner", "team", input);
  expect(directory()).toEqual([
    {
      share_id: created.shareId,
      owner_user_id: "owner",
      workspace_id: "team",
      memory_id: memory.id,
    },
  ]);
});

test("membership removal and sharer rejoin cannot revive or finish an old shared read", async () => {
  const { shareId } = await share("launch plan");
  interleave(() => removeMember("reader-1"));
  expect(
    await readSharedMemory(env, "reader", "team", shareId),
  ).toBeUndefined();
  addMember("reader-2", "reader");
  expect(await readSharedMemory(env, "reader", "team", shareId)).toBeDefined();
  // The sharer leaving mid-read suppresses that read too.
  interleave(() => removeMember("owner-1"));
  expect(
    await readSharedMemory(env, "reader", "team", shareId),
  ).toBeUndefined();
  addMember("owner-2", "owner");
  expect(
    await readSharedMemory(env, "reader", "team", shareId),
  ).toBeUndefined();
});

test("revocation between checks suppresses content and stale directory cannot authorize", async () => {
  const { shareId } = await share("launch plan");
  interleave(() => ownerGraph().revokeMemoryShare(shareId, "team"));
  expect(
    await readSharedMemory(env, "reader", "team", shareId),
  ).toBeUndefined();
  expect(directory()).toHaveLength(1);
  expect((await listSharedMemories(env, "reader", "team", {})).items).toEqual(
    [],
  );
});

test("page search is authorized-only and rejects cross-workspace cursors", async () => {
  const created = await share("selected launch plan", {
    metadata: { secret: "hidden-term" },
  });
  const page = await listSharedMemories(env, "reader", "team", {
    q: "launch",
    limit: 1,
  });
  expect(page.items.map((item) => item.shareId)).toEqual([created.shareId]);
  expect(page.ranking).toBe("page-local");
  expect(page.nextCursor).toBeUndefined();
  expect(
    (await listSharedMemories(env, "reader", "team", { q: "hidden-term" }))
      .items,
  ).toEqual([]);
  expect((await listSharedMemories(env, "reader", "other", {})).items).toEqual(
    [],
  );
  await expect(
    listSharedMemories(env, "reader", "team", {
      cursor: btoa(JSON.stringify(["other", 1, "share"])),
    }),
  ).rejects.toMatchObject({ status: 400 });
});

test("directory failures fail closed; revocation stays effective despite cleanup failure", async () => {
  const { shareId } = await share("launch plan");
  const memory = await ownerGraph().createMemory({ content: "second" });
  sqlite.exec("DROP TABLE workspace_share_directory");
  await expect(
    createSharedMemory(env, "owner", "team", {
      memoryId: memory.id,
      requestId: "intent",
    }),
  ).rejects.toThrow();
  expect(await ownerGraph().readMemoryShare(shareId, "team")).toBeDefined();
  await expect(
    revokeSharedMemory(env, "owner", "team", shareId),
  ).rejects.toThrow();
  expect(await ownerGraph().readMemoryShare(shareId, "team")).toBeUndefined();
});

test("revocation removes only the caller's directory entry", async () => {
  const { shareId } = await share("launch plan");
  await revokeSharedMemory(env, "reader", "team", shareId);
  expect(directory()).toHaveLength(1);
  expect(await readSharedMemory(env, "reader", "team", shareId)).toBeDefined();
  await revokeSharedMemory(env, "owner", "team", shareId);
  expect(directory()).toEqual([]);
  expect(
    await readSharedMemory(env, "reader", "team", shareId),
  ).toBeUndefined();
});

test("shared search ranks only authorized page entries by matching term frequency", async () => {
  const contents = [
    "launch plan",
    "launch launch launch hidden",
    "launch launch plan",
    "launch later",
  ];
  const ids: string[] = [];
  for (const [index, content] of contents.entries()) {
    const { shareId } = await share(content);
    ids.push(shareId);
    sqlite
      .prepare(
        "UPDATE workspace_share_directory SET created_at=? WHERE share_id=?",
      )
      .run(index + 1, shareId);
  }
  const [low, hidden, high, later] = ids;
  await ownerGraph().revokeMemoryShare(hidden, "team");
  const first = await listSharedMemories(env, "reader", "team", {
    q: "launch",
    limit: 2,
  });
  expect(first.items.map((item) => item.shareId)).toEqual([high, low]);
  expect(first.nextCursor).toEqual(expect.any(String));
  const second = await listSharedMemories(env, "reader", "team", {
    q: "launch",
    limit: 2,
    cursor: first.nextCursor,
  });
  expect(second.items.map((item) => item.shareId)).toEqual([later]);
  expect(second.nextCursor).toBeUndefined();
});
