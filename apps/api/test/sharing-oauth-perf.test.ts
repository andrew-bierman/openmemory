import { existsSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, test } from "vitest";
import type { Env } from "../src/env";
import { createSharedMemory, listSharedMemories } from "../src/workspace-sharing";

function createSharedWorkspaceDb(memberCount: number) {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys=ON");
  for (const name of [
    "0000_overconfident_sue_storm",
    "0001_oauth_provider_columns",
    "0002_jwks",
    "0003_workspaces",
    "0004_oauth_consent_lookup",
    "0005_oauth_grant_version",
    "0006_team_accounts",
    "0009_workspace_plan",
  ]) {
    const file = new URL(`../drizzle/${name}.sql`, import.meta.url);
    if (existsSync(file)) db.exec(readFileSync(file, "utf8"));
  }
  const insertUser = db.prepare(
    "INSERT INTO user(id,name,email,email_verified,created_at,updated_at) VALUES(?,?,?,1,1,1)",
  );
  const insertMember = db.prepare(
    "INSERT INTO workspace_member(id,workspace_id,user_id,email,role,status,accepted_at,created_at,updated_at) VALUES(?,?,?,?,?,?,1,1,1)",
  );
  const insertShare = db.prepare(
    "INSERT INTO workspace_share_directory(share_id,owner_user_id,workspace_id,memory_id,created_at) VALUES(?,?,?,?,?)",
  );

  insertUser.run("owner", "Owner", "owner@example.com");
  db.exec(
    "INSERT INTO workspace(id,owner_user_id,name,plan,created_at,updated_at) VALUES('ws-shared','owner','Shared Team','pro',1,1)",
  );
  insertMember.run(
    "mem-owner",
    "ws-shared",
    "owner",
    "owner@example.com",
    "owner",
    "active",
  );

  for (let i = 0; i < memberCount; i += 1) {
    const userId = `author-${i}`;
    insertUser.run(userId, `Author ${i}`, `${userId}@example.com`);
    insertMember.run(
      `mem-${i}`,
      "ws-shared",
      userId,
      `${userId}@example.com`,
      "member",
      "active",
    );
    insertShare.run(
      `share-${String(i).padStart(2, "0")}`,
      userId,
      "ws-shared",
      `memory-${i}`,
      100 + i,
    );
  }
  return db;
}

function createSqliteD1(
  sqlite: DatabaseSync,
  onRaw?: (sql: string) => Promise<void>,
) {
  function prepare(sql: string) {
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
        if (onRaw) await onRaw(sql);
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
  }
  return { prepare } as unknown as Env["AUTH_DB"];
}

describe("workspace-sharing hot-path ranking and concurrent setup", () => {
  test("ranks shared search results by indexOf term frequency and handles empty queries", async () => {
    const sqlite = createSharedWorkspaceDb(10);
    const env = {
      AUTH_DB: createSqliteD1(sqlite),
      MEMORY_GRAPHS: {
        idFromName: (name: string) => name,
        get: (tenantId: string) => ({
          async readMemoryShare(shareId: string, workspaceId: string) {
            const idx = Number(shareId.replace("share-", ""));
            const repeat = idx === 7 ? "deploy deploy deploy" : "deploy";
            return {
              shareId,
              workspaceId,
              ownerMembershipId: `mem-${idx}`,
              memoryId: `memory-${idx}`,
              generation: 1,
              content: `Author ${tenantId} note: ${repeat} checklist`,
              type: "fact",
              tags: idx === 3 ? ["deploy", "ops"] : ["ops"],
            };
          },
        }),
      },
    } as unknown as Env;

    const searchPage = await listSharedMemories(env, "owner", "ws-shared", {
      limit: 10,
      q: "deploy",
    });

    expect(searchPage.items).toHaveLength(10);
    // Highest term frequency (share-07: 3 occurrences) first,
    // followed by share-03 (2 occurrences: content + tag).
    expect(searchPage.items[0]?.shareId).toBe("share-07");
    expect(searchPage.items[1]?.shareId).toBe("share-03");

    const listPage = await listSharedMemories(env, "owner", "ws-shared", {
      limit: 5,
    });
    expect(listPage.items).toHaveLength(5);
  });

  test("createSharedMemory overlaps getIngestionGeneration with membership lookup", async () => {
    const sqlite = createSharedWorkspaceDb(0);
    let inFlight = 0;
    let maxInFlight = 0;
    let checkedOnce = false;
    let release!: () => void;
    const barrier = new Promise<void>((resolve) => {
      release = resolve;
    });

    const authDb = createSqliteD1(sqlite, async (sql) => {
      if (!checkedOnce && sql.includes("workspace_member")) {
        checkedOnce = true;
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        if (inFlight === 2) release();
        await barrier;
        inFlight -= 1;
      }
    });

    const grant = {
      shareId: "share-new",
      workspaceId: "ws-shared",
      memoryId: "mem-1",
      content: "shared note",
      type: "fact",
      tags: ["ops"],
      ownerMembershipId: "mem-owner",
      generation: 3,
    };

    const env = {
      AUTH_DB: authDb,
      MEMORY_GRAPHS: {
        idFromName: (name: string) => name,
        get: () => ({
          async getIngestionGeneration() {
            inFlight += 1;
            maxInFlight = Math.max(maxInFlight, inFlight);
            if (inFlight === 2) release();
            await barrier;
            inFlight -= 1;
            return 3;
          },
          async createMemoryShare() {
            return grant;
          },
          async readMemoryShare() {
            return grant;
          },
        }),
      },
    } as unknown as Env;

    const item = await createSharedMemory(env, "owner", "ws-shared", {
      memoryId: "mem-1",
      requestId: "req-1",
    });
    expect(maxInFlight).toBe(2);
    expect(item.shareId).toBe("share-new");
  });
});
