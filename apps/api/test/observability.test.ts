import { describe, expect, test, vi } from "vitest";
import type { Env } from "../src/env";
import {
  writeErrorAnalytics,
  writeRequestAnalytics,
  writeScheduledHealthAnalytics,
} from "../src/observability";

type DataPoint = {
  blobs: string[];
  doubles: number[];
  indexes: string[];
};

const MAX_INDEX_BYTES = 96;
const MAX_BLOB_BYTES = 16_000;

/**
 * Analytics Engine as workerd enforces it: a point that breaks a documented
 * limit is rejected with a TypeError instead of being written.
 */
function analyticsEngine(points: DataPoint[]) {
  const bytes = (value: string) => new TextEncoder().encode(value).length;
  return {
    writeDataPoint(event: unknown) {
      const point = event as DataPoint;
      if (point.indexes.length > 1) {
        throw new TypeError("Maximum of 1 indexes supported.");
      }
      if (point.indexes.some((index) => bytes(index) > MAX_INDEX_BYTES)) {
        throw new TypeError("Size of indexes[0] exceeds 96 bytes).");
      }
      if (point.blobs.length > 20) {
        throw new TypeError("Maximum of 20 blobs supported.");
      }
      const blobBytes = point.blobs.reduce(
        (total, blob) => total + bytes(blob),
        0,
      );
      if (blobBytes > MAX_BLOB_BYTES) {
        throw new TypeError("Cumulative size of blobs exceeds 16000 bytes).");
      }
      points.push(point);
    },
  };
}

function envWith(points: DataPoint[]): Env {
  return {
    EMBEDDING_MODEL: "@cf/test/embedding",
    OPENMEMORY_ANALYTICS: analyticsEngine(points),
  } as unknown as Env;
}

function requestFields(url: string) {
  return {
    durationMs: 12,
    rateLimited: false,
    request: new Request(url),
    requestId: "req_test",
    response: new Response(null, { status: 204 }),
  };
}

describe("Analytics Engine data points", () => {
  test("keeps a path that fits the index limit whole", () => {
    const points: DataPoint[] = [];
    const path = `/v1/${"a".repeat(MAX_INDEX_BYTES - 4)}`;

    writeRequestAnalytics(
      envWith(points),
      requestFields(`https://openmemory.test${path}`),
    );

    expect(points).toHaveLength(1);
    expect(points[0].indexes).toEqual([path]);
    expect(points[0].blobs[2]).toBe(path);
  });

  test("cuts a longer path to the index limit instead of losing the point", () => {
    const points: DataPoint[] = [];
    const path = `/v1/graph/${"a".repeat(200)}/neighbors`;

    expect(() =>
      writeRequestAnalytics(
        envWith(points),
        requestFields(`https://openmemory.test${path}`),
      ),
    ).not.toThrow();

    expect(points).toHaveLength(1);
    expect(points[0].indexes).toEqual([path.slice(0, MAX_INDEX_BYTES)]);
    expect(points[0].blobs[2]).toBe(path.slice(0, MAX_INDEX_BYTES));
  });

  test("cuts a longer path on an error point too", () => {
    const points: DataPoint[] = [];
    const path = `/v1/sources/${"a".repeat(8_000)}`;

    writeErrorAnalytics(envWith(points), {
      event: "openmemory.source_ingestion_error",
      message: "source failed",
      request: new Request(`https://openmemory.test${path}`),
    });

    expect(points).toHaveLength(1);
    expect(points[0].blobs[1]).toBe(path.slice(0, MAX_INDEX_BYTES));
  });

  test("writes a scheduled health point", () => {
    const points: DataPoint[] = [];

    writeScheduledHealthAnalytics(envWith(points), {
      durationMs: 42,
      failedChecks: 1,
      notificationSent: true,
      status: "unhealthy",
    });

    expect(points).toEqual([
      {
        blobs: ["openmemory.scheduled_health", "unhealthy", "true"],
        doubles: [1, 42, 1],
        indexes: ["openmemory.scheduled_health"],
      },
    ]);
  });

  test("drops a rejected point with a warning instead of failing the caller", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const env = {
      EMBEDDING_MODEL: "@cf/test/embedding",
      OPENMEMORY_ANALYTICS: {
        writeDataPoint() {
          throw new TypeError("Analytics Engine is unavailable.");
        },
      },
    } as unknown as Env;

    try {
      expect(() =>
        writeRequestAnalytics(env, requestFields("https://openmemory.test/v1")),
      ).not.toThrow();
      expect(() =>
        writeErrorAnalytics(env, {
          event: "openmemory.request_error",
          message: "boom",
        }),
      ).not.toThrow();
      expect(() =>
        writeScheduledHealthAnalytics(env, {
          durationMs: 1,
          failedChecks: 0,
          notificationSent: false,
          status: "healthy",
        }),
      ).not.toThrow();

      const logged = warn.mock.calls.map(([line]) => JSON.parse(String(line)));
      expect(logged).toEqual(
        Array.from({ length: 3 }, () => ({
          event: "openmemory.analytics_write_failed",
          message: "Analytics Engine is unavailable.",
        })),
      );
    } finally {
      warn.mockRestore();
    }
  });

  test("skips the write without a binding", () => {
    const env = { EMBEDDING_MODEL: "@cf/test/embedding" } as unknown as Env;

    expect(() =>
      writeRequestAnalytics(
        env,
        requestFields("https://openmemory.test/v1/memories"),
      ),
    ).not.toThrow();
    expect(() =>
      writeErrorAnalytics(env, {
        event: "openmemory.request_error",
        message: "boom",
      }),
    ).not.toThrow();
    expect(() =>
      writeScheduledHealthAnalytics(env, {
        durationMs: 1,
        failedChecks: 0,
        notificationSent: false,
        status: "healthy",
      }),
    ).not.toThrow();
  });
});
