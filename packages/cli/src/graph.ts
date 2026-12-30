import { printable } from "./ingest/errors";
import type {
  Api,
  CreateEdgeInput,
  GraphEdgeRecord,
  LensRecord,
} from "./ingest/index";
import { CliError } from "./types";

type Output = { data: unknown; text: string };

export const CLI_GRAPH_RELATIONSHIPS = [
  "updates",
  "extends",
  "derives",
  "derived_from",
  "supports",
  "blocks",
  "depends_on",
  "replaces",
  "uses",
  "improves",
  "relates_to",
  "shares_entity",
  "next_chunk",
  "previous_chunk",
] as const;

export type CliGraphRelationship = (typeof CLI_GRAPH_RELATIONSHIPS)[number];

const RELATIONSHIP_SET = new Set<string>(CLI_GRAPH_RELATIONSHIPS);

export function normalizeRelationship(
  raw: string,
): CliGraphRelationship | undefined {
  const normalized = raw
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
  return RELATIONSHIP_SET.has(normalized)
    ? (normalized as CliGraphRelationship)
    : undefined;
}

function formatValidityWindow(validFrom?: string, validUntil?: string): string {
  const from = validFrom ? printable(validFrom.slice(0, 10), 20) : undefined;
  const until = validUntil ? printable(validUntil.slice(0, 10), 20) : undefined;
  if (from && until) return `valid ${from}..${until}`;
  if (from) return `valid from ${from}`;
  if (until) return `valid until ${until}`;
  return "";
}

function formatEdgeLine(focusId: string, edge: GraphEdgeRecord): string {
  const rel = printable(edge.relationship, 40);
  const weight = Number.isFinite(edge.weight) ? edge.weight.toFixed(2) : "n/a";
  const validity = formatValidityWindow(edge.validFrom, edge.validUntil);
  const suffix = validity ? ` (${validity})` : "";
  if (edge.sourceId === focusId) {
    return `--[${rel} w=${weight}]--> ${printable(edge.targetId, 200)}${suffix}`;
  }
  return `<--[${rel} w=${weight}]-- ${printable(edge.sourceId, 200)}${suffix}`;
}

/** Runs `openmemory history <id>`: prints current memory and temporal revisions. */
export async function runHistory(
  api: Api,
  id: string,
  limit?: number,
): Promise<Output> {
  const history = await api.getMemoryHistory(id, limit);
  if (history === "missing") {
    throw new CliError(`No memory ${printable(id, 200)}.`);
  }
  const lines: string[] = [
    `[${printable(history.current.id, 200)}] (${printable(String(history.current.type ?? "fact"), 40)}, ${printable(String(history.current.status ?? "active"), 40)}) ${printable(history.current.content, 240)}`,
  ];
  const validity = formatValidityWindow(
    history.current.validFrom,
    history.current.validUntil,
  );
  if (validity) {
    lines.push(`  ${validity}`);
  }
  if (history.revisions.length === 0) {
    lines.push("No archived revisions recorded.");
  } else {
    lines.push(
      `Revisions (${history.revisions.length}${history.truncated ? "+" : ""}):`,
    );
    for (const rev of history.revisions) {
      const ref = rev.refId ? ` ref=${printable(rev.refId, 120)}` : "";
      lines.push(
        `  #${rev.id} ${printable(rev.archivedAt, 40)} [${printable(rev.kind, 20)}:${printable(rev.cause, 40)}]${ref}`,
      );
    }
    if (history.truncated) {
      lines.push("  (more revisions exist; pass a higher --limit)");
    }
  }
  return { data: history, text: lines.join("\n") };
}

/** Runs `openmemory neighbors <id>`: lists one-hop edges connected to a memory. */
export async function runNeighbors(
  api: Api,
  id: string,
  options: { limit?: number; relationship?: CliGraphRelationship } = {},
): Promise<Output> {
  const page = await api.getNeighbors(id, options.limit);
  const items = options.relationship
    ? page.items.filter((edge) => edge.relationship === options.relationship)
    : page.items;
  const data = {
    id,
    items,
    truncated: page.truncated,
    ...(options.relationship ? { relationship: options.relationship } : {}),
  };
  if (items.length === 0) {
    return {
      data,
      text: options.relationship
        ? `No ${options.relationship} neighbors found for ${printable(id, 200)}.${page.truncated ? " The list was truncated; pass a higher --limit." : ""}`
        : `No neighbors found for ${printable(id, 200)}.`,
    };
  }
  const lines = items.map((edge) => formatEdgeLine(id, edge));
  if (page.truncated) {
    lines.push("(truncated; pass a higher --limit to view more)");
  }
  return { data, text: lines.join("\n") };
}

/** Runs `openmemory link <source> <target> --rel <rel>`: links two memories. */
export async function runLink(
  api: Api,
  input: CreateEdgeInput,
): Promise<Output> {
  const edge = await api.createEdge(input);
  if (edge === "missing") {
    throw new CliError(
      `Both memories must exist (${printable(input.sourceId, 120)}, ${printable(input.targetId, 120)}).`,
    );
  }
  const weight = Number.isFinite(edge.weight) ? edge.weight.toFixed(2) : "n/a";
  const validity = formatValidityWindow(edge.validFrom, edge.validUntil);
  return {
    data: edge,
    text: `Linked ${printable(edge.sourceId, 120)} --[${printable(edge.relationship, 40)} w=${weight}]--> ${printable(edge.targetId, 120)}${validity ? ` (${validity})` : ""}.`,
  };
}

function formatLens(lens: LensRecord): string {
  const parts: string[] = [];
  if (lens.match) parts.push(`match=${printable(lens.match, 20)}`);
  if (lens.consolidated) parts.push("consolidated");
  if (lens.includeTags?.length)
    parts.push(
      `+tags=${lens.includeTags.map((t) => printable(t, 40)).join(",")}`,
    );
  if (lens.excludeTags?.length)
    parts.push(
      `-tags=${lens.excludeTags.map((t) => printable(t, 40)).join(",")}`,
    );
  if (lens.types?.length)
    parts.push(`types=${lens.types.map((t) => printable(t, 20)).join(",")}`);
  const meta = parts.length ? ` (${parts.join("; ")})` : "";
  return `${printable(lens.id, 80)}  ${printable(lens.name, 120)}${meta}`;
}

/** Runs `openmemory lenses`: lists configured memory lenses. */
export async function runLenses(api: Api): Promise<Output> {
  const lenses = await api.listLenses();
  return {
    data: { lenses },
    text: lenses.length
      ? lenses.map(formatLens).join("\n")
      : "No lenses configured.",
  };
}

/** Runs `openmemory stats`: displays knowledge-graph counts and density. */
export async function runStats(api: Api): Promise<Output> {
  const stats = await api.graphStats();
  const lines = [
    `Memories: ${stats.activeMemories} active, ${stats.historicalMemories} historical, ${stats.forgottenMemories} forgotten (${stats.totalMemories} total)`,
    `Graph: ${stats.totalEdges} edges across ${stats.relationshipCount} relationship types (density ${stats.graphDensity.toFixed(4)})`,
    `Signals: ${stats.entityCount} entities, ${stats.tagCount} tags`,
  ];
  const dist = stats.relationshipDistribution ?? [];
  if (dist.length > 0) {
    lines.push(
      `Top relationships: ${dist
        .slice(0, 6)
        .map(
          (entry) =>
            `${printable(entry.relationship, 40)}=${entry.count}${typeof entry.averageWeight === "number" ? ` (avg ${entry.averageWeight.toFixed(2)})` : ""}`,
        )
        .join(", ")}`,
    );
  }
  return { data: stats, text: lines.join("\n") };
}
