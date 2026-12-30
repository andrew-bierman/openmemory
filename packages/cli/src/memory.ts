import { printable } from "./ingest/errors";
import type {
  Api,
  ContextInput,
  RecalledMemory,
  RecallInput,
  RememberInput,
} from "./ingest/index";
import { CliError } from "./types";

type Output = { data: unknown; text: string };

/** Runs `openmemory remember`: stores one memory and names its id. */
export async function runRemember(
  api: Api,
  input: RememberInput,
): Promise<Output> {
  const memory = await api.remember(input);
  return {
    data: memory,
    text: `Stored ${printable(memory.id, 200)}: ${printable(input.content, 120)}`,
  };
}

const isNumericBreakdown = (
  breakdown: RecalledMemory["breakdown"] | unknown,
): breakdown is NonNullable<RecalledMemory["breakdown"]> =>
  typeof breakdown === "object" &&
  breakdown !== null &&
  Number.isFinite((breakdown as { vector?: unknown }).vector) &&
  Number.isFinite((breakdown as { bm25?: unknown }).bm25) &&
  Number.isFinite((breakdown as { ppr?: unknown }).ppr) &&
  Number.isFinite((breakdown as { utilityQ?: unknown }).utilityQ);

const validitySpan = (validFrom?: string, validUntil?: string) => {
  const from = validFrom ? printable(String(validFrom).slice(0, 10), 20) : "";
  const until = validUntil
    ? printable(String(validUntil).slice(0, 10), 20)
    : "";
  if (from && until) return `valid ${from}..${until}`;
  if (from) return `valid from ${from}`;
  if (until) return `valid until ${until}`;
  return "";
};

/** `printable` line by line: assembled text keeps its layout, not its escapes. */
const printableBlock = (text: string) =>
  text
    .split("\n")
    .map((line) => printable(line, 4_000))
    .join("\n")
    .trim();

/** Optional fields are printed as the server sent them, whatever their type. */
const detail = (memory: RecalledMemory) =>
  [
    memory.type && printable(String(memory.type), 40),
    typeof memory.score === "number" && `score ${memory.score.toFixed(2)}`,
    isNumericBreakdown(memory.breakdown) &&
      `[vec=${memory.breakdown.vector.toFixed(2)} bm25=${memory.breakdown.bm25.toFixed(2)} ppr=${memory.breakdown.ppr.toFixed(2)} Q=${memory.breakdown.utilityQ.toFixed(2)}]`,
    validitySpan(memory.validFrom, memory.validUntil),
    Array.isArray(memory.tags) &&
      memory.tags.length &&
      `tags ${memory.tags.map((tag) => printable(String(tag), 80)).join(",")}`,
  ]
    .filter(Boolean)
    .join(", ");

/** Runs `openmemory recall`: one line per memory, with the id `forget` takes. */
export async function runRecall(api: Api, input: RecallInput): Promise<Output> {
  const results = await api.recall(input);
  return {
    data: results,
    text: results.length
      ? results
          .map(
            (memory) =>
              `[${printable(String(memory.id), 200)}] ${printable(String(memory.content ?? ""), 2_000)}${detail(memory) ? `\n  (${detail(memory)})` : ""}`,
          )
          .join("\n")
      : "No matching memories found.",
  };
}

/** Runs `openmemory context`: assembles profile + relevant memories for prompt injection. */
export async function runContext(
  api: Api,
  input: ContextInput,
): Promise<Output> {
  const response = await api.context(input);
  return {
    data: response,
    text: printableBlock(response.context) || "No matching context found.",
  };
}

/** Runs `openmemory profile`: returns the tenant's stable and dynamic profile summary. */
export async function runProfile(
  api: Api,
  options: { lens?: string; asOf?: string } = {},
): Promise<Output> {
  const profile = await api.profile(options);
  return {
    data: profile,
    text: printableBlock(profile.summary) || "No profile available yet.",
  };
}

/** Runs `openmemory show <id>`: displays a single memory with full metadata and temporal bounds. */
export async function runShow(api: Api, id: string): Promise<Output> {
  const memory = await api.getMemory(id);
  if (memory === "missing") {
    throw new CliError(`No memory ${printable(id, 200)}.`);
  }
  const metaParts = [
    memory.type && `type=${printable(String(memory.type), 40)}`,
    memory.status && `status=${printable(String(memory.status), 40)}`,
    typeof memory.confidence === "number" &&
      `confidence=${memory.confidence.toFixed(2)}`,
    typeof memory.importance === "number" &&
      `importance=${memory.importance.toFixed(2)}`,
    typeof memory.utilityQ === "number" && `Q=${memory.utilityQ.toFixed(2)}`,
    typeof memory.accessCount === "number" && `accesses=${memory.accessCount}`,
  ].filter(Boolean);
  const lines = [
    `[${printable(memory.id, 200)}] ${printable(memory.content, 4_000)}`,
    ...(metaParts.length ? [`  ${metaParts.join("  ")}`] : []),
    ...(Array.isArray(memory.tags) && memory.tags.length
      ? [
          `  tags: ${memory.tags.map((t) => printable(String(t), 80)).join(", ")}`,
        ]
      : []),
    ...(Array.isArray(memory.entityIds) && memory.entityIds.length
      ? [
          `  entities: ${memory.entityIds.map((e) => printable(String(e), 80)).join(", ")}`,
        ]
      : []),
    ...(validitySpan(memory.validFrom, memory.validUntil)
      ? [`  ${validitySpan(memory.validFrom, memory.validUntil)}`]
      : []),
    ...(memory.supersedesId
      ? [`  supersedes: ${printable(memory.supersedesId, 200)}`]
      : []),
    ...(memory.createdAt || memory.updatedAt
      ? [
          `  timestamps: ${[
            memory.createdAt && `created ${printable(memory.createdAt, 40)}`,
            memory.updatedAt && `updated ${printable(memory.updatedAt, 40)}`,
          ]
            .filter(Boolean)
            .join(", ")}`,
        ]
      : []),
  ];
  return { data: memory, text: lines.join("\n") };
}

/** Runs `openmemory forget`: hides one memory from every later recall. */
export async function runForget(
  api: Api,
  id: string,
  reason: string | undefined,
): Promise<Output> {
  if ((await api.forget(id, reason)) === "missing")
    throw new CliError(`No memory ${printable(id, 200)}.`);
  return {
    data: { id, forgotten: true, ...(reason ? { reason } : {}) },
    text: `Forgot ${printable(id, 200)}.`,
  };
}

/** Runs `openmemory forget <id...>` / `forget -`: batch forgets memories with a safety snapshot. */
export async function runBulkForget(
  api: Api,
  ids: string[],
  reason: string | undefined,
): Promise<Output> {
  const result = await api.bulkForget(ids, reason);
  const parts = [
    `Forgot ${result.forgotten.length} ${result.forgotten.length === 1 ? "memory" : "memories"}`,
  ];
  const extras = [
    result.alreadyForgotten.length > 0 &&
      `${result.alreadyForgotten.length} already forgotten`,
    result.notFound.length > 0 && `${result.notFound.length} not found`,
  ].filter(Boolean);
  if (extras.length > 0) parts.push(`(${extras.join(", ")})`);
  const snapId = result.safetySnapshot?.snapshotId;
  const suffix = snapId ? ` Safety snapshot: ${printable(snapId, 120)}.` : ".";
  return {
    data: result,
    text: `${parts.join(" ")}${suffix}`,
  };
}

/** Runs `openmemory reinforce`: records MemRL helpful/unhelpful utility feedback. */
export async function runReinforce(
  api: Api,
  id: string,
  input: { helpful: boolean; weight?: number },
): Promise<Output> {
  const memory = await api.reinforce(id, input);
  if (memory === "missing")
    throw new CliError(`No memory ${printable(id, 200)}.`);
  const utility =
    typeof memory.utilityQ === "number" ? memory.utilityQ.toFixed(2) : "n/a";
  return {
    data: memory,
    text: `Reinforced ${printable(id, 200)} (helpful=${input.helpful}, utilityQ=${utility}, accessCount=${memory.accessCount ?? 0}).`,
  };
}
