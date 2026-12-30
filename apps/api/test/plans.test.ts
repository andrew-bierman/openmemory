import { DatabaseSync } from "node:sqlite";
import { PLAN_LIMITS, type SearchResult } from "@openmemory/core";
import { describe, expect, test, vi } from "vitest";
import type { Env } from "../src/env";
import {
  assertAsyncIngestionAllowed,
  assertMemoryContentLength,
  assertSourceContentLength,
  getPlanLimits,
  isProEmail,
  limitRequestUrl,
  PlanQuotaError,
  planErrorPayload,
  planRateLimitHeaders,
  resolveTenantPlan,
  userPlan,
} from "../src/plans";
import { rerankSearchResults } from "../src/recall";

const baseEnv = (overrides: Partial<Env> = {}): Env =>
  ({
    EMBEDDING_MODEL: "@cf/baai/bge-small-en-v1.5",
    MEMORY_GRAPHS: {} as Env["MEMORY_GRAPHS"],
    ...overrides,
  }) as Env;

function d1(sqlite: DatabaseSync) {
  return {
    prepare(sql: string) {
      let args: string[] = [];
      const statement = {
        bind(...values: string[]) {
          args = values;
          return statement;
        },
        async raw() {
          return sqlite
            .prepare(sql)
            .all(...args)
            .map((row) => Object.values(row));
        },
      };
      return statement;
    },
  } as unknown as Env["AUTH_DB"];
}

describe("plan tier resolution and GitHub upgrade CTA", () => {
  test("free tier strictly bounds usage and disables high-cost AI/async features compared to pro", () => {
    expect(PLAN_LIMITS.free.maxMemories).toBeLessThan(
      PLAN_LIMITS.pro.maxMemories,
    );
    expect(PLAN_LIMITS.free.dailyWrites).toBeLessThan(
      PLAN_LIMITS.pro.dailyWrites,
    );
    expect(PLAN_LIMITS.free.dailyRecalls).toBeLessThan(
      PLAN_LIMITS.pro.dailyRecalls,
    );
    expect(PLAN_LIMITS.free.requestsPerMinute).toBeLessThan(
      PLAN_LIMITS.pro.requestsPerMinute,
    );
    expect(PLAN_LIMITS.free.allowAiRerank).toBe(false);
    expect(PLAN_LIMITS.pro.allowAiRerank).toBe(true);
    expect(PLAN_LIMITS.free.allowAsyncIngestion).toBe(false);
    expect(PLAN_LIMITS.pro.allowAsyncIngestion).toBe(true);
  });

  test("resolves pro emails case-insensitively and defaults others to free", async () => {
    const env = baseEnv({
      OPENMEMORY_PRO_EMAILS: " Owner@Example.com , pro-user@example.com ",
    });

    expect(isProEmail(env, "owner@example.com")).toBe(true);
    expect(isProEmail(env, "PRO-USER@EXAMPLE.COM")).toBe(true);
    expect(isProEmail(env, "free-user@example.com")).toBe(false);
    expect(userPlan(env, "owner@example.com")).toBe("pro");
    expect(userPlan(env, "free-user@example.com")).toBe("free");

    expect(
      await resolveTenantPlan(env, { email: "free-user@example.com" }),
    ).toBe("free");
    expect(await resolveTenantPlan(env, { email: "owner@example.com" })).toBe(
      "pro",
    );
    expect(
      await resolveTenantPlan(env, {
        email: "free-user@example.com",
        workspacePlan: "pro",
      }),
    ).toBe("pro");
    expect(await resolveTenantPlan(env, { isLocalHeader: true })).toBe("pro");
    expect(
      await resolveTenantPlan(baseEnv({ OPENMEMORY_LOCAL_PLAN: "free" }), {
        isLocalHeader: true,
      }),
    ).toBe("free");

    const rateError = new PlanQuotaError({
      status: 429,
      code: "plan_rate_limited",
      message: "Rate limit reached.",
      plan: "free",
      limit: 60,
      retryAfterSeconds: 12,
    });
    expect(planRateLimitHeaders(rateError)).toEqual({
      "retry-after": "12",
      "x-ratelimit-limit": "60",
      "x-ratelimit-remaining": "0",
      "x-ratelimit-reset": "12",
      "x-ratelimit-scope": "tenant",
    });
  });

  test("falls back to the D1 user and workspace records, tolerating a missing plan column", async () => {
    const sqlite = new DatabaseSync(":memory:");
    sqlite.exec(
      "CREATE TABLE user(id text primary key, email text); CREATE TABLE workspace(id text primary key, owner_user_id text)",
    );
    sqlite.exec(
      "INSERT INTO user VALUES('u-pro','owner@example.com'),('u-free','free@example.com'),('u-ws','team@example.com'); INSERT INTO workspace VALUES('w1','u-free'),('w2','u-ws')",
    );
    const env = baseEnv({
      AUTH_DB: d1(sqlite),
      OPENMEMORY_PRO_EMAILS: "owner@example.com",
    });
    const plan = (userId: string) => resolveTenantPlan(env, { userId });

    // Unmigrated database: the workspace lookup fails and is ignored.
    expect(await plan("u-pro")).toBe("pro");
    expect(await plan("u-ws")).toBe("free");

    sqlite.exec(
      "ALTER TABLE workspace ADD plan text NOT NULL DEFAULT 'free'; UPDATE workspace SET plan='pro' WHERE id='w2'",
    );
    expect(await plan("u-ws")).toBe("pro");
    expect(await plan("u-free")).toBe("free");
    expect(await plan("u-missing")).toBe("free");
    sqlite.close();
  });

  test("builds a validated GitHub issue URL matching Pigeon's pattern", () => {
    const url = limitRequestUrl(
      baseEnv({ OPENMEMORY_SUPPORT_REPO: "andrew-bierman/openmemory" }),
    );
    expect(url).toBeDefined();
    const parsed = new URL(url!);
    expect(parsed.origin).toBe("https://github.com");
    expect(parsed.pathname).toBe("/andrew-bierman/openmemory/issues/new");
    expect(parsed.searchParams.get("title")).toBe(
      "Request higher usage / Pro tier",
    );
    expect(parsed.searchParams.get("body")).toContain(
      "Omit credentials, tokens, and private memory content.",
    );

    for (const invalid of [
      undefined,
      "",
      "not-a-repo",
      "https://github.com/andrew-bierman/openmemory",
      "owner/repo/extra",
      "owner/..bad",
    ]) {
      expect(
        limitRequestUrl(baseEnv({ OPENMEMORY_SUPPORT_REPO: invalid })),
      ).toBeUndefined();
    }
  });

  test("formats PlanQuotaError payloads with structured metadata and GitHub CTA", () => {
    const env = baseEnv({
      OPENMEMORY_SUPPORT_REPO: "andrew-bierman/openmemory",
    });
    const error = new PlanQuotaError({
      status: 429,
      code: "daily_write_limit_exceeded",
      message:
        "Daily write limit (50) reached for free plan. Resets at 2026-12-20T00:00:00.000Z.",
      plan: "free",
      limit: 50,
      used: 50,
      resetAt: "2026-12-20T00:00:00.000Z",
    });

    const payload = planErrorPayload(env, error);
    expect(payload).toMatchObject({
      error: "daily_write_limit_exceeded",
      plan: "free",
      limit: 50,
      used: 50,
      resetAt: "2026-12-20T00:00:00.000Z",
    });
    expect(payload.limitRequestUrl).toMatch(
      /^https:\/\/github\.com\/andrew-bierman\/openmemory\/issues\/new\?/,
    );
    expect(payload.message).toContain(payload.limitRequestUrl);
  });

  test("enforces content length and pro-only async ingestion gates", () => {
    const freeLimits = getPlanLimits("free");
    const proLimits = getPlanLimits("pro");

    expect(() =>
      assertMemoryContentLength(
        "free",
        freeLimits,
        "x".repeat(freeLimits.maxMemoryChars + 1),
      ),
    ).toThrow(PlanQuotaError);
    expect(() =>
      assertMemoryContentLength(
        "pro",
        proLimits,
        "x".repeat(freeLimits.maxMemoryChars + 1),
      ),
    ).not.toThrow();

    expect(() =>
      assertSourceContentLength(
        "free",
        freeLimits,
        freeLimits.maxSourceChars + 1,
      ),
    ).toThrow(PlanQuotaError);
    expect(() => assertAsyncIngestionAllowed("free", freeLimits)).toThrow(
      PlanQuotaError,
    );
    expect(() => assertAsyncIngestionAllowed("pro", proLimits)).not.toThrow();
  });

  test("skips Workers AI reranking on free tier without invoking AI binding", async () => {
    const run = vi.fn(async () => ({
      response: JSON.stringify({ ids: ["mem_2", "mem_1"] }),
    }));
    const env = baseEnv({
      AI: { run } as unknown as Env["AI"],
      OPENMEMORY_RERANK_MODEL: "@cf/test/reranker",
    });
    const candidates: SearchResult[] = [
      {
        id: "mem_1",
        content: "First memory",
        source: "api",
        tags: [],
        metadata: {},
        type: "fact",
        status: "active",
        isLatest: true,
        confidence: 0.9,
        importance: 0.7,
        entityIds: [],
        createdAt: "2026-12-19T00:00:00.000Z",
        updatedAt: "2026-12-19T00:00:00.000Z",
        score: 0.8,
        reason: "keyword",
      },
      {
        id: "mem_2",
        content: "Second memory",
        source: "api",
        tags: [],
        metadata: {},
        type: "fact",
        status: "active",
        isLatest: true,
        confidence: 0.9,
        importance: 0.7,
        entityIds: [],
        createdAt: "2026-12-19T00:00:00.000Z",
        updatedAt: "2026-12-19T00:00:00.000Z",
        score: 0.7,
        reason: "keyword",
      },
    ];

    const freeResults = await rerankSearchResults(env, "memory", candidates, {
      allowAiRerank: false,
    });
    expect(run).not.toHaveBeenCalled();
    expect(freeResults.map((item) => item.id)).toEqual(["mem_1", "mem_2"]);
    expect(freeResults[0]?.metadata.rerank).toMatchObject({
      status: "skipped",
      reason: "plan_requires_pro",
    });

    const proResults = await rerankSearchResults(env, "memory", candidates, {
      allowAiRerank: true,
    });
    expect(run).toHaveBeenCalledTimes(1);
    expect(proResults.map((item) => item.id)).toEqual(["mem_2", "mem_1"]);
  });
});
