import { PLAN_LIMITS, type SearchResult } from "@openmemory/core";
import { describe, expect, test, vi } from "vitest";
import type { Env } from "../src/env";
import {
  assertAsyncIngestionAllowed,
  assertMemoryContentLength,
  assertSourceContentLength,
  enforceTenantRateLimit,
  getPlanLimits,
  isProEmail,
  limitRequestUrl,
  PlanQuotaError,
  planErrorPayload,
  planRateLimitHeaders,
  resolveTenantPlan,
  resolveWorkspaceOwnerPlan,
  userPlan,
} from "../src/plans";
import { rerankSearchResults } from "../src/recall";

const baseEnv = (overrides: Partial<Env> = {}): Env =>
  ({
    EMBEDDING_MODEL: "@cf/baai/bge-small-en-v1.5",
    MEMORY_GRAPHS: {} as Env["MEMORY_GRAPHS"],
    ...overrides,
  }) as Env;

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

    const partialDb = {
      prepare(sql: string) {
        return {
          bind() {
            return {
              async first() {
                if (sql.includes("workspace")) {
                  throw new Error("no such column: plan");
                }
                return { email: "owner@example.com" };
              },
              async raw() {
                if (sql.includes("workspace")) {
                  throw new Error("no such column: plan");
                }
                return [["owner@example.com"]];
              },
            };
          },
        };
      },
    } as unknown as Env["AUTH_DB"];
    expect(
      await resolveTenantPlan(
        baseEnv({
          AUTH_DB: partialDb,
          OPENMEMORY_PRO_EMAILS: "owner@example.com",
        }),
        { userId: "user-1", isLocalHeader: false },
      ),
    ).toBe("pro");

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

  test("a failed plan lookup is an outage, not a free plan", async () => {
    const statement = {
      bind: () => statement,
      raw: async () => {
        throw new Error("D1_ERROR: network connection lost");
      },
    };
    const env = baseEnv({
      AUTH_DB: { prepare: () => statement } as unknown as Env["AUTH_DB"],
    });
    const unavailable = { code: "plan_lookup_unavailable", status: 503 };
    await expect(
      resolveTenantPlan(env, { userId: "user-1", email: "a@example.com" }),
    ).rejects.toMatchObject(unavailable);
    await expect(
      resolveTenantPlan(env, { userId: "user-1" }),
    ).rejects.toMatchObject(unavailable);
    await expect(resolveWorkspaceOwnerPlan(env, "ws-1")).rejects.toMatchObject(
      unavailable,
    );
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

    // The daily quota says when to come back; a client should not have to
    // parse the body to back off.
    expect(
      planRateLimitHeaders(error, Date.parse("2026-12-19T23:30:00.000Z")),
    ).toEqual({ "retry-after": "1800" });
    expect(
      planRateLimitHeaders(error, Date.parse("2026-12-20T00:00:05.000Z")),
    ).toEqual({ "retry-after": "1" });
    // A cap with no reset time has nothing to wait for.
    expect(
      planRateLimitHeaders(
        new PlanQuotaError({
          status: 429,
          code: "memory_limit_exceeded",
          message: "Memory limit (100) reached for free plan.",
          plan: "free",
          limit: 100,
          used: 100,
        }),
      ),
    ).toEqual({});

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

describe("enforceTenantRateLimit dashboard session reads", () => {
  const env = baseEnv({ OPENMEMORY_RATE_LIMIT_PER_MINUTE: "600" });
  const freeLimits = getPlanLimits("free");

  function fakeGraph() {
    const counts = new Map<string, number>();
    const calls: { key: string; limit: number }[] = [];
    return {
      calls,
      graph: {
        checkRateLimit: async (input: { key: string; limit: number }) => {
          calls.push(input);
          const count = (counts.get(input.key) ?? 0) + 1;
          counts.set(input.key, count);
          return {
            enabled: true,
            headers: {},
            limit: input.limit,
            limited: count > input.limit,
            remaining: Math.max(0, input.limit - count),
            retryAfterSeconds: 1,
            scope: "global" as const,
          };
        },
      },
    };
  }

  const request = (method: string) =>
    new Request("https://example.test/v1/memories", { method });

  test("dashboard session GET uses the global bucket, not the plan limit", async () => {
    const { graph, calls } = fakeGraph();
    // 61 reads: past the free plan's 60/min, well under the global 600.
    for (let i = 0; i < 61; i += 1) {
      await enforceTenantRateLimit(env, request("GET"), graph, "free", freeLimits, {
        dashboardSessionRead: true,
      });
    }
    expect(calls).toHaveLength(61);
    expect(calls.every((c) => c.key === "tenant:dashboard:rpm")).toBe(true);
    expect(calls.every((c) => c.limit === 600)).toBe(true);
  });

  test("without the verified-session flag, GET keeps the plan limit", async () => {
    const { graph, calls } = fakeGraph();
    for (let i = 0; i < 60; i += 1) {
      await expect(
        enforceTenantRateLimit(env, request("GET"), graph, "free", freeLimits),
      ).resolves.toBeUndefined();
    }
    expect(calls.every((c) => c.key === "tenant:rpm" && c.limit === 60)).toBe(true);
    await expect(
      enforceTenantRateLimit(env, request("GET"), graph, "free", freeLimits),
    ).rejects.toMatchObject({ code: "plan_rate_limited", limit: 60 });
  });

  test("dashboard session writes keep the plan bucket", async () => {
    const { graph, calls } = fakeGraph();
    await enforceTenantRateLimit(env, request("POST"), graph, "free", freeLimits, {
      dashboardSessionRead: true,
    });
    expect(calls).toEqual([{ key: "tenant:rpm", limit: 60, now: expect.any(Number) }]);
  });
});
