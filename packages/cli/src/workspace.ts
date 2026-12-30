import { chmodSync, writeFileSync } from "node:fs";
import { printable } from "./ingest/errors";
import type {
  Api,
  LensAssignmentInput,
  ListMemoriesInput,
  MemoryDetail,
  SaveLensInput,
  SnapshotRecord,
  UpdateMemoryInput,
} from "./ingest/index";
import { CliError } from "./types";

type Output = { data: unknown; text: string };

export const MEMORY_LIST_STATUSES = [
  "active",
  "superseded",
  "archived",
  "forgotten",
  "historical",
  "all",
] as const;

export const MEMORY_LIST_SORTS = [
  "updated",
  "created",
  "type",
  "signals",
] as const;

export const MEMORY_LIST_ORDERS = ["asc", "desc"] as const;

export const UPDATE_RELATIONSHIPS = ["updates", "extends", "derives"] as const;

export const LENS_ACTIONS = ["list", "create", "delete", "assign"] as const;
export const SNAPSHOT_ACTIONS = ["list", "create"] as const;

function formatListRow(memory: MemoryDetail): string {
  const meta = [
    memory.type && printable(String(memory.type), 30),
    memory.status &&
      memory.status !== "active" &&
      printable(String(memory.status), 30),
    typeof memory.utilityQ === "number" && `Q=${memory.utilityQ.toFixed(2)}`,
    Array.isArray(memory.tags) &&
      memory.tags.length > 0 &&
      `tags ${memory.tags.map((t) => printable(String(t), 60)).join(",")}`,
  ]
    .filter(Boolean)
    .join(", ");
  return `[${printable(memory.id, 200)}] ${printable(memory.content, 240)}${meta ? `\n  (${meta})` : ""}`;
}

/** Runs `openmemory list`: lists memories using keyset pagination and filters. */
export async function runList(
  api: Api,
  input: ListMemoriesInput,
): Promise<Output> {
  const page = await api.listMemories(input);
  if (page.items.length === 0) {
    return { data: page, text: "No memories matched." };
  }
  const lines = page.items.map(formatListRow);
  const footer: string[] = [];
  if (typeof page.totalEstimate === "number") {
    footer.push(`showing ${page.items.length} of ~${page.totalEstimate}`);
  }
  if (page.nextCursor) {
    footer.push(`next cursor: ${printable(page.nextCursor, 400)}`);
  }
  if (footer.length > 0) {
    lines.push(`(${footer.join("; ")})`);
  }
  return { data: page, text: lines.join("\n") };
}

/** Runs `openmemory update <id> <text|->`: creates a superseding/extending/derived revision. */
export async function runUpdate(
  api: Api,
  id: string,
  input: UpdateMemoryInput,
): Promise<Output> {
  const updated = await api.updateMemory(id, input);
  if (updated === "missing") {
    throw new CliError(`No memory ${printable(id, 200)}.`);
  }
  const rel = input.relationship ?? "updates";
  return {
    data: updated,
    text: `Updated ${printable(id, 200)} -> ${printable(updated.id, 200)} (${rel}): ${printable(updated.content, 120)}`,
  };
}

function formatSnapshot(snapshot: SnapshotRecord): string {
  const parts = [
    printable(snapshot.id, 120),
    snapshot.label && `"${printable(snapshot.label, 80)}"`,
    snapshot.reason && `[${printable(snapshot.reason, 20)}]`,
    typeof snapshot.memoryCount === "number" &&
      `${snapshot.memoryCount} memories`,
    typeof snapshot.edgeCount === "number" && `${snapshot.edgeCount} edges`,
    snapshot.createdAt && printable(snapshot.createdAt, 40),
  ].filter(Boolean);
  return parts.join("  ");
}

/** Runs `openmemory snapshot [list|create]`. */
export async function runSnapshot(
  api: Api,
  action: "list" | "create",
  label?: string,
): Promise<Output> {
  if (action === "create") {
    const snapshot = await api.createSnapshot(label);
    return {
      data: snapshot,
      text: `Created snapshot ${formatSnapshot(snapshot)}.`,
    };
  }
  const result = await api.listSnapshots();
  if (result.snapshots.length === 0) {
    return { data: result, text: "No snapshots saved yet." };
  }
  const lines = result.snapshots.map(formatSnapshot);
  if (result.usage?.manual !== undefined && result.limits?.maxSnapshots !== undefined) {
    lines.push(
      `Manual snapshots: ${result.usage.manual}/${result.limits.maxSnapshots}`,
    );
  }
  return { data: result, text: lines.join("\n") };
}

/** Runs `openmemory export`: triggers a tenant export and optionally saves output. */
export async function runExport(
  api: Api,
  options: { profile?: "gemini"; outPath?: string } = {},
): Promise<Output> {
  const exported = await api.exportGraph(
    options.profile ? { profile: options.profile } : undefined,
  );
  if (options.outPath) {
    if (options.profile === "gemini" && exported.archive) {
      writeFileSync(options.outPath, Buffer.from(exported.archive, "base64"));
    } else if (exported.text) {
      writeFileSync(options.outPath, exported.text, "utf8");
    } else {
      writeFileSync(options.outPath, `${JSON.stringify(exported, null, 2)}\n`, "utf8");
    }
    chmodSync(options.outPath, 0o600);
  }
  const where = options.outPath
    ? ` (saved to ${printable(options.outPath, 200)})`
    : exported.writtenToR2
      ? " (stored in R2)"
      : "";
  return {
    data: exported,
    text: `Exported ${exported.memoryCount} memories, ${exported.edgeCount} edges (${exported.bytes} bytes) -> ${printable(exported.key, 200)}${where}.`,
  };
}

/** Runs `openmemory lens create <id> ...`. */
export async function runLensCreate(
  api: Api,
  lensId: string,
  input: SaveLensInput,
): Promise<Output> {
  const lens = await api.saveLens(lensId, input);
  return {
    data: lens,
    text: `Saved lens ${printable(lens.id, 80)} (${printable(lens.name, 120)}).`,
  };
}

/** Runs `openmemory lens delete <id>`. */
export async function runLensDelete(
  api: Api,
  lensId: string,
): Promise<Output> {
  const status = await api.deleteLens(lensId);
  if (status === "missing") {
    throw new CliError(`No lens ${printable(lensId, 80)}.`);
  }
  return {
    data: { deleted: lensId },
    text: `Deleted lens ${printable(lensId, 80)}.`,
  };
}

/** Runs `openmemory lens assign <id> ...`. */
export async function runLensAssign(
  api: Api,
  lensId: string,
  input: LensAssignmentInput,
): Promise<Output> {
  const result = await api.assignLens(lensId, input);
  const summary = [
    input.include?.length ? `+${input.include.length} included` : "",
    input.exclude?.length ? `-${input.exclude.length} excluded` : "",
    input.clear?.length ? `~${input.clear.length} cleared` : "",
  ]
    .filter(Boolean)
    .join(", ");
  return {
    data: result,
    text: `Updated lens ${printable(lensId, 80)}${summary ? ` (${summary})` : ""}.`,
  };
}
