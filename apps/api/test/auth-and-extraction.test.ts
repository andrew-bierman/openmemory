import { describe, expect, test, vi } from "vitest";
import {
  isLocalDevelopmentRequest,
  resolveAuth,
  resolveTenant,
} from "../src/auth";
import type { Env } from "../src/env";
import {
  parseMemoryExtractionMessage,
  processMemoryExtractionMessage,
} from "../src/extraction-worker";

describe("auth helpers", () => {
  test("verifies API tokens with constant-time comparison and case-insensitive record lookup", async () => {
    const env = { OPENMEMORY_API_TOKEN: "super-secret-token" } as Env;

    await expect(
      resolveAuth(env, { Authorization: "Bearer super-secret-token" }),
    ).resolves.toEqual({ ok: true });
    await expect(
      resolveAuth(env, { AUTHORIZATION: "Bearer super-secret-token" }),
    ).resolves.toEqual({ ok: true });
    await expect(
      resolveAuth(env, { Authorization: "Bearer wrong-token" }),
    ).resolves.toMatchObject({ ok: false, error: "unauthorized" });
    await expect(
      resolveAuth(env, { Authorization: "super-secret-token" }),
    ).resolves.toMatchObject({ ok: false, error: "unauthorized" });
    await expect(resolveAuth(env, {})).resolves.toMatchObject({
      ok: false,
      error: "unauthorized",
    });

    expect(resolveTenant({ "X-OpenMemory-User-Id": "Alice" })).toEqual({
      tenantId: "alice",
    });
  });

  test("recognizes loopback hosts and RFC 6761 *.localhost subdomains as local development", () => {
    expect(
      isLocalDevelopmentRequest(new Request("http://[::1]:8787/v1/memories")),
    ).toBe(true);
    expect(
      isLocalDevelopmentRequest(
        new Request("http://localhost:8787/v1/memories"),
      ),
    ).toBe(true);
    expect(
      isLocalDevelopmentRequest(
        new Request("http://127.0.0.1:8787/v1/memories"),
      ),
    ).toBe(true);
    expect(
      isLocalDevelopmentRequest(
        new Request("https://my-branch.openmemory.localhost/v1/memories"),
      ),
    ).toBe(true);
    expect(
      isLocalDevelopmentRequest(
        new Request("http://api.openmemory.localhost:1355/v1/memories"),
      ),
    ).toBe(true);
    expect(
      isLocalDevelopmentRequest(
        new Request("https://openmemory.test/v1/memories"),
      ),
    ).toBe(false);
    expect(
      isLocalDevelopmentRequest(
        new Request("https://localhost.evil.test/v1/memories"),
      ),
    ).toBe(false);
    expect(
      isLocalDevelopmentRequest(
        new Request("https://notlocalhost/v1/memories"),
      ),
    ).toBe(false);
  });
});

describe("memory extraction queue validation", () => {
  test("rejects missing, empty, or invalid memoryId and tenantId instead of coercing undefined", () => {
    for (const invalid of [
      null,
      {},
      { memoryId: "mem_1" },
      { tenantId: "tenant-a" },
      { memoryId: undefined, tenantId: "tenant-a" },
      { memoryId: "mem_1", tenantId: undefined },
      { memoryId: "", tenantId: "tenant-a" },
      { memoryId: "mem_1", tenantId: "   " },
      { memoryId: 123, tenantId: "tenant-a" },
      { memoryId: "mem_1", tenantId: null },
    ]) {
      expect(() => parseMemoryExtractionMessage(invalid)).toThrow();
    }

    expect(
      parseMemoryExtractionMessage({
        memoryId: "mem_1",
        tenantId: "tenant-a",
        generation: 2,
        reason: "update",
      }),
    ).toMatchObject({
      version: 1,
      memoryId: "mem_1",
      tenantId: "tenant-a",
      generation: 2,
      reason: "update",
    });
  });

  test("processMemoryExtractionMessage fetches generation and memory concurrently", async () => {
    const started: string[] = [];
    let releaseGen: (() => void) | undefined;
    let releaseMem: (() => void) | undefined;
    const genGate = new Promise<void>((resolve) => {
      releaseGen = resolve;
    });
    const memGate = new Promise<void>((resolve) => {
      releaseMem = resolve;
    });
    const applyExtractedSignals = vi.fn(async () => ({
      applied: true,
      edges: [{ id: "e1" }],
    }));

    const env = {
      MEMORY_GRAPHS: {
        idFromName: (id: string) => id,
        get: () => ({
          getIngestionGeneration: async () => {
            started.push("gen");
            releaseMem?.();
            await genGate;
            return 2;
          },
          getMemory: async () => {
            started.push("mem");
            await memGate;
            expect(started).toContain("gen");
            expect(started).toContain("mem");
            releaseGen?.();
            return {
              id: "mem_1",
              content: "Graph Indexing depends on RAG.",
            };
          },
          applyExtractedSignals,
        }),
      },
    } as unknown as Env;

    const result = await processMemoryExtractionMessage(env, {
      version: 1,
      generation: 2,
      memoryId: "mem_1",
      tenantId: "tenant-a",
      requestedAt: "2026-07-01T00:00:00.000Z",
      reason: "create",
    });

    expect(result).toMatchObject({
      applied: true,
      edgeCount: 1,
      memoryId: "mem_1",
    });
    expect(applyExtractedSignals).toHaveBeenCalledTimes(1);

    const stale = await processMemoryExtractionMessage(env, {
      version: 1,
      generation: 1,
      memoryId: "mem_1",
      tenantId: "tenant-a",
      requestedAt: "2026-07-01T00:00:00.000Z",
      reason: "create",
    });
    expect(stale).toEqual({
      applied: false,
      edgeCount: 0,
      memoryId: "mem_1",
      reason: "not_found",
    });
    expect(applyExtractedSignals).toHaveBeenCalledTimes(1);
  });
});
