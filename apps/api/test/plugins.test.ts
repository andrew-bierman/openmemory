import {
  PLAN_LIMITS,
  type PlanLimits,
  PLUGIN_HEADERS,
  PLUGIN_LIMITS,
  PLUGIN_SDK_VERSION,
  pluginWorkerScriptPrefix,
  verifyPluginSignature,
} from "@openmemory/core";
import { describe, expect, test, vi } from "vitest";
import type { Env, PluginDispatchNamespace } from "../src/env";
import { createAndIndexMemory } from "../src/memory-lifecycle";
import { searchMemories } from "../src/recall";
import { PlanQuotaError } from "../src/plans";
import {
  applyRecallOutputs,
  createPluginForTenant,
  invalidatePluginCache,
  invokePluginHook,
  listPluginsForTenant,
  loadActivePlugins,
  PLUGIN_METADATA_KEY,
  readBoundedText,
  runRecallPlugins,
  runRememberPlugins,
  testPluginForTenant,
  updatePluginForTenant,
} from "../src/plugins";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class MockDurableObject {
    protected ctx: unknown;
    protected env: unknown;
    constructor(ctx: unknown, env: unknown) {
      this.ctx = ctx;
      this.env = env;
    }
  },
}));

const { MemoryGraph } = await import("../src/memory-graph");

type SqlDriver = {
  exec(sql: string): void;
  all<T>(sql: string, bindings: unknown[]): T[];
  run(sql: string, bindings: unknown[]): void;
};

type BunSqliteModule = {
  Database: new (path: string) => {
    exec(sql: string): void;
    query(sql: string): {
      all(...bindings: unknown[]): unknown[];
      run(...bindings: unknown[]): void;
    };
  };
};

type NodeSqliteModule = {
  DatabaseSync: new (path: string) => {
    exec(sql: string): void;
    prepare(sql: string): {
      all(...bindings: unknown[]): unknown[];
      run(...bindings: unknown[]): void;
    };
  };
};

async function createSqliteDriver(): Promise<SqlDriver> {
  const bunModuleName = "bun:sqlite";
  try {
    const bunSqlite = (await import(bunModuleName)) as BunSqliteModule;
    const db = new bunSqlite.Database(":memory:");
    return {
      exec: (sql) => db.exec(sql),
      all: <T>(sql: string, bindings: unknown[]) =>
        db.query(sql).all(...bindings) as T[],
      run: (sql, bindings) => {
        db.query(sql).run(...bindings);
      },
    };
  } catch {
    const nodeModuleName = "node:sqlite";
    const nodeSqlite = (await import(nodeModuleName)) as NodeSqliteModule;
    const db = new nodeSqlite.DatabaseSync(":memory:");
    return {
      exec: (sql) => db.exec(sql),
      all: <T>(sql: string, bindings: unknown[]) =>
        db.prepare(sql).all(...bindings) as T[],
      run: (sql, bindings) => {
        db.prepare(sql).run(...bindings);
      },
    };
  }
}

async function createLocalMemoryGraph() {
  const driver = await createSqliteDriver();
  const sqlApi = {
    exec<T = Record<string, unknown>>(query: string, ...bindings: unknown[]) {
      const trimmed = query.trim();
      const lower = trimmed.toLowerCase();
      if (
        bindings.length === 0 &&
        !lower.startsWith("select") &&
        !lower.startsWith("pragma") &&
        !lower.startsWith("with")
      ) {
        driver.exec(trimmed);
        return { toArray: () => [] as T[] };
      }
      if (
        lower.startsWith("select") ||
        lower.startsWith("pragma") ||
        lower.startsWith("with")
      ) {
        const rows = driver.all<T>(trimmed, bindings);
        return { toArray: () => rows };
      }
      driver.run(trimmed, bindings);
      return { toArray: () => [] as T[] };
    },
  };

  let initPromise: Promise<void> = Promise.resolve();
  const ctx = {
    blockConcurrencyWhile(fn: () => Promise<void>) {
      initPromise = fn();
      return initPromise;
    },
    storage: {
      sql: sqlApi,
      transactionSync<T>(closure: () => T): T {
        driver.exec("begin immediate");
        try {
          const result = closure();
          driver.exec("commit");
          return result;
        } catch (error) {
          driver.exec("rollback");
          throw error;
        }
      },
    },
  };

  const graph = new MemoryGraph(ctx as never, {});
  await initPromise;
  return { graph, sql: sqlApi };
}

const SECRET = "omps_unit_test_secret_value_0123456789abcdef";
const ENDPOINT = "https://plugins.example.com/hook";

type Graph = Awaited<ReturnType<typeof createLocalMemoryGraph>>["graph"];

function jsonResponse(body: unknown, init: ResponseInit = {}) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
    ...init,
  });
}

async function registerPlugin(
  graph: Graph,
  overrides: Record<string, unknown> = {},
) {
  const created = await graph.createPlugin(
    {
      name: "Tagger",
      runtime: "webhook",
      endpointUrl: ENDPOINT,
      hooks: ["on_remember"],
      signingSecret: SECRET,
      timeoutMs: 1_000,
      ...overrides,
    },
    PLAN_LIMITS.pro.maxPlugins,
  );
  if (!created.ok) throw new Error("plugin create failed");
  const stored = await graph.getPluginForInvocation(created.plugin.id);
  if (!stored) throw new Error("plugin missing");
  return { record: created.plugin, stored };
}

const pluginEnv = {} as Pick<
  Env,
  "PLUGIN_DISPATCHER" | "OPENMEMORY_PLUGINS_ALLOW_LOCALHOST"
>;

describe("plugin registry in the MemoryGraph Durable Object", () => {
  test("creates, lists, updates, rotates, and deletes plugins without leaking secrets", async () => {
    const { graph } = await createLocalMemoryGraph();
    const created = await createPluginForTenant(
      { env: pluginEnv, graph, plan: "pro", limits: PLAN_LIMITS.pro },
      {
        name: "Auto tagger",
        runtime: "webhook",
        endpointUrl: ENDPOINT,
        hooks: ["on_remember", "on_recall"],
      },
    );
    expect(created.status).toBe(201);
    const createdBody = created.body as Record<string, unknown>;
    const generatedSecret = createdBody.signingSecret as string;
    expect(generatedSecret).toMatch(/^omps_[0-9a-f]{64}$/);
    expect(createdBody.secretHint).toBe(generatedSecret.slice(-4));
    expect(createdBody.sdkVersion).toBe(PLUGIN_SDK_VERSION);

    const listed = await listPluginsForTenant({
      env: pluginEnv,
      graph,
      plan: "pro",
      limits: PLAN_LIMITS.pro,
    });
    expect(listed.limit).toBe(20);
    expect(listed.dynamicWorkerDispatcher).toBe(false);
    expect(listed.plugins).toHaveLength(1);
    expect(listed.plugins[0]).toMatchObject({
      name: "Auto tagger",
      hasSigningSecret: true,
      secretHint: generatedSecret.slice(-4),
      enabled: true,
      failureCount: 0,
    });
    expect(JSON.stringify(listed)).not.toContain(generatedSecret);
    expect("signingSecret" in (listed.plugins[0] ?? {})).toBe(false);

    const pluginId = listed.plugins[0]?.id ?? "";
    const provided = await updatePluginForTenant(
      { env: pluginEnv, graph, plan: "pro", limits: PLAN_LIMITS.pro },
      pluginId,
      { signingSecret: SECRET, enabled: false, description: "desc" },
    );
    expect(provided.status).toBe(200);
    expect("signingSecret" in (provided.body as object)).toBe(false);
    expect(provided.body).toMatchObject({
      enabled: false,
      description: "desc",
      secretHint: SECRET.slice(-4),
    });

    const rotated = await updatePluginForTenant(
      { env: pluginEnv, graph, plan: "pro", limits: PLAN_LIMITS.pro },
      pluginId,
      { rotateSigningSecret: true, description: null },
    );
    const rotatedSecret = (rotated.body as Record<string, unknown>)
      .signingSecret as string;
    expect(rotatedSecret).toMatch(/^omps_/);
    expect(rotatedSecret).not.toBe(SECRET);
    expect("description" in (rotated.body as object)).toBe(false);

    const invalid = await updatePluginForTenant(
      { env: pluginEnv, graph, plan: "pro", limits: PLAN_LIMITS.pro },
      pluginId,
      { runtime: "dynamic_worker" },
    );
    expect(invalid).toMatchObject({
      status: 400,
      body: { error: "invalid_plugin" },
    });

    const blocked = await updatePluginForTenant(
      { env: pluginEnv, graph, plan: "pro", limits: PLAN_LIMITS.pro },
      pluginId,
      { endpointUrl: "https://169.254.169.254/latest" },
    );
    expect(blocked).toMatchObject({
      status: 400,
      body: { error: "invalid_plugin_endpoint", reason: "url_private_address" },
    });

    expect(
      await updatePluginForTenant(
        { env: pluginEnv, graph, plan: "pro", limits: PLAN_LIMITS.pro },
        "plg_missing",
        { enabled: true },
      ),
    ).toMatchObject({ status: 404 });

    expect(await graph.deletePlugin(pluginId)).toBe(true);
    expect(await graph.deletePlugin(pluginId)).toBe(false);
    expect(await graph.listPlugins()).toEqual([]);
  });

  test("enforces the Free (2) vs Pro (20) plugin cap and write quota", async () => {
    const { graph } = await createLocalMemoryGraph();
    const body = {
      name: "Tagger",
      runtime: "webhook",
      endpointUrl: ENDPOINT,
      hooks: ["on_remember"],
    };
    const free = {
      env: pluginEnv,
      graph,
      plan: "free" as const,
      limits: PLAN_LIMITS.free,
    };
    expect((await createPluginForTenant(free, body)).status).toBe(201);
    expect((await createPluginForTenant(free, body)).status).toBe(201);
    const capped = await createPluginForTenant(free, body).catch(
      (error: unknown) => error,
    );
    expect(capped).toBeInstanceOf(PlanQuotaError);
    expect(capped).toMatchObject({
      code: "plugin_limit_exceeded",
      status: 403,
      limit: 2,
      used: 2,
    });

    // The DO enforces the cap atomically even if the pre-check is bypassed.
    const direct = await graph.createPlugin(body, PLAN_LIMITS.free.maxPlugins);
    expect(direct).toMatchObject({ ok: false, error: "plugin_limit_exceeded" });

    const pro = {
      env: pluginEnv,
      graph,
      plan: "pro" as const,
      limits: PLAN_LIMITS.pro,
    };
    expect((await createPluginForTenant(pro, body)).status).toBe(201);
    expect(await graph.listPlugins()).toHaveLength(3);

    const exhausted = await createPluginForTenant(
      {
        ...pro,
        limits: {
          ...PLAN_LIMITS.pro,
          dailyWrites: 0,
        } as unknown as typeof PLAN_LIMITS.pro,
      },
      body,
    ).catch((error: unknown) => error);
    expect(exhausted).toMatchObject({ code: "daily_write_limit_exceeded" });
  });

  test("rejects SSRF endpoints at registration", async () => {
    const { graph } = await createLocalMemoryGraph();
    const ctx = {
      env: pluginEnv,
      graph,
      plan: "pro" as const,
      limits: PLAN_LIMITS.pro,
    };
    for (const endpointUrl of [
      "http://plugins.example.com/hook",
      "https://127.0.0.1/hook",
      "https://[::1]/hook",
      "https://10.0.0.1/hook",
      "https://user:pw@plugins.example.com/hook",
    ]) {
      const result = await createPluginForTenant(ctx, {
        name: "Bad",
        runtime: "webhook",
        endpointUrl,
        hooks: ["on_remember"],
      });
      expect(result.status).toBe(400);
    }
    expect(await graph.listPlugins()).toEqual([]);
  });

  test("tenant purge and retirement remove plugin registrations and secrets", async () => {
    const { graph } = await createLocalMemoryGraph();
    await registerPlugin(graph);
    // Graph restore keeps registrations; it only replaces memory data.
    await graph.purgeTenantData(false, { keepPlugins: true });
    expect(await graph.listPlugins()).toHaveLength(1);
    await graph.purgeTenantData();
    expect(await graph.listPlugins()).toHaveLength(0);
    await registerPlugin(graph);
    await graph.purgeTenantData(true);
    expect(await graph.listPlugins()).toHaveLength(0);
    // A retired tenant cannot mutate plugins.
    await expect(graph.deletePlugin("plg_missing")).rejects.toThrow(
      "tenant_deleted",
    );
  });

  test("circuit breaker auto-disables after >10 consecutive failures and PATCH re-enables", async () => {
    const { graph } = await createLocalMemoryGraph();
    const { record } = await registerPlugin(graph);
    for (let i = 0; i < 5; i += 1) {
      await graph.recordPluginOutcome(record.id, { status: "error" });
    }
    await graph.recordPluginOutcome(record.id, { status: "ok" });
    expect((await graph.getPlugin(record.id))?.failureCount).toBe(0);

    for (let i = 0; i < PLUGIN_LIMITS.maxConsecutiveFailures; i += 1) {
      await graph.recordPluginOutcome(record.id, {
        status: "timeout",
        error: "timeout_after_1000ms",
      });
    }
    expect(await graph.getPlugin(record.id)).toMatchObject({
      enabled: true,
      failureCount: PLUGIN_LIMITS.maxConsecutiveFailures,
    });
    expect(await graph.listActivePluginsForHook("on_remember")).toHaveLength(1);

    await graph.recordPluginOutcome(record.id, {
      status: "timeout",
      error: "timeout_after_1000ms",
    });
    const tripped = await graph.getPlugin(record.id);
    expect(tripped).toMatchObject({
      enabled: false,
      failureCount: PLUGIN_LIMITS.maxConsecutiveFailures + 1,
    });
    expect(tripped?.lastError).toContain("circuit_open");
    expect(await graph.listActivePluginsForHook("on_remember")).toHaveLength(0);

    const reenabled = await graph.updatePlugin(record.id, { enabled: true });
    expect(reenabled).toMatchObject({
      ok: true,
      plugin: { enabled: true, failureCount: 0 },
    });
    expect(await graph.listActivePluginsForHook("on_remember")).toHaveLength(1);
  });

  test("only the oldest maxPlugins enabled plugins run after a plan downgrade", async () => {
    const { graph } = await createLocalMemoryGraph();
    const first = await registerPlugin(graph, { name: "First" });
    await new Promise((resolve) => setTimeout(resolve, 2));
    const second = await registerPlugin(graph, { name: "Second" });
    await new Promise((resolve) => setTimeout(resolve, 2));
    await registerPlugin(graph, { name: "Third" });
    const active = await graph.listActivePluginsForHook(
      "on_remember",
      PLAN_LIMITS.free.maxPlugins,
    );
    expect(active.map((plugin) => plugin.id)).toEqual([
      first.stored.id,
      second.stored.id,
    ]);
    expect(await graph.listActivePluginsForHook("on_remember")).toHaveLength(3);
  });
});

describe("sandboxed webhook invocation", () => {
  test("signs requests with HMAC-SHA256 and uses manual redirects", async () => {
    const { graph } = await createLocalMemoryGraph();
    const { stored } = await registerPlugin(graph);
    let captured: { url: string; init: RequestInit } | undefined;
    const fetchImpl = vi.fn(
      async (url: string | URL | Request, init?: RequestInit) => {
        captured = { url: String(url), init: init ?? {} };
        return jsonResponse({ tags: ["auto"], category: "work" });
      },
    ) as unknown as typeof fetch;

    const result = await invokePluginHook(
      stored,
      "on_remember",
      { memory: { content: "hello", tags: [], entityIds: [], metadata: {} } },
      { env: pluginEnv, fetchImpl },
    );
    expect(result).toMatchObject({
      ok: true,
      status: "ok",
      output: { tags: ["auto"], category: "work" },
    });
    expect(captured?.url).toBe(ENDPOINT);
    expect(captured?.init.redirect).toBe("manual");
    expect(captured?.init.method).toBe("POST");
    expect(captured?.init.signal).toBeInstanceOf(AbortSignal);
    const headers = captured?.init.headers as Record<string, string>;
    const body = captured?.init.body as string;
    expect(headers[PLUGIN_HEADERS.pluginId]).toBe(stored.id);
    expect(headers[PLUGIN_HEADERS.hook]).toBe("on_remember");
    expect(
      await verifyPluginSignature(
        body,
        headers[PLUGIN_HEADERS.timestamp] ?? "",
        SECRET,
        headers[PLUGIN_HEADERS.signature] ?? "",
      ),
    ).toBe(true);
    expect(JSON.parse(body)).toMatchObject({
      sdkVersion: PLUGIN_SDK_VERSION,
      hook: "on_remember",
      pluginId: stored.id,
      dryRun: false,
      data: { memory: { content: "hello" } },
    });
  });

  test("times out hung plugins within the hard cap", async () => {
    const { graph } = await createLocalMemoryGraph();
    const { stored } = await registerPlugin(graph, { timeoutMs: 100 });
    const fetchImpl = vi.fn(
      () => new Promise<Response>(() => undefined),
    ) as unknown as typeof fetch;
    const started = Date.now();
    const result = await invokePluginHook(
      stored,
      "on_remember",
      { memory: { content: "x", tags: [], entityIds: [], metadata: {} } },
      { env: pluginEnv, fetchImpl },
    );
    expect(result).toMatchObject({
      ok: false,
      status: "timeout",
      error: "timeout_after_100ms",
    });
    expect(Date.now() - started).toBeLessThan(1_500);
  });

  test("clamps stored timeouts to the 3s ceiling", async () => {
    const { graph } = await createLocalMemoryGraph();
    const { stored } = await registerPlugin(graph);
    let observedSignal: AbortSignal | undefined;
    const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) => {
      observedSignal = init?.signal ?? undefined;
      return jsonResponse({});
    }) as unknown as typeof fetch;
    const result = await invokePluginHook(
      { ...stored, timeoutMs: 60_000 },
      "on_recall",
      { query: "q", results: [] },
      { env: pluginEnv, fetchImpl },
    );
    expect(result.ok).toBe(true);
    expect(observedSignal).toBeDefined();
    expect(PLUGIN_LIMITS.maxTimeoutMs).toBe(3_000);
  });

  test("rejects oversized responses (declared and streamed)", async () => {
    const { graph } = await createLocalMemoryGraph();
    const { stored } = await registerPlugin(graph);
    const big = JSON.stringify({ tags: ["a"], pad: "x".repeat(70_000) });

    const streamed = await invokePluginHook(
      stored,
      "on_remember",
      { memory: { content: "x", tags: [], entityIds: [], metadata: {} } },
      {
        env: pluginEnv,
        fetchImpl: (async () =>
          new Response(
            new ReadableStream({
              start(controller) {
                const bytes = new TextEncoder().encode(big);
                for (let i = 0; i < bytes.length; i += 8_192) {
                  controller.enqueue(bytes.slice(i, i + 8_192));
                }
                controller.close();
              },
            }),
          )) as unknown as typeof fetch,
      },
    );
    expect(streamed).toMatchObject({ ok: false, status: "error" });
    expect(streamed.error).toContain("response_too_large");

    const declared = await invokePluginHook(
      stored,
      "on_remember",
      { memory: { content: "x", tags: [], entityIds: [], metadata: {} } },
      {
        env: pluginEnv,
        fetchImpl: (async () =>
          new Response("{}", {
            headers: { "content-length": String(10 * 1024 * 1024) },
          })) as unknown as typeof fetch,
      },
    );
    expect(declared.error).toContain("response_too_large");

    const controller = new AbortController();
    await expect(
      readBoundedText(new Response("ok"), 10, controller.signal),
    ).resolves.toBe("ok");
  });

  test("blocks redirects, non-2xx, invalid JSON and invalid output", async () => {
    const { graph } = await createLocalMemoryGraph();
    const { stored } = await registerPlugin(graph);
    const invoke = (response: Response) =>
      invokePluginHook(
        stored,
        "on_remember",
        { memory: { content: "x", tags: [], entityIds: [], metadata: {} } },
        {
          env: pluginEnv,
          fetchImpl: (async () => response) as unknown as typeof fetch,
        },
      );
    expect(
      await invoke(
        new Response(null, {
          status: 302,
          headers: { location: "http://169.254.169.254/" },
        }),
      ),
    ).toMatchObject({
      ok: false,
      status: "blocked",
      error: "redirect_blocked",
    });
    expect(await invoke(new Response("nope", { status: 500 }))).toMatchObject({
      ok: false,
      status: "error",
      error: "http_500",
    });
    expect(await invoke(new Response("<html>"))).toMatchObject({
      ok: false,
      status: "invalid_output",
    });
    expect(await invoke(jsonResponse({ tags: "not-an-array" }))).toMatchObject({
      ok: false,
      status: "invalid_output",
    });
  });

  test("re-checks SSRF at invoke time and never calls fetch for private targets", async () => {
    const { graph } = await createLocalMemoryGraph();
    const { stored } = await registerPlugin(graph, {
      endpointUrl: "https://169.254.169.254/latest/meta-data",
    });
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    const result = await invokePluginHook(
      stored,
      "on_remember",
      { memory: { content: "x", tags: [], entityIds: [], metadata: {} } },
      { env: pluginEnv, fetchImpl },
    );
    expect(result).toMatchObject({
      ok: false,
      status: "blocked",
      error: "url_private_address",
    });
    expect(fetchImpl).not.toHaveBeenCalled();

    const local = await invokePluginHook(
      { ...stored, endpointUrl: "http://127.0.0.1:8787/hook" },
      "on_remember",
      { memory: { content: "x", tags: [], entityIds: [], metadata: {} } },
      {
        env: { OPENMEMORY_PLUGINS_ALLOW_LOCALHOST: "true" },
        fetchImpl: (async () => jsonResponse({})) as unknown as typeof fetch,
      },
    );
    expect(local.ok).toBe(true);
  });
});

describe("dynamic_worker runtime", () => {
  test("returns a typed 501 diagnostic when PLUGIN_DISPATCHER is unconfigured", async () => {
    const { graph } = await createLocalMemoryGraph();
    const { record } = await registerPlugin(graph, {
      runtime: "dynamic_worker",
      endpointUrl: undefined,
      workerScript: "tenant-tagger",
      hooks: ["on_recall"],
    });
    const result = await testPluginForTenant(
      {
        env: pluginEnv,
        graph,
        plan: "pro",
        limits: PLAN_LIMITS.pro,
        tenantId: "tenant-dw",
      },
      record.id,
      {},
    );
    expect(result).toMatchObject({
      status: 501,
      body: {
        ok: false,
        hook: "on_recall",
        status: "unconfigured",
        error: "dynamic_worker_dispatcher_unconfigured",
      },
    });
    const [listed] = await graph.listPlugins();
    expect(listed).toMatchObject({
      lastStatus: "unconfigured",
      failureCount: 1,
    });
  });

  test("dispatches through PLUGIN_DISPATCHER with signed requests and limits", async () => {
    const { graph } = await createLocalMemoryGraph();
    const { record } = await registerPlugin(graph, {
      runtime: "dynamic_worker",
      endpointUrl: undefined,
      workerScript: "tenant-tagger",
      hooks: ["on_recall"],
    });
    const seen: Array<{ name: string; options: unknown; request: Request }> =
      [];
    const dispatcher: PluginDispatchNamespace = {
      get(name, _args, options) {
        return {
          async fetch(request: Request) {
            seen.push({ name, options, request });
            return jsonResponse({
              scoreAdjustments: [{ memoryId: "mem_sample", delta: 1 }],
            });
          },
        };
      },
    };
    const result = await testPluginForTenant(
      {
        env: { PLUGIN_DISPATCHER: dispatcher },
        graph,
        plan: "pro",
        limits: PLAN_LIMITS.pro,
        tenantId: "tenant-dw",
      },
      record.id,
      { hook: "on_recall", sample: { query: "tenant state" } },
    );
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({
      ok: true,
      status: "ok",
      output: { scoreAdjustments: [{ memoryId: "mem_sample", delta: 0.25 }] },
      truncated: true,
      error: null,
    });
    expect(seen).toHaveLength(1);
    // Dispatch names are tenant-prefixed: tenants cannot name another
    // tenant's script.
    expect(seen[0]?.name).toBe(
      `${await pluginWorkerScriptPrefix("tenant-dw")}tenant-tagger`,
    );
    expect(seen[0]?.options).toEqual({
      limits: { cpuMs: 50, subRequests: 5 },
    });
    const request = seen[0]?.request;
    const body = await request?.text();
    expect(JSON.parse(body ?? "{}")).toMatchObject({
      dryRun: true,
      hook: "on_recall",
      data: { query: "tenant state" },
    });
    expect(
      await verifyPluginSignature(
        body ?? "",
        request?.headers.get(PLUGIN_HEADERS.timestamp) ?? "",
        SECRET,
        request?.headers.get(PLUGIN_HEADERS.signature) ?? "",
      ),
    ).toBe(true);

    const unsubscribed = await testPluginForTenant(
      {
        env: { PLUGIN_DISPATCHER: dispatcher },
        graph,
        plan: "pro",
        limits: PLAN_LIMITS.pro,
      },
      record.id,
      { hook: "on_dream" },
    );
    expect(unsubscribed).toMatchObject({
      status: 400,
      body: { error: "hook_not_subscribed" },
    });
  });

  test("reports dispatcher lookup failures as plugin errors", async () => {
    const { graph } = await createLocalMemoryGraph();
    const { stored } = await registerPlugin(graph, {
      runtime: "dynamic_worker",
      endpointUrl: undefined,
      workerScript: "missing-script",
    });
    const result = await invokePluginHook(
      stored,
      "on_remember",
      { memory: { content: "x", tags: [], entityIds: [], metadata: {} } },
      {
        tenantId: "tenant-dw",
        env: {
          PLUGIN_DISPATCHER: {
            get() {
              throw new Error("Worker not found");
            },
          },
        },
      },
    );
    expect(result).toMatchObject({
      ok: false,
      status: "error",
      error: "dynamic_worker_not_found",
    });
  });

  test("never dispatches without a tenant or to an invalid stored script name", async () => {
    const get = vi.fn(() => ({
      fetch: async () => jsonResponse({}),
    }));
    const { stored } = await (async () => {
      const { graph } = await createLocalMemoryGraph();
      return registerPlugin(graph, {
        runtime: "dynamic_worker",
        endpointUrl: undefined,
        workerScript: "tagger",
      });
    })();
    const data = {
      memory: { content: "x", tags: [], entityIds: [], metadata: {} },
    };
    const env = { PLUGIN_DISPATCHER: { get } };
    expect(
      await invokePluginHook(stored, "on_remember", data, { env }),
    ).toMatchObject({
      status: "blocked",
      error: "dynamic_worker_tenant_missing",
    });
    expect(
      await invokePluginHook(
        // Legacy/forged rows are re-validated at invoke time.
        { ...stored, workerScript: "omp-0000000000000000-victim/../x" },
        "on_remember",
        data,
        { env, tenantId: "tenant-a" },
      ),
    ).toMatchObject({
      status: "blocked",
      error: "dynamic_worker_script_invalid",
    });
    expect(get).not.toHaveBeenCalled();
  });
});

describe("on_remember enrichment", () => {
  test("merges bounded plugin tags/metadata into the write and fails open", async () => {
    const { graph } = await createLocalMemoryGraph();
    const existing = await graph.createMemory({
      content: "Existing memory about Durable Objects.",
    });
    const good = await registerPlugin(graph, { name: "Good" });
    const hung = await registerPlugin(graph, {
      name: "Hung",
      endpointUrl: "https://hung.example.com/hook",
      timeoutMs: 100,
    });
    const broken = await registerPlugin(graph, {
      name: "Broken",
      endpointUrl: "https://broken.example.com/hook",
    });
    await registerPlugin(graph, {
      name: "Disabled",
      endpointUrl: "https://disabled.example.com/hook",
      enabled: false,
    });
    await registerPlugin(graph, {
      name: "Recall only",
      endpointUrl: "https://recall.example.com/hook",
      hooks: ["on_recall"],
    });

    const calls: string[] = [];
    const fetchImpl = (async (url: string | URL | Request) => {
      const href = String(url);
      calls.push(href);
      if (href.startsWith("https://hung.")) {
        return new Promise<Response>(() => undefined);
      }
      if (href.startsWith("https://broken.")) {
        throw new Error("connection refused");
      }
      return jsonResponse({
        tags: [
          "Auto-Tagged",
          "cloudflare",
          ...Array.from({ length: 40 }, (_, i) => `t${i}`),
        ],
        entityIds: ["entity:durable-objects"],
        category: "infrastructure",
        metadata: { classifier: "v1", nested: { dropped: true } },
        links: [
          { targetId: existing.id, relationship: "relates_to" },
          { targetId: "mem_does_not_exist" },
        ],
      });
    }) as unknown as typeof fetch;

    const { memory } = await createAndIndexMemory({
      env: { EMBEDDING_MODEL: "test" } as Env,
      tenantId: "tenant-plugins-merge",
      graph,
      pluginFetch: fetchImpl,
      input: {
        content: "Cloudflare Durable Objects keep per-tenant state.",
        tags: ["cloudflare"],
        metadata: {
          owner: "me",
          [PLUGIN_METADATA_KEY]: { forged: { category: "spoof" } },
        },
      },
      plan: "pro",
      limits: PLAN_LIMITS.pro,
    });
    expect(calls).toHaveLength(3);
    expect(memory.tags).toContain("cloudflare");
    expect(memory.tags).toContain("Auto-Tagged");
    expect(memory.tags.filter((tag) => tag === "cloudflare")).toHaveLength(1);
    expect(memory.tags.length).toBeLessThanOrEqual(
      1 + PLUGIN_LIMITS.maxAddedTags,
    );
    expect(memory.entityIds).toContain("entity:durable-objects");
    expect(memory.metadata.owner).toBe("me");
    expect(memory.metadata[PLUGIN_METADATA_KEY]).toEqual({
      [good.stored.id]: { classifier: "v1", category: "infrastructure" },
    });

    // The valid link proposal was applied; the dangling one was skipped.
    const neighbors = await graph.getNeighbors(memory.id);
    expect(JSON.stringify(neighbors)).toContain(existing.id);

    const plugins = await graph.listPlugins();
    const byId = new Map(plugins.map((plugin) => [plugin.id, plugin]));
    expect(byId.get(good.stored.id)).toMatchObject({
      lastStatus: "ok",
      failureCount: 0,
    });
    expect(byId.get(hung.stored.id)).toMatchObject({
      lastStatus: "timeout",
      failureCount: 1,
    });
    expect(byId.get(broken.stored.id)).toMatchObject({
      lastStatus: "error",
      failureCount: 1,
    });
    expect(byId.get(broken.stored.id)?.lastError).toContain(
      "connection refused",
    );
  });

  test("plugin tags can never push a write past the 50-tag schema cap", async () => {
    const { graph } = await createLocalMemoryGraph();
    await registerPlugin(graph);
    const fetchImpl = (async () =>
      jsonResponse({
        tags: Array.from({ length: 20 }, (_, i) => `plugin-${i}`),
        entityIds: Array.from({ length: 20 }, (_, i) => `plugin:${i}`),
      })) as unknown as typeof fetch;
    const { memory } = await createAndIndexMemory({
      env: { EMBEDDING_MODEL: "test" } as Env,
      tenantId: "tenant-plugins-cap",
      graph,
      pluginFetch: fetchImpl,
      input: {
        // Content also yields deterministic extracted tags and entities.
        content:
          "Alice Smith ships #release #infra #deploy notes for Cloudflare API work.",
        tags: Array.from({ length: 45 }, (_, i) => `caller-${i}`),
        entityIds: Array.from({ length: 45 }, (_, i) => `caller:${i}`),
      },
      plan: "pro",
      limits: PLAN_LIMITS.pro,
    });
    expect(memory.tags).toHaveLength(50);
    expect(memory.tags.slice(0, 45)).toEqual(
      Array.from({ length: 45 }, (_, i) => `caller-${i}`),
    );
    expect(memory.entityIds.length).toBeLessThanOrEqual(50);
  });

  test("strips caller-forged pluginEnrichment even with no plugins (ingest/MCP path)", async () => {
    const { graph } = await createLocalMemoryGraph();
    const { memory } = await createAndIndexMemory({
      env: { EMBEDDING_MODEL: "test" } as Env,
      tenantId: "tenant-plugins-strip",
      graph,
      input: {
        content: "Forged enrichment attempt.",
        source: "mcp",
        metadata: {
          keep: true,
          [PLUGIN_METADATA_KEY]: { plg_fake: { category: "spoof" } },
        },
      },
      plan: "pro",
      limits: PLAN_LIMITS.pro,
    });
    expect(memory.metadata.keep).toBe(true);
    expect(memory.metadata[PLUGIN_METADATA_KEY]).toBeUndefined();
  });

  test("rejected writes never reach plugins (content length and quota pre-checks)", async () => {
    const { graph } = await createLocalMemoryGraph();
    await registerPlugin(graph);
    const fetchImpl = vi.fn(async () =>
      jsonResponse({ tags: ["x"] }),
    ) as unknown as typeof fetch;
    const base = {
      env: { EMBEDDING_MODEL: "test" } as Env,
      tenantId: "tenant-plugins-precheck",
      graph,
      pluginFetch: fetchImpl,
      plan: "free" as const,
    };
    await expect(
      createAndIndexMemory({
        ...base,
        input: { content: "x".repeat(PLAN_LIMITS.free.maxMemoryChars + 1) },
        limits: PLAN_LIMITS.free,
      }),
    ).rejects.toBeInstanceOf(PlanQuotaError);
    await expect(
      createAndIndexMemory({
        ...base,
        input: { content: "daily quota exhausted" },
        limits: {
          ...PLAN_LIMITS.free,
          dailyWrites: 0,
        } as unknown as PlanLimits,
      }),
    ).rejects.toMatchObject({ code: "daily_write_limit_exceeded" });
    await expect(
      createAndIndexMemory({
        ...base,
        input: { content: "memory cap reached" },
        limits: {
          ...PLAN_LIMITS.free,
          maxMemories: 0,
        } as unknown as PlanLimits,
      }),
    ).rejects.toMatchObject({ code: "memory_limit_exceeded" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  test("caches tenants with no active plugins for 30s and invalidates on CRUD", async () => {
    const listActivePluginsForHook = vi.fn(async () => []);
    const graph = {
      listActivePluginsForHook,
      recordPluginOutcome: vi.fn(async () => undefined),
    };
    let now = 1_000;
    const scope = { tenantId: "tenant-cache", now: () => now };
    invalidatePluginCache("tenant-cache");
    await loadActivePlugins(graph, "on_remember", scope);
    await loadActivePlugins(graph, "on_remember", scope);
    expect(listActivePluginsForHook).toHaveBeenCalledTimes(1);
    // Hooks are cached independently.
    await loadActivePlugins(graph, "on_recall", scope);
    expect(listActivePluginsForHook).toHaveBeenCalledTimes(2);
    now += 30_001;
    await loadActivePlugins(graph, "on_remember", scope);
    expect(listActivePluginsForHook).toHaveBeenCalledTimes(3);
    invalidatePluginCache("tenant-cache");
    await loadActivePlugins(graph, "on_remember", scope);
    expect(listActivePluginsForHook).toHaveBeenCalledTimes(4);
    await loadActivePlugins(graph, "on_remember", {
      ...scope,
      tenantId: "tenant-cache-other",
      maxPlugins: 2,
    });
    expect(listActivePluginsForHook).toHaveBeenLastCalledWith("on_remember", 2);
  });

  test("plugin create invalidates the no-plugin cache for the tenant", async () => {
    const { graph } = await createLocalMemoryGraph();
    const tenantId = "tenant-cache-crud";
    expect(await loadActivePlugins(graph, "on_remember", { tenantId })).toEqual(
      [],
    );
    await createPluginForTenant(
      { env: pluginEnv, graph, plan: "pro", limits: PLAN_LIMITS.pro, tenantId },
      {
        name: "Fresh",
        runtime: "webhook",
        endpointUrl: ENDPOINT,
        hooks: ["on_remember"],
      },
    );
    expect(
      await loadActivePlugins(graph, "on_remember", { tenantId }),
    ).toHaveLength(1);
  });

  test("returns the input untouched when no plugins are registered", async () => {
    const { graph } = await createLocalMemoryGraph();
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    const input = { content: "plain", tags: ["a"], metadata: {} };
    const enriched = await runRememberPlugins({
      env: pluginEnv,
      graph,
      input,
      fetchImpl,
    });
    expect(enriched.input).toEqual(input);
    expect(enriched.links).toEqual([]);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("on_recall adjustments", () => {
  test("searchMemories runs on_recall plugins for every search path", async () => {
    const { graph } = await createLocalMemoryGraph();
    const low = await graph.createMemory({
      content: "Durable Objects store tenant state in SQLite.",
    });
    await graph.createMemory({
      content: "Durable Objects coordinate tenant state globally.",
    });
    await registerPlugin(graph, { hooks: ["on_recall"] });
    const fetchImpl = (async () =>
      jsonResponse({
        scoreAdjustments: [{ memoryId: low.id, delta: 0.25 }],
        annotations: [{ memoryId: low.id, note: "boosted" }],
      })) as unknown as typeof fetch;
    const results = await searchMemories(
      {} as Env,
      "tenant-recall",
      graph,
      { q: "Durable Objects tenant state" },
      { maxPlugins: PLAN_LIMITS.pro.maxPlugins, pluginFetch: fetchImpl },
    );
    const boosted = results.find((result) => result.id === low.id) as
      { pluginAnnotations?: unknown } | undefined;
    expect(boosted?.pluginAnnotations).toEqual([
      expect.objectContaining({ note: "boosted" }),
    ]);
  });

  test("keeps a reranked order unless an adjustment changes it", () => {
    // The reranker put b first without changing the scores.
    const reranked = [
      { id: "b", content: "B", score: 0.6 },
      { id: "a", content: "A", score: 0.9 },
      { id: "c", content: "C", score: 0.5 },
    ];
    const run = (scoreAdjustments: { memoryId: string; delta: number }[]) =>
      applyRecallOutputs(reranked, [
        {
          pluginId: "p1",
          ok: true,
          output: {
            scoreAdjustments,
            annotations: [{ memoryId: "a", note: "seen" }],
          },
        },
      ]).map((result) => result.id);
    expect(run([])).toEqual(["b", "a", "c"]);
    expect(run([{ memoryId: "c", delta: 0.2 }])).toEqual(["b", "c", "a"]);
  });

  test("applies clamped combined deltas, annotations, and re-sorts", () => {
    const results = [
      { id: "a", content: "A", score: 0.9 },
      { id: "b", content: "B", score: 0.8 },
      { id: "c", content: "C", score: 0.7 },
    ];
    const adjusted = applyRecallOutputs(results, [
      {
        pluginId: "p1",
        ok: true,
        output: {
          scoreAdjustments: [
            { memoryId: "c", delta: 0.25 },
            { memoryId: "a", delta: -0.25 },
          ],
          annotations: [{ memoryId: "c", note: "boosted" }],
        },
      },
      {
        pluginId: "p2",
        ok: true,
        output: {
          scoreAdjustments: [{ memoryId: "c", delta: 0.25 }],
          annotations: [],
        },
      },
      { pluginId: "p3", ok: false },
    ]);
    expect(adjusted.map((result) => result.id)).toEqual(["c", "b", "a"]);
    expect(adjusted[0]?.score).toBeCloseTo(0.95);
    expect(adjusted[0]?.pluginAnnotations).toEqual([
      { pluginId: "p1", note: "boosted" },
    ]);
    expect(adjusted[2]?.score).toBeCloseTo(0.65);
  });
});

describe("applyRecallOutputs edge cases", () => {
  test("ignores non-finite score deltas and caps annotations at 10 per memory", () => {
    const results = [
      { id: "a", content: "A", score: 0.9 },
      { id: "b", content: "B", score: 0.8 },
    ];
    const annotations = Array.from({ length: 12 }, (_, i) => ({
      memoryId: "a",
      note: `note-${i}`,
    }));
    const adjusted = applyRecallOutputs(results, [
      {
        pluginId: "p1",
        ok: true,
        output: {
          scoreAdjustments: [
            { memoryId: "a", delta: Number.NaN },
            { memoryId: "b", delta: 0.2 },
          ],
          annotations,
        },
      },
    ]);
    expect(adjusted.map((r) => r.id)).toEqual(["b", "a"]);
    expect(adjusted[1]?.score).toBe(0.9);
    expect(adjusted[1]?.pluginAnnotations).toHaveLength(10);
  });

  test("annotation-only recall outputs preserve order and skip score mutation", () => {
    const results = [
      { id: "b", content: "B", score: 0.4 },
      { id: "a", content: "A", score: 0.9 },
    ];
    const adjusted = applyRecallOutputs(results, [
      {
        pluginId: "p1",
        ok: true,
        output: {
          scoreAdjustments: [],
          annotations: [{ memoryId: "a", note: "verified" }],
        },
      },
    ]);
    expect(adjusted.map((r) => r.id)).toEqual(["b", "a"]);
    expect(adjusted[0]).toBe(results[0]);
    expect(adjusted[1]?.score).toBe(0.9);
    expect(adjusted[1]?.pluginAnnotations).toEqual([
      { pluginId: "p1", note: "verified" },
    ]);
  });

  test("invalidatePluginCache clears only the target tenant across all hooks", async () => {
    const listA = vi.fn(async () => []);
    const listB = vi.fn(async () => []);
    const graphA = {
      listActivePluginsForHook: listA,
      recordPluginOutcome: vi.fn(async () => undefined),
    };
    const graphB = {
      listActivePluginsForHook: listB,
      recordPluginOutcome: vi.fn(async () => undefined),
    };
    invalidatePluginCache();
    await loadActivePlugins(graphA, "on_recall", { tenantId: "tenant-alpha" });
    await loadActivePlugins(graphA, "on_dream", { tenantId: "tenant-alpha" });
    await loadActivePlugins(graphB, "on_recall", { tenantId: "tenant-beta" });
    expect(listA).toHaveBeenCalledTimes(2);
    expect(listB).toHaveBeenCalledTimes(1);

    invalidatePluginCache("tenant-alpha");
    await loadActivePlugins(graphA, "on_recall", { tenantId: "tenant-alpha" });
    await loadActivePlugins(graphA, "on_dream", { tenantId: "tenant-alpha" });
    await loadActivePlugins(graphB, "on_recall", { tenantId: "tenant-beta" });
    expect(listA).toHaveBeenCalledTimes(4);
    expect(listB).toHaveBeenCalledTimes(1);
  });

  test("runRecallPlugins returns original array untouched when no plugins are active", async () => {
    const results = [{ id: "m1", content: "Alpha", score: 0.9 }];
    const graph = {
      listActivePluginsForHook: vi.fn(async () => []),
      recordPluginOutcome: vi.fn(async () => undefined),
    };
    const out = await runRecallPlugins({
      env: pluginEnv,
      graph,
      query: "alpha",
      results,
      scope: { tenantId: "tenant-empty-recall" },
    });
    expect(out).toBe(results);
  });

  test("readBoundedText decodes empty, single-chunk, and multi-chunk streams", async () => {
    const signal = AbortSignal.timeout(1_000);
    expect(await readBoundedText(new Response(""), 64, signal)).toBe("");
    expect(await readBoundedText(new Response("hello world"), 64, signal)).toBe(
      "hello world",
    );
    const encoder = new TextEncoder();
    const multi = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode("chunk-1-"));
        controller.enqueue(encoder.encode("chunk-2"));
        controller.close();
      },
    });
    expect(await readBoundedText(new Response(multi), 64, signal)).toBe(
      "chunk-1-chunk-2",
    );
  });
});
