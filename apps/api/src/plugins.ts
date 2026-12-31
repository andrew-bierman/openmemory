import {
  CreatePluginSchema,
  type OpenMemoryPlan,
  PLUGIN_SDK_VERSION,
  type PluginHook,
  type PluginHookPayloads,
  type PlanLimits,
  PluginTestRequestSchema,
  pluginWorkerScriptPrefix,
  toPluginMemorySnapshot,
  UpdatePluginSchema,
  validatePluginEndpointUrl,
} from "@openmemory/core";
import type { MemoryGraph } from "./memory-graph";
import { MEMORY_TAG_LIMIT } from "./memory-signals";
import { enforceWriteQuota, PlanQuotaError } from "./plans";
import { invalidatePluginCache } from "./plugin-hooks";
import {
  invokePluginHook,
  type PluginEnv,
  pluginsAllowLocalhost,
} from "./plugin-invoke";

export {
  applyPluginLinks,
  applyRecallOutputs,
  invalidatePluginCache,
  loadActivePlugins,
  mergeRememberOutputs,
  PLUGIN_METADATA_KEY,
  type PluginRunScope,
  type RememberInput,
  runDreamPlugins,
  runRecallPlugins,
  runRememberPlugins,
  stripPluginEnrichment,
} from "./plugin-hooks";
export {
  DYNAMIC_WORKER_LIMITS,
  type InvokePluginOptions,
  invokePluginHook,
  type PluginEnv,
  type PluginInvocationResult,
  pluginsAllowLocalhost,
  readBoundedText,
} from "./plugin-invoke";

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
          .slice(0, MEMORY_TAG_LIMIT)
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
