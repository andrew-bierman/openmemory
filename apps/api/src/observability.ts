import type { Env } from "./env";
import type { RequestLogFields } from "./operational-controls";
import { loggableErrorMessage } from "./service-errors";

/**
 * Analytics Engine takes one index of at most 96 bytes per data point and
 * throws on a point that breaks its limits. A request path is whatever the
 * caller sent, so it is cut to the index size before it is written.
 */
const MAX_PATH_LENGTH = 96;

type DataPoint = {
  blobs: string[];
  doubles: number[];
  indexes: string[];
};

/**
 * Telemetry never fails what it describes: a rejected data point is logged
 * and dropped, so the request, queue message or cron run still completes.
 */
function writeDataPoint(
  analytics: NonNullable<Env["OPENMEMORY_ANALYTICS"]>,
  point: DataPoint,
) {
  try {
    analytics.writeDataPoint(point);
  } catch (error) {
    console.warn(
      JSON.stringify({
        event: "openmemory.analytics_write_failed",
        message: loggableErrorMessage(error),
      }),
    );
  }
}

export function writeRequestAnalytics(
  env: Env,
  { durationMs, rateLimited, request, response }: RequestLogFields,
) {
  const analytics = env.OPENMEMORY_ANALYTICS;
  if (!analytics) {
    return;
  }

  const url = new URL(request.url);
  // A URL pathname is percent-encoded ASCII, so one character is one byte.
  const path = url.pathname.slice(0, MAX_PATH_LENGTH);
  const cf = request as Request & { cf?: { colo?: string } };
  const statusClass = `${Math.floor(response.status / 100)}xx`;
  writeDataPoint(analytics, {
    blobs: [
      "openmemory.request",
      request.method,
      path,
      statusClass,
      String(response.status),
      rateLimited ? "true" : "false",
      cf.cf?.colo ?? "unknown",
    ],
    doubles: [response.status, durationMs, rateLimited ? 1 : 0],
    indexes: [path],
  });
}

export function writeErrorAnalytics(
  env: Env,
  input: {
    event: string;
    message: string;
    request?: Request;
  },
) {
  const analytics = env.OPENMEMORY_ANALYTICS;
  if (!analytics) {
    return;
  }

  const path = input.request
    ? new URL(input.request.url).pathname.slice(0, MAX_PATH_LENGTH)
    : "worker";
  writeDataPoint(analytics, {
    blobs: [input.event, path, input.message.slice(0, 160)],
    doubles: [1],
    indexes: [input.event],
  });
}

export function writeScheduledHealthAnalytics(
  env: Env,
  input: {
    durationMs: number;
    failedChecks: number;
    notificationSent: boolean;
    status: "healthy" | "unhealthy";
  },
) {
  const analytics = env.OPENMEMORY_ANALYTICS;
  if (!analytics) {
    return;
  }

  writeDataPoint(analytics, {
    blobs: [
      "openmemory.scheduled_health",
      input.status,
      input.notificationSent ? "true" : "false",
    ],
    doubles: [
      input.failedChecks,
      input.durationMs,
      input.notificationSent ? 1 : 0,
    ],
    indexes: ["openmemory.scheduled_health"],
  });
}
