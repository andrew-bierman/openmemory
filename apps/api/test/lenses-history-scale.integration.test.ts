import { afterAll, beforeAll, expect, test } from "vitest";
import {
  expectOk,
  getJson,
  startWorker,
  type WorkerProcess,
} from "./support/local-worker";

// One Worker serves the file. Every test uses its own random tenants.
let worker: WorkerProcess;

beforeAll(async () => {
  worker = await startWorker({ OPENMEMORY_RATE_LIMIT_PER_MINUTE: "10000" });
}, 180_000);

afterAll(async () => {
  await worker?.stop();
}, 30_000);

test("a graph past 1,000 memories pages, counts and scopes without gaps", async () => {
  const api = client(`tenant-large-${crypto.randomUUID()}`);
  const size = 1_240;
  const supersededFrom = 1_200;
  const memories = Array.from({ length: size }, (_, index) =>
    record(`large-${String(index).padStart(4, "0")}`, {
      content: `Harbor planning note ${index} about cranes and tides.`,
      tags: [index % 2 === 0 ? "work" : "home"],
      type: index % 5 === 0 ? "decision" : "fact",
      // A hundred rows share each timestamp, so pages break inside ties.
      updatedAt: isoMinute(Math.floor(index / 100)),
      ...(index >= supersededFrom
        ? { status: "superseded", isLatest: false }
        : {}),
    }),
  );
  // Next-neighbour edges cross the work/home split; second-neighbour ones do not.
  const edges = memories.flatMap((memory, index) =>
    [
      { step: 1, relationship: "supports" },
      { step: 2, relationship: "extends" },
    ].flatMap(({ step, relationship }) => {
      const target = memories[index + step];
      return target ? [edge(memory.id, target.id, relationship)] : [];
    }),
  );
  const imported = await api.import(memories, edges);
  expect(imported).toMatchObject({
    memoriesImported: size,
    edgesImported: edges.length,
  });

  const active = memories.filter((memory) => memory.status === "active");
  const activeIds = new Set(active.map((memory) => memory.id));
  const activeEdges = edges.filter(
    (item) => activeIds.has(item.sourceId) && activeIds.has(item.targetId),
  );

  // Page sizes that divide neither the totals nor the tied groups.
  const activePages = await api.pageAll<MemoryRecord>(
    "/v1/memories?format=page&limit=97",
  );
  expect(activePages.total).toBe(active.length);
  expect(sortedIds(activePages.items)).toEqual(sortedIds(active));
  const allPages = await api.pageAll<MemoryRecord>(
    "/v1/memories?limit=200&status=all&sort=created&order=asc",
  );
  expect(allPages.total).toBe(size);
  expect(sortedIds(allPages.items)).toEqual(sortedIds(memories));

  const activeEdgePages = await api.pageAll<EdgeRecord>(
    "/v1/graph/edges?format=page&limit=333",
  );
  expect(activeEdgePages.total).toBe(activeEdges.length);
  expect(sortedEdges(activeEdgePages.items)).toEqual(sortedEdges(activeEdges));
  const allEdgePages = await api.pageAll<EdgeRecord>(
    "/v1/graph/edges?format=page&limit=333&includeHistorical=true",
  );
  expect(sortedEdges(allEdgePages.items)).toEqual(sortedEdges(edges));

  const stats = await api.get<{
    totalMemories: number;
    activeMemories: number;
    historicalMemories: number;
    totalEdges: number;
    relationshipDistribution: { relationship: string; count: number }[];
  }>("/v1/graph/stats");
  expect(stats).toMatchObject({
    totalMemories: allPages.items.length,
    activeMemories: activePages.items.length,
    historicalMemories: size - supersededFrom,
    totalEdges: allEdgePages.items.length,
  });
  for (const { relationship, count } of stats.relationshipDistribution) {
    expect(count, relationship).toBe(
      edges.filter((item) => item.relationship === relationship).length,
    );
  }

  // "work" by tag, with one memory moved each way by hand.
  const movedIn = "large-0001";
  const movedOut = "large-0000";
  await api.put("/v1/lenses/work", { includeTags: ["WORK"] });
  await api.post("/v1/lenses/work/memories", {
    include: [movedIn],
    exclude: [movedOut],
  });
  const workIds = new Set(
    active
      .filter(
        (memory) =>
          memory.id === movedIn ||
          (memory.tags.includes("work") && memory.id !== movedOut),
      )
      .map((memory) => memory.id),
  );
  expect(workIds.size).toBeGreaterThan(500);
  const workPages = await api.pageAll<MemoryRecord>(
    "/v1/memories?lens=work&limit=97",
  );
  expect(workPages.total).toBe(workIds.size);
  expect(sortedIds(workPages.items)).toEqual([...workIds].sort());
  const rules = { includeTags: ["WORK"] };
  const preview = await api.post<{ total: number; sample: MemoryRecord[] }>(
    "/v1/lenses/preview",
    { ...rules, id: "work" },
  );
  expect(preview.total).toBe(workIds.size);
  expect(preview.sample).toHaveLength(10);
  expect(outside(preview.sample, workIds)).toEqual([]);
  // One memory was moved each way, so the rules alone count the same number.
  expect(await api.post("/v1/lenses/preview", rules)).toMatchObject({
    total: workIds.size,
  });
  for (const body of [{ includeTag: ["work"] }, { id: "Not an id" }]) {
    const refused = await api.request("POST", "/v1/lenses/preview", body);
    expect(refused.status).toBe(400);
  }

  for (const [query, shown] of [
    ["", 200],
    ["?limit=37", 37],
    ["?limit=9999", 500],
  ] as const) {
    const graph = await api.get<LensGraph>(`/v1/lenses/work/graph${query}`);
    expect(graph.memories, query).toHaveLength(shown);
    expect(graph.truncated, query).toBe(true);
    expectClosedLensGraph(graph, workIds, edges);
  }

  // A lens that fits: every member, every edge between them, not truncated.
  const small = active.slice(300, 340).map((memory) => memory.id);
  await api.put("/v1/lenses/small", { match: "assigned" });
  await api.post("/v1/lenses/small/memories", { include: small });
  const smallGraph = await api.get<LensGraph>(
    `/v1/lenses/small/graph?limit=${small.length}`,
  );
  expect(sortedIds(smallGraph.memories)).toEqual([...small].sort());
  expect(smallGraph.truncated).toBe(false);
  expect(smallGraph.edges.length).toBe(39 + 38);
  expectClosedLensGraph(smallGraph, new Set(small), edges);

  // The same words match both sides, so only the lens keeps "home" out.
  const query = { q: "Harbor planning cranes tides", limit: 30 };
  const unscoped = await api.post<{ id: string }[]>("/v1/search", query);
  expect(unscoped.some((memory) => !workIds.has(memory.id))).toBe(true);
  for (const [lens, members] of [
    ["work", workIds],
    ["small", new Set(small)],
  ] as const) {
    for (const path of ["/v1/search", "/v1/recall"]) {
      const results = await api.post<{ id: string }[]>(path, {
        ...query,
        lens,
      });
      expect(results.length, `${path} ${lens}`).toBeGreaterThan(0);
      expect(outside(results, members), `${path} ${lens}`).toEqual([]);
    }
    const context = await api.post<{ context: string }>("/v1/context", {
      ...query,
      includeProfile: true,
      lens,
    });
    // Contexts carry memories as text and nested records: check every id.
    const mentioned = JSON.stringify(context).match(/large-\d{4}/g) ?? [];
    expect(mentioned.length).toBeGreaterThan(0);
    expect(mentioned.filter((id) => !members.has(id))).toEqual([]);
    const numbers = [...context.context.matchAll(/planning note (\d+)/g)];
    expect(numbers.length).toBeGreaterThan(0);
    expect(
      numbers
        .map(([, number]) => `large-${number?.padStart(4, "0")}`)
        .filter((id) => !members.has(id)),
    ).toEqual([]);
  }
}, 180_000);

test("every lens-aware route refuses an unknown lens", async () => {
  const api = client(`tenant-unknown-${crypto.randomUUID()}`);
  await api.import([record("known", { content: "Quartz ledger entry." })], []);
  // Another tenant's lens is as unknown as one nobody made.
  await client(`tenant-other-${crypto.randomUUID()}`).put(
    "/v1/lenses/elsewhere",
    {},
  );

  const q = "Quartz ledger";
  const rpc = { jsonrpc: "2.0", id: 1, method: "tools/list" };
  for (const lens of ["missing", "elsewhere"]) {
    const requests: [string, string, unknown?, Record<string, string>?][] = [
      ["POST", "/v1/search", { q, lens }],
      ["POST", "/v1/recall", { q, lens }],
      ["POST", "/v1/context", { q, lens }],
      ["GET", `/v1/profile?lens=${lens}`],
      ["GET", `/v1/lenses/${lens}/graph`],
      ["GET", `/v1/lenses/${lens}/hidden`],
      ["GET", `/v1/memories?lens=${lens}`],
      ["GET", `/v1/memories?lens=${lens}&limit=5`],
      ["GET", `/v1/memories?lens=${lens}&status=historical&q=Quartz`],
      ["POST", `/v1/lenses/${lens}/memories`, { include: ["known"] }],
      ["DELETE", `/v1/lenses/${lens}`],
      ["POST", `/mcp?lens=${lens}`, rpc],
      ["POST", "/mcp", rpc, { "x-openmemory-lens": lens }],
    ];
    for (const [method, path, body, headers] of requests) {
      const response = await api.request(method, path, body, headers);
      const text = await response.text();
      expect(response.status, `${method} ${path}: ${text}`).toBe(404);
      expect(JSON.parse(text)).toMatchObject({ error: "lens_not_found" });
      expect(text).not.toContain("Quartz ledger entry");
    }
    for (const [name, args] of [
      ["recall", { query: q, lens }],
      ["profile", { lens }],
      ["remember", { content: "Must not be stored.", lens }],
    ] as const) {
      const result = await api.tool("/mcp", name, args);
      expect(result.isError, name).toBe(true);
      expect(JSON.stringify(result)).not.toContain("Quartz ledger entry");
    }
  }
  // A blank id is no lens either; it must not list everything.
  const blank = await api.request("GET", "/v1/memories?lens=");
  expect(blank.status).toBe(404);
  // The refused remember calls left nothing behind.
  const { items } = await api.pageAll<MemoryRecord>("/v1/memories?status=all");
  expect(items.map((memory) => memory.id)).toEqual(["known"]);
}, 60_000);

test("an MCP connection pinned to a lens reads nothing outside it", async () => {
  // Both tenants use the same lens id and the same memory ids.
  const tenants = ["Alder", "Birch"].map((name) => ({
    name,
    api: client(`tenant-mcp-${name.toLowerCase()}-${crypto.randomUUID()}`),
    inside: `${name}InsideMarker`,
    outside: `${name}OutsideMarker`,
  }));
  for (const { api, inside, outside: hidden } of tenants) {
    const topic = "observatory telescope maintenance";
    await api.import(
      [
        record("in-fact", { content: `${inside} ${topic}`, tags: ["work"] }),
        record("in-procedure", {
          content: `${inside} procedure for ${topic}`,
          tags: ["work"],
          type: "procedure",
        }),
        ...(
          [
            "fact",
            "preference",
            "profile",
            "decision",
            "insight",
            "episode",
            "procedure",
          ] as const
        ).map((type) =>
          record(`out-${type}`, {
            content: `${hidden} ${type} ${topic}`,
            tags: ["home"],
            type,
            importance: 1,
          }),
        ),
        record("out-old", {
          content: `${hidden} superseded ${topic}`,
          tags: ["home"],
          status: "superseded",
          isLatest: false,
        }),
      ],
      // Graph hops must not lead out of the lens either.
      [
        edge("in-fact", "out-fact", "supports"),
        edge("out-decision", "in-fact", "depends_on"),
        edge("in-fact", "out-old", "updates"),
      ],
    );
    await api.put("/v1/lenses/shared-id", { includeTags: ["work"] });
  }

  for (const { name, api, inside, outside: hidden } of tenants) {
    const other = tenants.find((tenant) => tenant.name !== name)!;
    const pinned = "/mcp?lens=shared-id";
    const secret = new RegExp(
      `${hidden}|${other.inside}|${other.outside}|out-(?!of)[a-z]+`,
    );
    const query = `${hidden} observatory telescope maintenance`;

    // Control: without the lens the same connection does show the memory.
    expect(
      JSON.stringify(await api.tool("/mcp", "recall", { query, limit: 30 })),
    ).toContain(hidden);

    const { tools } = await api.rpc<{
      tools: { name: string; annotations?: { readOnlyHint?: boolean } }[];
    }>(pinned, "tools/list");
    const readTools = tools
      .filter((tool) => tool.annotations?.readOnlyHint)
      .map((tool) => tool.name);
    const calls: Record<string, Record<string, unknown>[]> = {
      recall: [
        { query, limit: 30 },
        { query, limit: 30, lens: "" },
        { query, limit: 30, lens: "shared-id" },
        { query, limit: 30, includeHistorical: true },
        { query, limit: 30, asOf: new Date().toISOString() },
        // By id: a recall query is the only read that could take one.
        { query: "out-fact", limit: 30, includeHistorical: true },
      ],
      profile: [{}, { lens: "" }],
      get_memory: [{ id: "in-fact" }, { id: "out-fact" }],
      memory_history: [{ id: "in-fact" }, { id: "out-fact" }],
      neighbors: [{ id: "in-fact" }, { id: "out-fact" }],
      lenses: [{}],
      shared_workspaces: [{}],
      shared_list: [{ workspaceId: "out" }],
      shared_read: [{ workspaceId: "out", shareId: "out-fact" }],
      shared_search: [{ workspaceId: "out", q: query }],
      snapshot_list: [{}],
      dream_list: [{}, { lens: "" }],
    };
    // A new read tool must be added above before it can ship unscoped.
    expect(readTools.sort()).toEqual(Object.keys(calls).sort());
    for (const [tool, argumentSets] of Object.entries(calls)) {
      for (const args of argumentSets) {
        const result = JSON.stringify(await api.tool(pinned, tool, args));
        expect(result, `${tool} ${JSON.stringify(args)}`).not.toMatch(secret);
        if (tool === "recall" && args.query === query) {
          expect(result, JSON.stringify(args)).toContain(inside);
        }
      }
    }

    // The header pins as the URL does, and a pinned connection cannot leave.
    const byHeader = JSON.stringify(
      await api.rpc(
        "/mcp",
        "tools/call",
        { name: "recall", arguments: { query, limit: 30 } },
        { "x-openmemory-lens": "shared-id" },
      ),
    );
    expect(byHeader).toContain(inside);
    expect(byHeader).not.toMatch(secret);
    await api.put("/v1/lenses/everything", {});
    for (const tool of ["recall", "profile"]) {
      const left = await api.tool(pinned, tool, {
        ...(tool === "recall" ? { query } : {}),
        lens: "everything",
      });
      expect(left.isError, tool).toBe(true);
      expect(JSON.stringify(left)).not.toMatch(secret);
    }

    const { resources } = await api.rpc<{ resources: { uri: string }[] }>(
      pinned,
      "resources/list",
    );
    expect(resources.map(({ uri }) => uri).sort()).toEqual([
      "openmemory://procedures",
      "openmemory://profile",
      "openmemory://recent",
    ]);
    for (const { uri } of resources) {
      const read = JSON.stringify(
        await api.rpc(pinned, "resources/read", { uri }),
      );
      expect(read, uri).toContain(inside);
      expect(read, uri).not.toMatch(secret);
    }
    const prompt = JSON.stringify(
      await api.rpc(pinned, "prompts/get", {
        name: "context",
        arguments: { query, limit: "30" },
      }),
    );
    expect(prompt).toContain(inside);
    expect(prompt).not.toMatch(secret);

    // Forgetting by id neither confirms nor touches an outside memory.
    const absent = await api.tool(pinned, "forget", { id: "never-existed" });
    const refused = await api.tool(pinned, "forget", { id: "out-fact" });
    expect(refused).toEqual(absent);
    expect(refused.isError).toBe(true);
    expect((await api.get<MemoryRecord>("/v1/memories/out-fact")).status).toBe(
      "active",
    );

    // What a pinned connection stores is visible to it, in this tenant only.
    const note = `${name}RememberedMarker telescope note`;
    await api.tool(pinned, "remember", { content: note, tags: ["home"] });
    for (const tenant of tenants) {
      const seen = JSON.stringify(
        await tenant.api.tool(pinned, "recall", { query: note, limit: 30 }),
      );
      expect(seen.includes(`${name}RememberedMarker`), tenant.name).toBe(
        tenant.name === name,
      );
    }
  }
}, 90_000);

test("lens work and imports never lose a raw memory", async () => {
  const api = client(`tenant-raw-${crypto.randomUUID()}`);
  // Text that a trim, a normalisation or a re-encoding would change.
  const awkward = [
    "  leading and trailing spaces \t",
    "line one\r\nline two\n\n\tindented",
    "cafe\u0301 and caf\u00E9 stay distinct",
    "emoji 👩‍🚀 and zero\u200Bwidth, rtl \u202Eabc\u202C",
    `quotes " ' \` \\ \\n %_ </script> {"json":[1]}`,
  ];
  const memories = Array.from({ length: 40 }, (_, index) =>
    record(`raw-${String(index).padStart(2, "0")}`, {
      content: `${awkward[index % awkward.length]} #${index}`,
      tags: [index % 2 === 0 ? "work" : "home", "Ünï"],
      metadata: { index, nested: { list: [index, null, " x "] } },
    }),
  );
  await api.import(
    memories,
    memories
      .slice(1)
      .map((memory, index) => edge(memories[index]!.id, memory.id, "supports")),
  );
  const readAll = async () =>
    new Map(
      (
        await api.pageAll<MemoryRecord>("/v1/memories?status=all&limit=200")
      ).items.map((memory) => [memory.id, memory]),
    );
  const before = await readAll();
  expect([...before.values()].map((memory) => memory.content).sort()).toEqual(
    memories.map((memory) => memory.content).sort(),
  );

  await api.put("/v1/lenses/work", { includeTags: ["work"] });
  await api.put("/v1/lenses/work", {
    includeTags: ["work"],
    consolidated: true,
  });
  await api.put("/v1/lenses/hand", { match: "assigned" });
  await api.post("/v1/lenses/work/memories", {
    include: ["raw-01"],
    exclude: ["raw-00"],
  });
  await api.post("/v1/lenses/work/memories", { clear: ["raw-01"] });
  await api.post("/v1/lenses/hand/memories", { include: ["raw-03"] });
  for (const lens of ["work", "hand"]) {
    await api.get(`/v1/lenses/${lens}/graph`);
    await api.get(`/v1/profile?lens=${lens}`);
    for (const path of ["/v1/search", "/v1/recall", "/v1/context"]) {
      await api.post(path, { q: "distinct spaces json", lens });
    }
    await api.tool(`/mcp?lens=${lens}`, "recall", { query: "emoji" });
  }
  await expectOk(await api.request("DELETE", "/v1/lenses/hand"));
  // Recall changes no counter, so whole records compare equal.
  expect(await readAll()).toEqual(before);

  const rewrite = (id: string, content: string) => ({
    ...before.get(id)!,
    content,
    tags: ["rewritten"],
    metadata: { rewritten: true },
    updatedAt: new Date().toISOString(),
  });
  const overwritten = ["raw-00", "raw-01", "raw-02", "raw-03", "raw-04"];
  const merged = ["raw-05", "raw-06"];
  // "skip" changes nothing, even for ids that already exist.
  await api.import([rewrite("raw-07", "Skipped rewrite")], [], "skip");
  expect(await readAll()).toEqual(before);
  expect(
    await api.import(
      overwritten.map((id) => rewrite(id, `First rewrite of ${id}`)),
      [],
      "overwrite",
    ),
  ).toMatchObject({ memoriesOverwritten: overwritten.length });
  await api.import([rewrite("raw-00", "Second rewrite")], [], "overwrite");
  expect(
    await api.import(
      merged.map((id) => rewrite(id, `Merged into ${id}`)),
      [],
      "semantic_merge",
    ),
  ).toMatchObject({ memoriesMerged: merged.length });

  const after = await readAll();
  expect(after.size).toBe(before.size);
  const changed = new Set([...overwritten, ...merged]);
  for (const [id, original] of before) {
    const history = await api.get<History>(`/v1/memories/${id}/history`);
    const current = after.get(id);
    expect(history.current, id).toEqual(current);
    expect(history.raw, id).toEqual(original);
    expect(Buffer.from(history.raw.content), id).toEqual(
      Buffer.from(original.content),
    );
    expect(history.truncated, id).toBe(false);
    if (!changed.has(id)) {
      expect(current, id).toEqual(original);
      expect(history.revisions, id).toEqual([]);
      continue;
    }
    expect(current?.content, id).not.toBe(original.content);
    expect(history.revisions[0], id).toMatchObject({ record: original });
  }

  // Both earlier states of a memory rewritten twice, oldest first.
  const twice = await api.get<History>("/v1/memories/raw-00/history");
  expect(
    twice.revisions.map(({ cause, record: { content } }) => [cause, content]),
  ).toEqual([
    ["import_overwrite", before.get("raw-00")!.content],
    ["import_overwrite", "First rewrite of raw-00"],
  ]);
  expect(twice.current.content).toBe("Second rewrite");

  // The log belongs to the tenant.
  const stranger = client(`tenant-stranger-${crypto.randomUUID()}`);
  expect(
    (await stranger.request("GET", "/v1/memories/raw-00/history")).status,
  ).toBe(404);
}, 90_000);

function client(tenantId: string) {
  const request = (
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) =>
    worker.fetch(path, {
      method,
      headers: {
        "x-openmemory-user-id": tenantId,
        accept: "application/json, text/event-stream",
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      // Longer than the helper's 10 seconds: a large import is one request.
      signal: AbortSignal.timeout(60_000),
    });
  const get = async <T>(path: string) => getJson<T>(await request("GET", path));
  const post = async <T>(path: string, body: unknown) =>
    getJson<T>(await request("POST", path, body));
  const rpc = async <T>(
    path: string,
    method: string,
    params: Record<string, unknown> = {},
    headers: Record<string, string> = {},
  ) => {
    const reply = await getJson<{ result?: T; error?: unknown }>(
      await request(
        "POST",
        path,
        { jsonrpc: "2.0", id: crypto.randomUUID(), method, params },
        headers,
      ),
    );
    expect(reply.error, method).toBeUndefined();
    return reply.result as T;
  };
  return {
    request,
    get,
    post,
    rpc,
    put: async (path: string, body: unknown) =>
      expectOk(await request("PUT", path, body)),
    tool: (path: string, name: string, args: Record<string, unknown>) =>
      rpc<{ isError?: boolean; content: unknown }>(path, "tools/call", {
        name,
        arguments: args,
      }),
    import: (
      memories: MemoryRecord[],
      edges: EdgeRecord[],
      conflictPolicy = "skip",
    ) =>
      post<Record<string, unknown>>("/v1/imports", {
        confirmTenantId: tenantId,
        mode: "merge",
        conflictPolicy,
        export: {
          version: 1,
          exportedAt: new Date().toISOString(),
          memories,
          edges,
        },
      }),
    /** Follows `nextCursor` to the end. Rows are returned as served. */
    pageAll: async <T>(path: string) => {
      const items: T[] = [];
      let total: number | undefined;
      let cursor: string | null = null;
      do {
        const separator = path.includes("?") ? "&" : "?";
        const page: Page<T> = await get(
          cursor
            ? `${path}${separator}cursor=${encodeURIComponent(cursor)}`
            : path,
        );
        total ??= page.totalEstimate;
        items.push(...page.items);
        // An empty page with a cursor would loop for ever.
        if (page.nextCursor) expect(page.items.length).toBeGreaterThan(0);
        cursor = page.nextCursor;
      } while (cursor);
      return { items, total };
    },
  };
}

function expectClosedLensGraph(
  graph: LensGraph,
  members: Set<string>,
  seeded: EdgeRecord[],
) {
  expect(outside(graph.memories, members)).toEqual([]);
  const shown = new Set(graph.memories.map((memory) => memory.id));
  expect(shown.size).toBe(graph.memories.length);
  // Exactly the seeded edges with both ends shown: none dangling, none lost.
  expect(sortedEdges(graph.edges)).toEqual(
    sortedEdges(
      seeded.filter(
        (item) => shown.has(item.sourceId) && shown.has(item.targetId),
      ),
    ),
  );
}

function outside(items: { id: string }[], members: Set<string>) {
  return items.map(({ id }) => id).filter((id) => !members.has(id));
}

function sortedIds(items: { id: string }[]) {
  return items.map(({ id }) => id).sort();
}

function sortedEdges(items: EdgeRecord[]) {
  return items
    .map((item) => `${item.sourceId} ${item.relationship} ${item.targetId}`)
    .sort();
}

function isoMinute(minute: number) {
  return new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString();
}

function record(id: string, fields: Partial<MemoryRecord>): MemoryRecord {
  return {
    id,
    content: id,
    source: "import",
    tags: [],
    metadata: {},
    type: "fact",
    status: "active",
    isLatest: true,
    confidence: 0.8,
    importance: 0.5,
    entityIds: [],
    createdAt: isoMinute(0),
    updatedAt: isoMinute(0),
    ...fields,
  };
}

function edge(
  sourceId: string,
  targetId: string,
  relationship: string,
): EdgeRecord {
  return {
    sourceId,
    targetId,
    relationship,
    weight: 0.7,
    metadata: {},
    createdAt: isoMinute(0),
    updatedAt: isoMinute(0),
  };
}

type MemoryRecord = {
  id: string;
  content: string;
  source: string;
  tags: string[];
  metadata: Record<string, unknown>;
  type: string;
  status: string;
  isLatest: boolean;
  confidence: number;
  importance: number;
  entityIds: string[];
  createdAt: string;
  updatedAt: string;
};

type EdgeRecord = {
  sourceId: string;
  targetId: string;
  relationship: string;
  weight: number;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
};

type Page<T> = {
  items: T[];
  nextCursor: string | null;
  totalEstimate?: number;
};

type LensGraph = {
  memories: MemoryRecord[];
  edges: EdgeRecord[];
  truncated: boolean;
};

type History = {
  current: MemoryRecord;
  raw: MemoryRecord;
  revisions: { cause: string; record: MemoryRecord }[];
  truncated: boolean;
};
