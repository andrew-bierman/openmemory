import { describe, expect, test } from "bun:test";
import { runCli } from "./cli";

function capture(
  routes: (
    url: URL,
    init?: RequestInit,
  ) => Response | Promise<Response>,
) {
  const out: string[] = [];
  const err: string[] = [];
  const calls: Array<{ method: string; path: string; body: unknown }> = [];
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url,
    );
    const body =
      typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({
      method: (init?.method ?? "GET").toUpperCase(),
      path: `${url.pathname}${url.search}`,
      body,
    });
    return routes(url, init);
  }) as typeof fetch;

  const exec = (argv: string[]) =>
    runCli(argv, {
      baseUrl: "https://memory.example.test",
      env: { OPENMEMORY_ACCESS_TOKEN: "test-token" },
      fetch: fetchFn,
      out: (line) => out.push(line),
      err: (line) => err.push(line),
      sleep: async () => {},
    });

  return { exec, out, err, calls };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

describe("CLI plugin management and lens diagnostics", () => {
  test("plugin list, create, update, test, and delete talk to /v1/plugins", async () => {
    const { exec, out, calls } = capture((url, init) => {
      const method = (init?.method ?? "GET").toUpperCase();
      if (method === "GET" && url.pathname === "/v1/plugins") {
        return json({
          sdkVersion: "2026-06",
          plan: "pro",
          limit: 5,
          workerScriptPrefix: "omp-0123456789abcdef-",
          plugins: [
            {
              id: "plg_1",
              name: "Tagger",
              runtime: "webhook",
              endpointUrl: "https://hooks.example.com/tag",
              hooks: ["on_remember"],
              enabled: true,
              hasSigningSecret: true,
              secretHint: "abcd",
              timeoutMs: 2000,
              lastStatus: "ok",
              failureCount: 0,
            },
          ],
        });
      }
      if (method === "POST" && url.pathname === "/v1/plugins") {
        return json(
          {
            id: "plg_2",
            name: "Ranker",
            runtime: "dynamic_worker",
            workerScript: "ranker",
            hooks: ["on_recall"],
            enabled: true,
            hasSigningSecret: true,
            secretHint: "9999",
            signingSecret: "omps_secret_shown_once",
            timeoutMs: 1500,
            failureCount: 0,
          },
          201,
        );
      }
      if (method === "PATCH" && url.pathname === "/v1/plugins/plg_2") {
        return json({
          id: "plg_2",
          name: "Ranker v2",
          runtime: "dynamic_worker",
          workerScript: "ranker",
          hooks: ["on_recall"],
          enabled: false,
          hasSigningSecret: true,
          secretHint: "8888",
          signingSecret: "omps_rotated_secret",
          timeoutMs: 1500,
          failureCount: 0,
        });
      }
      if (method === "POST" && url.pathname === "/v1/plugins/plg_2/test") {
        return json({
          ok: true,
          pluginId: "plg_2",
          hook: "on_recall",
          status: "ok",
          latencyMs: 42,
          httpStatus: 200,
          output: { scoreAdjustments: [] },
          error: null,
        });
      }
      if (method === "DELETE" && url.pathname === "/v1/plugins/plg_2") {
        return json({ deleted: true, id: "plg_2" });
      }
      return json({ error: "not_found" }, 404);
    });

    expect(await exec(["plugin", "list"])).toBe(0);
    expect(out.join("\n")).toContain("[plg_1] Tagger");
    expect(out.join("\n")).toContain("plugins: 1/5");

    out.length = 0;
    expect(
      await exec([
        "plugin",
        "create",
        "Ranker",
        "--runtime",
        "dynamic_worker",
        "--worker-script",
        "ranker",
        "--hook",
        "on_recall",
        "--timeout",
        "1500",
      ]),
    ).toBe(0);
    expect(out.join("\n")).toContain("omps_secret_shown_once");
    expect(calls.at(-1)?.body).toEqual({
      name: "Ranker",
      runtime: "dynamic_worker",
      hooks: ["on_recall"],
      workerScript: "ranker",
      timeoutMs: 1500,
    });

    out.length = 0;
    expect(
      await exec([
        "plugin",
        "update",
        "plg_2",
        "--name",
        "Ranker v2",
        "--disable",
        "--rotate-secret",
      ]),
    ).toBe(0);
    expect(out.join("\n")).toContain("omps_rotated_secret");
    expect(calls.at(-1)?.body).toEqual({
      name: "Ranker v2",
      enabled: false,
      rotateSigningSecret: true,
    });

    out.length = 0;
    expect(
      await exec(["plugin", "test", "plg_2", "--hook", "on_recall"]),
    ).toBe(0);
    expect(out.join("\n")).toContain("OK [ok HTTP 200, 42ms]");

    out.length = 0;
    expect(await exec(["plugin", "delete", "plg_2"])).toBe(0);
    expect(out.join("\n")).toContain("Deleted plugin plg_2.");
  });

  test("plugin validates required flags and conflicting enable/disable", async () => {
    const { exec, err } = capture(() => json({ error: "not_found" }, 404));
    expect(await exec(["plugin", "create", "NoHook"])).toBe(2);
    expect(err.join("\n")).toContain("--hook");

    err.length = 0;
    expect(
      await exec(["plugin", "update", "plg_1", "--enable", "--disable"]),
    ).toBe(2);
    expect(err.join("\n")).toContain("not both");

    err.length = 0;
    expect(
      await exec(["plugin", "list", "--sandbox", "abc123def456"]),
    ).toBe(2);
    expect(err.join("\n")).toContain("--sandbox");
  });

  test("lens preview and lens hidden render matching and consolidated hidden memories", async () => {
    const { exec, out, calls } = capture((url, init) => {
      const method = (init?.method ?? "GET").toUpperCase();
      if (method === "POST" && url.pathname === "/v1/lenses/preview") {
        return json({
          total: 2,
          sample: [
            { id: "mem_1", content: "Shipped v2 API", type: "fact", tags: ["work"] },
          ],
        });
      }
      if (method === "GET" && url.pathname === "/v1/lenses/work/hidden") {
        return json({
          items: [
            {
              memory: { id: "mem_old", content: "Old duplicate note" },
              standIn: { id: "mem_new", content: "Consolidated note" },
              reason: "duplicate",
            },
          ],
          truncated: false,
        });
      }
      if (method === "GET" && url.pathname === "/v1/lenses/missing/hidden") {
        return json({ error: "lens_not_found", message: "Lens not found." }, 404);
      }
      return json({ error: "not_found" }, 404);
    });

    expect(
      await exec([
        "lens",
        "preview",
        "work",
        "--include-tag",
        "work",
        "--consolidated",
      ]),
    ).toBe(0);
    expect(out.join("\n")).toContain("Lens preview matched 2 active memories");
    expect(out.join("\n")).toContain("[mem_1] Shipped v2 API");
    expect(calls[0]?.body).toEqual({
      id: "work",
      includeTags: ["work"],
      consolidated: true,
    });

    out.length = 0;
    expect(await exec(["lens", "hidden", "work"])).toBe(0);
    expect(out.join("\n")).toContain("[mem_old] (duplicate -> mem_new)");

    const missingCode = await exec(["lens", "hidden", "missing"]);
    expect(missingCode).toBe(1);
  });
});
