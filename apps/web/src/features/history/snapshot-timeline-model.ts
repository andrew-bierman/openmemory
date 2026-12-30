import type { Snapshot } from "@openmemory/client";
import { snapshotReasonLabel, snapshotTitle } from "../sandboxes/sandbox-model";

export type SnapshotFilter = "all" | "manual" | "auto";

export type SnapshotDayGroup = {
  /** Local calendar day, `YYYY-MM-DD`. */
  day: string;
  label: string;
  snapshots: Snapshot[];
};

function localDay(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

export function countSnapshotsByFilter(
  snapshots: readonly Snapshot[],
): Record<SnapshotFilter, number> {
  let manual = 0;
  for (const snapshot of snapshots) {
    if (snapshot.reason === "manual") manual += 1;
  }
  return { all: snapshots.length, auto: snapshots.length - manual, manual };
}

/** Filters by reason and by a case-insensitive title / badge text query. */
export function filterSnapshots(
  snapshots: readonly Snapshot[],
  filter: SnapshotFilter,
  query: string,
): Snapshot[] {
  const needle = query.trim().toLowerCase();
  return snapshots.filter((snapshot) => {
    const manual = snapshot.reason === "manual";
    if (filter === "manual" && !manual) return false;
    if (filter === "auto" && manual) return false;
    if (!needle) return true;
    return (
      snapshotTitle(snapshot).toLowerCase().includes(needle) ||
      snapshotReasonLabel(snapshot).toLowerCase().includes(needle)
    );
  });
}

/** Groups snapshots (newest first) under "Today", "Yesterday", or a date. */
export function groupSnapshotsByDay(
  snapshots: readonly Snapshot[],
  now: Date,
): SnapshotDayGroup[] {
  const today = localDay(now);
  const yesterday = localDay(
    new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1),
  );
  const groups: SnapshotDayGroup[] = [];
  for (const snapshot of snapshots) {
    const created = new Date(snapshot.createdAt);
    const day = Number.isNaN(created.getTime())
      ? "unknown"
      : localDay(created);
    const last = groups.at(-1);
    if (last && last.day === day) {
      last.snapshots.push(snapshot);
      continue;
    }
    const label =
      day === today
        ? "Today"
        : day === yesterday
          ? "Yesterday"
          : day === "unknown"
            ? "Unknown date"
            : created.toLocaleDateString(undefined, {
                day: "numeric",
                month: "short",
                year: "numeric",
              });
    groups.push({ day, label, snapshots: [snapshot] });
  }
  return groups;
}
