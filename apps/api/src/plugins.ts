import {
  CreatePluginSchema,
  normalizePluginOutput,
  type OpenMemoryPlan,
  PLUGIN_HEADERS,
  PLUGIN_HOOKS,
  PLUGIN_LIMITS,
  PLUGIN_SDK_VERSION,
  type PluginHook,
  type PluginHookOutputs,
  type PluginHookPayloads,
  type PluginInvocationEnvelope,
  type PluginLinkProposal,
  type PluginOutcomeStatus,
  type PlanLimits,
  type PluginRecallOutput,
  type PluginRememberOutput,
  PluginTestRequestSchema,
  pluginWorkerDispatchName,
  pluginWorkerScriptPrefix,
  signPluginPayload,
  toPluginMemorySnapshot,
  UpdatePluginSchema,
  validatePluginEndpointUrl,
} from "@openmemory/core";
import type { Env } from "./env";
import type { MemoryGraph, StoredPlugin } from "./memory-graph";
import { enforceWriteQuota, PlanQuotaError } from "./plans";

import { MEMORY_ENTITY_LIMIT, MEMORY_TAG_LIMIT } from "./memory-signals";

/** Max tags / entity IDs a memory may carry after plugin enrichment. */
const MEMORY_TAG_CAP = MEMORY_TAG_LIMIT;
const MEMORY_ENTITY_CAP = MEMORY_ENTITY_LIMIT;
/** Metadata namespace for plugin enrichments (never overwrites user keys). */
export const PLUGIN_METADATA_KEY = "pluginEnrichment";
/** Workers for Platforms per-invocation limits for dynamic worker plugins. */
export const DYNAMIC_WORKER_LIMITS = { cpuMs: 50, subRequests: 5 } as const;
const DYNAMIC_WORKER_ORIGIN = "https://plugin.openmemory.internal";
const UTF8_DECODER = new TextDecoder();

export type PluginEnv = Pick<
  Env,
  "PLUGIN_DISPATCHER" | "OPENMEMORY_PLUGINS_ALLOW_LOCALHOST"
>;

export type PluginInvocationResult<H extends PluginHook = PluginHook> = {
  ok: boolean;
  pluginId: string;
  hook: H;
  status: PluginOutcomeStatus;
  latencyMs: number;
  httpStatus?: number;
  output?: PluginHookOutputs[H];
  truncated?: boolean;
  error?: string;
};

export type InvokePluginOptions = {
  env: PluginEnv;
  /** Authenticated tenant; required to resolve `dynamic_worker` scripts. */
  tenantId?: string;
  fetchImpl?: typeof fetch;
  dryRun?: boolean;
  now?: () => number;
  invocationId?: string;
};

class PluginTimeoutError extends Error {
  constructor() {
    super("plugin_timeout");
  }
}

class PluginResponseTooLargeError extends Error {
  constructor() {
    super("response_too_large");
  }
}

export function pluginsAllowLocalhost(env: PluginEnv): boolean {
  const flag = env.OPENMEMORY_PLUGINS_ALLOW_LOCALHOST?.trim().toLowerCase();
  return flag === "1" || flag === "true";
}

function clampTimeout(timeoutMs: number) {
  if (!Number.isFinite(timeoutMs)) return PLUGIN_LIMITS.defaultTimeoutMs;
  return Math.min(
    PLUGIN_LIMITS.maxTimeoutMs,
    Math.max(PLUGIN_LIMITS.minTimeoutMs, Math.floor(timeoutMs)),
  );
}

function truncateError(message: string) {
  return message.slice(0, PLUGIN_LIMITS.maxErrorChars);
}

/** Reject as soon as `signal` aborts, even if `promise` ignores the signal. */
function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new PluginTimeoutError());
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new PluginTimeoutError());
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

/** Read at most `maxBytes` from a response body, aborting past the cap. */
export async function readBoundedText(
  response: Response,
  maxBytes: number,
  signal: AbortSignal,
): Promise<string> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    throw new PluginResponseTooLargeError();
  }
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await raceAbort(reader.read(), signal);
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        throw new PluginResponseTooLargeError();
      }
      chunks.push(value);
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  }
  if (chunks.length === 0) return "";
  if (chunks.length === 1) return UTF8_DECODER.decode(chunks[0]);
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return UTF8_DECODER.decode(merged);
}

/**
 * Invoke one plugin hook inside the sandbox contract: SSRF re-check, HMAC
 * signing, hard timeout (<= 3s), manual redirects, bounded body read, and
 * Zod-validated, clamped output. Never throws; failures are returned.
 */
export async function invokePluginHook<H extends PluginHook>(
  plugin: StoredPlugin,
  hook: H,
  data: PluginHookPayloads[H],
  options: InvokePluginOptions,
): Promise<PluginInvocationResult<H>> {
  const now = options.now ?? Date.now;
  const started = now();
  const timeoutMs = clampTimeout(plugin.timeoutMs);
  const finish = (
    result: Omit<PluginInvocationResult<H>, "pluginId" | "hook" | "latencyMs">,
  ): PluginInvocationResult<H> => ({
    pluginId: plugin.id,
    hook,
    latencyMs: Math.max(0, now() - started),
    ...result,
    ...(result.error ? { error: truncateError(result.error) } : {}),
  });

  const envelope: PluginInvocationEnvelope<H> = {
    sdkVersion: PLUGIN_SDK_VERSION,
    invocationId: options.invocationId ?? `pinv_${crypto.randomUUID()}`,
    pluginId: plugin.id,
    hook,
    dryRun: options.dryRun ?? false,
    sentAt: new Date(started).toISOString(),
    data,
  };
  const body = JSON.stringify(envelope);
  const timestamp = String(Math.floor(started / 1000));
  const signature = await signPluginPayload(
    body,
    timestamp,
    plugin.signingSecret,
  );
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json",
    "user-agent": `OpenMemory-Plugins/${PLUGIN_SDK_VERSION}`,
    [PLUGIN_HEADERS.signature]: signature,
    [PLUGIN_HEADERS.timestamp]: timestamp,
    [PLUGIN_HEADERS.pluginId]: plugin.id,
    [PLUGIN_HEADERS.hook]: hook,
    [PLUGIN_HEADERS.sdkVersion]: PLUGIN_SDK_VERSION,
  };

  const signal = AbortSignal.timeout(timeoutMs);
  try {
    let response: Response;
    if (plugin.runtime === "webhook") {
      const validation = validatePluginEndpointUrl(plugin.endpointUrl ?? "", {
        allowLocalhost: pluginsAllowLocalhost(options.env),
      });
      if (!validation.ok) {
        return finish({
          ok: false,
          status: "blocked",
          error: validation.reason,
        });
      }
      const fetchImpl = options.fetchImpl ?? fetch;
      response = await raceAbort(
        fetchImpl(validation.url.href, {
          method: "POST",
          headers,
          body,
          redirect: "manual",
          signal,
        }),
        signal,
      );
    } else {
      const dispatcher = options.env.PLUGIN_DISPATCHER;
      if (!dispatcher) {
        return finish({
          ok: false,
          status: "unconfigured",
          httpStatus: 501,
          error: "dynamic_worker_dispatcher_unconfigured",
        });
      }
      if (!plugin.workerScript) {
        return finish({
          ok: false,
          status: "blocked",
          error: "dynamic_worker_script_missing",
        });
      }
      // Dispatch names are tenant-prefixed so one tenant can never invoke a
      // script that belongs to another tenant in the shared namespace.
      const scriptName = await pluginWorkerDispatchName(
        options.tenantId ?? "",
        plugin.workerScript,
      );
      if (!scriptName) {
        return finish({
          ok: false,
          status: "blocked",
          error: options.tenantId
            ? "dynamic_worker_script_invalid"
            : "dynamic_worker_tenant_missing",
        });
      }
      let worker: { fetch(request: Request): Promise<Response> };
      try {
        worker = dispatcher.get(
          scriptName,
          {},
          { limits: DYNAMIC_WORKER_LIMITS },
        );
      } catch {
        return finish({
          ok: false,
          status: "error",
          error: "dynamic_worker_not_found",
        });
      }
      response = await raceAbort(
        worker.fetch(
          new Request(`${DYNAMIC_WORKER_ORIGIN}/hooks/${hook}`, {
            method: "POST",
            headers,
            body,
            redirect: "manual",
            signal,
          }),
        ),
        signal,
      );
    }

    if (
      String(response.type) === "opaqueredirect" ||
      (response.status >= 300 && response.status < 400)
    ) {
      await response.body?.cancel().catch(() => undefined);
      return finish({
        ok: false,
        status: "blocked",
        httpStatus: response.status,
        error: "redirect_blocked",
      });
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      return finish({
        ok: false,
        status: "error",
        httpStatus: response.status,
        error: `http_${response.status}`,
      });
    }

    const text = await readBoundedText(
      response,
      PLUGIN_LIMITS.maxResponseBytes,
      signal,
    );
    let json: unknown = {};
    if (text.trim().length > 0) {
      try {
        json = JSON.parse(text);
      } catch {
        return finish({
          ok: false,
          status: "invalid_output",
          httpStatus: response.status,
          error: "invalid_output: response is not JSON",
        });
      }
    }
    const normalized = normalizePluginOutput(hook, json);
    if (!normalized.ok) {
      return finish({
        ok: false,
        status: "invalid_output",
        httpStatus: response.status,
        error: normalized.error,
      });
    }
    return finish({
      ok: true,
      status: "ok",
      httpStatus: response.status,
      output: normalized.output,
      truncated: normalized.truncated,
    });
  } catch (error) {
    if (error instanceof PluginTimeoutError || signal.aborted) {
      return finish({
        ok: false,
        status: "timeout",
        error: `timeout_after_${timeoutMs}ms`,
      });
    }
    if (error instanceof PluginResponseTooLargeError) {
      return finish({
        ok: false,
        status: "error",
        error: `response_too_large: limit ${PLUGIN_LIMITS.maxResponseBytes} bytes`,
      });
    }
    const message = error instanceof Error ? error.message : String(error);
    return finish({
      ok: false,
      status: "error",
      error: `fetch_failed: ${message}`,
    });
  }
}

type PluginHookGraph = Partial<
  Pick<MemoryGraph, "listActivePluginsForHook" | "recordPluginOutcome">
>;

/** Per-isolate negative cache: tenants with no active plugins for a hook. */
const NO_PLUGIN_CACHE_TTL_MS = 30_000;
const NO_PLUGIN_CACHE_MAX_ENTRIES = 10_000;
const noActivePluginsUntil = new Map<string, number>();

function noPluginCacheKey(tenantId: string, hook: PluginHook) {
  return `${tenantId}\u0000${hook}`;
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
  const successful = results.filter(
    (result): result is typeof result & { output: PluginRememberOutput } =>
      result.ok && Boolean(result.output),
  );
  if (successful.length === 0) return { input, links: [] };

  const tags = [...(input.tags ?? [])];
  const seenTags = new Set(tags.map((tag) => tag.toLowerCase()));
  const entityIds = [...(input.entityIds ?? [])];
  const seenEntities = new Set(entityIds);
  const enrichment: Record<string, Record<string, unknown>> = {};
  const links: Array<PluginLinkProposal & { pluginId: string }> = [];
  const seenLinks = new Set<string>();

  for (const { pluginId, output } of successful) {
    for (const tag of output.tags) {
      if (tags.length >= MEMORY_TAG_CAP) break;
      if (seenTags.has(tag.toLowerCase())) continue;
      seenTags.add(tag.toLowerCase());
      tags.push(tag);
    }
    for (const entityId of output.entityIds) {
      if (entityIds.length >= MEMORY_ENTITY_CAP) break;
      if (seenEntities.has(entityId)) continue;
      seenEntities.add(entityId);
      entityIds.push(entityId);
    }
    if (output.category || Object.keys(output.metadata).length > 0) {
      enrichment[pluginId] = {
        ...output.metadata,
        ...(output.category ? { category: output.category } : {}),
      };
    }
    for (const link of output.links) {
      const key = `${link.targetId}\u0000${link.relationship}`;
      if (links.length >= PLUGIN_LIMITS.maxLinks || seenLinks.has(key)) {
        continue;
      }
      seenLinks.add(key);
      links.push({ ...link, pluginId });
    }
  }

  const metadata: Record<string, unknown> = withoutEnrichment(input.metadata);
  if (Object.keys(enrichment).length > 0) {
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

/** Create plugin-proposed edges to memories that already exist. */
export async function applyPluginLinks(
  graph: Partial<Pick<MemoryGraph, "addEdge" | "getMemory">>,
  memoryId: string,
  links: Array<PluginLinkProposal & { pluginId: string }>,
) {
  const addEdge = graph.addEdge?.bind(graph);
  const getMemory = graph.getMemory?.bind(graph);
  if (!addEdge || !getMemory || links.length === 0) return 0;
  const results = await Promise.all(
    links.slice(0, PLUGIN_LIMITS.maxLinks).map(async (link) => {
      if (link.targetId === memoryId) return false;
      try {
        const target = await getMemory(link.targetId);
        if (!target) return false;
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
  return results.filter(Boolean).length;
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
  const successful = outputs.filter(
    (result): result is typeof result & { output: PluginRecallOutput } =>
      result.ok && Boolean(result.output),
  );
  if (successful.length === 0) return results;
  const deltas = new Map<string, number>();
  const notes = new Map<string, Array<{ pluginId: string; note: string }>>();
  for (const { pluginId, output } of successful) {
    for (const adjustment of output.scoreAdjustments) {
      if (!Number.isFinite(adjustment.delta)) continue;
      deltas.set(
        adjustment.memoryId,
        (deltas.get(adjustment.memoryId) ?? 0) + adjustment.delta,
      );
    }
    for (const annotation of output.annotations) {
      const list = notes.get(annotation.memoryId) ?? [];
      if (list.length < 10) list.push({ pluginId, note: annotation.note });
      notes.set(annotation.memoryId, list);
    }
  }
  if (deltas.size === 0) {
    if (notes.size === 0) return results;
    return results.map((result) => {
      const annotations = notes.get(result.id);
      return annotations ? { ...result, pluginAnnotations: annotations } : result;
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
      const annotations = notes.get(result.id);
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

const SAMPLE_MEMORY = {
  id: "mem_sample",
  content:
    "Prefers Cloudflare Durable Objects for per-tenant state and wants weekly summaries.",
  source: "plugin-test",
  type: "preference",
  tags: ["sample"],
  entityIds: [],
  metadata: {},
  createdAt: "2026-06-01T00:00:00.000Z",
};

/** Build the payload sent by `POST /v1/plugins/:id/test`. */
export function buildSamplePayload<H extends PluginHook>(
  hook: H,
  sample?: Record<string, unknown>,
): PluginHookPayloads[H] {
  const content =
    sample && typeof sample.content === "string" && sample.content.trim()
      ? sample.content
      : SAMPLE_MEMORY.content;
  const tags =
    sample && Array.isArray(sample.tags)
      ? sample.tags
          .filter((tag): tag is string => typeof tag === "string")
          .slice(0, MEMORY_TAG_CAP)
      : SAMPLE_MEMORY.tags;
  const memory = toPluginMemorySnapshot({ ...SAMPLE_MEMORY, content, tags });
  if (hook === "on_remember") {
    return { memory } as PluginHookPayloads[H];
  }
  if (hook === "on_recall") {
    const query =
      sample && typeof sample.query === "string" && sample.query.trim()
        ? sample.query.slice(0, 4_000)
        : "What does the user prefer for tenant state?";
    return {
      query,
      results: [{ ...memory, score: 0.82 }],
    } as PluginHookPayloads[H];
  }
  return {
    memories: [
      memory,
      toPluginMemorySnapshot({
        ...SAMPLE_MEMORY,
        id: "mem_sample_2",
        content: "Uses Durable Object SQLite for tenant-isolated storage.",
      }),
    ],
  } as PluginHookPayloads[H];
}

// ---------------------------------------------------------------------------
// Route handlers (thin Elysia wrappers live in index.ts)
// ---------------------------------------------------------------------------

type PluginAdminGraph = Pick<
  MemoryGraph,
  | "consumeWriteQuota"
  | "listPlugins"
  | "createPlugin"
  | "updatePlugin"
  | "getPluginForInvocation"
  | "recordPluginOutcome"
>;

type PluginAdminContext = {
  env: PluginEnv;
  /** Authenticated tenant; scopes dynamic workers and the plugin cache. */
  tenantId?: string;
  graph: PluginAdminGraph;
  plan: OpenMemoryPlan;
  limits: PlanLimits;
  fetchImpl?: typeof fetch;
};

type HandlerResult =
  | { status: 200 | 201; body: unknown }
  | { status: 400 | 404 | 501; body: Record<string, unknown> };

function pluginLimitError(plan: OpenMemoryPlan, limit: number, used: number) {
  return new PlanQuotaError({
    status: 403,
    code: "plugin_limit_exceeded",
    message: `Plugin limit (${limit}) reached for ${plan} plan.`,
    plan,
    limit,
    used,
  });
}

function endpointError(
  env: PluginEnv,
  endpointUrl: string | null | undefined,
): HandlerResult | undefined {
  if (typeof endpointUrl !== "string") return undefined;
  const validation = validatePluginEndpointUrl(endpointUrl, {
    allowLocalhost: pluginsAllowLocalhost(env),
  });
  return validation.ok
    ? undefined
    : {
        status: 400,
        body: { error: "invalid_plugin_endpoint", reason: validation.reason },
      };
}

export async function listPluginsForTenant(
  ctx: Pick<PluginAdminContext, "env" | "plan" | "limits" | "tenantId"> & {
    graph: Pick<MemoryGraph, "listPlugins">;
  },
) {
  const [workerScriptPrefix, plugins] = await Promise.all([
    ctx.tenantId
      ? pluginWorkerScriptPrefix(ctx.tenantId)
      : Promise.resolve(undefined),
    ctx.graph.listPlugins(),
  ]);
  return {
    sdkVersion: PLUGIN_SDK_VERSION,
    plan: ctx.plan,
    limit: ctx.limits.maxPlugins,
    dynamicWorkerDispatcher: Boolean(ctx.env.PLUGIN_DISPATCHER),
    ...(workerScriptPrefix ? { workerScriptPrefix } : {}),
    plugins,
  };
}

export async function createPluginForTenant(
  ctx: PluginAdminContext,
  body: unknown,
): Promise<HandlerResult> {
  const parsed = CreatePluginSchema.parse(body);
  const invalid =
    parsed.runtime === "webhook"
      ? endpointError(ctx.env, parsed.endpointUrl)
      : undefined;
  if (invalid) return invalid;

  const existing = await ctx.graph.listPlugins();
  if (existing.length >= ctx.limits.maxPlugins) {
    throw pluginLimitError(ctx.plan, ctx.limits.maxPlugins, existing.length);
  }
  await enforceWriteQuota(ctx.graph, ctx.plan, ctx.limits, {
    memoryDelta: 0,
    writeCost: 1,
  });
  const created = await ctx.graph.createPlugin(parsed, ctx.limits.maxPlugins);
  invalidatePluginCache(ctx.tenantId);
  if (!created.ok) {
    throw pluginLimitError(ctx.plan, created.limit, created.used);
  }
  return {
    status: 201,
    body: created.signingSecret
      ? { ...created.plugin, signingSecret: created.signingSecret }
      : created.plugin,
  };
}

export async function updatePluginForTenant(
  ctx: PluginAdminContext,
  pluginId: string,
  body: unknown,
): Promise<HandlerResult> {
  const parsed = UpdatePluginSchema.parse(body ?? {});
  const invalid = endpointError(ctx.env, parsed.endpointUrl);
  if (invalid) return invalid;
  await enforceWriteQuota(ctx.graph, ctx.plan, ctx.limits, {
    memoryDelta: 0,
    writeCost: 1,
  });
  const updated = await ctx.graph.updatePlugin(pluginId, parsed);
  invalidatePluginCache(ctx.tenantId);
  if (!updated.ok) {
    return updated.error === "not_found"
      ? { status: 404, body: { error: "not_found" } }
      : {
          status: 400,
          body: { error: "invalid_plugin", message: updated.message },
        };
  }
  return {
    status: 200,
    body: updated.signingSecret
      ? { ...updated.plugin, signingSecret: updated.signingSecret }
      : updated.plugin,
  };
}

export async function testPluginForTenant(
  ctx: PluginAdminContext,
  pluginId: string,
  body: unknown,
): Promise<HandlerResult> {
  const parsed = PluginTestRequestSchema.parse(body ?? {});
  const plugin = await ctx.graph.getPluginForInvocation(pluginId);
  if (!plugin) return { status: 404, body: { error: "not_found" } };
  const hook = parsed.hook ?? plugin.hooks[0] ?? "on_remember";
  if (!plugin.hooks.includes(hook)) {
    return { status: 400, body: { error: "hook_not_subscribed", hook } };
  }
  await enforceWriteQuota(ctx.graph, ctx.plan, ctx.limits, {
    memoryDelta: 0,
    writeCost: 1,
  });
  const result = await invokePluginHook(
    plugin,
    hook,
    buildSamplePayload(hook, parsed.sample),
    {
      env: ctx.env,
      fetchImpl: ctx.fetchImpl,
      dryRun: true,
      tenantId: ctx.tenantId,
    },
  );
  await ctx.graph
    .recordPluginOutcome(plugin.id, {
      status: result.status,
      ...(result.error ? { error: result.error } : {}),
    })
    .catch(() => undefined);
  const payload = {
    ok: result.ok,
    pluginId: plugin.id,
    hook,
    status: result.status,
    latencyMs: result.latencyMs,
    ...(result.httpStatus !== undefined
      ? { httpStatus: result.httpStatus }
      : {}),
    output: result.output ?? null,
    ...(result.truncated !== undefined ? { truncated: result.truncated } : {}),
    error: result.error ?? null,
  };
  if (result.status === "unconfigured") {
    return { status: 501, body: payload };
  }
  return { status: 200, body: payload };
}
