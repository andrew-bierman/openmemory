import { chmodSync, writeFileSync } from "node:fs";
import { printable } from "./ingest/errors";
import type {
  Api,
  LensAssignmentInput,
  LensPreviewInput,
  ListMemoriesInput,
  MemoryDetail,
  PromoteSandboxInput,
  RestoreSnapshotInput,
  SandboxRecord,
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

export const LENS_ACTIONS = [
  "list",
  "create",
  "delete",
  "assign",
  "preview",
  "hidden",
] as const;
export const SNAPSHOT_ACTIONS = [
  "list",
  "create",
  "restore",
  "delete",
] as const;
export const SNAPSHOT_RESTORE_MODES = ["replace", "merge"] as const;
export const CONFLICT_POLICIES = [
  "skip",
  "overwrite",
  "semantic_merge",
] as const;
export const SANDBOX_ACTIONS = [
  "list",
  "create",
  "promote",
  "delete",
] as const;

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

/** Runs `openmemory snapshot restore <id> ...`. */
export async function runSnapshotRestore(
  api: Api,
  snapshotId: string,
  input: RestoreSnapshotInput,
): Promise<Output> {
  const result = await api.restoreSnapshot(snapshotId, input);
  if (result === "missing") {
    throw new CliError(`No snapshot ${printable(snapshotId, 120)}.`);
  }
  const verb = input.preview ? "Previewed restore of" : "Restored";
  const mode = input.mode ?? "replace";
  const summary = [
    typeof result.memoriesToImport === "number" &&
      `${result.memoriesToImport} memories to import`,
    typeof result.importedMemories === "number" &&
      `${result.importedMemories} memories imported`,
    typeof result.importedEdges === "number" &&
      `${result.importedEdges} edges imported`,
  ]
    .filter(Boolean)
    .join(", ");
  return {
    data: result,
    text: `${verb} snapshot ${printable(snapshotId, 120)} (mode=${mode}${summary ? `, ${summary}` : ""}).`,
  };
}

/** Runs `openmemory snapshot delete <id>`. */
export async function runSnapshotDelete(
  api: Api,
  snapshotId: string,
): Promise<Output> {
  const status = await api.deleteSnapshot(snapshotId);
  if (status === "missing") {
    throw new CliError(`No snapshot ${printable(snapshotId, 120)}.`);
  }
  return {
    data: { deleted: true, id: snapshotId },
    text: `Deleted snapshot ${printable(snapshotId, 120)}.`,
  };
}

function formatSandbox(sandbox: SandboxRecord): string {
  const parts = [
    printable(sandbox.id, 40),
    `"${printable(sandbox.name, 80)}"`,
    typeof sandbox.seededMemoryCount === "number" &&
      `${sandbox.seededMemoryCount} memories`,
    typeof sandbox.seededEdgeCount === "number" &&
      `${sandbox.seededEdgeCount} edges`,
    sandbox.createdAt && printable(sandbox.createdAt, 40),
  ].filter(Boolean);
  return parts.join("  ");
}

/** Runs `openmemory sandbox list`. */
export async function runSandboxList(api: Api): Promise<Output> {
  const result = await api.listSandboxes();
  if (result.sandboxes.length === 0) {
    return { data: result, text: "No sandboxes exist yet." };
  }
  const lines = result.sandboxes.map(formatSandbox);
  if (result.limits?.maxSandboxes !== undefined) {
    lines.push(
      `Sandboxes: ${result.sandboxes.length}/${result.limits.maxSandboxes}`,
    );
  }
  return { data: result, text: lines.join("\n") };
}

/** Runs `openmemory sandbox create <name>`. */
export async function runSandboxCreate(
  api: Api,
  name: string,
): Promise<Output> {
  const sandbox = await api.createSandbox(name);
  return {
    data: sandbox,
    text: `Created sandbox ${formatSandbox(sandbox)}. Use --sandbox ${printable(sandbox.id, 40)} to target it.`,
  };
}

/** Runs `openmemory sandbox promote <id> ...`. */
export async function runSandboxPromote(
  api: Api,
  sandboxId: string,
  input: PromoteSandboxInput = {},
): Promise<Output> {
  const result = await api.promoteSandbox(sandboxId, input);
  if (result === "missing") {
    throw new CliError(`No sandbox ${printable(sandboxId, 40)}.`);
  }
  const verb = input.preview ? "Previewed promotion of" : "Promoted";
  const summary = [
    typeof result.memoriesToImport === "number" &&
      `${result.memoriesToImport} memories`,
    typeof result.importedMemories === "number" &&
      `${result.importedMemories} memories merged`,
    typeof result.importedEdges === "number" &&
      `${result.importedEdges} edges merged`,
  ]
    .filter(Boolean)
    .join(", ");
  return {
    data: result,
    text: `${verb} sandbox ${printable(sandboxId, 40)}${summary ? ` (${summary})` : ""}.`,
  };
}

/** Runs `openmemory sandbox delete <id>`. */
export async function runSandboxDelete(
  api: Api,
  sandboxId: string,
): Promise<Output> {
  const result = await api.deleteSandbox(sandboxId);
  if (result === "missing") {
    throw new CliError(`No sandbox ${printable(sandboxId, 40)}.`);
  }
  const removed =
    typeof result.memoriesDeleted === "number"
      ? ` (${result.memoriesDeleted} memories purged)`
      : "";
  return {
    data: result,
    text: `Deleted sandbox ${printable(sandboxId, 40)}${removed}.`,
  };
}

/** Runs `openmemory repair`: repairs the tenant semantic vector index. */
export async function runRepair(api: Api): Promise<Output> {
  const result = await api.repairIndex();
  const stale =
    typeof result.staleVectors?.deleted === "number"
      ? `, stale vectors purged=${result.staleVectors.deleted}`
      : "";
  const status = result.semanticIndex?.status
    ? ` [status=${printable(result.semanticIndex.status, 30)}]`
    : "";
  return {
    data: result,
    text: `Index repair: indexed=${result.indexed}/${result.attempted}, failed=${result.failed}, skipped=${result.skipped}${stale}${status}.`,
  };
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

/** Runs `openmemory lens preview`: previews which memories match rules without saving. */
export async function runLensPreview(
  api: Api,
  input: LensPreviewInput,
): Promise<Output> {
  const result = await api.previewLens(input);
  if (result.total === 0) {
    return { data: result, text: "Lens preview matched 0 active memories." };
  }
  const header = `Lens preview matched ${result.total} active ${result.total === 1 ? "memory" : "memories"} (showing ${result.sample.length}):`;
  const lines = [header, ...result.sample.map(formatListRow)];
  return { data: result, text: lines.join("\n") };
}

/** Runs `openmemory lens hidden <id>`: inspects memories hidden by a consolidated lens. */
export async function runLensHidden(
  api: Api,
  lensId: string,
): Promise<Output> {
  const result = await api.getLensHidden(lensId);
  if (result === "missing") {
    throw new CliError(`No lens ${printable(lensId, 80)}.`);
  }
  if (result.items.length === 0) {
    return {
      data: result,
      text: `Lens ${printable(lensId, 80)} hides no memories.`,
    };
  }
  const lines = result.items.map(
    ({ memory, standIn, reason }) =>
      `[${printable(memory.id, 200)}] (${printable(reason, 30)} -> ${printable(standIn.id, 200)}) ${printable(memory.content, 180)}`,
  );
  if (result.truncated) {
    lines.push(`(showing first ${result.items.length} hidden memories)`);
  }
  return { data: result, text: lines.join("\n") };
}
