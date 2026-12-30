import { describe, expect, test, vi } from "vitest";
import { runScheduledHealthMonitor } from "../src/alerting";
import type { Env } from "../src/env";

describe("scheduled health monitor", () => {
  test("reports healthy checks without sending notifications", async () => {
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/health")) {
        return Response.json({ ok: true, service: "openmemory-api" });
      }
      return Response.json({
        resource: "https://openmemory.test/mcp",
        authorization_servers: [
          "https://openmemory.test/.well-known/oauth-authorization-server/api/auth",
        ],
      });
    });

    const result = await runScheduledHealthMonitor(
      { OPENMEMORY_BASE_URL: "https://openmemory.test" } as Env,
      { fetch: fetcher as typeof fetch },
    );

    expect(result.status).toBe("healthy");
    expect(result.checks.map(({ name, ok }) => [name, ok])).toEqual([
      ["health", true],
      ["oauth_protected_resource", true],
    ]);
    expect(result.notification).toEqual({
      attempted: false,
      destinations: [],
      sent: false,
    });
  });

  test("sends configured webhook on failed checks", async () => {
    const delivered: RequestInit[] = [];
    const fetcher = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith("/health")) {
          return Response.json(
            { ok: false, service: "openmemory-api" },
            { status: 503 },
          );
        }
        if (url === "https://alerts.example.com/openmemory") {
          delivered.push(init ?? {});
          return Response.json({ ok: true });
        }
        return Response.json({
          resource: "https://openmemory.test/mcp",
          authorization_servers: [
            "https://openmemory.test/.well-known/oauth-authorization-server/api/auth",
          ],
        });
      },
    );

    const result = await runScheduledHealthMonitor(
      {
        OPENMEMORY_BASE_URL: "https://openmemory.test",
        OPENMEMORY_ALERT_WEBHOOK_URL: "https://alerts.example.com/openmemory",
        OPENMEMORY_ALERT_WEBHOOK_TOKEN: "alert-token",
      } as Env,
      { fetch: fetcher as typeof fetch },
    );

    expect(result.status).toBe("unhealthy");
    expect(result.notification).toMatchObject({
      attempted: true,
      destinations: ["webhook"],
      sent: true,
    });
    expect(delivered).toHaveLength(1);
    expect(delivered[0]?.method).toBe("POST");
    expect(delivered[0]?.headers).toMatchObject({
      authorization: "Bearer alert-token",
      "content-type": "application/json",
    });
    expect(JSON.parse(String(delivered[0]?.body))).toMatchObject({
      event: "openmemory.scheduled_health_failed",
      failedChecks: [{ name: "health", ok: false, status: 503 }],
    });
  });

  test("sends PagerDuty trigger events for failed checks", async () => {
    const fetcher = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith("/health")) {
          return Response.json({ ok: true, service: "openmemory-api" });
        }
        if (url.endsWith("/.well-known/oauth-protected-resource/mcp")) {
          return Response.json({ error: "missing metadata" }, { status: 502 });
        }
        if (url === "https://events.pagerduty.com/v2/enqueue") {
          expect(init?.method).toBe("POST");
          const body = JSON.parse(String(init?.body)) as {
            routing_key: string;
            event_action: string;
            dedup_key: string;
            payload: {
              summary: string;
              source: string;
              severity: string;
              custom_details: {
                event: string;
                failedChecks: unknown[];
              };
            };
          };
          expect(body.routing_key).toBe("pagerduty-routing-key");
          expect(body.event_action).toBe("trigger");
          expect(body.dedup_key).toBe(
            "openmemory.scheduled_health_failed:https://openmemory.test",
          );
          expect(body.payload).toMatchObject({
            source: "https://openmemory.test",
            severity: "critical",
          });
          expect(body.payload.summary).toContain(
            "OpenMemory scheduled health failed",
          );
          expect(body.payload.custom_details.event).toBe(
            "openmemory.scheduled_health_failed",
          );
          expect(body.payload.custom_details.failedChecks).toHaveLength(1);
          return Response.json({ status: "success" });
        }
        throw new Error(`Unexpected fetch: ${url}`);
      },
    );

    const result = await runScheduledHealthMonitor(
      {
        OPENMEMORY_BASE_URL: "https://openmemory.test",
        OPENMEMORY_ALERT_PAGERDUTY_ROUTING_KEY: "pagerduty-routing-key",
      } as Env,
      { fetch: fetcher as typeof fetch },
    );

    expect(result.status).toBe("unhealthy");
    expect(result.notification).toMatchObject({
      attempted: true,
      destinations: ["pagerduty"],
      sent: true,
    });
  });

  test("reports notification failure when PagerDuty rejects the event", async () => {
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "https://events.pagerduty.com/v2/enqueue") {
        return Response.json({ error: "invalid routing key" }, { status: 403 });
      }
      return Response.json({ error: "down" }, { status: 500 });
    });

    const result = await runScheduledHealthMonitor(
      {
        OPENMEMORY_BASE_URL: "https://openmemory.test",
        OPENMEMORY_ALERT_PAGERDUTY_ROUTING_KEY: "bad-routing-key",
      } as Env,
      { fetch: fetcher as typeof fetch },
    );

    expect(result.status).toBe("unhealthy");
    expect(result.notification).toEqual({
      attempted: true,
      destinations: ["pagerduty"],
      sent: false,
      error: "alert_destination_failed:403",
    });
  });

  test("records unhealthy checks when no destination is configured", async () => {
    const fetcher = vi.fn(async () =>
      Response.json({ error: "down" }, { status: 500 }),
    );

    const result = await runScheduledHealthMonitor(
      { OPENMEMORY_BASE_URL: "https://openmemory.test" } as Env,
      { fetch: fetcher as typeof fetch },
    );

    expect(result.status).toBe("unhealthy");
    expect(result.notification).toEqual({
      attempted: false,
      destinations: [],
      sent: false,
    });
    expect(result.checks.map(({ name, ok }) => [name, ok])).toEqual([
      ["health", false],
      ["oauth_protected_resource", false],
    ]);
  });

  test("falls back to BETTER_AUTH_URL and then a safe local default when OPENMEMORY_BASE_URL is unset", async () => {
    const requestedUrls: string[] = [];
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.endsWith("/health")) {
        return Response.json({ ok: true, service: "openmemory-api" });
      }
      return Response.json({
        resource: `${new URL(url).origin}/mcp`,
        authorization_servers: [
          `${new URL(url).origin}/.well-known/oauth-authorization-server/api/auth`,
        ],
      });
    });

    const fromAuthUrl = await runScheduledHealthMonitor(
      { BETTER_AUTH_URL: "https://auth.example.test/api/auth" } as Env,
      { fetch: fetcher as typeof fetch },
    );
    expect(fromAuthUrl.status).toBe("healthy");
    expect(fromAuthUrl.baseUrl).toBe("https://auth.example.test");

    requestedUrls.length = 0;
    const fromDefault = await runScheduledHealthMonitor({} as Env, {
      fetch: fetcher as typeof fetch,
    });

    expect(fromDefault.status).toBe("healthy");
    expect(fromDefault.baseUrl).toBe("http://127.0.0.1:8787");
    expect(requestedUrls).toEqual([
      "http://127.0.0.1:8787/health",
      "http://127.0.0.1:8787/.well-known/oauth-protected-resource/mcp",
    ]);
  });
});
