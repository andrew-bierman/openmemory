import { printable } from "./ingest/errors";
import type {
  Api,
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
  typeof (breakdown as { vector?: unknown }).vector === "number" &&
  typeof (breakdown as { bm25?: unknown }).bm25 === "number" &&
  typeof (breakdown as { ppr?: unknown }).ppr === "number" &&
  typeof (breakdown as { utilityQ?: unknown }).utilityQ === "number";

/** Optional fields are printed as the server sent them, whatever their type. */
const detail = (memory: RecalledMemory) =>
  [
    memory.type && printable(String(memory.type), 40),
    typeof memory.score === "number" && `score ${memory.score.toFixed(2)}`,
    isNumericBreakdown(memory.breakdown) &&
      `[vec=${memory.breakdown.vector.toFixed(2)} bm25=${memory.breakdown.bm25.toFixed(2)} ppr=${memory.breakdown.ppr.toFixed(2)} Q=${memory.breakdown.utilityQ.toFixed(2)}]`,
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
