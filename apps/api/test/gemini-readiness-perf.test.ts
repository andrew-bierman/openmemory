import type { MemoryRecord } from "@openmemory/core";
import { describe, expect, test } from "vitest";
import { checkDeepReadiness } from "../src/deep-readiness";
import type { Env } from "../src/env";
import { formatGeminiMemoryText } from "../src/gemini/memory-text";
import {
  buildGeminiExport,
  encodeBase64,
  resolveGeminiImport,
} from "../src/gemini/profile";
import { getReadinessSnapshot } from "../src/readiness";

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function makeMemory(
  id: string,
  content: string,
  overrides: Partial<MemoryRecord> = {},
): MemoryRecord {
  const now = "2026-06-30T12:00:00.000Z";
  return {
    id,
    content,
    source: "test",
    tags: [],
    metadata: {},
    type: "fact",
    status: "active",
    isLatest: true,
    confidence: 0.9,
    importance: 0.6,
    entityIds: [],
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe("Gemini profile/text and readiness parallelization & hot paths", () => {
  test("encodeBase64 round-trips multi-chunk binary payloads across 12 KiB boundaries", () => {
    const bytes = new Uint8Array(30_005);
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = (i * 31 + 7) & 0xff;
    }
    const encoded = encodeBase64(bytes);
    const decoded = Buffer.from(encoded, "base64");
    expect(decoded.byteLength).toBe(bytes.byteLength);
    expect(decoded.equals(bytes)).toBe(true);
  });

  test("formatGeminiMemoryText single-pass bucketing preserves canonical section order", () => {
    const text = formatGeminiMemoryText([
      { category: "instructions", statement: "Keep answers brief" },
      { category: "demographics", statement: "Lives in Utah" },
      { category: "preferences", statement: "Prefers dark mode" },
      { category: "instructions", statement: "Use TypeScript" },
    ]);
    const demoIdx = text.indexOf("Demographic Information");
    const prefIdx = text.indexOf("Interests and Preferences");
    const instIdx = text.indexOf("Instructions");
    expect(demoIdx).toBeGreaterThanOrEqual(0);
    expect(prefIdx).toBeGreaterThan(demoIdx);
    expect(instIdx).toBeGreaterThan(prefIdx);
    expect(text).toContain("Keep answers brief");
    expect(text).toContain("Use TypeScript");
  });

  test("buildGeminiExport and resolveGeminiImport preserve round-trip and filter expired/forgotten in one pass", async () => {
    const exported = await buildGeminiExport({
      exportedAt: "2026-06-30T12:00:00.000Z",
      memories: [
        makeMemory("m1", "Prefers Bun for tooling", { type: "preference" }),
        makeMemory("m2", "   "),
        makeMemory("m3", "Expired note", {
          validUntil: "2026-01-01T00:00:00.000Z",
        }),
        makeMemory("m4", "Always verify SemVer", { type: "procedure" }),
      ],
    });
    expect(exported.memoryCount).toBe(2);
    expect(exported.omittedCount).toBe(2);

    const imported = await resolveGeminiImport({
      payload: { text: exported.text },
      now: "2026-07-01T00:00:00.000Z",
      loadExisting: async () => [
        makeMemory("existing-forgotten", "Prefers Bun for tooling", {
          status: "forgotten",
        }),
        makeMemory("existing-expired", "Always verify SemVer", {
          validUntil: "2026-06-01T00:00:00.000Z",
        }),
      ],
    });
    expect(imported.summary.parsed).toBe(2);
    expect(imported.summary.forgotten).toBe(1);
    expect(imported.graphExport.memories).toHaveLength(1);
    expect(imported.graphExport.memories[0]?.content).toBe(
      "Always verify SemVer",
    );
  });

  test("checkDeepReadiness runs D1 ping, table check, and plan column probe concurrently", async () => {
    let active = 0;
    let peak = 0;
    const allThreeArrived = deferred<void>();
    const tables = [
      "user",
      "session",
      "passwordless_otp",
      "send_budget",
      "workspace",
      "workspace_member",
    ];
    const authDb = {
      prepare(query: string) {
        return {
          bind() {
            return this;
          },
          async raw() {
            active += 1;
            peak = Math.max(peak, active);
            if (peak >= 3) allThreeArrived.resolve();
            try {
              await allThreeArrived.promise;
              if (query.includes('from "sqlite_master"')) {
                return query.includes('"name" in')
                  ? tables.map((name) => [name])
                  : [[tables.length]];
              }
              return [["free"]];
            } finally {
              active -= 1;
            }
          },
        };
      },
    } as unknown as Env["AUTH_DB"];

    const res = await checkDeepReadiness({
      AUTH_DB: authDb,
      MEMORY_GRAPHS: {} as Env["MEMORY_GRAPHS"],
      EMBEDDING_MODEL: "@cf/baai/bge-small-en-v1.5",
      EMAIL: { send: async () => ({ messageId: "m1" }) },
      EMAIL_FROM: "login@biermancollective.com",
      EMAIL_MODE: "production",
      BETTER_AUTH_SECRET: "test-secret-0123456789abcdef0123456789",
      OPENMEMORY_AUTH_ALLOWED_EMAILS: "owner@example.test",
    });
    expect(res.status).toBe(200);
    expect(peak).toBe(3);
  });

  test("getReadinessSnapshot overlaps resolveTenantPlan D1 query with graph RPCs", async () => {
    const graphStarted = deferred<void>();
    const planStarted = deferred<void>();
    const authDb = {
      prepare() {
        return {
          bind() {
            return this;
          },
          async raw() {
            planStarted.resolve();
            await graphStarted.promise;
            return [["pro"]];
          },
        };
      },
    } as unknown as Env["AUTH_DB"];

    const snapshot = await getReadinessSnapshot({
      env: {
        AUTH_DB: authDb,
        MEMORY_GRAPHS: {} as Env["MEMORY_GRAPHS"],
        EMBEDDING_MODEL: "@cf/baai/bge-small-en-v1.5",
      } as Env,
      tenantId: "user-1",
      request: new Request("https://api.openmemory.test/v1/readiness"),
      sessionTenant: {
        userId: "user-1",
        email: "user-1@example.test",
      } as unknown as Parameters<typeof getReadinessSnapshot>[0]["sessionTenant"],
      graph: {
        async getStats() {
          graphStarted.resolve();
          await planStarted.promise;
          return {
            activeMemories: 1,
            totalMemories: 1,
            totalEdges: 0,
            relationshipCount: 0,
            relationshipDistribution: [],
            graphDensity: 0,
            entityCount: 0,
            tagCount: 0,
          };
        },
        async getRelationshipCatalog() {
          return [];
        },
        async getIndexInventory() {
          return {
            indexableMemories: 1,
            purgeableMemories: 0,
            indexableMemoryIds: ["m1"],
            purgeableMemoryIds: [],
          };
        },
      },
    });
    expect(snapshot.plan).toBe("pro");
  });
});
