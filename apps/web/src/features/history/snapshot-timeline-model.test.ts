import type { Snapshot } from "@openmemory/client";
import { describe, expect, test } from "vitest";
import {
  countSnapshotsByFilter,
  filterSnapshots,
  groupSnapshotsByDay,
} from "./snapshot-timeline-model";

function snap(id: string, createdAt: Date, extra: Partial<Snapshot> = {}) {
  return {
    createdAt: createdAt.toISOString(),
    id,
    reason: "manual",
    ...extra,
  } as unknown as Snapshot;
}

const NOW = new Date(2026, 6, 18, 12, 0, 0);
const at = (dayOffset: number, hour = 9) =>
  new Date(2026, 6, 18 + dayOffset, hour, 0, 0);

describe("filterSnapshots", () => {
  const list = [
    snap("a", at(0), { label: "Before migration" }),
    snap("b", at(0), { reason: "auto" }),
    snap("c", at(-1), { label: "Release", reason: "manual" }),
  ];

  test("filters by reason", () => {
    expect(filterSnapshots(list, "manual", "").map((s) => s.id)).toEqual([
      "a",
      "c",
    ]);
    expect(filterSnapshots(list, "auto", "").map((s) => s.id)).toEqual(["b"]);
    expect(filterSnapshots(list, "all", "")).toHaveLength(3);
  });

  test("matches label text case-insensitively, combined with the reason", () => {
    expect(filterSnapshots(list, "all", "  MIGRATION ").map((s) => s.id)).toEqual(
      ["a"],
    );
    expect(filterSnapshots(list, "auto", "migration")).toEqual([]);
  });

  test("counts each filter", () => {
    expect(countSnapshotsByFilter(list)).toEqual({ all: 3, auto: 1, manual: 2 });
  });
});

describe("groupSnapshotsByDay", () => {
  test("labels today and yesterday and keeps order", () => {
    const groups = groupSnapshotsByDay(
      [
        snap("a", at(0, 11)),
        snap("b", at(0, 8)),
        snap("c", at(-1)),
        snap("d", at(-10)),
      ],
      NOW,
    );
    expect(groups.map((g) => [g.label, g.snapshots.map((s) => s.id)])).toEqual([
      ["Today", ["a", "b"]],
      ["Yesterday", ["c"]],
      [groups[2].label, ["d"]],
    ]);
    expect(groups[2].label).not.toMatch(/Today|Yesterday/);
  });

  test("handles empty input and unparseable dates", () => {
    expect(groupSnapshotsByDay([], NOW)).toEqual([]);
    const [group] = groupSnapshotsByDay(
      [{ ...snap("x", NOW), createdAt: "nope" }],
      NOW,
    );
    expect(group.label).toBe("Unknown date");
  });
});
