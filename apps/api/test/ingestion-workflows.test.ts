import { describe, expect, test } from "vitest";
import type { Env } from "../src/env";
import {
  handleMemoryExtractionQueue,
  handleSourceIngestionQueue,
  parseSourceIngestionMessage,
} from "../src/ingestion-workflows";

function makeMessage(body: unknown, attempts = 1) {
  let acked = 0;
  let retried: { delaySeconds?: number } | undefined;
  return {
    message: {
      id: crypto.randomUUID(),
      timestamp: new Date(),
      body,
      attempts,
      ack: () => {
        acked += 1;
      },
      retry: (options?: { delaySeconds?: number }) => {
        retried = options ?? {};
      },
    },
    get acked() {
      return acked;
    },
    get retried() {
      return retried;
    },
  };
}

describe("ingestion-workflows", () => {
  test("parseSourceIngestionMessage validates source and conversation payloads", () => {
    const sourceMsg = parseSourceIngestionMessage({
      sourceId: "src_1",
      tenantId: "tenant-a",
      generation: 2,
      requestedAt: "2026-06-30T00:00:00.000Z",
    });
    expect(sourceMsg).toEqual({
      kind: "source",
      version: 1,
      sourceId: "src_1",
      tenantId: "tenant-a",
      generation: 2,
      input: undefined,
      requestedAt: "2026-06-30T00:00:00.000Z",
    });

    const convMsg = parseSourceIngestionMessage({
      kind: "conversation",
      sourceId: "src_2",
      tenantId: "tenant-b",
      generation: 0,
      requestedAt: "2026-06-30T00:00:00.000Z",
    });
    expect(convMsg.kind).toBe("conversation");
    expect(convMsg.sourceId).toBe("src_2");

    expect(() => parseSourceIngestionMessage(null)).toThrow(
      "Invalid source ingestion queue message.",
    );
    expect(() =>
      parseSourceIngestionMessage({ sourceId: "", tenantId: "tenant-a" }),
    ).toThrow("Source ingestion identifiers are required.");
  });

  test("handleMemoryExtractionQueue dispatches workflow messages concurrently and retries invalid entries", async () => {
    const created: string[] = [];
    const env = {
      MEMORY_EXTRACTION_WORKFLOW: {
        create: async ({ id }: { id: string }) => {
          created.push(id);
          return { id };
        },
      },
    } as unknown as Env;

    const valid1 = makeMessage({
      version: 1,
      tenantId: "tenant-a",
      memoryId: "mem_1",
      reason: "create",
      generation: 1,
      requestedAt: "2026-06-30T00:00:00.000Z",
    });
    const valid2 = makeMessage({
      version: 1,
      tenantId: "tenant-a",
      memoryId: "mem_2",
      reason: "create",
      generation: 1,
      requestedAt: "2026-06-30T00:00:00.000Z",
    });
    const invalid = makeMessage({ bad: true }, 3);

    await handleMemoryExtractionQueue(
      {
        queue: "openmemory-memory-extraction",
        messages: [valid1.message, invalid.message, valid2.message],
        ackAll: () => {},
        retryAll: () => {},
      } as unknown as MessageBatch<unknown>,
      env,
    );

    expect(created).toHaveLength(2);
    expect(valid1.acked).toBe(1);
    expect(valid2.acked).toBe(1);
    expect(invalid.acked).toBe(0);
    expect(invalid.retried).toEqual({ delaySeconds: 30 });
  });

  test("handleSourceIngestionQueue retries malformed entries with capped backoff", async () => {
    const bad = makeMessage("not-an-object", 50);
    await handleSourceIngestionQueue(
      {
        queue: "openmemory-source-ingestion",
        messages: [bad.message],
        ackAll: () => {},
        retryAll: () => {},
      } as unknown as MessageBatch<unknown>,
      {} as Env,
    );

    expect(bad.acked).toBe(0);
    expect(bad.retried).toEqual({ delaySeconds: 300 });
  });
});
