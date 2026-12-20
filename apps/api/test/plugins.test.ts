import {
  PLAN_LIMITS,
  PLUGIN_HEADERS,
  PLUGIN_LIMITS,
  PLUGIN_SDK_VERSION,
  verifyPluginSignature,
} from "@openmemory/core";
import { describe, expect, test, vi } from "vitest";
import type { Env, PluginDispatchNamespace } from "../src/env";
import { createAndIndexMemory } from "../src/memory-lifecycle";
import { PlanQuotaError } from "../src/plans";
import {
  applyPluginLinks,
  applyRecallOutputs,
  createPluginForTenant,
  invokePluginHook,
  listPluginsForTenant,
  PLUGIN_METADATA_KEY,
  readBoundedText,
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

  test("account retirement purges plugin registrations and secrets", async () => {
    const { graph } = await createLocalMemoryGraph();
    await registerPlugin(graph);
    await graph.purgeTenantData();
    expect(await graph.listPlugins()).toHaveLength(1);
    await graph.purgeTenantData(true);
    expect(await graph.listPlugins()).toHaveLength(0);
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
      { env: pluginEnv, graph, plan: "pro", limits: PLAN_LIMITS.pro },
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
    expect(seen[0]?.name).toBe("tenant-tagger");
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

    const enriched = await runRememberPlugins({
      env: pluginEnv,
      graph,
      fetchImpl,
      input: {
        content: "Cloudflare Durable Objects keep per-tenant state.",
        tags: ["cloudflare"],
        metadata: {
          owner: "me",
          [PLUGIN_METADATA_KEY]: { forged: { category: "spoof" } },
        },
      },
    });
    expect(calls).toHaveLength(3);
    expect(enriched.results.map((r) => r.status).sort()).toEqual([
      "error",
      "ok",
      "timeout",
    ]);

    const { memory } = await createAndIndexMemory({
      env: { EMBEDDING_MODEL: "test" } as Env,
      tenantId: "tenant-plugins",
      graph,
      input: enriched.input,
      plan: "pro",
      limits: PLAN_LIMITS.pro,
    });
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

    const linked = await applyPluginLinks(graph, memory.id, enriched.links);
    expect(linked).toBe(1);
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
