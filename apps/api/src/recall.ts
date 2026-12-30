import {
  type ContextInput,
  ContextSchema,
  type SearchInput,
  type SearchResult,
  SearchSchema,
} from "@openmemory/core";
import type { Env } from "./env";
import type { MemoryGraph } from "./memory-graph";
import { runRecallPlugins } from "./plugins";
import { semanticSearchMatches } from "./semantic-index";
import { isRecord, parsePositiveInteger } from "./utils";

type RecallGraph = Pick<MemoryGraph, "getProfile" | "search"> &
  Partial<
    Pick<MemoryGraph, "listActivePluginsForHook" | "recordPluginOutcome">
  >;

export type SearchMemoriesOptions = {
  allowAiRerank?: boolean;
  /** Current plan's plugin cap; `on_recall` plugins run on every search. */
  maxPlugins?: number;
  /** Test seam for `on_recall` webhook plugins. */
  pluginFetch?: typeof fetch;
};

type RecallContext = {
  query: string;
  profile?: Awaited<ReturnType<MemoryGraph["getProfile"]>>;
  memories: SearchResult[];
  context: string;
  rerank: RerankMetadata;
};

type RerankMetadata = {
  attempted: boolean;
  applied: boolean;
  model?: string;
  candidateCount: number;
  reason?: string;
};

type RerankFailureReason =
  "timeout" | "provider_error" | "invalid_output" | "plan_requires_pro";

class RerankFailure extends Error {
  constructor(readonly reason: RerankFailureReason) {
    super(reason);
  }
}

type WorkersAiRerankResponse = {
  response?: unknown;
  result?: unknown;
  choices?: Array<{ message?: { content?: unknown }; text?: unknown }>;
};

export async function searchMemories(
  env: Env,
  tenantId: string,
  graph: RecallGraph,
  input: Partial<SearchInput> & { q: string },
  options: SearchMemoriesOptions = {},
) {
  const data = SearchSchema.parse({
    limit: 10,
    tags: [],
    ...input,
  });
  const semanticMatches = await semanticSearchMatches(
    env,
    tenantId,
    data.q,
    // Tags, lenses and validity dates are applied after the vector query, so
    // fetch as many as allowed.
    50,
  );
  const seenSemanticIds = new Set<string>();
  const semanticIds: string[] = [];
  const semanticScores: Record<string, number> = {};
  for (const match of semanticMatches) {
    if (!seenSemanticIds.has(match.id)) {
      seenSemanticIds.add(match.id);
      semanticIds.push(match.id);
    }
    if (typeof match.score === "number" && Number.isFinite(match.score)) {
      const prev = semanticScores[match.id];
      if (prev === undefined || match.score > prev) {
        semanticScores[match.id] = match.score;
      }
    }
  }
  const results = await graph.search({
    ...data,
    semanticIds,
    ...(Object.keys(semanticScores).length > 0 ? { semanticScores } : {}),
  });

  const reranked = await rerankSearchResults(env, data.q, results, options);
  // on_recall plugins fail open and only apply bounded score adjustments.
  return runRecallPlugins({
    env,
    graph,
    query: data.q,
    results: reranked,
    fetchImpl: options.pluginFetch,
    scope: { tenantId, maxPlugins: options.maxPlugins },
  });
}

export async function buildRecallContext(
  env: Env,
  tenantId: string,
  graph: RecallGraph,
  input: ContextInput,
  options: SearchMemoriesOptions = {},
): Promise<RecallContext> {
  const data = ContextSchema.parse(input);
  const [memories, profile] = await Promise.all([
    searchMemories(
      env,
      tenantId,
      graph,
      {
        q: data.q,
        limit: data.limit,
        tags: [],
        includeHistorical: data.includeHistorical,
        asOf: data.asOf,
        lens: data.lens,
        explain: data.explain,
        tuning: data.tuning,
      },
      options,
    ),
    data.includeProfile
      ? graph.getProfile(data.asOf, data.lens)
      : Promise.resolve(undefined),
  ]);

  return {
    query: data.q,
    profile,
    memories,
    context: assembleContext(profile?.summary, memories),
    rerank: getRerankMetadata(memories),
  };
}

export async function rerankSearchResults(
  env: Env,
  query: string,
  results: SearchResult[],
  options: { allowAiRerank?: boolean } = {},
) {
  if (!env.AI || !env.OPENMEMORY_RERANK_MODEL || results.length < 2) {
    return results.map((result) => annotateRerank(result, "skipped"));
  }
  if (options.allowAiRerank === false) {
    return results.map((result) =>
      annotateRerank(
        result,
        "skipped",
        env.OPENMEMORY_RERANK_MODEL,
        "plan_requires_pro",
      ),
    );
  }

  const candidates = results.slice(0, 12);
  const timeoutMs = parsePositiveInteger(env.OPENMEMORY_RERANK_TIMEOUT_MS, 900);
  const model = env.OPENMEMORY_RERANK_MODEL;

  try {
    const rerankedIds = await runWorkersAiRerank(
      env,
      model,
      query,
      candidates,
      timeoutMs,
    );
    if (rerankedIds.length === 0) {
      return results.map((result) => annotateRerank(result, "empty", model));
    }

    const order = new Map(rerankedIds.map((id, index) => [id, index]));
    const knownCandidateIds = new Set(candidates.map((result) => result.id));
    const originalIndex = new Map(
      results.map((result, index) => [result.id, index]),
    );
    const rankOf = (id: string) => {
      const explicit = order.get(id);
      if (explicit !== undefined) return explicit;
      if (knownCandidateIds.has(id)) return candidates.length;
      return candidates.length + (originalIndex.get(id) ?? results.length);
    };
    const reranked = [...results].sort((a, b) => rankOf(a.id) - rankOf(b.id));

    return reranked.map((result) => annotateRerank(result, "applied", model));
  } catch (error) {
    const reason =
      error instanceof RerankFailure ? error.reason : "provider_error";
    return results.map((result) =>
      annotateRerank(result, "fallback", model, reason),
    );
  }
}

function isCrossEncoderRerankModel(model: string) {
  return model.toLowerCase().includes("bge-reranker");
}

function parseCrossEncoderRerankIds(
  value: unknown,
  candidates: SearchResult[],
): string[] {
  if (!isRecord(value)) {
    throw new RerankFailure("invalid_output");
  }
  const rows = Array.isArray(value.response)
    ? value.response
    : Array.isArray(value.result)
      ? value.result
      : undefined;
  if (!rows) {
    throw new RerankFailure("invalid_output");
  }
  const scored: Array<{ id: string; score: number; originalIndex: number }> = [];
  const seen = new Set<string>();
  for (const row of rows) {
    if (
      !isRecord(row) ||
      typeof row.id !== "number" ||
      !Number.isInteger(row.id) ||
      typeof row.score !== "number" ||
      !Number.isFinite(row.score)
    ) {
      continue;
    }
    const candidate = candidates[row.id];
    if (candidate && !seen.has(candidate.id)) {
      seen.add(candidate.id);
      scored.push({
        id: candidate.id,
        score: row.score,
        originalIndex: row.id,
      });
    }
  }
  if (rows.length > 0 && scored.length === 0) {
    throw new RerankFailure("invalid_output");
  }
  scored.sort((a, b) =>
    b.score !== a.score ? b.score - a.score : a.originalIndex - b.originalIndex,
  );
  return scored.map((item) => item.id);
}

async function runWorkersAiRerank(
  env: Env,
  model: string,
  query: string,
  candidates: SearchResult[],
  timeoutMs: number,
) {
  const ai = env.AI;
  if (!ai) throw new RerankFailure("provider_error");

  if (isCrossEncoderRerankModel(model)) {
    const inference = Promise.resolve().then(async () => {
      try {
        return await ai.run(model, {
          query,
          contexts: candidates.map((candidate) => ({
            text: truncate(candidate.content, 700),
          })),
        });
      } catch {
        throw new RerankFailure("provider_error");
      }
    });
    const response = await raceTimeout(inference, timeoutMs);
    return parseCrossEncoderRerankIds(response, candidates);
  }

  const prompt = [
    "Rank OpenMemory candidates by usefulness for the query.",
    'Return JSON only with shape {"ids":["candidate-id"]}.',
    "Prefer current, specific, directly relevant memories. Do not invent ids.",
    "",
    `Query: ${query}`,
    "",
    "Candidates:",
    ...candidates.map((candidate, index) => {
      const attrs = [
        `id=${candidate.id}`,
        `score=${candidate.score.toFixed(3)}`,
        `type=${candidate.type}`,
        ...(candidate.status !== "active" || !candidate.isLatest
          ? [`status=${candidate.status}`]
          : []),
        ...(candidate.updatedAt
          ? [`updated=${candidate.updatedAt.slice(0, 10)}`]
          : []),
        ...(candidate.validFrom || candidate.validUntil
          ? [
              `valid=${candidate.validFrom?.slice(0, 10) ?? ""}..${candidate.validUntil?.slice(0, 10) ?? ""}`,
            ]
          : []),
        ...(typeof candidate.utilityQ === "number" &&
        Number.isFinite(candidate.utilityQ)
          ? [`utility=${candidate.utilityQ.toFixed(2)}`]
          : []),
        `tags=${candidate.tags.join(",")}`,
      ];
      return `${index + 1}. ${attrs.join(" ")} content=${truncate(candidate.content, 700)}`;
    }),
  ].join("\n");

  // Normalize both synchronous throws and async rejections before the timeout race.
  // Promise.race observes late rejections even after its timeout has settled.
  const inference = Promise.resolve().then(async () => {
    try {
      return await ai.run(model, { prompt, max_tokens: 256 });
    } catch {
      throw new RerankFailure("provider_error");
    }
  });
  const response = await raceTimeout(inference, timeoutMs);

  const ids = parseRerankIds(response);
  const allowed = new Set(candidates.map((candidate) => candidate.id));
  const seen = new Set<string>();
  const validIds = ids.filter((id) => {
    if (!allowed.has(id) || seen.has(id)) {
      return false;
    }
    seen.add(id);
    return true;
  });
  if (ids.length > 0 && validIds.length === 0) {
    throw new RerankFailure("invalid_output");
  }
  return validIds;
}

function parseRerankIds(value: unknown) {
  if (!isRecord(value)) throw new RerankFailure("invalid_output");
  const response = value as WorkersAiRerankResponse;
  const textCandidates = [
    response.response,
    response.result,
    response.choices?.[0]?.message?.content,
    response.choices?.[0]?.text,
  ];
  for (const candidate of textCandidates) {
    // Workers AI may return JSON output as an object instead of text.
    const parsed =
      typeof candidate === "string" ? parseJsonObject(candidate) : candidate;
    if (
      isRecord(parsed) &&
      Array.isArray(parsed.ids) &&
      parsed.ids.every((id) => typeof id === "string")
    ) {
      return parsed.ids as string[];
    }
  }
  throw new RerankFailure("invalid_output");
}

function parseJsonObject(text: string) {
  // Models wrap the object in a code fence or prose, before or after it.
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end < start) {
    return undefined;
  }

  try {
    return JSON.parse(text.slice(start, end + 1)) as { ids?: unknown };
  } catch {
    return undefined;
  }
}

function assembleContext(
  profileSummary: string | undefined,
  memories: SearchResult[],
) {
  const sections = [];
  if (profileSummary) {
    sections.push(`Profile\n${profileSummary}`);
  }
  if (memories.length) {
    sections.push(
      `Relevant memories\n${memories
        .map((memory, index) => {
          const b = memory.breakdown;
          const trace = b
            ? ` [vec=${b.vector.toFixed(2)} bm25=${b.bm25.toFixed(2)} ppr=${b.ppr.toFixed(2)} Q=${b.utilityQ.toFixed(2)}]`
            : "";
          return `${index + 1}. (${memory.reason}, ${memory.score.toFixed(2)}) [${memory.id}]${trace} ${memory.content}`;
        })
        .join("\n")}`,
    );
  }
  return sections.join("\n\n");
}

function annotateRerank(
  result: SearchResult,
  status: "applied" | "empty" | "fallback" | "skipped",
  model?: string,
  reason?: RerankFailureReason,
): SearchResult {
  return {
    ...result,
    metadata: {
      ...result.metadata,
      rerank: {
        status,
        ...(reason ? { reason } : {}),
        ...(model ? { model } : {}),
      },
    },
  };
}

function getRerankMetadata(memories: SearchResult[]): RerankMetadata {
  const first = memories[0]?.metadata.rerank;
  if (!isRecord(first)) {
    return {
      attempted: false,
      applied: false,
      candidateCount: memories.length,
      reason: "unavailable",
    };
  }

  const status = typeof first.status === "string" ? first.status : "unknown";
  return {
    attempted: status !== "skipped",
    applied: status === "applied",
    model: typeof first.model === "string" ? first.model : undefined,
    candidateCount: memories.length,
    reason: typeof first.reason === "string" ? first.reason : status,
  };
}

async function raceTimeout<T>(promise: Promise<T>, timeoutMs: number) {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timeout = setTimeout(
          () => reject(new RerankFailure("timeout")),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    if (timeout) {
      clearTimeout(timeout);
    }
  }
}

function truncate(value: string, maxLength: number) {
  return value.length > maxLength ? `${value.slice(0, maxLength)}...` : value;
}

export type { RecallContext };
