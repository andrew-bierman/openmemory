import type { OAuthConnection } from "@openmemory/client";
import { describe, expect, test } from "vitest";
import {
  computeUsageMeterState,
  filterOAuthConnections,
  formatQuotaResetUtc,
} from "./settings-model";

const CONNECTIONS: OAuthConnection[] = [
  {
    clientId: "client_cursor_01",
    disabled: false,
    name: "Cursor IDE",
    redirectUris: [],
    scopes: ["memories:read", "memories:write"],
  },
  {
    clientId: "client_claude_02",
    disabled: false,
    name: "Claude Desktop",
    redirectUris: [],
    scopes: ["memories:read"],
  },
  {
    clientId: "client_ops_03",
    disabled: false,
    name: "Ops Bot",
    redirectUris: [],
    scopes: ["graph:admin"],
  },
];

describe("computeUsageMeterState", () => {
  test("computes bounded percentage, remaining count, and warning tones", () => {
    expect(computeUsageMeterState(0, 250)).toEqual({
      barWidthPercent: 0,
      percent: 0,
      ratio: 0,
      remaining: 250,
      tone: "normal",
    });
    expect(computeUsageMeterState(2, 250)).toEqual({
      barWidthPercent: 4,
      percent: 1,
      ratio: 2 / 250,
      remaining: 248,
      tone: "normal",
    });
    expect(computeUsageMeterState(200, 250).tone).toBe("warn");
    expect(computeUsageMeterState(245, 250).tone).toBe("critical");
    expect(computeUsageMeterState(300, 250)).toMatchObject({
      barWidthPercent: 100,
      percent: 100,
      ratio: 1,
      remaining: 0,
      tone: "critical",
    });
  });

  test("handles missing or non-positive limits safely", () => {
    expect(computeUsageMeterState(10, undefined)).toEqual({
      barWidthPercent: 0,
      percent: 0,
      ratio: 0,
      remaining: 0,
      tone: "normal",
    });
    expect(computeUsageMeterState(10, 0).remaining).toBe(0);
  });
});

describe("formatQuotaResetUtc", () => {
  test("formats ISO strings and Dates deterministically in UTC", () => {
    const formatted = formatQuotaResetUtc("2026-12-31T00:00:00.000Z");
    expect(formatted).toContain("Dec 31");
    expect(formatted).toContain("UTC");
    expect(formatQuotaResetUtc(new Date("2026-12-31T00:00:00.000Z"))).toBe(
      formatted,
    );
    expect(formatQuotaResetUtc("not-a-date")).toBe("not-a-date");
  });
});

describe("filterOAuthConnections", () => {
  test("returns original array reference when query is blank", () => {
    expect(filterOAuthConnections(CONNECTIONS, "   ")).toBe(CONNECTIONS);
  });

  test("matches client name, clientId, and scopes case-insensitively", () => {
    expect(
      filterOAuthConnections(CONNECTIONS, "cursor").map((c) => c.clientId),
    ).toEqual(["client_cursor_01"]);
    expect(
      filterOAuthConnections(CONNECTIONS, "CLAUDE_02").map((c) => c.clientId),
    ).toEqual(["client_claude_02"]);
    expect(
      filterOAuthConnections(CONNECTIONS, "graph:admin").map((c) => c.clientId),
    ).toEqual(["client_ops_03"]);
  });
});
