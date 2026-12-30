import type { OAuthConnection } from "@openmemory/client";

export type UsageMeterTone = "normal" | "warn" | "critical";

export type UsageMeterState = {
  barWidthPercent: number;
  percent: number;
  ratio: number;
  remaining: number;
  tone: UsageMeterTone;
};

const UTC_RESET_FORMAT = new Intl.DateTimeFormat("en-US", {
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  month: "short",
  timeZone: "UTC",
  timeZoneName: "short",
});

/** Computes bounded percentage, remaining capacity, and severity tone for a quota meter. */
export function computeUsageMeterState(
  current: number,
  limit: number | undefined,
): UsageMeterState {
  const safeCurrent = Number.isFinite(current) ? Math.max(0, current) : 0;
  if (limit === undefined || !Number.isFinite(limit) || limit <= 0) {
    return {
      barWidthPercent: 0,
      percent: 0,
      ratio: 0,
      remaining: 0,
      tone: "normal",
    };
  }
  const ratio = Math.min(1, safeCurrent / limit);
  const percent = Math.round(ratio * 100);
  const remaining = Math.max(0, limit - safeCurrent);
  const tone: UsageMeterTone =
    ratio >= 0.95 ? "critical" : ratio >= 0.8 ? "warn" : "normal";
  return {
    barWidthPercent: Math.max(safeCurrent > 0 ? 4 : 0, percent),
    percent,
    ratio,
    remaining,
    tone,
  };
}

/** Formats a UTC quota reset timestamp using a hoisted Intl formatter. */
export function formatQuotaResetUtc(value: unknown): string {
  const raw = value instanceof Date ? value.toISOString() : String(value ?? "");
  const date = new Date(raw);
  if (!raw || Number.isNaN(date.getTime())) {
    return raw;
  }
  return UTC_RESET_FORMAT.format(date);
}

/** Filters authorized OAuth connections by name, client ID, or scope. */
export function filterOAuthConnections(
  connections: readonly OAuthConnection[],
  query: string,
): readonly OAuthConnection[] {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) {
    return connections;
  }
  return connections.filter(
    (connection) =>
      connection.name.toLowerCase().includes(trimmed) ||
      connection.clientId.toLowerCase().includes(trimmed) ||
      connection.scopes.some((scope) => scope.toLowerCase().includes(trimmed)),
  );
}
