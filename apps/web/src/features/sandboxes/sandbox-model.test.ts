import type {
  Memory,
  SandboxPromotePreview,
  Snapshot,
} from "@openmemory/client";
import { describe, expect, test } from "vitest";
import {
  formatBytes,
  formatRelativeTime,
  getPromoteCounts,
  readSafetySnapshot,
  snapshotReasonLabel,
  snapshotTitle,
} from "./sandbox-model";
import { parseSandboxParam, validateSandboxSearch } from "./sandbox-search";

const snapshot = (patch: Partial<Snapshot>): Snapshot => ({
  bytes: 2048,
  createdAt: "2026-12-20T10:00:00.000Z",
  edgeCount: 2,
  id: "snap_1",
  label: null,
  memoryCount: 3,
  reason: "manual",
  trigger: null,
  ...patch,
});

describe("sandbox search param", () => {
  test("keeps only well-formed sandbox ids", () => {
    expect(validateSandboxSearch({ sandbox: "3f9a1c2b7d4e" })).toEqual({
      sandbox: "3f9a1c2b7d4e",
    });
    expect(validateSandboxSearch({ sandbox: "../etc" })).toEqual({});
    expect(validateSandboxSearch({})).toEqual({});
    expect(parseSandboxParam(42)).toBeUndefined();
  });
});

describe("snapshot labels", () => {
  test("names manual and automatic snapshots", () => {
    expect(snapshotReasonLabel(snapshot({}))).toBe("Manual");
    expect(
      snapshotReasonLabel(
        snapshot({ reason: "auto", trigger: "sandbox_promote" }),
      ),
    ).toBe("Before promote");
    expect(
      snapshotReasonLabel(snapshot({ reason: "auto", trigger: "new_thing" })),
    ).toBe("Auto");
    expect(snapshotTitle(snapshot({ label: "  Before cleanup " }))).toBe(
      "Before cleanup",
    );
    expect(snapshotTitle(snapshot({ reason: "auto" }))).toBe("Safety snapshot");
  });

  test("formats sizes and relative times", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(2048)).toBe("2.0 KB");
    expect(formatBytes(3 * 1024 * 1024)).toBe("3.0 MB");
    const now = new Date("2026-12-20T12:00:00.000Z");
    expect(formatRelativeTime("2026-12-20T11:59:30.000Z", now)).toBe(
      "just now",
    );
    expect(formatRelativeTime("2026-12-20T10:00:00.000Z", now)).toBe(
      "2 hours ago",
    );
  });
});

describe("readSafetySnapshot", () => {
  test("reads created, failed and skipped outcomes", () => {
    expect(
      readSafetySnapshot({
        safetySnapshot: {
          createdAt: "x",
          snapshotId: "snap_1",
          status: "created",
        },
      }),
    ).toMatchObject({ snapshotId: "snap_1", status: "created" });
    expect(
      readSafetySnapshot({
        safetySnapshot: { status: "failed", warning: "snapshot_timeout" },
      }),
    ).toMatchObject({ status: "failed" });
    expect(
      readSafetySnapshot({
        safetySnapshot: { reason: "sandbox", status: "skipped" },
      }),
    ).toMatchObject({ status: "skipped" });
  });

  test("ignores missing or malformed outcomes", () => {
    expect(readSafetySnapshot(null)).toBeNull();
    expect(readSafetySnapshot({})).toBeNull();
    expect(
      readSafetySnapshot({ safetySnapshot: { status: "created" } }),
    ).toBeNull();
  });
});

describe("getPromoteCounts", () => {
  test("counts new, changed, forgotten and edges", () => {
    const preview = {
      candidates: { newMemoryIds: ["a", "b"], newMemoryIdsTruncated: false },
      conflicts: {
        changedMemoryIds: ["c", "d"],
        changedMemoryIdsTruncated: false,
      },
      impact: { edgesImported: 4 },
    } as unknown as SandboxPromotePreview;
    const memories = [
      { id: "c", status: "forgotten" },
      { id: "d", status: "active" },
      { id: "e", status: "forgotten" },
    ] as Memory[];
    expect(getPromoteCounts(preview, memories)).toEqual({
      changed: 2,
      edges: 4,
      forgotten: 1,
      isTruncated: false,
      new: 2,
    });
  });
});
