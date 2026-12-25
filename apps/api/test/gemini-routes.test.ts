import type { MemoryRecord } from "@openmemory/core";
import { describe, expect, test, vi } from "vitest";
import type { Env } from "../src/env";
import { createLocalMemoryGraph } from "./support/local-memory-graph";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class MockDurableObject {
    protected ctx: unknown;
    protected env: unknown;
    constructor(ctx: unknown, env: unknown) {
      this.ctx = ctx;
      this.env = env;
    }
  },
  WorkflowEntrypoint: class MockWorkflowEntrypoint {
    protected ctx: unknown;
    protected env: unknown;
    constructor(ctx: unknown, env: unknown) {
      this.ctx = ctx;
      this.env = env;
    }
  },
  env: {},
}));

vi.mock("agents/mcp", () => ({
  createMcpHandler: () => async () => new Response("unused"),
}));

const { MemoryGraph } = await import("../src/memory-graph");

// Dynamic paths keep Worker-only globals out of the Node test TypeScript project.
const workerModulePath = "../src/" + "index";
const { default: worker } = (await import(workerModulePath)) as {
  default: {
    fetch: (request: Request, env: Env, context: unknown) => Promise<Response>;
  };
};

// Entry names are part of the file format, so they are spelled out here.
const TEXT_ENTRY = "gemini-memory.txt";
const SIDECAR_ENTRY = "openmemory.json";
const HEADINGS = [
  "Demographics Information",
  "Interests & Preferences",
  "Relationships",
  "Dated Events, Projects & Plans",
  "Instructions",
];
const IMPORT_PATHS = ["/v1/imports/preview", "/v1/imports"] as const;

type Tenant = "tenant-a" | "tenant-b";
type StoredObject = {
  body: string | Uint8Array | ArrayBuffer;
  contentType?: string;
};
type ExportBody = {
  key: string;
  bytes: number;
  memoryCount: number;
  edgeCount: number;
  writtenToR2: boolean;
  profile: string;
  omittedCount: number;
  archive: string;
  text: string;
};
type GeminiSummary = {
  origin: "sidecar" | "text";
  parsed: number;
  duplicates: number;
  forgotten: number;
  warnings: { line: number; message: string }[];
  warningCount: number;
};
type ImportBody = {
  memoriesImported: number;
  memoriesSkipped: number;
  edgesImported: number;
  gemini: GeminiSummary;
};
type PreviewBody = {
  impact: { memoriesImported: number; memoriesSkipped: number };
  gemini: GeminiSummary;
};

async function createHarness(plan: "free" | "pro" = "pro") {
  const tenants = {
    "tenant-a": await createLocalMemoryGraph(MemoryGraph),
    "tenant-b": await createLocalMemoryGraph(MemoryGraph),
  };
  const objects = new Map<string, StoredObject>();
  const env = {
    EMBEDDING_MODEL: "@cf/test/embedding",
    OPENMEMORY_RATE_LIMIT_ENABLED: "false",
    OPENMEMORY_LOCAL_PLAN: plan,
    MEMORY_GRAPHS: {
      idFromName: (name: string) => name,
      get: (name: string) => {
        if (name in tenants) return tenants[name as Tenant].graph;
        throw new Error(`unexpected tenant ${name}`);
      },
    },
    MEMORY_EXPORTS: {
      async put(
        key: string,
        body: StoredObject["body"],
        options?: { httpMetadata?: { contentType?: string } },
      ) {
        objects.set(key, {
          body,
          contentType: options?.httpMetadata?.contentType,
        });
      },
      async delete() {},
    },
    AI: { run: async () => ({ data: [[0.1, 0.2, 0.3]] }) },
    MEMORY_VECTORS: {
      upsert: async () => {},
      query: async () => ({ matches: [] }),
      deleteByIds: async (ids: string[]) => ({ count: ids.length }),
    },
  } as unknown as Env;

  const post = (tenant: Tenant, path: string, body?: unknown) =>
    worker.fetch(
      new Request(`http://localhost${path}`, {
        method: "POST",
        headers: {
          "x-openmemory-user-id": tenant,
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
      env,
      { waitUntil() {}, passThroughOnException() {} },
    );

  const sendImport = (
    tenant: Tenant,
    payload: unknown,
    options: {
      path?: (typeof IMPORT_PATHS)[number];
      overrides?: Record<string, unknown>;
    } = {},
  ) =>
    post(tenant, options.path ?? "/v1/imports", {
      profile: "gemini",
      mode: "merge",
      confirmTenantId: tenant,
      export: payload,
      ...options.overrides,
    });

  const exportGemini = async (tenant: Tenant) => {
    const response = await post(tenant, "/v1/exports?profile=gemini");
    expect(response.status, await response.clone().text()).toBe(201);
    return (await response.json()) as ExportBody;
  };
  const importOk = async (tenant: Tenant, payload: unknown) => {
    const response = await sendImport(tenant, payload);
    expect(response.status, await response.clone().text()).toBe(201);
    return (await response.json()) as ImportBody;
  };
  const previewOk = async (tenant: Tenant, payload: unknown) => {
    const response = await sendImport(tenant, payload, {
      path: "/v1/imports/preview",
    });
    expect(response.status, await response.clone().text()).toBe(200);
    return (await response.json()) as PreviewBody;
  };

  const graph = (tenant: Tenant) => tenants[tenant].graph;
  const memories = async (tenant: Tenant) =>
    (await graph(tenant).exportGraph()).memories as MemoryRecord[];
  const usage = (tenant: Tenant) => graph(tenant).getUsageSnapshot();

  return {
    env,
    objects,
    tenants,
    post,
    sendImport,
    exportGemini,
    importOk,
    previewOk,
    graph,
    memories,
    usage,
  };
}

type Harness = Awaited<ReturnType<typeof createHarness>>;

/** One memory per interesting type, with fields the text format cannot carry. */
async function seedSource(h: Harness) {
  const graph = h.graph("tenant-a");
  return [
    await graph.createMemory({
      content: "The user's name is Ada.",
      type: "profile",
      tags: ["identity", "core"],
      metadata: { nested: { origin: "onboarding" }, score: 3 },
      entityIds: ["ada"],
      confidence: 0.93,
      importance: 0.71,
    }),
    await graph.createMemory({
      content: "Prefers  dark roast\ncoffee.",
      type: "preference",
      tags: ["coffee"],
    }),
    await graph.createMemory({
      content: "Always answer in metric units.",
      type: "procedure",
      metadata: { gemini: { category: "instructions", date: "2026-01-02" } },
    }),
    await graph.createMemory({
      content: "Started the heron survey project.",
      type: "fact",
      validFrom: "2026-02-03T00:00:00.000Z",
    }),
  ];
}

function sortById(records: MemoryRecord[]) {
  return [...records].sort((a, b) => a.id.localeCompare(b.id));
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function toBase64(bytes: Uint8Array) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function fromBase64(value: string) {
  return Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
}

function crc32(bytes: Uint8Array) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** Stored-only ZIP, independent of the implementation under test. */
function zip(entries: Record<string, string>) {
  const locals: number[] = [];
  const central: number[] = [];
  const u16 = (value: number) => [value & 255, (value >>> 8) & 255];
  const u32 = (value: number) => [...u16(value), ...u16(value >>> 16)];
  for (const [name, content] of Object.entries(entries)) {
    const nameBytes = encoder.encode(name);
    const data = encoder.encode(content);
    const shared = [
      ...u16(20), // version needed
      ...u16(0x0800), // UTF-8 names
      ...u16(0), // stored
      ...u16(0),
      ...u16(0x21), // 1980-01-01
      ...u32(crc32(data)),
      ...u32(data.length),
      ...u32(data.length),
      ...u16(nameBytes.length),
      ...u16(0),
    ];
    const offset = locals.length;
    locals.push(...u32(0x04034b50), ...shared, ...nameBytes, ...data);
    central.push(
      ...u32(0x02014b50),
      ...u16(20),
      ...shared,
      ...u16(0),
      ...u16(0),
      ...u16(0),
      ...u32(0),
      ...u32(offset),
      ...nameBytes,
    );
  }
  const count = Object.keys(entries).length;
  return new Uint8Array([
    ...locals,
    ...central,
    ...u32(0x06054b50),
    ...u16(0),
    ...u16(0),
    ...u16(count),
    ...u16(count),
    ...u32(central.length),
    ...u32(locals.length),
    ...u16(0),
  ]);
}

function unzipStored(bytes: Uint8Array): Record<string, string> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = bytes.length - 22;
  expect(view.getUint32(end, true)).toBe(0x06054b50);
  const entries: Record<string, string> = {};
  let at = view.getUint32(end + 16, true);
  for (let i = 0; i < view.getUint16(end + 10, true); i += 1) {
    expect(view.getUint32(at, true)).toBe(0x02014b50);
    expect(view.getUint16(at + 10, true)).toBe(0);
    const size = view.getUint32(at + 24, true);
    const nameLength = view.getUint16(at + 28, true);
    const local = view.getUint32(at + 42, true);
    const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength));
    const start =
      local +
      30 +
      view.getUint16(local + 26, true) +
      view.getUint16(local + 28, true);
    const data = bytes.subarray(start, start + size);
    expect(view.getUint32(at + 16, true)).toBe(crc32(data));
    entries[name] = decoder.decode(data);
    at +=
      46 +
      nameLength +
      view.getUint16(at + 30, true) +
      view.getUint16(at + 32, true);
  }
  return entries;
}

function editArchive(
  archive: string,
  edit: (entries: Record<string, string>) => Record<string, string>,
) {
  return toBase64(zip(edit(unzipStored(fromBase64(archive)))));
}

async function geminiId(category: string, normalizedStatement: string) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    encoder.encode(`${category}\n${normalizedStatement}`),
  );
  const hex = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  return `mem_gemini_${hex.slice(0, 32)}`;
}

const PASTED = `Demographics Information
The user's name is Ada.
– Evidence: User said "call me Ada". Date: 2026-01-02.

Interests & Preferences
Prefers dark roast coffee.
– Evidence: User said "dark roast, please". Date: [2026-01-05].
`;

describe("POST /v1/exports?profile=gemini", () => {
  test("returns the archive it stored in R2", async () => {
    const h = await createHarness();
    await seedSource(h);

    const body = await h.exportGemini("tenant-a");

    const archive = fromBase64(body.archive);
    expect(body).toMatchObject({
      profile: "gemini",
      bytes: archive.byteLength,
      memoryCount: 4,
      omittedCount: 0,
      edgeCount: 0,
      writtenToR2: true,
    });
    expect(body.key).toMatch(/^tenant-a\/exports\/.+-gemini\.zip$/);
    expect([...h.objects.keys()]).toEqual([body.key]);
    const stored = h.objects.get(body.key)!;
    expect(stored.contentType).toBe("application/zip");
    expect(typeof stored.body).not.toBe("string");
    expect(
      toBase64(new Uint8Array(stored.body as Uint8Array<ArrayBuffer>)),
    ).toBe(body.archive);
    expect((await h.usage("tenant-a")).dailyExports).toBe(1);
  });

  test("the archive holds the pasteable text and a sidecar", async () => {
    const h = await createHarness();
    await seedSource(h);

    const body = await h.exportGemini("tenant-a");
    const entries = unzipStored(fromBase64(body.archive));

    expect(Object.keys(entries).sort()).toEqual(
      [TEXT_ENTRY, SIDECAR_ENTRY].sort(),
    );
    expect(entries[TEXT_ENTRY]).toBe(body.text);
    expect(body.text).toContain("Prefers dark roast coffee.");
    expect(body.text).toContain("OpenMemory preference memory");
    const positions = HEADINGS.map((heading) => body.text.indexOf(heading));
    const present = positions.filter((position) => position >= 0);
    expect(present.length).toBeGreaterThanOrEqual(4);
    expect(present).toEqual([...present].sort((a, b) => a - b));
    expect(JSON.parse(entries[SIDECAR_ENTRY]!)).toMatchObject({
      format: "openmemory-gemini",
      version: 1,
    });
  });

  test("the same graph gives the same bytes", async () => {
    const h = await createHarness();
    await seedSource(h);

    const first = await h.exportGemini("tenant-a");
    await new Promise((resolve) => setTimeout(resolve, 5));
    const second = await h.exportGemini("tenant-a");

    expect(second.archive).toBe(first.archive);
  });

  test("works without an export bucket", async () => {
    const h = await createHarness();
    await seedSource(h);
    delete h.env.MEMORY_EXPORTS;

    const body = await h.exportGemini("tenant-a");

    expect(body.writtenToR2).toBe(false);
    expect(fromBase64(body.archive).byteLength).toBe(body.bytes);
  });

  test("omits forgotten, superseded and expired memories", async () => {
    const h = await createHarness();
    const graph = h.graph("tenant-a");
    const [kept] = await seedSource(h);
    const forgotten = await graph.createMemory({
      content: "Forgotten walrus note.",
    });
    await graph.forgetMemory(forgotten.id, { reason: "asked" });
    const old = await graph.createMemory({ content: "Lives in Oslo." });
    await graph.updateMemory(old.id, {
      content: "Lives in Bergen.",
      relationship: "updates",
    });
    await graph.createMemory({
      content: "Expired parking permit.",
      validUntil: "2020-01-01T00:00:00.000Z",
    });

    const body = await h.exportGemini("tenant-a");
    const everything = JSON.stringify(unzipStored(fromBase64(body.archive)));

    expect(body).toMatchObject({ memoryCount: 5, omittedCount: 3 });
    expect(everything).toContain(kept!.id);
    expect(everything).toContain("Lives in Bergen.");
    expect(everything).not.toContain("walrus");
    expect(everything).not.toContain("Lives in Oslo.");
    expect(everything).not.toContain("parking permit");
  });

  test("leaves the native export unchanged when no profile is given", async () => {
    const h = await createHarness();
    await seedSource(h);

    const response = await h.post("tenant-a", "/v1/exports");

    expect(response.status).toBe(201);
    const body = (await response.json()) as ExportBody;
    expect(Object.keys(body).sort()).toEqual(
      ["key", "bytes", "memoryCount", "edgeCount", "writtenToR2"].sort(),
    );
    expect(body.key).toMatch(/^tenant-a\/exports\/[^/]+Z\.json$/);
    const stored = h.objects.get(body.key)!;
    expect(stored.contentType).toBe("application/json");
    expect(JSON.parse(stored.body as string).memories).toHaveLength(4);
  });

  test("rejects an unknown profile without charging quota", async () => {
    const h = await createHarness();
    await seedSource(h);

    const response = await h.post("tenant-a", "/v1/exports?profile=chatgpt");

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: "invalid_export_profile",
    });
    expect((await h.usage("tenant-a")).dailyExports).toBe(0);
    expect(h.objects.size).toBe(0);
  });

  test("shares the daily quota with the native export", async () => {
    const h = await createHarness("free");
    await seedSource(h);
    for (const path of ["/v1/exports", "/v1/exports?profile=gemini"]) {
      expect((await h.post("tenant-a", path)).status).toBe(201);
    }
    await h.exportGemini("tenant-a");

    const response = await h.post("tenant-a", "/v1/exports?profile=gemini");

    expect(response.status).toBe(429);
    expect(await response.json()).toMatchObject({
      error: "daily_export_limit_exceeded",
    });
    expect(h.objects.size).toBeLessThanOrEqual(3);
  });
});

describe("Gemini archive round trip", () => {
  test("restores every field into an empty account", async () => {
    const h = await createHarness();
    const seeded = await seedSource(h);
    const { archive } = await h.exportGemini("tenant-a");

    const result = await h.importOk("tenant-b", { archive });

    expect(result).toMatchObject({
      memoriesImported: 4,
      memoriesSkipped: 0,
      edgesImported: 0,
      gemini: {
        origin: "sidecar",
        parsed: 4,
        duplicates: 0,
        warnings: [],
        warningCount: 0,
      },
    });
    const restored = await h.memories("tenant-b");
    expect(sortById(restored)).toEqual(sortById(await h.memories("tenant-a")));
    const first = restored.find((memory) => memory.id === seeded[0]!.id)!;
    expect(first).toMatchObject({
      type: "profile",
      tags: ["identity", "core"],
      metadata: { nested: { origin: "onboarding" }, score: 3 },
    });
    expect(restored.map((memory) => memory.content)).toContain(
      "Prefers  dark roast\ncoffee.",
    );
  });

  test("drops the link to a superseded version that is not exported", async () => {
    const h = await createHarness();
    const graph = h.graph("tenant-a");
    const old = await graph.createMemory({ content: "Lives in Oslo." });
    await graph.updateMemory(old.id, {
      content: "Lives in Bergen.",
      relationship: "updates",
    });
    const { archive } = await h.exportGemini("tenant-a");

    await h.importOk("tenant-b", { archive });

    const restored = await h.memories("tenant-b");
    expect(restored.map((memory) => memory.content)).toEqual([
      "Lives in Bergen.",
    ]);
    expect(restored[0]!.supersedesId ?? null).toBeNull();
  });

  test("a repeated import adds nothing", async () => {
    const h = await createHarness();
    await seedSource(h);
    const { archive } = await h.exportGemini("tenant-a");
    await h.importOk("tenant-b", { archive });
    const before = await h.memories("tenant-b");

    const again = await h.importOk("tenant-b", { archive });

    expect(again).toMatchObject({
      memoriesImported: 0,
      memoriesSkipped: 4,
      gemini: { parsed: 4, duplicates: 0 },
    });
    expect(await h.memories("tenant-b")).toEqual(before);
  });

  test("importing into the source account adds nothing", async () => {
    const h = await createHarness();
    await seedSource(h);
    const { archive } = await h.exportGemini("tenant-a");
    const before = await h.memories("tenant-a");

    const result = await h.importOk("tenant-a", { archive });

    expect(result.memoriesImported).toBe(0);
    expect(await h.memories("tenant-a")).toEqual(before);
  });

  test("skips content the account already holds under another id", async () => {
    const h = await createHarness();
    await seedSource(h);
    const own = await h.graph("tenant-b").createMemory({
      content: "  PREFERS dark   roast coffee. ",
    });
    const { archive } = await h.exportGemini("tenant-a");

    const result = await h.importOk("tenant-b", { archive });

    expect(result.memoriesImported).toBe(3);
    expect(result.gemini).toMatchObject({ parsed: 4, duplicates: 1 });
    const coffee = (await h.memories("tenant-b")).filter((memory) =>
      /coffee/i.test(memory.content),
    );
    expect(coffee.map((memory) => memory.id)).toEqual([own.id]);
  });

  test("text edited after the export wins over the sidecar", async () => {
    const h = await createHarness();
    await seedSource(h);
    const { archive } = await h.exportGemini("tenant-a");
    const edited = editArchive(archive, (entries) => ({
      ...entries,
      [TEXT_ENTRY]: entries[TEXT_ENTRY]!.replace("dark roast", "light roast"),
    }));

    const fresh = await h.importOk("tenant-b", { archive: edited });
    expect(fresh.memoriesImported).toBe(4);
    expect(fresh.gemini.origin).toBe("text");
    const restored = await h.memories("tenant-b");
    const contents = restored.map((memory) => memory.content);
    expect(contents).toContain("Prefers light roast coffee.");
    expect(contents.join("\n")).not.toContain("dark");
    expect(
      restored.every((memory) => memory.id.startsWith("mem_gemini_")),
    ).toBe(true);

    const source = await h.importOk("tenant-a", { archive: edited });
    expect(source.memoriesImported).toBe(1);
    expect(source.gemini.duplicates).toBe(3);
  });

  test("does not bring back a memory forgotten since the export", async () => {
    const h = await createHarness();
    const [first] = await seedSource(h);
    const { archive } = await h.exportGemini("tenant-a");
    await h.importOk("tenant-b", { archive });

    for (const tenant of ["tenant-a", "tenant-b"] as const) {
      await h.graph(tenant).forgetMemory(first!.id, { reason: "asked" });

      const result = await h.importOk(tenant, { archive });

      expect(result.memoriesImported).toBe(0);
      expect((await h.graph(tenant).getMemory(first!.id))?.status).toBe(
        "forgotten",
      );
      expect((await h.usage(tenant)).activeMemories).toBe(3);
    }
  });

  test("reads the text of an archive that has no sidecar", async () => {
    const h = await createHarness();

    const result = await h.importOk("tenant-b", {
      archive: toBase64(zip({ "my-memory.md": PASTED })),
    });

    expect(result.memoriesImported).toBe(2);
    expect(result.gemini.origin).toBe("text");
  });
});

describe("Gemini pasted text import", () => {
  test("imports typed memories once", async () => {
    const h = await createHarness();

    const result = await h.importOk("tenant-b", { text: PASTED });

    expect(result).toMatchObject({
      memoriesImported: 2,
      gemini: { origin: "text", parsed: 2, duplicates: 0, warningCount: 0 },
    });
    const stored = await h.memories("tenant-b");
    const name = stored.find((memory) => memory.type === "profile");
    expect(name).toMatchObject({
      id: await geminiId("demographics", "the user's name is ada."),
      content: "The user's name is Ada.",
      source: "gemini-import",
      tags: ["gemini-import"],
      metadata: { gemini: { category: "demographics", date: "2026-01-02" } },
      status: "active",
      isLatest: true,
      confidence: 0.8,
      importance: 0.5,
      entityIds: [],
    });
    expect(name!.validFrom).toMatch(/^2026-01-02T/);
    const coffee = stored.find((memory) => memory.type === "preference");
    expect(coffee?.metadata).toMatchObject({
      gemini: { category: "preferences", date: "2026-01-05" },
    });

    const again = await h.importOk("tenant-b", { text: PASTED });
    expect(again.memoriesImported).toBe(0);
    expect(await h.memories("tenant-b")).toEqual(stored);
  });

  test("does not bring back a forgotten memory", async () => {
    const h = await createHarness();
    await h.importOk("tenant-b", { text: PASTED });
    const [first] = await h.memories("tenant-b");
    await h.graph("tenant-b").forgetMemory(first!.id, { reason: "asked" });

    const again = await h.importOk("tenant-b", { text: PASTED });

    expect(again.memoriesImported).toBe(0);
    expect((await h.usage("tenant-b")).activeMemories).toBe(1);
  });

  test("does not bring back a memory forgotten under another id", async () => {
    const h = await createHarness();
    const original = await h
      .graph("tenant-b")
      .createMemory({ content: "The user's name is Ada." });
    await h.graph("tenant-b").forgetMemory(original.id, { reason: "asked" });

    const result = await h.importOk("tenant-b", { text: PASTED });

    expect(result.memoriesImported).toBe(1);
    expect(result.gemini).toMatchObject({ duplicates: 0, forgotten: 1 });
  });

  test("text holding only known memories succeeds and adds nothing", async () => {
    const h = await createHarness();
    await seedSource(h);
    const before = await h.memories("tenant-a");

    const result = await h.importOk("tenant-a", { text: PASTED });

    expect(result.memoriesImported).toBe(0);
    expect(result.gemini).toMatchObject({ parsed: 2, duplicates: 2 });
    expect(await h.memories("tenant-a")).toEqual(before);
  });

  test("reports lines it cannot use and imports the rest", async () => {
    const h = await createHarness();
    const text = `A stray statement above every heading.\n\n${PASTED}`;

    const result = await h.importOk("tenant-b", { text });

    expect(result.memoriesImported).toBe(2);
    expect(result.gemini.warningCount).toBeGreaterThan(0);
    expect(result.gemini.warnings).toHaveLength(result.gemini.warningCount);
    expect(result.gemini.warnings[0]).toEqual({
      line: 1,
      message: expect.any(String),
    });
  });
});

describe("Gemini import preview", () => {
  test("writes nothing and matches what the import then does", async () => {
    const h = await createHarness();
    await seedSource(h);
    const { archive } = await h.exportGemini("tenant-a");
    await h.graph("tenant-b").createMemory({
      content: "Prefers dark roast coffee.",
    });

    for (const payload of [
      { archive },
      { archive },
      { text: `Unplaced line.\n${PASTED}Has a pet newt.\n` },
    ]) {
      const memories = await h.memories("tenant-b");
      const usage = await h.usage("tenant-b");
      const objects = h.objects.size;

      const preview = await h.previewOk("tenant-b", payload);

      expect(await h.memories("tenant-b")).toEqual(memories);
      expect(await h.usage("tenant-b")).toEqual(usage);
      expect(h.objects.size).toBe(objects);

      const result = await h.importOk("tenant-b", payload);
      expect(preview.impact.memoriesImported).toBe(result.memoriesImported);
      expect(preview.impact.memoriesSkipped).toBe(result.memoriesSkipped);
      expect(preview.gemini).toEqual(result.gemini);
      expect(await h.memories("tenant-b")).toHaveLength(
        memories.length + result.memoriesImported,
      );
    }
  });
});

// Appears in every rejected payload; no error body may repeat it.
const SECRET = "zebra-secret-91";
const SECRET_TEXT = `Demographics Information
The user's code word is ${SECRET}.
– Evidence: User said "${SECRET}". Date: 2026-01-02.
`;

describe("rejected Gemini imports", () => {
  async function expectRejected(
    h: Harness,
    payload: unknown,
    expected: { status: number; error: string | RegExp; message?: RegExp },
    overrides?: Record<string, unknown>,
  ) {
    for (const path of IMPORT_PATHS) {
      const memories = await h.memories("tenant-b");
      const usage = await h.usage("tenant-b");

      const response = await h.sendImport("tenant-b", payload, {
        path,
        overrides,
      });

      const text = await response.text();
      expect(response.status, `${path}: ${text}`).toBe(expected.status);
      const body = JSON.parse(text) as { error: string; message?: string };
      if (expected.error instanceof RegExp) {
        expect(body.error).toMatch(expected.error);
      } else {
        expect(body.error).toBe(expected.error);
      }
      if (expected.message) expect(body.message).toMatch(expected.message);
      expect(text).not.toContain(SECRET);
      expect(await h.memories("tenant-b")).toEqual(memories);
      expect(await h.usage("tenant-b")).toEqual(usage);
      expect(h.objects.size).toBe(0);
    }
  }

  const validZip = zip({ [TEXT_ENTRY]: SECRET_TEXT });
  const archiveCases: Array<[string, string, RegExp?]> = [
    ["a truncated ZIP", toBase64(validZip.slice(0, -30))],
    ["bytes that are not a ZIP", toBase64(encoder.encode(SECRET_TEXT))],
    [
      "an entry name that escapes the archive",
      toBase64(
        zip({ [TEXT_ENTRY]: SECRET_TEXT, [`../${SECRET}.txt`]: SECRET_TEXT }),
      ),
    ],
    [
      "a malformed sidecar",
      toBase64(
        zip({ [TEXT_ENTRY]: SECRET_TEXT, [SIDECAR_ENTRY]: `{"${SECRET}` }),
      ),
    ],
    [
      "a sidecar with the wrong shape",
      toBase64(
        zip({
          [TEXT_ENTRY]: SECRET_TEXT,
          [SIDECAR_ENTRY]: JSON.stringify({ memories: SECRET }),
        }),
      ),
    ],
    [
      "a chat-history export",
      toBase64(zip({ "conversations.json": `["${SECRET}"]` })),
      /chat|takeout/i,
    ],
  ];
  test.each(archiveCases)("%s", async (_name, archive, message) => {
    await expectRejected(
      await createHarness(),
      { archive },
      { status: 400, error: "invalid_gemini_archive", message },
    );
  });

  test("malformed base64", async () => {
    // The brief does not say which of the two codes this is.
    await expectRejected(
      await createHarness(),
      { archive: `!!${SECRET}!!` },
      { status: 400, error: /^invalid_gemini_(archive|import)$/ },
    );
  });

  test.each<[string, unknown]>([
    [
      "both archive and text",
      { archive: toBase64(validZip), text: SECRET_TEXT },
    ],
    ["neither archive nor text", {}],
    ["an unknown field", { text: SECRET_TEXT, [SECRET]: true }],
    ["a payload that is not an object", SECRET],
    ["text that is not a string", { text: [SECRET] }],
  ])("%s", async (_name, payload) => {
    await expectRejected(await createHarness(), payload, {
      status: 400,
      error: "invalid_gemini_import",
    });
  });

  test.each([
    ["empty text", ""],
    ["blank text", " \n\n "],
    ["text without memories", HEADINGS.join("\n\n")],
  ])("%s", async (_name, text) => {
    await expectRejected(
      await createHarness(),
      { text },
      { status: 400, error: "gemini_import_empty" },
    );
  });

  test.each([
    { mode: "replace" },
    { mode: "merge", conflictPolicy: "overwrite" },
    { mode: "merge", conflictPolicy: "semantic_merge" },
  ])("$mode $conflictPolicy", async (overrides) => {
    const h = await createHarness();
    await h.graph("tenant-b").createMemory({ content: "Existing note." });
    await expectRejected(
      h,
      { text: SECRET_TEXT },
      { status: 400, error: "gemini_import_unsupported_mode" },
      overrides,
    );
  });

  test("an explicit skip policy is accepted", async () => {
    const h = await createHarness();
    const response = await h.sendImport(
      "tenant-b",
      { text: PASTED },
      { overrides: { conflictPolicy: "skip" } },
    );
    expect(response.status).toBe(201);
  });

  test.each<[string, unknown, Record<string, unknown>]>([
    ["a valid payload", { text: SECRET_TEXT }, {}],
    ["an invalid payload", { archive: `!!${SECRET}!!` }, {}],
    ["an unsupported mode", { text: SECRET_TEXT }, { mode: "replace" }],
  ])("a tenant mismatch comes before %s", async (_name, payload, overrides) => {
    await expectRejected(
      await createHarness(),
      payload,
      { status: 409, error: "tenant_confirmation_mismatch" },
      { ...overrides, confirmTenantId: "tenant-a" },
    );
  });

  test("a Gemini payload without the profile is not a graph export", async () => {
    await expectRejected(
      await createHarness(),
      { text: SECRET_TEXT },
      { status: 400, error: "invalid_graph_export" },
      { profile: undefined },
    );
  });
});

describe("Gemini imports that fail after parsing", () => {
  async function expectNothingWritten(
    h: Harness,
    payload: unknown,
    expected: { status: number; error: string },
  ) {
    const before = await h.memories("tenant-b");
    const response = await h.sendImport("tenant-b", payload);
    const text = await response.text();
    expect(response.status, text).toBe(expected.status);
    expect(JSON.parse(text).error).toBe(expected.error);
    expect(text).not.toContain(SECRET);
    expect(await h.memories("tenant-b")).toEqual(before);
  }

  test("the plan memory limit", async () => {
    const h = await createHarness("free");
    for (let i = 0; i < 249; i += 1) {
      await h.graph("tenant-b").createMemory({ content: `Filler ${i}.` });
    }

    await expectNothingWritten(
      h,
      { text: `${SECRET_TEXT}Has a pet newt.\n` },
      { status: 429, error: "memory_limit_exceeded" },
    );
    expect((await h.usage("tenant-b")).dailyWrites).toBe(0);
  });

  test("one memory over the plan length", async () => {
    const h = await createHarness("pro");
    const graph = h.graph("tenant-a");
    await graph.createMemory({ content: "Short and fine." });
    await graph.createMemory({ content: `${SECRET} ${"x".repeat(8_000)}` });
    const { archive } = await h.exportGemini("tenant-a");
    (h.env as { OPENMEMORY_LOCAL_PLAN?: string }).OPENMEMORY_LOCAL_PLAN =
      "free";

    await expectNothingWritten(
      h,
      { archive },
      { status: 400, error: "memory_content_too_large" },
    );
    expect((await h.usage("tenant-b")).dailyWrites).toBe(0);
  });

  test("a database failure part way through", async () => {
    const h = await createHarness();
    await h.graph("tenant-b").createMemory({ content: "Existing note." });
    // Only the second memory fails, so the first must be rolled back.
    h.tenants["tenant-b"].sql.exec(`
      create trigger fail_import before insert on memories
      when new.content like '%newt%'
      begin select raise(abort, 'forced_insert_failure'); end;
    `);

    await expectNothingWritten(
      h,
      { text: `${SECRET_TEXT}Has a pet newt.\n` },
      { status: 400, error: "graph_import_failed" },
    );
  });
});
