import { describe, expect, test } from "vitest";
import { runScheduledHealthMonitor } from "../src/alerting";
import type { Env } from "../src/env";
import {
  checkOAuthRegistrationRateLimit,
  isOAuthClientRegistrationRequest,
} from "../src/operational-controls";
import {
  limitRequestUrl,
  nextUtcMidnightIso,
  resolveTenantPlan,
  resolveWorkspaceOwnerPlan,
} from "../src/plans";

describe("plans D1 query reduction and operational-controls fast paths", () => {
  test("resolveTenantPlan skips authUser D1 query when OPENMEMORY_PRO_EMAILS is unset", async () => {
    const queries: string[] = [];
    const authDb = {
      prepare(sql: string) {
        queries.push(sql);
        return {
          bind() {
            return {
              async raw() {
                if (sql.includes('from "user"')) {
                  throw new Error("unexpected authUser query");
                }
                return [["pro"]];
              },
            };
          },
        };
      },
    } as unknown as Env["AUTH_DB"];

    const plan = await resolveTenantPlan(
      { AUTH_DB: authDb } as unknown as Env,
      { userId: "user-1" },
    );
    expect(plan).toBe("pro");
    expect(queries).toHaveLength(1);
    expect(queries[0]).toContain('"workspace"');
  });

  test("resolveWorkspaceOwnerPlan executes 1 query instead of 2 with and without allowlist", async () => {
    const queriesNoAllowlist: string[] = [];
    const dbNoAllowlist = {
      prepare(sql: string) {
        queriesNoAllowlist.push(sql);
        return {
          bind() {
            return { async raw() { return [["pro"]]; } };
          },
        };
      },
    } as unknown as Env["AUTH_DB"];
    expect(
      await resolveWorkspaceOwnerPlan(
        { AUTH_DB: dbNoAllowlist } as unknown as Env,
        "ws-1",
      ),
    ).toBe("pro");
    expect(queriesNoAllowlist).toHaveLength(1);

    const queriesWithAllowlist: string[] = [];
    const dbWithAllowlist = {
      prepare(sql: string) {
        queriesWithAllowlist.push(sql);
        return {
          bind() {
            return { async raw() { return [["owner@example.com", "free"]]; } };
          },
        };
      },
    } as unknown as Env["AUTH_DB"];
    expect(
      await resolveWorkspaceOwnerPlan(
        {
          AUTH_DB: dbWithAllowlist,
          OPENMEMORY_PRO_EMAILS: "owner@example.com",
        } as unknown as Env,
        "ws-1",
      ),
    ).toBe("pro");
    expect(queriesWithAllowlist).toHaveLength(1);

    // Pre-0009 schema fallback when workspace.plan column does not exist.
    const fallbackQueries: string[] = [];
    const pre0009Db = {
      prepare(sql: string) {
        fallbackQueries.push(sql);
        return {
          bind() {
            return {
              async raw() {
                if (sql.includes('"plan"')) {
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
      await resolveWorkspaceOwnerPlan(
        {
          AUTH_DB: pre0009Db,
          OPENMEMORY_PRO_EMAILS: "owner@example.com",
        } as unknown as Env,
        "ws-1",
      ),
    ).toBe("pro");
    expect(fallbackQueries).toHaveLength(2);
  });

  test("nextUtcMidnightIso computes exact next UTC midnight and limitRequestUrl caches repo URL", () => {
    expect(nextUtcMidnightIso(Date.UTC(2026, 6, 15, 14, 30, 59, 999))).toBe(
      "2026-07-16T00:00:00.000Z",
    );
    expect(nextUtcMidnightIso(Date.UTC(2026, 6, 15, 0, 0, 0, 0))).toBe(
      "2026-07-16T00:00:00.000Z",
    );
    const first = limitRequestUrl({
      OPENMEMORY_SUPPORT_REPO: "andrew-bierman/openmemory",
    } as Env);
    const second = limitRequestUrl({
      OPENMEMORY_SUPPORT_REPO: "andrew-bierman/openmemory",
    } as Env);
    expect(first).toBe(second);
    expect(first).toContain("github.com/andrew-bierman/openmemory/issues/new");
    expect(
      limitRequestUrl({ OPENMEMORY_SUPPORT_REPO: "not a repo" } as Env),
    ).toBeUndefined();
  });

  test("oauthLimiter skips unrelated API routes and matches registration and device paths", async () => {
    const env = {} as Env;
    const normalReq = new Request("https://api.openmemory.test/v1/memories");
    expect(isOAuthClientRegistrationRequest(normalReq)).toBe(false);
    expect(await checkOAuthRegistrationRateLimit(normalReq, env)).toBeUndefined();

    const regReq = new Request(
      "https://api.openmemory.test/api/auth/oauth2/register",
      { method: "POST" },
    );
    expect(isOAuthClientRegistrationRequest(regReq)).toBe(true);
    const regResult = await checkOAuthRegistrationRateLimit(regReq, env);
    expect(regResult?.enabled).toBe(true);
  });

  test("runScheduledHealthMonitor cancels alert webhook response bodies", async () => {
    let cancelled = 0;
    const fetcher = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("alerts.example.test")) {
        const stream = new ReadableStream({
          cancel() {
            cancelled += 1;
          },
        });
        return new Response(stream, { status: 202 });
      }
      return new Response(JSON.stringify({ ok: false }), { status: 503 });
    }) as unknown as typeof fetch;

    const result = await runScheduledHealthMonitor(
      {
        OPENMEMORY_BASE_URL: "https://api.openmemory.test",
        OPENMEMORY_ALERT_WEBHOOK_URL: "https://alerts.example.test/hook",
      } as Env,
      { fetch: fetcher },
    );
    expect(result.status).toBe("unhealthy");
    expect(result.notification.sent).toBe(true);
    expect(cancelled).toBe(1);
  });
});
