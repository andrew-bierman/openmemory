import { describe, expect, test } from "vitest";
import {
  CreatePluginSchema,
  generatePluginSigningSecret,
  normalizePluginOutput,
  PLAN_LIMITS,
  PLUGIN_LIMITS,
  PLUGIN_SDK_VERSION,
  PluginConfigSchema,
  pluginSecretHint,
  pluginWorkerDispatchName,
  pluginWorkerScriptPrefix,
  sanitizePluginMetadata,
  signPluginPayload,
  timingSafeEqualString,
  toPluginMemorySnapshot,
  UpdatePluginSchema,
  validatePluginEndpointUrl,
  verifyPluginSignature,
} from "./index";

describe("plugin SDK contract", () => {
  test("exposes a stable SDK version and plan-aware plugin caps", () => {
    expect(PLUGIN_SDK_VERSION).toBe("2026-06");
    expect(PLAN_LIMITS.free.maxPlugins).toBe(2);
    expect(PLAN_LIMITS.pro.maxPlugins).toBe(20);
    expect(PLUGIN_LIMITS.maxTimeoutMs).toBeLessThanOrEqual(3_000);
    expect(PLUGIN_LIMITS.maxResponseBytes).toBeLessThanOrEqual(64 * 1024);
  });
});

describe("validatePluginEndpointUrl", () => {
  test.each([
    ["https://127.0.0.1/hook", "url_private_address"],
    ["https://127.1.2.3/hook", "url_private_address"],
    ["https://169.254.169.254/latest/meta-data", "url_private_address"],
    ["https://10.0.0.1/hook", "url_private_address"],
    ["https://172.16.5.4/hook", "url_private_address"],
    ["https://192.168.1.1/hook", "url_private_address"],
    ["https://100.64.0.1/hook", "url_private_address"],
    ["https://0.0.0.0/hook", "url_private_address"],
    ["https://2130706433/hook", "url_private_address"],
    ["https://0x7f000001/hook", "url_private_address"],
    ["https://[::1]/hook", "url_private_address"],
    ["https://[::]/hook", "url_private_address"],
    ["https://[fd00::1]/hook", "url_private_address"],
    ["https://[fc00::1]/hook", "url_private_address"],
    ["https://[fe80::1]/hook", "url_private_address"],
    ["https://[::ffff:127.0.0.1]/hook", "url_private_address"],
    ["https://[::ffff:169.254.169.254]/hook", "url_private_address"],
    ["https://[64:ff9b::a00:1]/hook", "url_private_address"],
    ["https://localhost/hook", "url_private_host"],
    ["https://api.localhost/hook", "url_private_host"],
    ["https://printer.local/hook", "url_private_host"],
    ["https://metadata.google.internal/hook", "url_private_host"],
    ["https://intranet/hook", "url_private_host"],
    ["http://plugins.example.com/hook", "url_https_required"],
    ["ftp://plugins.example.com/hook", "url_https_required"],
    ["https://user:pass@plugins.example.com/hook", "url_credentials_forbidden"],
    ["https://token@plugins.example.com/hook", "url_credentials_forbidden"],
    ["https://plugins.example.com/ho\nok", "url_invalid_characters"],
    ["https://plugins.example.com/ hook", "url_invalid_characters"],
    ["https://plugins.example.com\\@evil/hook", "url_invalid_characters"],
    ["not a url", "url_invalid_characters"],
    ["", "url_required"],
  ])("blocks %s", (url, reason) => {
    const result = validatePluginEndpointUrl(url);
    expect(result).toEqual({ ok: false, reason });
  });

  test("accepts public https endpoints", () => {
    for (const url of [
      "https://plugins.example.com/openmemory",
      "https://hooks.example.dev:8443/x?y=1",
      "https://8.8.8.8/hook",
      "https://[2606:4700:4700::1111]/hook",
    ]) {
      const result = validatePluginEndpointUrl(url);
      expect(result.ok).toBe(true);
    }
  });

  test.each([
    ["https://[::ffff:0:a00:1]/hook", "url_private_address"],
    ["https://[::ffff:0:8.8.8.8]/hook", "url_private_address"],
    ["https://[64:ff9b:1::808:808]/hook", "url_private_address"],
    ["https://[64:ff9b:1:abcd::1]/hook", "url_private_address"],
    ["https://plugins.example.com:22/hook", "url_port_forbidden"],
    ["https://plugins.example.com:8080/hook", "url_port_forbidden"],
    ["https://8.8.8.8:6379/hook", "url_port_forbidden"],
  ])(
    "blocks SIIT, local-use NAT64 and non-default ports: %s",
    (url, reason) => {
      expect(validatePluginEndpointUrl(url)).toEqual({ ok: false, reason });
    },
  );

  test("allows 443 and 8443, and any port only in localhost dev mode", () => {
    expect(
      validatePluginEndpointUrl("https://plugins.example.com:443/h").ok,
    ).toBe(true);
    expect(
      validatePluginEndpointUrl("https://plugins.example.com:8443/h").ok,
    ).toBe(true);
    expect(
      validatePluginEndpointUrl("https://plugins.example.com:9000/h", {
        allowLocalhost: true,
      }).ok,
    ).toBe(true);
    expect(validatePluginEndpointUrl("https://[64:ff9b::808:808]/h").ok).toBe(
      true,
    );
  });

  test("allowLocalhost only opens loopback hosts, never private ranges", () => {
    expect(
      validatePluginEndpointUrl("http://127.0.0.1:8787/hook", {
        allowLocalhost: true,
      }).ok,
    ).toBe(true);
    expect(
      validatePluginEndpointUrl("http://localhost:8787/hook", {
        allowLocalhost: true,
      }).ok,
    ).toBe(true);
    expect(
      validatePluginEndpointUrl("http://[::1]:8787/hook", {
        allowLocalhost: true,
      }).ok,
    ).toBe(true);
    expect(
      validatePluginEndpointUrl("http://10.0.0.1/hook", {
        allowLocalhost: true,
      }),
    ).toEqual({ ok: false, reason: "url_https_required" });
    expect(
      validatePluginEndpointUrl("https://192.168.1.1/hook", {
        allowLocalhost: true,
      }),
    ).toEqual({ ok: false, reason: "url_private_address" });
  });
});

describe("plugin request signing", () => {
  const secret = "omps_test_secret_value_that_is_long_enough_1234";
  const now = Date.UTC(2026, 5, 1, 12, 0, 0);
  const timestamp = String(Math.floor(now / 1000));
  const body = JSON.stringify({ hook: "on_remember", data: { a: 1 } });

  test("round-trips sign and verify", async () => {
    const signature = await signPluginPayload(body, timestamp, secret);
    expect(signature).toMatch(/^sha256=[0-9a-f]{64}$/);
    await expect(
      verifyPluginSignature(body, timestamp, secret, signature, { now }),
    ).resolves.toBe(true);
  });

  test("rejects tampered payloads, timestamps, secrets and headers", async () => {
    const signature = await signPluginPayload(body, timestamp, secret);
    await expect(
      verifyPluginSignature(`${body} `, timestamp, secret, signature, { now }),
    ).resolves.toBe(false);
    await expect(
      verifyPluginSignature(
        body,
        String(Number(timestamp) + 1),
        secret,
        signature,
        { now },
      ),
    ).resolves.toBe(false);
    await expect(
      verifyPluginSignature(body, timestamp, `${secret}x`, signature, { now }),
    ).resolves.toBe(false);
    await expect(
      verifyPluginSignature(body, timestamp, secret, "sha256=deadbeef", {
        now,
      }),
    ).resolves.toBe(false);
    await expect(
      verifyPluginSignature(body, timestamp, secret, "", { now }),
    ).resolves.toBe(false);
  });

  test("rejects stale timestamps outside the tolerance window", async () => {
    const signature = await signPluginPayload(body, timestamp, secret);
    await expect(
      verifyPluginSignature(body, timestamp, secret, signature, {
        now: now + 301_000,
      }),
    ).resolves.toBe(false);
    await expect(
      verifyPluginSignature(body, timestamp, secret, signature, {
        now: now + 299_000,
      }),
    ).resolves.toBe(true);
  });

  test("generates 32-byte secrets and masks them to a 4-char hint", () => {
    const generated = generatePluginSigningSecret();
    expect(generated).toMatch(/^omps_[0-9a-f]{64}$/);
    expect(generated).not.toBe(generatePluginSigningSecret());
    expect(pluginSecretHint(generated)).toBe(generated.slice(-4));
    expect(pluginSecretHint("short")).toBeUndefined();
  });

  test("timingSafeEqualString compares full contents", () => {
    expect(timingSafeEqualString("abc", "abc")).toBe(true);
    expect(timingSafeEqualString("abc", "abd")).toBe(false);
    expect(timingSafeEqualString("abc", "abcd")).toBe(false);
  });
});

describe("plugin config schemas", () => {
  test("requires a runtime target and applies defaults", () => {
    expect(
      CreatePluginSchema.safeParse({
        name: "Tagger",
        runtime: "webhook",
        hooks: ["on_remember"],
      }).success,
    ).toBe(false);
    expect(
      CreatePluginSchema.safeParse({
        name: "Dispatcher",
        runtime: "dynamic_worker",
        hooks: ["on_recall"],
      }).success,
    ).toBe(false);
    const parsed = CreatePluginSchema.parse({
      name: "Tagger",
      runtime: "webhook",
      endpointUrl: "https://plugins.example.com/tag",
      hooks: ["on_remember", "on_remember"],
    });
    expect(parsed.enabled).toBe(true);
    expect(parsed.timeoutMs).toBe(PLUGIN_LIMITS.defaultTimeoutMs);
    expect(parsed.hooks).toEqual(["on_remember"]);
  });

  test("rejects timeouts above 3s, unknown hooks, short secrets and extra keys", () => {
    const base = {
      name: "Tagger",
      runtime: "webhook",
      endpointUrl: "https://plugins.example.com/tag",
      hooks: ["on_remember"],
    };
    expect(
      CreatePluginSchema.safeParse({ ...base, timeoutMs: 3_001 }).success,
    ).toBe(false);
    expect(
      CreatePluginSchema.safeParse({ ...base, hooks: ["on_delete"] }).success,
    ).toBe(false);
    expect(
      CreatePluginSchema.safeParse({ ...base, signingSecret: "short" }).success,
    ).toBe(false);
    expect(CreatePluginSchema.safeParse({ ...base, admin: true }).success).toBe(
      false,
    );
    expect(
      CreatePluginSchema.safeParse({
        name: "Dispatcher",
        runtime: "dynamic_worker",
        workerScript: "../escape",
        hooks: ["on_recall"],
      }).success,
    ).toBe(false);
    expect(UpdatePluginSchema.safeParse({ id: "plg_x" }).success).toBe(false);
    expect(
      PluginConfigSchema.safeParse({
        name: "x",
        runtime: "dynamic_worker",
        hooks: ["on_dream"],
        enabled: true,
        timeoutMs: 1_000,
        workerScript: "tenant-plugin-1",
      }).success,
    ).toBe(true);
  });
});

describe("dynamic worker dispatch names", () => {
  test("derives a stable tenant-scoped prefix and validates the charset", async () => {
    const prefix = await pluginWorkerScriptPrefix("tenant-a");
    expect(prefix).toMatch(/^omp-[0-9a-f]{16}-$/);
    expect(await pluginWorkerScriptPrefix("tenant-a")).toBe(prefix);
    expect(await pluginWorkerScriptPrefix("tenant-b")).not.toBe(prefix);
    const name = await pluginWorkerDispatchName("tenant-a", "tagger");
    expect(name).toBe(`${prefix}tagger`);
    expect(name?.length).toBeLessThanOrEqual(63);
    expect(
      await pluginWorkerDispatchName("tenant-a", "a".repeat(40)),
    ).toHaveLength(prefix.length + 40);
    for (const bad of ["", "Upper", "../x", "a".repeat(41), "a.b", "-x"]) {
      expect(await pluginWorkerDispatchName("tenant-a", bad)).toBeUndefined();
    }
    expect(await pluginWorkerDispatchName("", "tagger")).toBeUndefined();
    expect(
      CreatePluginSchema.safeParse({
        name: "Upper",
        runtime: "dynamic_worker",
        workerScript: "TenantTagger",
        hooks: ["on_recall"],
      }).success,
    ).toBe(false);
  });
});

describe("normalizePluginOutput", () => {
  test("caps on_remember tags, entities, links and metadata", () => {
    const result = normalizePluginOutput("on_remember", {
      tags: [
        ...Array.from({ length: 30 }, (_, i) => `tag-${i}`),
        "TAG-0",
        42,
        "x".repeat(81),
      ],
      entityIds: Array.from({ length: 25 }, (_, i) => `entity:${i}`),
      category: "  work  ",
      links: [
        ...Array.from({ length: 12 }, (_, i) => ({ targetId: `mem_${i}` })),
        { targetId: "mem_bad", relationship: "owns_the_world" },
      ],
      metadata: {
        ok: "value",
        nested: { no: true },
        "bad key": 1,
        __proto__: "x",
        long: "y".repeat(600),
      },
      ignored: "field",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.truncated).toBe(true);
    expect(result.output.tags).toHaveLength(PLUGIN_LIMITS.maxAddedTags);
    expect(result.output.tags).not.toContain("TAG-0");
    expect(result.output.entityIds).toHaveLength(PLUGIN_LIMITS.maxEntities);
    expect(result.output.links).toHaveLength(PLUGIN_LIMITS.maxLinks);
    expect(result.output.links[0]).toEqual({
      targetId: "mem_0",
      relationship: "relates_to",
      weight: 0.6,
    });
    expect(result.output.category).toBe("work");
    expect(result.output.metadata).toEqual({
      ok: "value",
      long: "y".repeat(PLUGIN_LIMITS.maxMetadataStringChars),
    });
    expect("ignored" in result.output).toBe(false);
  });

  test("measures tag length in UTF-16 units like CreateMemorySchema", () => {
    const astral = "\u{1F600}".repeat(41); // 41 code points, 82 UTF-16 units
    const fits = "\u{1F600}".repeat(40); // 80 UTF-16 units
    const result = normalizePluginOutput("on_remember", {
      tags: [astral, fits, "ok\u0007bell"],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.output.tags).toEqual([fits]);
    expect(result.truncated).toBe(true);
  });

  test("bounds metadata by key count and serialized size", () => {
    const many = Object.fromEntries(
      Array.from({ length: 40 }, (_, i) => [`k${i}`, i]),
    );
    expect(Object.keys(sanitizePluginMetadata(many).metadata)).toHaveLength(
      PLUGIN_LIMITS.maxMetadataKeys,
    );
    const big = Object.fromEntries(
      Array.from({ length: 15 }, (_, i) => [`k${i}`, "z".repeat(499)]),
    );
    const sanitized = sanitizePluginMetadata(big);
    expect(sanitized.truncated).toBe(true);
    expect(
      new TextEncoder().encode(JSON.stringify(sanitized.metadata)).length,
    ).toBeLessThanOrEqual(PLUGIN_LIMITS.maxMetadataBytes);
  });

  test("clamps on_recall score adjustments to +/-0.25", () => {
    const result = normalizePluginOutput("on_recall", {
      scoreAdjustments: [
        { memoryId: "mem_a", delta: 0.9 },
        { memoryId: "mem_b", delta: -4 },
        { memoryId: "mem_c", delta: 0.1 },
        { memoryId: "mem_d", delta: Number.NaN },
      ],
      annotations: [{ memoryId: "mem_a", note: "n".repeat(400) }],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.output.scoreAdjustments).toEqual([
      { memoryId: "mem_a", delta: 0.25 },
      { memoryId: "mem_b", delta: -0.25 },
      { memoryId: "mem_c", delta: 0.1 },
    ]);
    expect(result.output.annotations[0]?.note).toHaveLength(
      PLUGIN_LIMITS.maxAnnotationChars,
    );
    expect(result.truncated).toBe(true);
  });

  test("validates on_dream operations against DreamRun payload rules", () => {
    const result = normalizePluginOutput("on_dream", {
      operations: [
        {
          kind: "link_memories",
          summary: "Link related notes",
          payload: {
            sourceId: "mem_a",
            targetId: "mem_b",
            relationship: "relates_to",
            rationale: "Shared topic",
          },
        },
        {
          kind: "distill_procedure",
          summary: "Too few sources",
          payload: { sourceIds: ["mem_a"], content: "x", rationale: "r" },
        },
        { kind: "drop_table", summary: "nope", payload: {} },
      ],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.output.operations).toHaveLength(1);
    expect(result.output.operations[0]?.kind).toBe("link_memories");
    expect(result.truncated).toBe(true);
  });

  test("rejects non-object and structurally invalid responses", () => {
    expect(normalizePluginOutput("on_remember", [1, 2]).ok).toBe(false);
    expect(normalizePluginOutput("on_remember", "tags").ok).toBe(false);
    expect(normalizePluginOutput("on_remember", { tags: "a,b" }).ok).toBe(
      false,
    );
    expect(normalizePluginOutput("on_recall", null)).toEqual({
      ok: true,
      output: { scoreAdjustments: [], annotations: [] },
      truncated: false,
    });
  });

  test("truncates memory content before it is sent to plugins", () => {
    const snapshot = toPluginMemorySnapshot({
      content: "a".repeat(PLUGIN_LIMITS.maxPayloadContentChars + 10),
      type: "not-a-type",
    });
    expect(snapshot.content).toHaveLength(PLUGIN_LIMITS.maxPayloadContentChars);
    expect(snapshot.contentTruncated).toBe(true);
    expect(snapshot.type).toBeUndefined();
  });
});

describe("plugin signature & helper edge cases", () => {
  test("verifyPluginSignature rejects NaN or negative toleranceSeconds and NaN now", async () => {
    const secret = "omps_test_secret_value_that_is_long_enough_1234";
    const now = Date.UTC(2026, 5, 1, 12, 0, 0);
    const timestamp = String(Math.floor(now / 1000));
    const body = JSON.stringify({ hook: "on_remember" });
    const sig = await signPluginPayload(body, timestamp, secret);

    expect(
      await verifyPluginSignature(body, timestamp, secret, sig, {
        now,
        toleranceSeconds: Number.NaN,
      }),
    ).toBe(false);
    expect(
      await verifyPluginSignature(body, timestamp, secret, sig, {
        now,
        toleranceSeconds: -1,
      }),
    ).toBe(false);
    expect(
      await verifyPluginSignature(body, timestamp, secret, sig, {
        now: Number.NaN,
      }),
    ).toBe(false);
    expect(
      await verifyPluginSignature(body, timestamp, secret, sig, { now }),
    ).toBe(true);
  });

  test("pluginSecretHint and pluginWorkerDispatchName handle short/invalid inputs", async () => {
    expect(pluginSecretHint(undefined)).toBeUndefined();
    expect(pluginSecretHint(null)).toBeUndefined();
    expect(pluginSecretHint("short")).toBeUndefined();
    expect(pluginSecretHint("12345678")).toBe("5678");

    expect(await pluginWorkerDispatchName("", "my-plugin")).toBeUndefined();
    expect(
      await pluginWorkerDispatchName("tenant-1", "Invalid_Upper"),
    ).toBeUndefined();
    const dispatch = await pluginWorkerDispatchName("tenant-1", "my-plugin");
    expect(dispatch).toMatch(/^omp-[0-9a-f]{16}-my-plugin$/);
  });

  test("HMAC signing key LRU cache handles repeated calls, concurrency, and >64 secret eviction", async () => {
    const now = Date.UTC(2026, 5, 1, 12, 0, 0);
    const timestamp = String(Math.floor(now / 1000));
    const body = JSON.stringify({ event: "cache-test" });

    // Concurrent calls for the same secret coalesce cleanly and match.
    const primarySecret = "omps_primary_secret_0001";
    const [sigA, sigB] = await Promise.all([
      signPluginPayload(body, timestamp, primarySecret),
      signPluginPayload(body, timestamp, primarySecret),
    ]);
    expect(sigA).toBe(sigB);
    expect(
      await verifyPluginSignature(body, timestamp, primarySecret, sigA, { now }),
    ).toBe(true);

    // Cycle >64 distinct secrets to exercise LRU eviction without breaking older secrets.
    for (let i = 0; i < 72; i += 1) {
      const rotated = `omps_rotated_secret_${i}`;
      const sig = await signPluginPayload(body, timestamp, rotated);
      expect(
        await verifyPluginSignature(body, timestamp, rotated, sig, { now }),
      ).toBe(true);
    }

    // Re-verifying the evicted secret still produces the exact same signature.
    expect(
      await verifyPluginSignature(body, timestamp, primarySecret, sigA, { now }),
    ).toBe(true);
    expect(
      await verifyPluginSignature(body, timestamp, "omps_wrong_secret", sigA, {
        now,
      }),
    ).toBe(false);
  });
});
