import { describe, expect, test } from "vitest";
import {
  createOpenMemoryClient,
  isOpenMemoryApiError,
  OpenMemoryApiError,
} from ".";

describe("OpenMemory client", () => {
  test("legacy invitation client exposes the one-time acceptance capability", async () => {
    const api = createOpenMemoryClient("https://api.openmemory.test", {
      fetch: fakeFetch(async () =>
        Response.json({
          id: "invite",
          email: "member@example.com",
          role: "member",
          status: "invited",
          invitationId: "invite",
          token: "test-capability",
          expiresAt: "2026-10-24T00:00:00Z",
        }),
      ),
    });
    const invite = await api.inviteWorkspaceMember({
      email: "member@example.com",
    });
    expect(invite.invitationId).toBe("invite");
    expect(invite.token).toBe("test-capability");
    expect(invite.expiresAt).toBe("2026-10-24T00:00:00Z");
  });

  test("sends tenant, bearer, and credential options through Eden fetch", async () => {
    const requests: Array<{
      url: string;
      headers: Record<string, string>;
      credentials?: RequestCredentials;
    }> = [];
    const api = createOpenMemoryClient("https://api.openmemory.test", {
      tenantId: "tenant-a",
      token: "token-a",
      credentials: "include",
      fetch: fakeFetch(async (input, init) => {
        const request = new Request(input, init);
        requests.push({
          url: request.url,
          headers: Object.fromEntries(request.headers.entries()),
          credentials: init?.credentials,
        });

        return Response.json([]);
      }),
    });

    await api.listMemories();

    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toContain("/v1/memories");
    expect(requests[0]?.headers["x-openmemory-user-id"]).toBe("tenant-a");
    expect(requests[0]?.headers.authorization).toBe("Bearer token-a");
    expect(requests[0]?.credentials).toBe("include");
  });

  test("throws typed API errors for failed responses", async () => {
    const api = createOpenMemoryClient("https://api.openmemory.test", {
      fetch: fakeFetch(async () =>
        Response.json({ error: "missing_tenant" }, { status: 401 }),
      ),
    });

    await expect(api.listMemories()).rejects.toMatchObject({
      status: 401,
    });
  });

  test("supports backward-compatible listMemories args and paginates listAllMemories", async () => {
    const requestedUrls: string[] = [];
    const dataset = Array.from({ length: 5 }, (_, index) => ({
      id: `mem_${index + 1}`,
      content: `Memory ${index + 1}`,
      tags: [],
      entityIds: [],
      type: "fact",
      status: "active",
      isLatest: true,
      createdAt: `2026-07-01T00:0${index}:00.000Z`,
      updatedAt: `2026-07-01T00:0${index}:00.000Z`,
    }));

    const api = createOpenMemoryClient("https://api.openmemory.test", {
      fetch: fakeFetch(async (input, init) => {
        const request = new Request(input, init);
        requestedUrls.push(request.url);
        const url = new URL(request.url);
        const limit = Number(url.searchParams.get("limit") ?? 200);
        const offset = Number(url.searchParams.get("offset") ?? 0);
        return Response.json(dataset.slice(offset, offset + limit));
      }),
    });

    await api.listMemories(50);
    await api.listMemories(25, false);
    await api.listMemories(10, { includeHistorical: false, offset: 20 });

    expect(requestedUrls[0]).toContain("limit=50");
    expect(requestedUrls[0]).toContain("includeHistorical=true");
    expect(requestedUrls[1]).toContain("limit=25");
    expect(requestedUrls[1]).toContain("includeHistorical=false");
    expect(requestedUrls[2]).toContain("limit=10");
    expect(requestedUrls[2]).toContain("offset=20");
    expect(requestedUrls[2]).toContain("includeHistorical=false");
  });

  test("follows memory cursors for listMemoriesPage, iterators and listAllMemories", async () => {
    const requestedUrls: string[] = [];
    const dataset = Array.from({ length: 5 }, (_, index) => ({
      id: `mem_${index + 1}`,
      content: `Memory ${index + 1}`,
      tags: [],
      entityIds: [],
      type: "fact",
      status: "active",
      isLatest: true,
      createdAt: `2026-07-01T00:0${index}:00.000Z`,
      updatedAt: `2026-07-01T00:0${index}:00.000Z`,
    }));
    const api = createOpenMemoryClient("https://api.openmemory.test", {
      fetch: fakeFetch(async (input, init) => {
        const request = new Request(input, init);
        requestedUrls.push(request.url);
        const url = new URL(request.url);
        const limit = Number(url.searchParams.get("limit") ?? 50);
        const start = Number(url.searchParams.get("cursor") ?? 0);
        const items = dataset.slice(start, start + limit);
        const next = start + limit;
        return Response.json({
          items,
          nextCursor: next < dataset.length ? String(next) : null,
          ...(start === 0 ? { totalEstimate: dataset.length } : {}),
        });
      }),
    });

    const page = await api.listMemoriesPage({
      limit: 2,
      q: "100%",
      type: "fact",
      status: "all",
      sort: "signals",
      order: "asc",
      tag: "alpha",
    });
    expect(page.items.map((memory) => memory.id)).toEqual(["mem_1", "mem_2"]);
    expect(page.nextCursor).toBe("2");
    expect(page.totalEstimate).toBe(5);
    const firstUrl = new URL(requestedUrls[0] ?? "");
    expect(Object.fromEntries(firstUrl.searchParams)).toEqual({
      format: "page",
      limit: "2",
      q: "100%",
      type: "fact",
      status: "all",
      sort: "signals",
      order: "asc",
      tag: "alpha",
    });

    // A blank lens id is still sent, so the server refuses it instead of
    // listing every memory.
    for (const lens of ["work", ""]) {
      await api.listMemoriesPage({ lens });
      const { searchParams } = new URL(requestedUrls.at(-1) ?? "");
      expect(searchParams.get("lens")).toBe(lens);
    }

    const pageSizes: number[] = [];
    for await (const memoryPage of api.iterateMemoryPages({ limit: 2 })) {
      pageSizes.push(memoryPage.items.length);
    }
    expect(pageSizes).toEqual([2, 2, 1]);

    const iterated: string[] = [];
    for await (const memory of api.iterateMemories({ limit: 3 })) {
      iterated.push(memory.id);
    }
    expect(iterated).toEqual(dataset.map((memory) => memory.id));

    requestedUrls.length = 0;
    const all = await api.listAllMemories({ pageSize: 2 });
    expect(all.map((memory) => memory.id)).toEqual(
      dataset.map((memory) => memory.id),
    );
    expect(requestedUrls).toHaveLength(3);
    for (const url of requestedUrls) {
      const params = new URL(url).searchParams;
      expect(params.get("status")).toBe("historical");
      expect(params.get("sort")).toBe("created");
      expect(params.get("order")).toBe("desc");
      expect(params.has("offset")).toBe(false);
    }
    expect(new URL(requestedUrls[1] ?? "").searchParams.get("cursor")).toBe(
      "2",
    );

    const activeOnly = await api.listAllMemories({
      includeHistorical: false,
      pageSize: 500,
    });
    expect(activeOnly).toHaveLength(5);
    const lastUrl = new URL(requestedUrls.at(-1) ?? "");
    expect(lastUrl.searchParams.get("status")).toBe("active");
    expect(lastUrl.searchParams.get("limit")).toBe("200");
  });

  test("treats a legacy array response as a single final page", async () => {
    const api = createOpenMemoryClient("https://api.openmemory.test", {
      fetch: fakeFetch(async () => Response.json([{ id: "mem_1" }])),
    });
    expect(await api.listMemoriesPage()).toEqual({
      items: [{ id: "mem_1" }],
      nextCursor: null,
    });
    expect(await api.listAllMemories()).toHaveLength(1);
  });

  test("stops iterating when the server repeats a cursor", async () => {
    let calls = 0;
    const api = createOpenMemoryClient("https://api.openmemory.test", {
      fetch: fakeFetch(async () => {
        calls += 1;
        return Response.json({
          items: [{ id: `mem_${calls}` }],
          nextCursor: "stuck",
        });
      }),
    });
    const all = await api.listAllMemories();
    expect(all.map((memory) => memory.id)).toEqual(["mem_1", "mem_2"]);
    expect(calls).toBe(2);
  });

  test("lists and paginates all real graph edges via /v1/graph/edges", async () => {
    const requestedUrls: string[] = [];
    const dataset = Array.from({ length: 4 }, (_, index) => ({
      sourceId: `mem_${index}`,
      targetId: `mem_${index + 1}`,
      relationship: "supports",
      weight: 0.9 - index * 0.1,
      metadata: {},
    }));

    const api = createOpenMemoryClient("https://api.openmemory.test", {
      fetch: fakeFetch(async (input, init) => {
        const request = new Request(input, init);
        requestedUrls.push(request.url);
        const url = new URL(request.url);
        const limit = Number(url.searchParams.get("limit") ?? 1000);
        const offset = Number(url.searchParams.get("offset") ?? 0);
        return Response.json(dataset.slice(offset, offset + limit));
      }),
    });

    const page = await api.listGraphEdges({
      limit: 2,
      offset: 1,
      includeHistorical: false,
    });
    expect(page).toHaveLength(2);
    expect(requestedUrls[0]).toContain("/v1/graph/edges");
    expect(requestedUrls[0]).toContain("limit=2");
    expect(requestedUrls[0]).toContain("offset=1");
    expect(requestedUrls[0]).toContain("includeHistorical=false");
  });

  test("pages graph edges by cursor and keeps strongest-first order", async () => {
    const requestedUrls: string[] = [];
    const dataset = Array.from({ length: 5 }, (_, index) => ({
      sourceId: `mem_${index}`,
      targetId: `mem_${index + 1}`,
      relationship: "supports",
      weight: [0.2, 0.9, 0.5, 0.9, 0.1][index] ?? 0,
      metadata: {},
      createdAt: `2026-07-01T00:0${index}:00.000Z`,
    }));
    const api = createOpenMemoryClient("https://api.openmemory.test", {
      fetch: fakeFetch(async (input, init) => {
        const request = new Request(input, init);
        requestedUrls.push(request.url);
        const url = new URL(request.url);
        const limit = Number(url.searchParams.get("limit") ?? 1000);
        const start = Number(url.searchParams.get("cursor") ?? 0);
        const next = start + limit;
        return Response.json({
          items: dataset.slice(start, next),
          nextCursor: next < dataset.length ? String(next) : null,
        });
      }),
    });

    const page = await api.listGraphEdgesPage({
      limit: 2,
      includeHistorical: false,
    });
    expect(page.items).toHaveLength(2);
    expect(page.nextCursor).toBe("2");
    const firstUrl = new URL(requestedUrls[0] ?? "");
    expect(firstUrl.searchParams.get("format")).toBe("page");
    expect(firstUrl.searchParams.get("includeHistorical")).toBe("false");

    const iterated: string[] = [];
    for await (const edge of api.iterateGraphEdges({ limit: 2 })) {
      iterated.push(edge.sourceId);
    }
    expect(iterated).toEqual(dataset.map((edge) => edge.sourceId));

    requestedUrls.length = 0;
    const allEdges = await api.listAllGraphEdges({ pageSize: 2 });
    expect(requestedUrls).toHaveLength(3);
    expect(allEdges.map((edge) => edge.sourceId)).toEqual([
      "mem_3",
      "mem_1",
      "mem_2",
      "mem_0",
      "mem_4",
    ]);
  });

  test("requests capped neighbor pages with a truncation flag", async () => {
    const requestedUrls: string[] = [];
    const api = createOpenMemoryClient("https://api.openmemory.test", {
      fetch: fakeFetch(async (input, init) => {
        requestedUrls.push(new Request(input, init).url);
        return Response.json({ items: [], truncated: true });
      }),
    });
    expect(await api.getNeighborsPage("mem_1", { limit: 250 })).toEqual({
      items: [],
      truncated: true,
    });
    const url = new URL(requestedUrls[0] ?? "");
    expect(url.pathname).toBe("/v1/graph/mem_1/neighbors");
    expect(url.searchParams.get("format")).toBe("page");
    expect(url.searchParams.get("limit")).toBe("250");
  });

  test("updates account profile through the typed RPC surface", async () => {
    const requests: Array<{ url: string; method: string; body: unknown }> = [];
    const api = createOpenMemoryClient("https://api.openmemory.test", {
      fetch: fakeFetch(async (input, init) => {
        const request = new Request(input, init);
        requests.push({
          url: request.url,
          method: request.method,
          body: await request.json(),
        });

        return Response.json({
          user: {
            id: "usr_1",
            email: "owner@example.com",
            name: "Research Lead",
          },
          workspace: {
            id: "wrk_1",
            name: "Research",
            tenantId: "usr_1",
            ownerUserId: "usr_1",
            createdAt: "2026-07-01T00:00:00.000Z",
            updatedAt: "2026-07-01T00:00:00.000Z",
          },
          members: [],
        });
      }),
    });

    const account = await api.updateAccountProfile("Research Lead");

    expect(account.user.name).toBe("Research Lead");
    expect(requests).toEqual([
      {
        url: "https://api.openmemory.test/v1/account/profile",
        method: "PATCH",
        body: { name: "Research Lead" },
      },
    ]);
  });

  test("ingests conversation transcripts through the typed RPC surface", async () => {
    const requests: Array<{ url: string; method: string; body: unknown }> = [];
    const api = createOpenMemoryClient("https://api.openmemory.test", {
      fetch: fakeFetch(async (input, init) => {
        const request = new Request(input, init);
        requests.push({
          url: request.url,
          method: request.method,
          body: await request.json(),
        });

        return Response.json({
          sourceId: "src_1",
          chunkCount: 1,
          memories: [],
          edges: [],
        });
      }),
    });

    const result = await api.ingestConversation({
      conversationId: "chat_1",
      messages: [
        {
          role: "user",
          content: "Remember the Atlas launch decision.",
        },
      ],
    });

    expect(result.sourceId).toBe("src_1");
    expect(requests).toEqual([
      {
        url: "https://api.openmemory.test/v1/conversations",
        method: "POST",
        body: {
          conversationId: "chat_1",
          messages: [
            {
              role: "user",
              content: "Remember the Atlas launch decision.",
            },
          ],
        },
      },
    ]);
  });

  test("manages OAuth client registrations through the typed RPC surface", async () => {
    const requests: Array<{ url: string; method: string; body?: unknown }> = [];
    const api = createOpenMemoryClient("https://api.openmemory.test", {
      fetch: fakeFetch(async (input, init) => {
        const request = new Request(input, init);
        const body =
          request.method === "POST" ? await request.json() : undefined;
        requests.push({
          url: request.url,
          method: request.method,
          body,
        });

        if (request.method === "GET") {
          return Response.json([]);
        }
        if (request.method === "DELETE") {
          return Response.json({
            clientId: "om_mcp_123",
            disabled: true,
            revoked: true,
          });
        }
        return Response.json({
          clientId: "om_mcp_123",
          name: "Cursor",
          redirectUris: ["http://127.0.0.1/callback"],
          tokenEndpointAuthMethod: "none",
          grantTypes: ["authorization_code", "refresh_token"],
          responseTypes: ["code"],
          scopes: ["openid", "profile", "memory:read", "memory:write"],
          public: true,
          disabled: false,
          requirePKCE: true,
        });
      }),
    });

    await expect(api.listOAuthClients()).resolves.toEqual([]);
    await expect(
      api.createOAuthClient({
        name: "Cursor",
        redirectUris: ["http://127.0.0.1/callback"],
      }),
    ).resolves.toMatchObject({
      clientId: "om_mcp_123",
      public: true,
      requirePKCE: true,
    });
    await expect(api.deleteOAuthClient("om_mcp_123")).resolves.toEqual({
      clientId: "om_mcp_123",
      disabled: true,
      revoked: true,
    });

    expect(requests).toEqual([
      {
        url: "https://api.openmemory.test/v1/oauth/clients",
        method: "GET",
        body: undefined,
      },
      {
        url: "https://api.openmemory.test/v1/oauth/clients",
        method: "POST",
        body: {
          name: "Cursor",
          redirectUris: ["http://127.0.0.1/callback"],
        },
      },
      {
        url: "https://api.openmemory.test/v1/oauth/clients/om_mcp_123",
        method: "DELETE",
        body: undefined,
      },
    ]);
  });

  test("exposes Phase 1 asOf search/context, recall, and feedbackMemory RPC methods", async () => {
    const requests: Array<{ url: string; method: string; body?: unknown }> = [];
    const api = createOpenMemoryClient("https://api.openmemory.test", {
      fetch: fakeFetch(async (input, init) => {
        const request = new Request(input, init);
        requests.push({
          url: request.url,
          method: request.method,
          body: await request.json(),
        });
        if (request.url.endsWith("/v1/context")) {
          return Response.json({ context: "Profile\n...", memories: [] });
        }
        if (request.url.includes("/feedback")) {
          return Response.json({
            id: "mem_1",
            content: "Test",
            tags: [],
            entityIds: [],
            type: "procedure",
            status: "active",
            isLatest: true,
            utilityQ: 0.85,
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
          });
        }
        return Response.json([]);
      }),
    });

    const asOf = "2026-03-10T00:00:00.000Z";
    const tuning = {
      semanticWeight: 0.5,
      keywordWeight: 0.25,
      graphWeight: 0.25,
      hopDepth: 3,
      decayModel: "act_r" as const,
      decayHalfLifeDays: 60,
    };
    await api.search("Samir", { asOf, limit: 5, explain: true, tuning });
    await api.recall("Samir", { asOf, includeHistorical: true, explain: true });
    await api.getContext("Samir", { asOf, includeProfile: true, tuning });
    const reinforced = await api.reinforceMemory("mem_1", {
      helpful: true,
      weight: 0.4,
    });
    expect(reinforced.utilityQ).toBe(0.85);

    expect(requests).toEqual([
      {
        url: "https://api.openmemory.test/v1/search",
        method: "POST",
        body: { q: "Samir", limit: 5, asOf, explain: true, tuning },
      },
      {
        url: "https://api.openmemory.test/v1/recall",
        method: "POST",
        body: {
          q: "Samir",
          limit: 8,
          includeHistorical: true,
          asOf,
          explain: true,
        },
      },
      {
        url: "https://api.openmemory.test/v1/context",
        method: "POST",
        body: { q: "Samir", limit: 8, includeProfile: true, asOf, tuning },
      },
      {
        url: "https://api.openmemory.test/v1/memories/mem_1/feedback",
        method: "POST",
        body: { helpful: true, weight: 0.4 },
      },
    ]);
  });

  test("supports dream analyze, list runs, apply, and revert endpoints", async () => {
    const requests: Array<{ url: string; method: string; body?: unknown }> = [];
    const sampleRun = {
      id: "dream_1",
      status: "pending",
      useAi: false,
      aiUsed: false,
      analyzedMemoryCount: 3,
      proposals: [],
      summary: { total: 0, pending: 0, applied: 0, rejected: 0, reverted: 0 },
      createdAt: "2026-06-01T00:00:00.000Z",
    };

    const api = createOpenMemoryClient("https://api.openmemory.test", {
      tenantId: "dream-user",
      fetch: fakeFetch(async (input, init) => {
        const url = typeof input === "string" ? input : input.toString();
        const body =
          typeof init?.body === "string" && init.body.length > 0
            ? JSON.parse(init.body)
            : undefined;
        requests.push({ url, method: init?.method ?? "GET", body });
        if (url.includes("/v1/dream/runs?")) {
          return Response.json([sampleRun]);
        }
        if (url.endsWith("/apply")) {
          return Response.json({
            run: { ...sampleRun, status: "applied" },
            appliedProposalIds: ["dprop_1"],
            createdMemoryIds: [],
            supersededMemoryIds: [],
            updatedMemoryIds: [],
          });
        }
        if (url.endsWith("/revert")) {
          return Response.json({
            run: { ...sampleRun, status: "reverted" },
            revertedProposalIds: ["dprop_1"],
            restoredMemoryIds: [],
            deletedMemoryIds: [],
            updatedMemoryIds: [],
          });
        }
        return Response.json(sampleRun);
      }),
    });

    const analyzed = await api.analyzeDream({ useAi: false, maxProposals: 10 });
    expect(analyzed.id).toBe("dream_1");

    const runs = await api.listDreamRuns(5);
    expect(runs).toHaveLength(1);

    const applied = await api.applyDreamRun("dream_1", {
      proposalIds: ["dprop_1"],
    });
    expect(applied.run.status).toBe("applied");

    const reverted = await api.revertDreamRun("dream_1");
    expect(reverted.run.status).toBe("reverted");

    await api.previewLens({ id: "work", includeTags: ["code"] });
    await api.getLensHidden("work");
    await api.analyzeDream({ lens: "work", nonDestructive: true });
    await api.listDreamRuns(undefined, { lens: "work" });
    expect((await api.getDreamRun("dream_1")).id).toBe("dream_1");

    expect(requests).toEqual([
      {
        url: "https://api.openmemory.test/v1/dream/analyze",
        method: "POST",
        body: { useAi: false, maxProposals: 10 },
      },
      {
        url: "https://api.openmemory.test/v1/dream/runs?limit=5",
        method: "GET",
        body: undefined,
      },
      {
        url: "https://api.openmemory.test/v1/dream/runs/dream_1/apply",
        method: "POST",
        body: { proposalIds: ["dprop_1"] },
      },
      {
        url: "https://api.openmemory.test/v1/dream/runs/dream_1/revert",
        method: "POST",
        body: undefined,
      },
      {
        url: "https://api.openmemory.test/v1/lenses/preview",
        method: "POST",
        body: { id: "work", includeTags: ["code"] },
      },
      {
        url: "https://api.openmemory.test/v1/lenses/work/hidden",
        method: "GET",
        body: undefined,
      },
      {
        url: "https://api.openmemory.test/v1/dream/analyze",
        method: "POST",
        body: { lens: "work", nonDestructive: true },
      },
      {
        url: "https://api.openmemory.test/v1/dream/runs?lens=work",
        method: "GET",
        body: undefined,
      },
      {
        url: "https://api.openmemory.test/v1/dream/runs/dream_1",
        method: "GET",
        body: undefined,
      },
    ]);
  });

  test("supports plugin CRUD and test endpoints with auth headers and AbortSignal", async () => {
    const requests: Array<{
      url: string;
      method: string;
      body?: unknown;
      authorization?: string | null;
      signal?: AbortSignal | null;
    }> = [];
    const plugin = {
      id: "plg_1",
      name: "Tagger",
      runtime: "webhook",
      endpointUrl: "https://plugins.example.com/hook",
      hooks: ["on_remember"],
      enabled: true,
      hasSigningSecret: true,
      secretHint: "beef",
      timeoutMs: 2000,
      failureCount: 0,
      sdkVersion: "2026-06",
      createdAt: "2026-06-01T00:00:00.000Z",
      updatedAt: "2026-06-01T00:00:00.000Z",
    };
    const api = createOpenMemoryClient("https://api.openmemory.test", {
      token: "om_test",
      fetch: fakeFetch(async (input, init) => {
        const url = typeof input === "string" ? input : input.toString();
        const method = init?.method ?? "GET";
        const body =
          typeof init?.body === "string" && init.body.length > 0
            ? JSON.parse(init.body)
            : undefined;
        requests.push({
          url,
          method,
          body,
          authorization: new Headers(init?.headers).get("authorization"),
          signal: init?.signal,
        });
        if (url.endsWith("/test")) {
          if (body?.hook === "on_dream") {
            return Response.json(
              {
                ok: false,
                status: "unconfigured",
                error: "dynamic_worker_dispatcher_unconfigured",
              },
              { status: 501 },
            );
          }
          return Response.json({
            ok: true,
            pluginId: "plg_1",
            hook: "on_remember",
            status: "ok",
            latencyMs: 12,
            output: { tags: ["auto"] },
            error: null,
          });
        }
        if (method === "DELETE") {
          return Response.json({ deleted: true, id: "plg_1" });
        }
        if (method === "POST") {
          return Response.json(
            { ...plugin, signingSecret: "omps_secret_shown_once_beef" },
            { status: 201 },
          );
        }
        if (method === "PATCH") {
          return Response.json({ ...plugin, enabled: false });
        }
        return Response.json({
          sdkVersion: "2026-06",
          plan: "free",
          limit: 2,
          dynamicWorkerDispatcher: false,
          plugins: [plugin],
        });
      }),
    });

    const controller = new AbortController();
    const listed = await api.listPlugins({ signal: controller.signal });
    expect(listed.plugins[0]?.secretHint).toBe("beef");

    const created = await api.createPlugin({
      name: "Tagger",
      runtime: "webhook",
      endpointUrl: "https://plugins.example.com/hook",
      hooks: ["on_remember"],
    });
    expect(created.signingSecret).toBe("omps_secret_shown_once_beef");

    const updated = await api.updatePlugin("plg_1", { enabled: false });
    expect(updated.enabled).toBe(false);

    const tested = await api.testPlugin("plg_1", { hook: "on_remember" });
    expect(tested.output).toEqual({ tags: ["auto"] });

    await expect(
      api.testPlugin("plg_1", { hook: "on_dream" }),
    ).rejects.toMatchObject({
      status: 501,
      code: "dynamic_worker_dispatcher_unconfigured",
    });

    const deleted = await api.deletePlugin("plg_1");
    expect(deleted).toEqual({ deleted: true, id: "plg_1" });

    expect(
      requests.map(({ url, method, body }) => ({ url, method, body })),
    ).toEqual([
      {
        url: "https://api.openmemory.test/v1/plugins",
        method: "GET",
        body: undefined,
      },
      {
        url: "https://api.openmemory.test/v1/plugins",
        method: "POST",
        body: {
          name: "Tagger",
          runtime: "webhook",
          endpointUrl: "https://plugins.example.com/hook",
          hooks: ["on_remember"],
        },
      },
      {
        url: "https://api.openmemory.test/v1/plugins/plg_1",
        method: "PATCH",
        body: { enabled: false },
      },
      {
        url: "https://api.openmemory.test/v1/plugins/plg_1/test",
        method: "POST",
        body: { hook: "on_remember" },
      },
      {
        url: "https://api.openmemory.test/v1/plugins/plg_1/test",
        method: "POST",
        body: { hook: "on_dream" },
      },
      {
        url: "https://api.openmemory.test/v1/plugins/plg_1",
        method: "DELETE",
        body: undefined,
      },
    ]);
    expect(requests.every((r) => r.authorization === "Bearer om_test")).toBe(
      true,
    );
    expect(requests[0]?.signal).toBe(controller.signal);
  });
});

function fakeFetch(
  handler: (
    input: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1],
  ) => Promise<Response>,
) {
  return Object.assign(handler, { preconnect: fetch.preconnect });
}

test("team client uses explicit session endpoints and preserves share intent", async () => {
  const requests: Request[] = [];
  const api = createOpenMemoryClient("https://api.openmemory.test", {
    fetch: fakeFetch(async (input, init) => {
      requests.push(new Request(input, init));
      return Response.json({});
    }),
  });
  await api.listWorkspaces();
  await api.shareMemory("team", { memoryId: "own", requestId: "intent" });
  expect(requests[0].url).toBe("https://api.openmemory.test/v1/workspaces");
  expect(await requests[1].json()).toEqual({
    memoryId: "own",
    requestId: "intent",
  });
  expect(requests[1].credentials).toBe("include");
  expect(requests[1].headers.get("x-openmemory-user-id")).toBeNull();
  expect(requests[0].headers.get("content-type")).toBeNull();
  expect(requests[1].headers.get("content-type")).toBe("application/json");
});

test("team client guards non-JSON 502/504 HTML error responses without SyntaxError", async () => {
  const api = createOpenMemoryClient("https://api.openmemory.test", {
    fetch: fakeFetch(
      async () =>
        new Response("<html><body>502 Bad Gateway</body></html>", {
          status: 502,
          headers: { "content-type": "text/html" },
        }),
    ),
  });

  await expect(api.listWorkspaces()).rejects.toMatchObject({
    status: 502,
    message: "Team request failed (502)",
  });
});

test("operator client sends the operator secret only on operator routes", async () => {
  const requests: Request[] = [];
  const api = createOpenMemoryClient("https://api.openmemory.test", {
    operatorSecret: "operator-secret-value-0123456789",
    fetch: fakeFetch(async (input, init) => {
      requests.push(new Request(input, init));
      return Response.json({});
    }),
  });
  await api.getOperatorSession();
  await api.listOperatorTenants({
    q: "a b",
    plan: "pro",
    limit: 10,
    offset: 5,
  });
  await api.updateOperatorTenantPlan("ws/1", { plan: "free", reason: "churn" });
  await api.listOperatorAudit({ limit: 3 });
  await api.getOperatorTenantUsage("ws/1");
  await api.listWorkspaces();
  expect(requests.map((r) => `${r.method} ${r.url}`)).toEqual([
    "GET https://api.openmemory.test/v1/operator/me",
    "GET https://api.openmemory.test/v1/operator/tenants?q=a+b&plan=pro&limit=10&offset=5",
    "PATCH https://api.openmemory.test/v1/operator/tenants/ws%2F1/plan",
    "GET https://api.openmemory.test/v1/operator/audit?limit=3",
    "GET https://api.openmemory.test/v1/operator/tenants/ws%2F1/usage",
    "GET https://api.openmemory.test/v1/workspaces",
  ]);
  for (const request of requests.slice(0, 5))
    expect(request.headers.get("x-openmemory-operator-secret")).toBe(
      "operator-secret-value-0123456789",
    );
  expect(requests[5].headers.get("x-openmemory-operator-secret")).toBeNull();
  expect(requests[2].headers.get("content-type")).toBe("application/json");
  expect(await requests[2].json()).toEqual({ plan: "free", reason: "churn" });
});

test("forwards AbortSignal to fetch on read methods", async () => {
  const seen: Array<{ url: string; signal: AbortSignal | null | undefined }> =
    [];
  const api = createOpenMemoryClient("https://api.openmemory.test", {
    tenantId: "tenant-a",
    fetch: fakeFetch(async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      seen.push({ url, signal: init?.signal });
      if (url.includes("/api/auth/get-session")) {
        return Response.json({ user: { id: "u1", email: "a@b.test" } });
      }
      if (url.includes("/v1/context")) {
        return Response.json({ context: "", memories: [] });
      }
      if (url.includes("/v1/graph/stats") || url.includes("/v1/readiness")) {
        return Response.json({});
      }
      return Response.json([]);
    }),
  });
  const controller = new AbortController();
  const { signal } = controller;

  await api.listAllMemories({ signal });
  await api.listAllGraphEdges({ signal });
  await api.getMemory("m1", { signal }).catch(() => undefined);
  await api.getGraphNeighbors("m1", { signal });
  await api.getStats({ signal });
  await api.getReadiness({ signal });
  await api.getContext("q", { signal });
  await api.recall("q", { signal });
  await api.listOAuthClients({ signal });
  await api.listTeams({ signal });
  await api.listOperatorAudit({}, { signal });
  expect(await api.getSession({ signal })).toEqual({
    id: "u1",
    email: "a@b.test",
  });

  expect(seen.length).toBe(12);
  for (const request of seen) {
    expect(request.signal, request.url).toBe(signal);
  }
});

test("aborting the signal rejects in-flight reads", async () => {
  const api = createOpenMemoryClient("https://api.openmemory.test", {
    fetch: fakeFetch(
      (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("Aborted", "AbortError")),
          );
        }),
    ),
  });
  const controller = new AbortController();
  const pending = api.listTeams({ signal: controller.signal });
  controller.abort();
  await expect(pending).rejects.toThrow(/abort/i);
});

test("snapshot and sandbox methods hit the parent graph and forward AbortSignal", async () => {
  const requests: Array<{
    url: string;
    method: string;
    body?: unknown;
    sandbox: string | null;
    tenant: string | null;
    signal?: AbortSignal | null;
  }> = [];
  const api = createOpenMemoryClient("https://api.openmemory.test", {
    tenantId: "user-a",
    sandbox: "abcdef123456",
    fetch: fakeFetch(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const headers = new Headers(init?.headers);
      requests.push({
        url,
        method: init?.method ?? "GET",
        body:
          typeof init?.body === "string" && init.body.length > 0
            ? JSON.parse(init.body)
            : undefined,
        sandbox: headers.get("x-openmemory-sandbox"),
        tenant: headers.get("x-openmemory-user-id"),
        signal: init?.signal,
      });
      return Response.json({ ok: true });
    }),
  });
  const controller = new AbortController();
  const options = { signal: controller.signal };
  await api.listSnapshots(options);
  await api.createSnapshot({ label: "before refactor" }, options);
  await api.restoreSnapshot(
    "snap_1",
    { confirmTenantId: "user-a", preview: true },
    options,
  );
  await api.deleteSnapshot("snap_1", options);
  await api.listSandboxes(options);
  await api.createSandbox({ name: "experiment" }, options);
  await api.promoteSandbox(
    "abcdef123456",
    { preview: true, conflictPolicy: "overwrite" },
    options,
  );
  await api.deleteSandbox("abcdef123456", options);

  expect(requests.map(({ method, url }) => `${method} ${url}`)).toEqual([
    "GET https://api.openmemory.test/v1/snapshots",
    "POST https://api.openmemory.test/v1/snapshots",
    "POST https://api.openmemory.test/v1/snapshots/snap_1/restore",
    "DELETE https://api.openmemory.test/v1/snapshots/snap_1",
    "GET https://api.openmemory.test/v1/sandboxes",
    "POST https://api.openmemory.test/v1/sandboxes",
    "POST https://api.openmemory.test/v1/sandboxes/abcdef123456/promote",
    "DELETE https://api.openmemory.test/v1/sandboxes/abcdef123456",
  ]);
  expect(requests[1]?.body).toEqual({ label: "before refactor" });
  expect(requests[2]?.body).toEqual({
    confirmTenantId: "user-a",
    preview: true,
  });
  expect(requests[6]?.body).toEqual({
    preview: true,
    conflictPolicy: "overwrite",
  });
  for (const request of requests) {
    // Management calls never carry the sandbox header.
    expect(request.sandbox).toBeNull();
    expect(request.tenant).toBe("user-a");
    expect(request.signal).toBe(controller.signal);
  }
});

test("sandbox option routes tenant memory requests to the sandbox", async () => {
  const seen: Array<string | null> = [];
  const api = createOpenMemoryClient("https://api.openmemory.test", {
    tenantId: "user-a",
    sandbox: "abcdef123456",
    fetch: fakeFetch(async (_input, init) => {
      seen.push(new Headers(init?.headers).get("x-openmemory-sandbox"));
      return Response.json([]);
    }),
  });
  await api.listMemories(10);
  expect(seen).toEqual(["abcdef123456"]);
});

test("forgetMemories posts the ids and reason to the bulk forget route", async () => {
  const requests: Array<{
    url: string;
    method: string;
    body?: unknown;
    signal?: AbortSignal | null;
  }> = [];
  const result = {
    forgotten: ["mem_1"],
    alreadyForgotten: ["mem_2"],
    notFound: ["mem_3"],
    vectorIndex: { status: "ok" },
    safetySnapshot: {
      status: "created",
      snapshotId: "snap_1",
      createdAt: "2026-12-24T00:00:00.000Z",
    },
  };
  const api = createOpenMemoryClient("https://api.openmemory.test", {
    tenantId: "user-a",
    fetch: fakeFetch(async (input, init) => {
      requests.push({
        url: typeof input === "string" ? input : input.toString(),
        method: init?.method ?? "GET",
        body:
          typeof init?.body === "string" && init.body.length > 0
            ? JSON.parse(init.body)
            : undefined,
        signal: init?.signal,
      });
      return Response.json(result);
    }),
  });
  const controller = new AbortController();
  const input = { ids: ["mem_1", "mem_2", "mem_3"], reason: "cleanup" };

  expect(
    await api.forgetMemories(input, { signal: controller.signal }),
  ).toEqual(result);

  expect(requests).toHaveLength(1);
  expect(`${requests[0]?.method} ${requests[0]?.url}`).toBe(
    "POST https://api.openmemory.test/v1/memories/forget",
  );
  expect(requests[0]?.body).toEqual(input);
  expect(requests[0]?.signal).toBe(controller.signal);
});

test("forgetMemories surfaces a failed safety snapshot as a typed API error", async () => {
  const message =
    "Nothing was forgotten: the safety snapshot could not be taken. Forgetting a single memory is still available.";
  const api = createOpenMemoryClient("https://api.openmemory.test", {
    fetch: fakeFetch(async () =>
      Response.json(
        {
          error: "snapshot_storage_unavailable",
          message,
          status: "failed",
          warning: "snapshot_storage_unavailable",
        },
        { status: 503 },
      ),
    ),
  });

  await expect(api.forgetMemories({ ids: ["mem_1"] })).rejects.toMatchObject({
    status: 503,
    code: "snapshot_storage_unavailable",
    message,
  });
});

test("memory ids are encoded in every path", async () => {
  const urls: string[] = [];
  const api = createOpenMemoryClient("https://api.openmemory.test", {
    fetch: fakeFetch(async (input, init) => {
      urls.push(new Request(input, init).url);
      return Response.json([]);
    }),
  });
  const id = "m1?x#y/%z w";
  await api.forgetMemory(id);
  await api.updateMemory(id, { content: "new" });
  await api.getMemoryHistory(id);
  await api.getMemory(id);
  await api.feedbackMemory(id, { helpful: true });
  await api.getNeighbors(id);
  await api.getNeighborsPage(id);
  await api.getGraphNeighbors(id);
  expect(urls).toHaveLength(8);
  for (const url of urls) {
    const { pathname, hash } = new URL(url);
    expect(hash).toBe("");
    expect(pathname.split("/")[3]).toBe(encodeURIComponent(id));
  }
});

test("updateMemory patches the memory and resolves with the new version", async () => {
  const requests: Array<{
    url: string;
    method: string;
    body: unknown;
    hasSignal: boolean;
  }> = [];
  const api = createOpenMemoryClient("https://api.openmemory.test", {
    fetch: fakeFetch(async (input, init) => {
      const hasSignal = Boolean(init?.signal);
      const request = new Request(input, init);
      requests.push({
        url: request.url,
        method: request.method,
        body: await request.json(),
        hasSignal,
      });
      return Response.json({
        id: "mem_2",
        content: "Ship on Mondays",
        supersedesId: "mem_1",
      });
    }),
  });

  const updated = await api.updateMemory(
    "mem_1",
    {
      content: "Ship on Mondays",
      importance: 0.9,
      relationship: "updates",
      tags: ["release"],
    },
    { signal: new AbortController().signal },
  );

  expect(updated.id).toBe("mem_2");
  expect(updated.supersedesId).toBe("mem_1");
  expect(requests).toEqual([
    {
      url: "https://api.openmemory.test/v1/memories/mem_1",
      method: "PATCH",
      body: {
        content: "Ship on Mondays",
        importance: 0.9,
        relationship: "updates",
        tags: ["release"],
      },
      hasSignal: true,
    },
  ]);
});

test("updateMemory keeps the status, code and message of a refused write", async () => {
  const message = "Daily write limit (100) reached for free plan.";
  let calls = 0;
  const api = createOpenMemoryClient("https://api.openmemory.test", {
    retry: { maxRetries: 2, baseDelayMs: 0, maxDelayMs: 0 },
    fetch: fakeFetch(async () => {
      calls += 1;
      return calls === 1
        ? Response.json({ error: "not_found" }, { status: 404 })
        : Response.json(
            { error: "daily_write_limit_exceeded", message },
            { status: 429 },
          );
    }),
  });

  await expect(
    api.updateMemory("mem_gone", { content: "new" }),
  ).rejects.toMatchObject({ status: 404, code: "not_found" });
  await expect(
    api.updateMemory("mem_1", { content: "new" }),
  ).rejects.toMatchObject({
    status: 429,
    code: "daily_write_limit_exceeded",
    message,
  });
  // Retries are for reads: a refused write is never sent again.
  expect(calls).toBe(2);
});

test("addGraphEdgesBulk posts bulk edge array to /v1/graph/edges/bulk", async () => {
  const requests: Array<{ url: string; method: string; body?: unknown }> = [];
  const api = createOpenMemoryClient("https://api.openmemory.test", {
    tenantId: "colab-user",
    fetch: fakeFetch(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const body =
        typeof init?.body === "string" && init.body.length > 0
          ? JSON.parse(init.body)
          : undefined;
      requests.push({ url, method: init?.method ?? "GET", body });
      return Response.json(
        {
          added: [
            {
              sourceId: "mem_1",
              targetId: "mem_2",
              relationship: "relates_to",
              weight: 0.88,
              metadata: { origin: "colab_ml_latent" },
            },
          ],
          skippedMissing: 0,
        },
        { status: 201 },
      );
    }),
  });

  const result = await api.addGraphEdgesBulk([
    {
      sourceId: "mem_1",
      targetId: "mem_2",
      relationship: "relates_to",
      weight: 0.88,
      metadata: { origin: "colab_ml_latent" },
    },
  ]);

  expect(result.added).toHaveLength(1);
  expect(result.skippedMissing).toBe(0);
  expect(requests).toEqual([
    {
      url: "https://api.openmemory.test/v1/graph/edges/bulk",
      method: "POST",
      body: {
        edges: [
          {
            sourceId: "mem_1",
            targetId: "mem_2",
            relationship: "relates_to",
            weight: 0.88,
            metadata: { origin: "colab_ml_latent" },
          },
        ],
      },
    },
  ]);
});

test("reinforceMemory, createMemory, forgetMemory, and lens mutations forward AbortSignal", async () => {
  const requests: Array<{
    url: string;
    method: string;
    hasSignal: boolean;
  }> = [];
  const api = createOpenMemoryClient("https://api.openmemory.test", {
    tenantId: "sdk-user",
    fetch: fakeFetch(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      requests.push({
        url,
        method: init?.method ?? "GET",
        hasSignal: Boolean(init?.signal),
      });
      if (url.endsWith("/memories") && init?.method === "POST") {
        return Response.json({ id: "mem_1", content: "hello" }, { status: 201 });
      }
      if (url.endsWith("/feedback")) {
        return Response.json({ id: "mem_1", utilityQ: 0.72 });
      }
      if (url.endsWith("/lenses/work") && init?.method === "PUT") {
        return Response.json({ id: "work", name: "Work" });
      }
      if (url.endsWith("/lenses/work/memories")) {
        return Response.json({ lensId: "work", notFound: [] });
      }
      if (url.endsWith("/lenses/work") && init?.method === "DELETE") {
        return Response.json({ deleted: "work" });
      }
      return Response.json({ id: "mem_1", status: "forgotten" });
    }),
  });

  const controller = new AbortController();
  const opts = { signal: controller.signal };

  await api.createMemory({ content: "hello" }, opts);
  await api.reinforceMemory("mem_1", { helpful: true, weight: 0.25 }, opts);
  await api.saveLens("work", { name: "Work" }, opts);
  await api.assignLensMemories("work", { include: ["mem_1"] }, opts);
  await api.deleteLens("work", opts);
  await api.forgetMemory("mem_1", opts);

  expect(requests).toEqual([
    {
      url: "https://api.openmemory.test/v1/memories",
      method: "POST",
      hasSignal: true,
    },
    {
      url: "https://api.openmemory.test/v1/memories/mem_1/feedback",
      method: "POST",
      hasSignal: true,
    },
    {
      url: "https://api.openmemory.test/v1/lenses/work",
      method: "PUT",
      hasSignal: true,
    },
    {
      url: "https://api.openmemory.test/v1/lenses/work/memories",
      method: "POST",
      hasSignal: true,
    },
    {
      url: "https://api.openmemory.test/v1/lenses/work",
      method: "DELETE",
      hasSignal: true,
    },
    {
      url: "https://api.openmemory.test/v1/memories/mem_1",
      method: "DELETE",
      hasSignal: true,
    },
  ]);
});

test("getContext, search, and recall forward explain and tuning options", async () => {
  const bodies: Array<{ url: string; body: unknown }> = [];
  const api = createOpenMemoryClient("https://api.openmemory.test", {
    tenantId: "sdk-user",
    fetch: fakeFetch(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      bodies.push({
        url,
        body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
      });
      if (url.endsWith("/context")) {
        return Response.json({
          context: "ctx",
          memories: [],
          profile: { stable: [], current: [], summary: "", generatedAt: "" },
          asked: { limit: 5, includeProfile: true, includeHistorical: false },
        });
      }
      return Response.json([]);
    }),
  });

  const tuning = {
    hopDepth: 3,
    decayModel: "act_r" as const,
    semanticWeight: 0.6,
  };
  await api.getContext("q1", { limit: 5, explain: true, tuning });
  await api.search("q2", { limit: 4, explain: true, tuning });
  await api.recall("q3", { limit: 6, explain: true, tuning });

  expect(bodies).toEqual([
    {
      url: "https://api.openmemory.test/v1/context",
      body: {
        q: "q1",
        limit: 5,
        includeProfile: true,
        explain: true,
        tuning,
      },
    },
    {
      url: "https://api.openmemory.test/v1/search",
      body: { q: "q2", limit: 4, explain: true, tuning },
    },
    {
      url: "https://api.openmemory.test/v1/recall",
      body: { q: "q3", limit: 6, explain: true, tuning },
    },
  ]);
});

test("OpenMemoryApiError sets name and falls back when error message is blank", async () => {
  const api = createOpenMemoryClient("https://api.openmemory.test", {
    tenantId: "sdk-user",
    fetch: fakeFetch(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.endsWith("/mem_blank_msg")) {
        return Response.json(
          { error: "rate_limited", message: "   " },
          { status: 429 },
        );
      }
      if (url.endsWith("/mem_text")) {
        return new Response("<html>proxy error</html>", {
          status: 200,
          headers: { "content-type": "text/html" },
        });
      }
      return Response.json({ error: "  ", message: "" }, { status: 502 });
    }),
  });

  await expect(api.getMemory("mem_blank_msg")).rejects.toMatchObject({
    name: "OpenMemoryApiError",
    status: 429,
    code: "rate_limited",
    message: "rate_limited",
  });

  await expect(api.getMemory("mem_text")).rejects.toMatchObject({
    name: "OpenMemoryApiError",
    status: 200,
    message: "OpenMemory API returned a response that is not JSON.",
  });

  await expect(api.getMemory("mem_empty")).rejects.toMatchObject({
    name: "OpenMemoryApiError",
    status: 502,
    code: undefined,
  });

  expect(isOpenMemoryApiError(new OpenMemoryApiError("err", 500))).toBe(true);
  expect(isOpenMemoryApiError(new Error("err"))).toBe(false);
});

test("batchGetMemories and batchCreateMemories preserve order and bound concurrency", async () => {
  let inFlight = 0;
  let maxInFlight = 0;
  const api = createOpenMemoryClient("https://api.openmemory.test", {
    tenantId: "sdk-user",
    fetch: fakeFetch(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      try {
        await new Promise((resolve) => setTimeout(resolve, 10));
        if (init?.method === "POST" && url.endsWith("/v1/memories")) {
          const parsed = JSON.parse(String(init.body)) as { content: string };
          return Response.json({
            id: `created_${parsed.content}`,
            content: parsed.content,
            tags: [],
            entityIds: [],
            type: "fact",
            status: "active",
            isLatest: true,
            createdAt: "2026-06-30T00:00:00Z",
            updatedAt: "2026-06-30T00:00:00Z",
          });
        }
        const id = url.split("/").pop() ?? "";
        return Response.json({
          id,
          content: `content:${id}`,
          tags: [],
          entityIds: [],
          type: "fact",
          status: "active",
          isLatest: true,
          createdAt: "2026-06-30T00:00:00Z",
          updatedAt: "2026-06-30T00:00:00Z",
        });
      } finally {
        inFlight -= 1;
      }
    }),
  });

  const fetched = await api.batchGetMemories(
    ["m1", "m2", "m3", "m4", "m5", "m6"],
    { concurrency: 2 },
  );
  expect(fetched.map((m) => m.id)).toEqual([
    "m1",
    "m2",
    "m3",
    "m4",
    "m5",
    "m6",
  ]);
  expect(maxInFlight).toBeLessThanOrEqual(2);

  maxInFlight = 0;
  const created = await api.batchCreateMemories(
    [{ content: "a" }, { content: "b" }, { content: "c" }, { content: "d" }],
    { concurrency: 2 },
  );
  expect(created.map((m) => m.id)).toEqual([
    "created_a",
    "created_b",
    "created_c",
    "created_d",
  ]);
  expect(maxInFlight).toBeLessThanOrEqual(2);
});

test("opt-in retry retries transient GET failures with Retry-After and skips POST", async () => {
  let getAttempts = 0;
  let postAttempts = 0;
  const api = createOpenMemoryClient("https://api.openmemory.test", {
    tenantId: "sdk-user",
    retry: { maxRetries: 2, baseDelayMs: 5, maxDelayMs: 25 },
    fetch: fakeFetch(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (init?.method === "POST") {
        postAttempts += 1;
        return Response.json(
          { error: "unavailable", message: "try later" },
          { status: 503 },
        );
      }
      if (url.endsWith("/mem_flaky")) {
        getAttempts += 1;
        if (getAttempts === 1) {
          return new Response(JSON.stringify({ error: "rate_limited" }), {
            status: 429,
            headers: {
              "content-type": "application/json",
              "retry-after": "0",
            },
          });
        }
        if (getAttempts === 2) {
          return Response.json({ error: "bad_gateway" }, { status: 502 });
        }
        return Response.json({
          id: "mem_flaky",
          content: "recovered",
          tags: [],
          entityIds: [],
          type: "fact",
          status: "active",
          isLatest: true,
          createdAt: "2026-06-30T00:00:00Z",
          updatedAt: "2026-06-30T00:00:00Z",
        });
      }
      return Response.json({ error: "not_found" }, { status: 404 });
    }),
  });

  const memory = await api.getMemory("mem_flaky");
  expect(memory.content).toBe("recovered");
  expect(getAttempts).toBe(3);

  // Non-idempotent POST must never be retried automatically.
  await expect(api.createMemory({ content: "once" })).rejects.toMatchObject({
    status: 503,
  });
  expect(postAttempts).toBe(1);
});
