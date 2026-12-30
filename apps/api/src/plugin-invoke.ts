import {
  normalizePluginOutput,
  PLUGIN_HEADERS,
  PLUGIN_LIMITS,
  PLUGIN_SDK_VERSION,
  type PluginHook,
  type PluginHookOutputs,
  type PluginHookPayloads,
  type PluginInvocationEnvelope,
  type PluginOutcomeStatus,
  pluginWorkerDispatchName,
  signPluginPayload,
  validatePluginEndpointUrl,
} from "@openmemory/core";
import type { Env } from "./env";
import type { StoredPlugin } from "./memory-graph";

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

type PreparedTarget =
  | {
      ok: true;
      kind: "webhook";
      href: string;
    }
  | {
      ok: true;
      kind: "dynamic_worker";
      worker: { fetch(request: Request): Promise<Response> };
    }
  | {
      ok: false;
      result: Omit<
        PluginInvocationResult,
        "pluginId" | "hook" | "latencyMs" | "output"
      >;
    };

async function preparePluginTarget(
  plugin: StoredPlugin,
  options: InvokePluginOptions,
): Promise<PreparedTarget> {
  if (plugin.runtime === "webhook") {
    const validation = validatePluginEndpointUrl(plugin.endpointUrl ?? "", {
      allowLocalhost: pluginsAllowLocalhost(options.env),
    });
    if (!validation.ok) {
      return {
        ok: false,
        result: {
          ok: false,
          status: "blocked",
          error: validation.reason,
        },
      };
    }
    return { ok: true, kind: "webhook", href: validation.url.href };
  }

  const dispatcher = options.env.PLUGIN_DISPATCHER;
  if (!dispatcher) {
    return {
      ok: false,
      result: {
        ok: false,
        status: "unconfigured",
        httpStatus: 501,
        error: "dynamic_worker_dispatcher_unconfigured",
      },
    };
  }
  if (!plugin.workerScript) {
    return {
      ok: false,
      result: {
        ok: false,
        status: "blocked",
        error: "dynamic_worker_script_missing",
      },
    };
  }
  // Dispatch names are tenant-prefixed so one tenant can never invoke a
  // script that belongs to another tenant in the shared namespace.
  const scriptName = await pluginWorkerDispatchName(
    options.tenantId ?? "",
    plugin.workerScript,
  );
  if (!scriptName) {
    return {
      ok: false,
      result: {
        ok: false,
        status: "blocked",
        error: options.tenantId
          ? "dynamic_worker_script_invalid"
          : "dynamic_worker_tenant_missing",
      },
    };
  }
  try {
    const worker = dispatcher.get(
      scriptName,
      {},
      { limits: DYNAMIC_WORKER_LIMITS },
    );
    return { ok: true, kind: "dynamic_worker", worker };
  } catch {
    return {
      ok: false,
      result: {
        ok: false,
        status: "error",
        error: "dynamic_worker_not_found",
      },
    };
  }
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

  // Fail closed on SSRF / unconfigured dispatcher / invalid worker script
  // before spending CPU on JSON serialization and HMAC-SHA256 signing.
  const target = await preparePluginTarget(plugin, options);
  if (!target.ok) {
    return finish(target.result);
  }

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
    if (target.kind === "webhook") {
      const fetchImpl = options.fetchImpl ?? fetch;
      response = await raceAbort(
        fetchImpl(target.href, {
          method: "POST",
          headers,
          body,
          redirect: "manual",
          signal,
        }),
        signal,
      );
    } else {
      response = await raceAbort(
        target.worker.fetch(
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
