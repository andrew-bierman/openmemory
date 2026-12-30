import { describe, expect, test, vi } from "vitest";
import { workflowInstanceId } from "../src/background-work";
import type { Env } from "../src/env";
import { deleteTenantExports } from "../src/export-storage";
import { readOAuthClientRequest } from "../src/oauth-client-request";
import { writeRequestAnalytics } from "../src/observability";
import {
  isOperatorRoute,
  parseOperatorAuditAction,
} from "../src/operator-admin";

describe("edge, operator, observability, background-work, and export-storage hot-path checks", () => {
  test("workflowInstanceId returns deterministic 64-hex SHA-256 suffix", async () => {
    const id = await workflowInstanceId("extract", "tenant-a", "mem_1", 2);
    expect(id).toMatch(/^extract-[0-9a-f]{64}$/);
    expect(await workflowInstanceId("extract", "tenant-a", "mem_1", 2)).toBe(
      id,
    );
  });

  test("writeRequestAnalytics handles query strings, root URLs, and dot-segment fallback parity", () => {
    const points: Array<{
      blobs: string[];
      doubles: number[];
      indexes: string[];
    }> = [];
    const env = {
      OPENMEMORY_ANALYTICS: {
        writeDataPoint(point: {
          blobs: string[];
          doubles: number[];
          indexes: string[];
        }) {
          points.push(point);
        },
      },
    } as unknown as Env;

    for (const [url, status, expectedPath, expectedClass] of [
      ["https://openmemory.test", 200, "/", "2xx"],
      ["https://openmemory.test/v1/memories?limit=20#top", 201, "/v1/memories", "2xx"],
      ["https://openmemory.test/v1/a/../b?x=1", 404, "/v1/b", "4xx"],
      ["https://openmemory.test/v1/err", 503, "/v1/err", "5xx"],
    ] as const) {
      writeRequestAnalytics(env, {
        durationMs: 5,
        rateLimited: false,
        request: new Request(url),
        requestId: "req_1",
        response: new Response(null, { status }),
      });
      const last = points.at(-1);
      expect(last?.blobs[2]).toBe(expectedPath);
      expect(last?.blobs[3]).toBe(expectedClass);
      expect(last?.indexes).toEqual([expectedPath]);
    }
  });

  test("deleteTenantExports pipelines multi-page R2 listing with batch deletes", async () => {
    let deleteStarted = false;
    let secondListSawConcurrentDelete = false;
    let releaseDelete!: () => void;
    const deleteGate = new Promise<void>((resolve) => {
      releaseDelete = resolve;
    });

    const list = vi.fn(
      async ({ cursor }: { prefix?: string; cursor?: string }) => {
        if (!cursor) {
          return {
            objects: [{ key: "tenant-a/exports/1.json" }],
            truncated: true,
            cursor: "page-2",
          };
        }
        secondListSawConcurrentDelete = true;
        if (deleteStarted) releaseDelete();
        return {
          objects: [{ key: "tenant-a/exports/2.json" }],
          truncated: false,
        };
      },
    );
    const del = vi.fn(async (keys: string[]) => {
      if (keys[0]?.endsWith("1.json")) {
        deleteStarted = true;
        if (secondListSawConcurrentDelete) releaseDelete();
        await deleteGate;
      }
    });

    const res = await deleteTenantExports(
      { MEMORY_EXPORTS: { list, delete: del } } as unknown as Env,
      "tenant-a",
    );
    expect(secondListSawConcurrentDelete).toBe(true);
    expect(res).toEqual({
      r2Configured: true,
      prefix: "tenant-a/exports/",
      attempted: 2,
      deleted: 2,
      failed: 0,
    });
    expect(list).toHaveBeenCalledTimes(2);
    expect(del).toHaveBeenCalledTimes(2);

    const syncFail = await deleteTenantExports(
      { MEMORY_EXPORTS: {} } as unknown as Env,
      "tenant-a",
    );
    expect(syncFail).toMatchObject({
      r2Configured: true,
      prefix: "tenant-a/exports/",
      attempted: 0,
      deleted: 0,
      failed: 1,
    });
    expect(syncFail.error).toBeTypeOf("string");
  });

  test("readOAuthClientRequest handles single-chunk fast path and case-insensitive content-type", async () => {
    const req = new Request("https://openmemory.test/v1/oauth/clients", {
      method: "POST",
      headers: { "content-type": "APPLICATION/JSON; charset=utf-8" },
      body: JSON.stringify({ client_name: "CLI" }),
    });
    expect(await readOAuthClientRequest(req)).toEqual({
      input: { client_name: "CLI" },
    });
  });

  test("isOperatorRoute and parseOperatorAuditAction preserve prefix & decoding invariants", () => {
    expect(isOperatorRoute("/v1/operator")).toBe(true);
    expect(isOperatorRoute("/v1/operator/tenants")).toBe(true);
    expect(isOperatorRoute("/v1/operators")).toBe(false);
    expect(isOperatorRoute("/v1/memories")).toBe(false);

    expect(
      parseOperatorAuditAction(
        "operator.plan_updated:free->pro|actor=ops@example.com|reason=VIP%20upgrade",
      ),
    ).toEqual({
      kind: "operator.plan_updated",
      fromPlan: "free",
      toPlan: "pro",
      actorEmail: "ops@example.com",
      reason: "VIP upgrade",
    });
  });
});
