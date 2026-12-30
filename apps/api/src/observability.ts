import type { Env } from "./env";
import type { RequestLogFields } from "./operational-controls";
import { loggableErrorMessage } from "./service-errors";

/**
 * Analytics Engine takes one index of at most 96 bytes per data point and
 * throws on a point that breaks its limits. A request path is whatever the
 * caller sent, so it is cut to the index size before it is written.
 */
const MAX_PATH_LENGTH = 96;

function extractRequestPath(url: string): string {
  const schemeEnd = url.indexOf("://");
  if (schemeEnd > 0) {
    const scheme = url.slice(0, schemeEnd);
    if (scheme === "https" || scheme === "http") {
      const pathStart = url.indexOf("/", schemeEnd + 3);
      if (pathStart === -1) return "/";
      let pathEnd = url.length;
      const queryIndex = url.indexOf("?", pathStart);
      if (queryIndex !== -1 && queryIndex < pathEnd) pathEnd = queryIndex;
      const hashIndex = url.indexOf("#", pathStart);
      if (hashIndex !== -1 && hashIndex < pathEnd) pathEnd = hashIndex;
      const rawPath = url.slice(pathStart, pathEnd);
      if (
        !rawPath.includes("/.") &&
        !rawPath.includes("\\") &&
        isAsciiString(rawPath)
      ) {
        return rawPath.length > MAX_PATH_LENGTH
          ? rawPath.slice(0, MAX_PATH_LENGTH)
          : rawPath;
      }
    }
  }
  return new URL(url).pathname.slice(0, MAX_PATH_LENGTH);
}

function isAsciiString(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    if (value.charCodeAt(i) > 127) return false;
  }
  return true;
}

function statusClassFor(status: number): string {
  if (status >= 200 && status < 300) return "2xx";
  if (status >= 400 && status < 500) return "4xx";
  if (status >= 500 && status < 600) return "5xx";
  if (status >= 300 && status < 400) return "3xx";
  if (status >= 100 && status < 200) return "1xx";
  return `${Math.floor(status / 100)}xx`;
}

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

  // A URL pathname is percent-encoded ASCII, so one character is one byte.
  const path = extractRequestPath(request.url);
  const cf = request as Request & { cf?: { colo?: string } };
  const statusClass = statusClassFor(response.status);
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

  const path = input.request ? extractRequestPath(input.request.url) : "worker";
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
