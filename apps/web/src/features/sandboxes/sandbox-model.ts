import type {
  SafetySnapshotOutcome,
  Snapshot,
  SandboxPromotePreview,
} from "@openmemory/client";

const TRIGGER_LABELS: Record<string, string> = {
  bulk_forget: "Before bulk forget",
  dream_apply: "Before dream apply",
  import_replace: "Before import",
  sandbox_promote: "Before promote",
  snapshot_restore: "Before restore",
  tenant_purge: "Before purge",
};

/** Short badge text for why a snapshot exists. */
export function snapshotReasonLabel(snapshot: Snapshot): string {
  if (snapshot.reason === "manual") {
    return "Manual";
  }
  return (
    (snapshot.trigger ? TRIGGER_LABELS[snapshot.trigger] : undefined) ?? "Auto"
  );
}

/** Row title: the user's label, else the reason. */
export function snapshotTitle(snapshot: Snapshot): string {
  const label = snapshot.label?.trim();
  if (label) {
    return label;
  }
  return snapshot.reason === "manual" ? "Snapshot" : "Safety snapshot";
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return "0 B";
  }
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const RELATIVE_STEPS: ReadonlyArray<[Intl.RelativeTimeFormatUnit, number]> = [
  ["year", 365 * 24 * 60 * 60_000],
  ["month", 30 * 24 * 60 * 60_000],
  ["week", 7 * 24 * 60 * 60_000],
  ["day", 24 * 60 * 60_000],
  ["hour", 60 * 60_000],
  ["minute", 60_000],
];

const relativeFormat = new Intl.RelativeTimeFormat("en", { numeric: "auto" });

/** "5 minutes ago"; anything under a minute reads "just now". */
export function formatRelativeTime(iso: string, now: Date): string {
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) {
    return "";
  }
  const delta = time - now.getTime();
  for (const [unit, size] of RELATIVE_STEPS) {
    if (Math.abs(delta) >= size) {
      return relativeFormat.format(Math.round(delta / size), unit);
    }
  }
  return "just now";
}

/** Locale-free timestamp so server and client markup agree. */
export function formatTimestamp(iso: string): string {
  return iso.slice(0, 16).replace("T", " ");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * Reads `safetySnapshot` from a destructive-operation response. Import and
 * dream-apply responses carry it although their client types do not.
 */
export function readSafetySnapshot(
  result: unknown,
): SafetySnapshotOutcome | null {
  if (!isRecord(result) || !isRecord(result.safetySnapshot)) {
    return null;
  }
  const outcome = result.safetySnapshot;
  if (
    (outcome.status === "created" || outcome.status === "reused") &&
    typeof outcome.snapshotId === "string"
  ) {
    return outcome as SafetySnapshotOutcome;
  }
  if (outcome.status === "failed" && typeof outcome.warning === "string") {
    return outcome as SafetySnapshotOutcome;
  }
  if (outcome.status === "skipped" && typeof outcome.reason === "string") {
    return outcome as SafetySnapshotOutcome;
  }
  return null;
}

const WARNING_LABELS: Record<string, string> = {
  snapshot_not_restorable: "the snapshot could not be restored later",
  snapshot_storage_unavailable: "snapshot storage is unavailable",
  snapshot_timeout: "the snapshot timed out",
  snapshot_write_failed: "the snapshot could not be written",
};

export function safetyWarningLabel(warning: string): string {
  return WARNING_LABELS[warning] ?? warning.replaceAll("_", " ");
}

export type PromoteCounts = {
  changed: number;
  edges: number;
  forgotten: number;
  isTruncated: boolean;
  new: number;
};

/**
 * New, changed and forgotten counts for a promote preview. Forgotten counts
 * the changed memories the sandbox has forgotten.
 */
export function getPromoteCounts(
  preview: SandboxPromotePreview,
  sandboxForgottenIds: readonly string[],
): PromoteCounts {
  const changedIds = preview.conflicts.changedMemoryIds;
  const forgottenIds = new Set(sandboxForgottenIds);
  return {
    changed: changedIds.length,
    edges: preview.impact.edgesImported,
    forgotten: changedIds.filter((id) => forgottenIds.has(id)).length,
    isTruncated:
      preview.candidates.newMemoryIdsTruncated ||
      preview.conflicts.changedMemoryIdsTruncated,
    new: preview.candidates.newMemoryIds.length,
  };
}
