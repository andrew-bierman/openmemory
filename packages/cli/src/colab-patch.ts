import { readFileSync, writeFileSync } from "node:fs";
import type { BulkGraphEdgeInput } from "./ingest/api";
import { printable } from "./ingest/errors";
import type { Api } from "./ingest/index";
import { CliError } from "./types";

export type ColabReviewCandidate = {
  sourceId: string;
  targetId: string;
  similarity: number;
  kind: string;
};

export type ColabPatchPayload = {
  version: 1;
  bulkEdgesPayload: { edges: BulkGraphEdgeInput[] };
  reviewQueue?: {
    mergeCandidates?: ColabReviewCandidate[];
    contradictionCandidates?: ColabReviewCandidate[];
  };
  communities?: string[][];
  tunedConfig?: Record<string, unknown>;
  bestMrr?: number;
};

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function parseColabPatch(rawJson: string): ColabPatchPayload {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new CliError("Colab patch is not valid JSON.");
  }
  if (!isObject(parsed) || parsed.version !== 1) {
    throw new CliError("Colab patch must have version: 1.");
  }
  const bulk = parsed.bulkEdgesPayload;
  if (!isObject(bulk) || !Array.isArray(bulk.edges)) {
    throw new CliError(
      "Colab patch is missing bulkEdgesPayload.edges array.",
    );
  }
  const edges: BulkGraphEdgeInput[] = [];
  for (const item of bulk.edges) {
    if (
      !isObject(item) ||
      typeof item.sourceId !== "string" ||
      !item.sourceId ||
      typeof item.targetId !== "string" ||
      !item.targetId ||
      typeof item.relationship !== "string" ||
      !item.relationship
    ) {
      throw new CliError(
        "Each edge in bulkEdgesPayload.edges needs sourceId, targetId, and relationship.",
      );
    }
    edges.push({
      sourceId: item.sourceId,
      targetId: item.targetId,
      relationship: item.relationship,
      ...(typeof item.weight === "number" && Number.isFinite(item.weight)
        ? { weight: item.weight }
        : {}),
      ...(isObject(item.metadata) ? { metadata: item.metadata } : {}),
    });
  }
  return {
    version: 1,
    bulkEdgesPayload: { edges },
    ...(isObject(parsed.reviewQueue)
      ? {
          reviewQueue: parsed.reviewQueue as ColabPatchPayload["reviewQueue"],
        }
      : {}),
    ...(Array.isArray(parsed.communities)
      ? { communities: parsed.communities as string[][] }
      : {}),
    ...(isObject(parsed.tunedConfig)
      ? { tunedConfig: parsed.tunedConfig }
      : {}),
    ...(typeof parsed.bestMrr === "number" && Number.isFinite(parsed.bestMrr)
      ? { bestMrr: parsed.bestMrr }
      : {}),
  };
}

export async function runImportColabPatch(
  api: Pick<Api, "addGraphEdgesBulk">,
  patchPath: string,
  options: { dryRun?: boolean; outConfig?: string } = {},
) {
  let raw: string;
  try {
    raw = readFileSync(patchPath, "utf8");
  } catch (error) {
    throw new CliError(
      `Cannot read Colab patch ${printable(patchPath, 200)}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const patch = parseColabPatch(raw);
  const edges = patch.bulkEdgesPayload.edges;
  let added = 0;
  let skippedMissing = 0;

  if (!options.dryRun && edges.length > 0) {
    for (let offset = 0; offset < edges.length; offset += 100) {
      const chunk = edges.slice(offset, offset + 100);
      const res = await api.addGraphEdgesBulk(chunk);
      added += res.added;
      skippedMissing += res.skippedMissing;
    }
  }

  if (options.outConfig && patch.tunedConfig && !options.dryRun) {
    writeFileSync(
      options.outConfig,
      `${JSON.stringify(patch.tunedConfig, null, 2)}\n`,
      "utf8",
    );
  }

  const mergeCandidates = patch.reviewQueue?.mergeCandidates ?? [];
  const contradictionCandidates =
    patch.reviewQueue?.contradictionCandidates ?? [];
  const lines = [
    options.dryRun
      ? `Dry run: ${edges.length} latent edge(s) ready to import.`
      : `Imported ${added} latent edge(s) (${skippedMissing} skipped for missing/forgotten memories).`,
    `Review queue: ${mergeCandidates.length} merge candidate(s), ${contradictionCandidates.length} contradiction candidate(s).`,
  ];
  for (const item of mergeCandidates.slice(0, 5)) {
    lines.push(
      `  [merge ${item.similarity.toFixed(2)}] ${printable(item.sourceId, 80)} <-> ${printable(item.targetId, 80)}`,
    );
  }
  for (const item of contradictionCandidates.slice(0, 5)) {
    lines.push(
      `  [contradiction ${item.similarity.toFixed(2)}] ${printable(item.sourceId, 80)} <-> ${printable(item.targetId, 80)}`,
    );
  }
  if (patch.tunedConfig) {
    lines.push(
      options.outConfig && !options.dryRun
        ? `Wrote tuned MemoryLabConfig JSON to ${printable(options.outConfig, 200)}.`
        : "Tuned MemoryLabConfig JSON included (pass --out-config <file> to save for /lab import).",
    );
  }

  return {
    data: {
      dryRun: Boolean(options.dryRun),
      edgeCount: edges.length,
      added,
      skippedMissing,
      mergeCandidates,
      contradictionCandidates,
      hasTunedConfig: Boolean(patch.tunedConfig),
      ...(options.outConfig && patch.tunedConfig && !options.dryRun
        ? { outConfig: options.outConfig }
        : {}),
    },
    text: lines.join("\n"),
  };
}
