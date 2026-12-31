import {
  createDreamProposalId,
  DreamProposalSchema,
  type DreamProposal,
  PLUGIN_HOOKS,
  PLUGIN_LIMITS,
  type PluginDreamOperation,
  type PluginHook,
  type PluginHookPayloads,
  type PluginLinkProposal,
  toPluginMemorySnapshot,
} from "@openmemory/core";
import type { MemoryGraph, StoredPlugin } from "./memory-graph";
import { MEMORY_ENTITY_LIMIT, MEMORY_TAG_LIMIT } from "./memory-signals";
import {
  type InvokePluginOptions,
  invokePluginHook,
  type PluginEnv,
  type PluginInvocationResult,
} from "./plugin-invoke";

/** Max tags / entity IDs a memory may carry after plugin enrichment. */
const MEMORY_TAG_CAP = MEMORY_TAG_LIMIT;
const MEMORY_ENTITY_CAP = MEMORY_ENTITY_LIMIT;
/** Metadata namespace for plugin enrichments (never overwrites user keys). */
export const PLUGIN_METADATA_KEY = "pluginEnrichment";

export type PluginHookGraph = Partial<
  Pick<MemoryGraph, "listActivePluginsForHook" | "recordPluginOutcome">
>;

/** Per-isolate negative cache: tenants with no active plugins for a hook. */
const NO_PLUGIN_CACHE_TTL_MS = 30_000;
const NO_PLUGIN_CACHE_MAX_ENTRIES = 10_000;
const noActivePluginsUntil = new Map<string, number>();

function noPluginCacheKey(tenantId: string, hook: PluginHook) {
  return `${tenantId}\u0000${hook}`;
}

function hasOwnKeys(record: Record<string, unknown>): boolean {
  for (const key in record) {
    if (Object.prototype.hasOwnProperty.call(record, key)) return true;
  }
  return false;
}

/**
 * Drop cached "no plugins" entries for a tenant. Called on plugin CRUD so a
 * newly created or re-enabled plugin runs immediately in this isolate.
 */
export function invalidatePluginCache(tenantId?: string) {
  if (!tenantId) {
    noActivePluginsUntil.clear();
    return;
  }
  for (const hook of PLUGIN_HOOKS) {
    noActivePluginsUntil.delete(noPluginCacheKey(tenantId, hook));
  }
}

export type PluginRunScope = {
  /** Authenticated tenant; enables the no-plugin cache and dynamic workers. */
  tenantId?: string;
  /** Current plan's `maxPlugins`; older plugins win after a downgrade. */
  maxPlugins?: number;
  now?: () => number;
};

/**
 * Load the plugins that should run for `hook`. Skips the Durable Object RPC
 * for tenants recently seen with no active plugins (30s per-isolate TTL).
 */
export async function loadActivePlugins(
  graph: PluginHookGraph,
  hook: PluginHook,
  scope: PluginRunScope = {},
): Promise<StoredPlugin[]> {
  if (
    typeof graph.listActivePluginsForHook !== "function" ||
    typeof graph.recordPluginOutcome !== "function"
  ) {
    return [];
  }
  const now = (scope.now ?? Date.now)();
  const key = scope.tenantId ? noPluginCacheKey(scope.tenantId, hook) : "";
  if (key) {
    const until = noActivePluginsUntil.get(key);
    if (until !== undefined && until > now) return [];
    if (until !== undefined) noActivePluginsUntil.delete(key);
  }
  let plugins: StoredPlugin[];
  try {
    plugins = await graph.listActivePluginsForHook(hook, scope.maxPlugins);
  } catch {
    return [];
  }
  if (key && plugins.length === 0) {
    if (noActivePluginsUntil.size >= NO_PLUGIN_CACHE_MAX_ENTRIES) {
      const oldest = noActivePluginsUntil.keys().next().value;
      if (oldest !== undefined) noActivePluginsUntil.delete(oldest);
    }
    noActivePluginsUntil.set(key, now + NO_PLUGIN_CACHE_TTL_MS);
  }
  return plugins;
}

async function runHookForAllPlugins<H extends PluginHook>(
  graph: PluginHookGraph,
  hook: H,
  data: PluginHookPayloads[H] | (() => PluginHookPayloads[H]),
  options: Omit<InvokePluginOptions, "dryRun"> & {
    scope?: PluginRunScope;
    /** Runs only when at least one plugin will be invoked. */
    beforeInvoke?: () => Promise<void>;
  },
): Promise<PluginInvocationResult<H>[]> {
  const plugins = await loadActivePlugins(graph, hook, {
    ...options.scope,
    tenantId: options.scope?.tenantId ?? options.tenantId,
  });
  if (plugins.length === 0) return [];
  await options.beforeInvoke?.();

  const payload = typeof data === "function" ? data() : data;
  const invokeOptions: InvokePluginOptions = {
    env: options.env,
    fetchImpl: options.fetchImpl,
    tenantId: options.tenantId ?? options.scope?.tenantId,
    ...(options.now ? { now: options.now } : {}),
  };
  const results = await Promise.all(
    plugins.map((plugin) =>
      invokePluginHook(plugin, hook, payload, invokeOptions),
    ),
  );
  const at = new Date().toISOString();
  await Promise.allSettled(
    results.map((result) =>
      graph.recordPluginOutcome?.(result.pluginId, {
        status: result.status,
        ...(result.error ? { error: result.error } : {}),
        at,
      }),
    ),
  );
  return results;
}

export type RememberInput = Record<string, unknown> & {
  content: string;
  tags?: string[];
  entityIds?: string[];
  metadata?: Record<string, unknown>;
};

function withoutEnrichment(
  metadata: Record<string, unknown> | undefined,
): Record<string, unknown> {
  if (!metadata || typeof metadata !== "object") return {};
  if (!(PLUGIN_METADATA_KEY in metadata)) return { ...metadata };
  const cleaned: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(metadata)) {
    if (key !== PLUGIN_METADATA_KEY) cleaned[key] = value;
  }
  return cleaned;
}

/**
 * Merge validated `on_remember` outputs into a memory write. Plugin
 * metadata is namespaced under `pluginEnrichment.<pluginId>` so plugins can
 * never overwrite caller-supplied keys; tags/entities are unioned and capped.
 */
export function mergeRememberOutputs<T extends RememberInput>(
  input: T,
  results: Array<
    Pick<PluginInvocationResult<"on_remember">, "pluginId" | "ok" | "output">
  >,
): { input: T; links: Array<PluginLinkProposal & { pluginId: string }> } {
  let hasSuccessful = false;
  for (const result of results) {
    if (result.ok && result.output) {
      hasSuccessful = true;
      break;
    }
  }
  if (!hasSuccessful) return { input, links: [] };

  const tags = [...(input.tags ?? [])];
  const seenTags = new Set<string>();
  for (const tag of tags) {
    seenTags.add(tag.toLowerCase());
  }
  const entityIds = [...(input.entityIds ?? [])];
  const seenEntities = new Set(entityIds);
  const enrichment: Record<string, Record<string, unknown>> = {};
  let hasEnrichment = false;
  const links: Array<PluginLinkProposal & { pluginId: string }> = [];
  const seenLinks = new Set<string>();

  for (const result of results) {
    if (!result.ok || !result.output) continue;
    const { pluginId, output } = result;
    for (const tag of output.tags) {
      if (tags.length >= MEMORY_TAG_CAP) break;
      const lower = tag.toLowerCase();
      if (seenTags.has(lower)) continue;
      seenTags.add(lower);
      tags.push(tag);
    }
    for (const entityId of output.entityIds) {
      if (entityIds.length >= MEMORY_ENTITY_CAP) break;
      if (seenEntities.has(entityId)) continue;
      seenEntities.add(entityId);
      entityIds.push(entityId);
    }
    if (output.category || hasOwnKeys(output.metadata)) {
      enrichment[pluginId] = {
        ...output.metadata,
        ...(output.category ? { category: output.category } : {}),
      };
      hasEnrichment = true;
    }
    for (const link of output.links) {
      if (links.length >= PLUGIN_LIMITS.maxLinks) break;
      const key = `${link.targetId}\u0000${link.relationship}`;
      if (seenLinks.has(key)) continue;
      seenLinks.add(key);
      links.push({ ...link, pluginId });
    }
  }

  const metadata: Record<string, unknown> = withoutEnrichment(input.metadata);
  if (hasEnrichment) {
    metadata[PLUGIN_METADATA_KEY] = enrichment;
  }
  return {
    input: { ...input, tags, entityIds, metadata },
    links,
  };
}

/**
 * Remove caller-supplied `metadata.pluginEnrichment`. Every memory write path
 * applies this so only validated plugin output can populate the namespace.
 */
export function stripPluginEnrichment<T extends object>(input: T): T {
  const metadata = (input as { metadata?: unknown }).metadata;
  if (
    !metadata ||
    typeof metadata !== "object" ||
    !(PLUGIN_METADATA_KEY in metadata)
  ) {
    return input;
  }
  return {
    ...input,
    metadata: withoutEnrichment(metadata as Record<string, unknown>),
  };
}

/** Run every enabled `on_remember` plugin. Fails open on any plugin error. */
export async function runRememberPlugins<T extends RememberInput>(options: {
  env: PluginEnv;
  graph: PluginHookGraph;
  input: T;
  fetchImpl?: typeof fetch;
  scope?: PluginRunScope;
  /**
   * Called once, only when plugins will run, before any third-party call
   * (e.g. a quota pre-check). Errors propagate and block the write.
   */
  beforeInvoke?: () => Promise<void>;
}): Promise<{
  input: T;
  links: Array<PluginLinkProposal & { pluginId: string }>;
  results: PluginInvocationResult<"on_remember">[];
}> {
  // Callers cannot smuggle a forged enrichment namespace into the write.
  const sanitizedMetadata = withoutEnrichment(options.input.metadata);
  const input = { ...options.input, metadata: sanitizedMetadata };

  const results = await runHookForAllPlugins(
    options.graph,
    "on_remember",
    () => ({
      memory: toPluginMemorySnapshot({
        content: input.content,
        source: typeof input.source === "string" ? input.source : undefined,
        type: typeof input.type === "string" ? input.type : undefined,
        tags: input.tags,
        entityIds: input.entityIds,
        metadata: sanitizedMetadata,
      }),
    }),
    {
      env: options.env,
      fetchImpl: options.fetchImpl,
      scope: options.scope,
      beforeInvoke: options.beforeInvoke,
    },
  );
  const merged = mergeRememberOutputs(input, results);
  return { input: merged.input, links: merged.links, results };
}

/** Run enabled `on_dream` plugins over the dream scope. Fails open. */
export async function runDreamPlugins(options: {
  env: PluginEnv;
  graph: PluginHookGraph;
  /** Memories in scope for this dream run; only these may be referenced. */
  memories: Array<
    Parameters<typeof toPluginMemorySnapshot>[0] & { id?: string }
  >;
  runId: string;
  /** Cap on proposals returned across all plugins. */
  maxProposals?: number;
  now?: string;
  fetchImpl?: typeof fetch;
  scope?: PluginRunScope;
}): Promise<{
  proposals: DreamProposal[];
  results: PluginInvocationResult<"on_dream">[];
}> {
  const sent = options.memories.slice(0, PLUGIN_LIMITS.maxDreamMemories);
  const knownIds = new Set(
    sent.flatMap((memory) => (memory.id ? [memory.id] : [])),
  );
  const results = await runHookForAllPlugins(
    options.graph,
    "on_dream",
    () => ({
      memories: sent.map((memory) => toPluginMemorySnapshot(memory)),
    }),
    {
      env: options.env,
      fetchImpl: options.fetchImpl,
      scope: options.scope,
    },
  );
  const proposals: DreamProposal[] = [];
  const seen = new Set<string>();
  const now = options.now ?? new Date().toISOString();
  const cap = options.maxProposals ?? Number.POSITIVE_INFINITY;
  outer: for (const result of results) {
    if (!result.ok || !result.output) continue;
    for (const operation of result.output.operations) {
      if (proposals.length >= cap) break outer;
      const referenced = dreamOperationMemoryIds(operation);
      // A plugin may only propose work on memories it was actually sent.
      if (
        referenced.length === 0 ||
        referenced.some((id) => !knownIds.has(id))
      ) {
        continue;
      }
      const key = `${operation.kind}\u0000${JSON.stringify(operation.payload)}`;
      if (seen.has(key)) continue;
      try {
        proposals.push(
          DreamProposalSchema.parse({
            ...operation,
            id: createDreamProposalId(),
            runId: options.runId,
            status: "pending",
            origin: "plugin",
            createdAt: now,
          }),
        );
        // Mark seen only after a successful parse, so a malformed
        // operation does not block an identical valid one.
        seen.add(key);
      } catch {
        // A malformed operation must never abort the dream run.
      }
    }
  }
  return { proposals, results };
}

function dreamOperationMemoryIds(operation: PluginDreamOperation): string[] {
  switch (operation.kind) {
    case "link_memories":
      return [operation.payload.sourceId, operation.payload.targetId];
    case "merge_duplicate":
      return [operation.payload.keepId, operation.payload.duplicateId];
    case "supersede_outdated":
      return [operation.payload.newerId, operation.payload.outdatedId];
    case "distill_procedure":
      return operation.payload.sourceIds;
  }
}

/** Create plugin-proposed edges to memories that already exist. */
export async function applyPluginLinks(
  graph: Partial<Pick<MemoryGraph, "addEdge" | "getMemory">>,
  memoryId: string,
  links: Array<PluginLinkProposal & { pluginId: string }>,
) {
  const addEdge = graph.addEdge?.bind(graph);
  const getMemory = graph.getMemory?.bind(graph);
  if (!addEdge || !getMemory || links.length === 0) return 0;

  // Deduplicate existence lookups per unique targetId so multiple proposals
  // pointing at the same memory share a single Durable Object RPC.
  const targetExists = new Map<string, Promise<boolean>>();
  const checkTargetExists = (targetId: string) => {
    let pending = targetExists.get(targetId);
    if (!pending) {
      pending = getMemory(targetId).then(Boolean, () => false);
      targetExists.set(targetId, pending);
    }
    return pending;
  };

  const results = await Promise.all(
    links.slice(0, PLUGIN_LIMITS.maxLinks).map(async (link) => {
      if (link.targetId === memoryId) return false;
      try {
        if (!(await checkTargetExists(link.targetId))) return false;
        await addEdge({
          sourceId: memoryId,
          targetId: link.targetId,
          relationship: link.relationship,
          weight: link.weight,
          metadata: { origin: "plugin", pluginId: link.pluginId },
        });
        return true;
      } catch {
        // Plugin link proposals are best-effort.
        return false;
      }
    }),
  );
  let applied = 0;
  for (const ok of results) {
    if (ok) applied += 1;
  }
  return applied;
}

type RecallResultLike = {
  id: string;
  content: string;
  score: number;
  tags?: string[];
  entityIds?: string[];
  type?: string;
  source?: string;
  createdAt?: string;
};

/** Apply bounded score adjustments and annotations, then re-sort. */
export function applyRecallOutputs<T extends RecallResultLike>(
  results: T[],
  outputs: Array<
    Pick<PluginInvocationResult<"on_recall">, "pluginId" | "ok" | "output">
  >,
): Array<
  T & { pluginAnnotations?: Array<{ pluginId: string; note: string }> }
> {
  if (outputs.length === 0) return results;
  let deltas: Map<string, number> | undefined;
  let notes: Map<string, Array<{ pluginId: string; note: string }>> | undefined;
  for (const result of outputs) {
    if (!result.ok || !result.output) continue;
    const { pluginId, output } = result;
    for (const adjustment of output.scoreAdjustments) {
      if (!Number.isFinite(adjustment.delta)) continue;
      deltas ??= new Map();
      deltas.set(
        adjustment.memoryId,
        (deltas.get(adjustment.memoryId) ?? 0) + adjustment.delta,
      );
    }
    for (const annotation of output.annotations) {
      notes ??= new Map();
      let list = notes.get(annotation.memoryId);
      if (!list) {
        list = [];
        notes.set(annotation.memoryId, list);
      }
      if (list.length < 10) list.push({ pluginId, note: annotation.note });
    }
  }
  if (!deltas || deltas.size === 0) {
    if (!notes || notes.size === 0) return results;
    return results.map((result) => {
      const annotations = notes.get(result.id);
      return annotations
        ? { ...result, pluginAnnotations: annotations }
        : result;
    });
  }
  // Results can arrive in an order their scores do not show (AI rerank), so
  // adjustments move a result from its position, not from its own score.
  const positionScores = results
    .map((result) => result.score)
    .sort((a, b) => b - a);
  return results
    .map((result, index) => {
      // Combined plugin influence is clamped to the per-plugin bound.
      const delta = Math.max(
        -PLUGIN_LIMITS.maxScoreAdjustment,
        Math.min(PLUGIN_LIMITS.maxScoreAdjustment, deltas.get(result.id) ?? 0),
      );
      const annotations = notes?.get(result.id);
      return {
        index,
        rank: (positionScores[index] ?? result.score) + delta,
        value: {
          ...result,
          score: delta === 0 ? result.score : result.score + delta,
          ...(annotations ? { pluginAnnotations: annotations } : {}),
        },
      };
    })
    .sort((a, b) => b.rank - a.rank || a.index - b.index)
    .map((entry) => entry.value);
}

/** Run enabled `on_recall` plugins over search results. Fails open. */
export async function runRecallPlugins<T extends RecallResultLike>(options: {
  env: PluginEnv;
  graph: PluginHookGraph;
  query: string;
  results: T[];
  fetchImpl?: typeof fetch;
  scope?: PluginRunScope;
}) {
  if (options.results.length === 0) return options.results;
  const outputs = await runHookForAllPlugins(
    options.graph,
    "on_recall",
    () => ({
      query: options.query.slice(0, 4_000),
      results: options.results
        .slice(0, PLUGIN_LIMITS.maxRecallResults)
        .map((result) => ({
          ...toPluginMemorySnapshot(result),
          score: result.score,
        })),
    }),
    { env: options.env, fetchImpl: options.fetchImpl, scope: options.scope },
  );
  return applyRecallOutputs(options.results, outputs);
}
