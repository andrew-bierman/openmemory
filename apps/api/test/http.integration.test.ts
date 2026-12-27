import { appendFile, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { isLocalDevelopmentRequest, resolveTenant } from "../src/auth";
import {
  expectOk,
  getCookieHeader,
  getJson,
  getRedirectUrl,
  pkceChallenge,
  repoRoot,
  sleep,
  startWorker,
  type WorkerProcess,
} from "./support/local-worker";

const workers: WorkerProcess[] = [];

afterEach(async () => {
  await Promise.all(workers.splice(0).map((worker) => worker.stop()));
});

test("worker API isolates tenants and supports memory recall plus graph edges", async () => {
  const worker = await startWorker();
  workers.push(worker);

  const tenantA = `tenant-a-${crypto.randomUUID()}`;
  const tenantB = `tenant-b-${crypto.randomUUID()}`;

  const health = await worker.fetch("/health");
  expect(health.status).toBe(200);
  expect(await health.json()).toMatchObject({
    ok: true,
    service: "openmemory-api",
  });
  expect(health.headers.get("x-openmemory-request-id")).toMatch(
    /^[\da-f-]{36}$/,
  );
  expect(health.headers.get("x-ratelimit-limit")).toBeTruthy();

  const oauthMetadata = await getJson<OAuthMetadataResponse>(
    await worker.fetch("/.well-known/oauth-authorization-server"),
  );
  expect(oauthMetadata.authorization_endpoint).toContain(
    "/api/auth/oauth2/authorize",
  );
  expect(oauthMetadata.registration_endpoint).toContain(
    "/api/auth/oauth2/register",
  );
  expect(oauthMetadata.scopes_supported).toContain("memory:read");
  const issuerOAuthMetadata = await getJson<OAuthMetadataResponse>(
    await worker.fetch("/.well-known/oauth-authorization-server/api/auth"),
  );
  expect(issuerOAuthMetadata.issuer).toContain("/api/auth");
  expect(issuerOAuthMetadata.authorization_endpoint).toBe(
    oauthMetadata.authorization_endpoint,
  );
  const protectedResourceMetadata =
    await getJson<ProtectedResourceMetadataResponse>(
      await worker.fetch("/.well-known/oauth-protected-resource/mcp"),
    );
  expect(protectedResourceMetadata.resource).toContain("/mcp");
  expect(protectedResourceMetadata.authorization_servers).toContain(
    `${worker.baseUrl}/api/auth`,
  );
  expect(protectedResourceMetadata.scopes_supported).toContain("memory:write");
  expect(protectedResourceMetadata.bearer_methods_supported).toContain(
    "header",
  );

  const oauthClient = await getJson<OAuthClientResponse>(
    await worker.fetch("/api/auth/oauth2/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_name: "OpenMemory MCP Smoke",
        redirect_uris: ["http://127.0.0.1/callback"],
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        scope: "openid profile memory:read memory:write",
      }),
    }),
  );
  expect(oauthClient.client_id).toBeTruthy();
  expect(oauthClient.token_endpoint_auth_method).toBe("none");

  // Browser-based MCP clients register and exchange codes from their own origin.
  const browserPreflight = await worker.fetch("/api/auth/oauth2/register", {
    method: "OPTIONS",
    headers: {
      origin: "https://claude.ai",
      "access-control-request-method": "POST",
      "access-control-request-headers": "content-type",
    },
  });
  expect(browserPreflight.status).toBe(204);
  expect(browserPreflight.headers.get("access-control-allow-origin")).toBe("*");
  expect(
    browserPreflight.headers.get("access-control-allow-credentials"),
  ).toBeNull();
  const sessionPreflight = await worker.fetch("/api/auth/get-session", {
    method: "OPTIONS",
    headers: {
      origin: "https://claude.ai",
      "access-control-request-method": "GET",
    },
  });
  expect(
    sessionPreflight.headers.get("access-control-allow-origin"),
  ).toBeNull();

  const unauthorized = await worker.fetch("/v1/memories");
  expect(unauthorized.status).toBe(401);
  expect(await unauthorized.json()).toMatchObject({
    error: "missing_tenant",
  });

  const invalidCreate = await worker.fetch("/v1/memories", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-openmemory-user-id": tenantA,
    },
    body: JSON.stringify({ content: "" }),
  });
  expect(invalidCreate.status).toBeGreaterThanOrEqual(400);

  const memoryA = await createMemory(worker, tenantA, {
    content: "OpenMemory stores graph memory in Durable Object SQLite.",
    tags: ["architecture"],
    metadata: { sourceId: "doc-1" },
  });
  const memoryB = await createMemory(worker, tenantA, {
    content: "Vectorize supplies semantic candidates for recall.",
    tags: ["retrieval"],
  });

  const listA = await getJson<MemoryResponse[]>(
    await worker.fetch("/v1/memories", {
      headers: tenantHeaders(tenantA),
    }),
  );
  expect(listA.map((memory) => memory.id)).toContain(memoryA.id);
  expect(listA.map((memory) => memory.id)).toContain(memoryB.id);

  const listB = await getJson<MemoryResponse[]>(
    await worker.fetch("/v1/memories", {
      headers: tenantHeaders(tenantB),
    }),
  );
  expect(listB).toEqual([]);

  const crossTenantRead = await worker.fetch(`/v1/memories/${memoryA.id}`, {
    headers: tenantHeaders(tenantB),
  });
  expect(crossTenantRead.status).toBe(404);

  const searchResults = await getJson<SearchResponse[]>(
    await worker.fetch("/v1/search", {
      method: "POST",
      headers: {
        ...tenantHeaders(tenantA),
        "content-type": "application/json",
      },
      body: JSON.stringify({
        q: "durable sqlite graph",
        limit: 5,
      }),
    }),
  );
  expect(searchResults[0]).toMatchObject({
    id: memoryA.id,
    reason: "keyword",
  });

  const filteredSearch = await getJson<SearchResponse[]>(
    await worker.fetch("/v1/search", {
      method: "POST",
      headers: {
        ...tenantHeaders(tenantA),
        "content-type": "application/json",
      },
      body: JSON.stringify({
        q: "durable sqlite graph",
        tags: ["retrieval"],
      }),
    }),
  );
  expect(filteredSearch).toEqual([]);

  const defaultWeightedEdge = await addEdge(worker, tenantA, {
    sourceId: memoryB.id,
    targetId: memoryA.id,
    relationship: "supports",
    metadata: { reason: "retrieval depends on canonical storage" },
  });
  expect(defaultWeightedEdge.weight).toBe(0.72);
  await addEdge(worker, tenantA, {
    sourceId: memoryB.id,
    targetId: memoryA.id,
    relationship: "supports",
    weight: 0.8,
    metadata: { reason: "idempotent replacement" },
  });
  const invalidEdge = await worker.fetch("/v1/graph/edges", {
    method: "POST",
    headers: {
      ...tenantHeaders(tenantA),
      "content-type": "application/json",
    },
    body: JSON.stringify({
      sourceId: memoryB.id,
      targetId: memoryA.id,
      relationship: "maybe_related",
    }),
  });
  expect(invalidEdge.status).toBe(422);
  expect(await invalidEdge.json()).toMatchObject({
    error: "invalid_graph_edge",
  });

  const selfLoop = await worker.fetch("/v1/graph/edges", {
    method: "POST",
    headers: {
      ...tenantHeaders(tenantA),
      "content-type": "application/json",
    },
    body: JSON.stringify({
      sourceId: memoryB.id,
      targetId: memoryB.id,
      relationship: "supports",
    }),
  });
  expect(selfLoop.status).toBe(422);
  expect(await selfLoop.json()).toMatchObject({
    error: "invalid_graph_edge",
  });

  const emptyWindow = await worker.fetch("/v1/graph/edges", {
    method: "POST",
    headers: {
      ...tenantHeaders(tenantA),
      "content-type": "application/json",
    },
    body: JSON.stringify({
      sourceId: memoryB.id,
      targetId: memoryA.id,
      relationship: "supports",
      validFrom: "2026-02-01T00:00:00.000Z",
      validUntil: "2026-01-01T00:00:00.000Z",
    }),
  });
  expect(emptyWindow.status).toBe(422);
  expect(await emptyWindow.json()).toMatchObject({
    error: "invalid_graph_edge",
  });

  const relationshipCatalog = await getJson<GraphRelationshipResponse[]>(
    await worker.fetch("/v1/graph/relationships", {
      headers: tenantHeaders(tenantA),
    }),
  );
  expect(relationshipCatalog).toContainEqual(
    expect.objectContaining({
      relationship: "supports",
      category: "causal",
      defaultWeight: 0.72,
    }),
  );

  const neighbors = await getJson<EdgeResponse[]>(
    await worker.fetch(`/v1/graph/${memoryA.id}/neighbors`, {
      headers: tenantHeaders(tenantA),
    }),
  );
  const matchingEdges = neighbors.filter(
    (edge) =>
      edge.sourceId === memoryB.id &&
      edge.targetId === memoryA.id &&
      edge.relationship === "supports",
  );
  expect(matchingEdges).toHaveLength(1);
  expect(matchingEdges[0]?.weight).toBe(0.8);
  const graphExportPayload = {
    version: 1,
    exportedAt: new Date().toISOString(),
    memories: [memoryA, memoryB],
    edges: [matchingEdges[0]],
  };
  expect(matchingEdges[0]?.metadata).toMatchObject({
    relationshipCategory: "causal",
    relationshipDirection: "forward",
  });

  const stats = await getJson<GraphStatsResponse>(
    await worker.fetch("/v1/graph/stats", {
      headers: tenantHeaders(tenantA),
    }),
  );
  expect(stats.relationshipDistribution).toContainEqual(
    expect.objectContaining({
      relationship: "supports",
      category: "causal",
      count: 1,
    }),
  );
  expect(stats.graphDensity).toBeGreaterThan(0);

  const readiness = await getJson<ReadinessResponse>(
    await worker.fetch("/v1/readiness", {
      headers: tenantHeaders(tenantA),
    }),
  );
  expect(readiness).toMatchObject({
    service: "openmemory-api",
    tenant: {
      id: tenantA,
      source: "local-header",
      localDevelopment: true,
    },
    graph: {
      activeMemories: 2,
      totalEdges: 1,
    },
    relationships: {
      catalogSize: expect.any(Number),
    },
    bindings: {
      durableObjects: true,
    },
    auth: {
      mode: "local-development-header",
    },
    mcp: {
      endpoint: `${worker.baseUrl}/mcp`,
    },
    rerank: {
      configured: false,
      workersAiConfigured: false,
      timeoutMs: 900,
      status: "disabled",
    },
  });
  expect(readiness.relationships.catalogSize).toBeGreaterThan(8);
  expect(readiness.rateLimit.limitPerMinute).toBeGreaterThan(0);
  expect(JSON.stringify(readiness)).not.toContain("test-secret");

  const exported = await getJson<GraphExportResponse>(
    await worker.fetch("/v1/exports", {
      method: "POST",
      headers: tenantHeaders(tenantA),
    }),
  );
  expect(exported.key).toContain(`${tenantA}/exports/`);
  expect(exported.memoryCount).toBe(2);
  expect(exported.edgeCount).toBeGreaterThanOrEqual(1);
  expect(exported.bytes).toBeGreaterThan(500);

  const replacePreviewPayload = {
    ...graphExportPayload,
    memories: [memoryA],
    edges: [],
  };
  const replacePreview = await getJson<GraphImportPreviewResponse>(
    await worker.fetch("/v1/imports/preview", {
      method: "POST",
      headers: {
        ...tenantHeaders(tenantA),
        "content-type": "application/json",
      },
      body: JSON.stringify({
        confirmTenantId: tenantA,
        mode: "replace",
        export: replacePreviewPayload,
      }),
    }),
  );
  expect(replacePreview).toMatchObject({
    tenantId: tenantA,
    mode: "replace",
    version: 1,
    incoming: {
      memories: 1,
      edges: 0,
    },
    existing: {
      memories: 2,
      edges: 1,
    },
    impact: {
      memoriesImported: 1,
      memoriesSkipped: 0,
      edgesImported: 0,
      wouldDelete: {
        memories: 2,
        edges: 1,
      },
      wouldReplace: true,
    },
  });
  expect(replacePreview.candidates.newMemoryIds).toEqual([]);
  const afterReplacePreviewStats = await getJson<GraphStatsResponse>(
    await worker.fetch("/v1/graph/stats", {
      headers: tenantHeaders(tenantA),
    }),
  );
  expect(afterReplacePreviewStats).toMatchObject({
    activeMemories: 2,
    totalMemories: 2,
    totalEdges: 1,
  });

  const tenantBExport = await getJson<GraphExportResponse>(
    await worker.fetch("/v1/exports", {
      method: "POST",
      headers: tenantHeaders(tenantB),
    }),
  );
  expect(tenantBExport.key).toContain(`${tenantB}/exports/`);

  const updatedMemoryB = await getJson<MemoryResponse>(
    await worker.fetch(`/v1/memories/${memoryB.id}`, {
      method: "PATCH",
      headers: {
        ...tenantHeaders(tenantA),
        "content-type": "application/json",
      },
      body: JSON.stringify({
        content: "Vectorize repair removes superseded semantic candidates.",
        relationship: "updates",
        tags: ["retrieval"],
      }),
    }),
  );
  expect(updatedMemoryB.id).not.toBe(memoryB.id);

  const repair = await getJson<IndexRepairResponse>(
    await worker.fetch("/v1/index/repair", {
      method: "POST",
      headers: tenantHeaders(tenantA),
    }),
  );
  expect(repair).toMatchObject({
    attempted: 2,
    expectedVectors: 2,
    failed: 0,
    indexed: 0,
    purgeableMemories: 1,
    skipped: 2,
    semanticIndex: {
      expectedVectors: 2,
      staleVectorCandidates: 1,
      status: "unconfigured",
    },
    staleVectors: {
      attempted: 1,
      vectorizeConfigured: false,
    },
    tenantId: tenantA,
    vectorizeConfigured: false,
  });

  const mismatchPurge = await worker.fetch("/v1/tenant", {
    method: "DELETE",
    headers: {
      ...tenantHeaders(tenantA),
      "content-type": "application/json",
    },
    body: JSON.stringify({ confirmTenantId: tenantB }),
  });
  expect(mismatchPurge.status).toBe(409);
  expect(await mismatchPurge.json()).toMatchObject({
    error: "tenant_confirmation_mismatch",
  });

  const untouchedTenantMemory = await createMemory(worker, tenantB, {
    content: "Tenant B memory survives Tenant A purge.",
    tags: ["isolation"],
  });
  const purge = await getJson<TenantPurgeResponse>(
    await worker.fetch("/v1/tenant", {
      method: "DELETE",
      headers: {
        ...tenantHeaders(tenantA),
        "content-type": "application/json",
      },
      body: JSON.stringify({ confirmTenantId: tenantA }),
    }),
  );
  expect(purge).toMatchObject({
    tenantId: tenantA,
    memoriesDeleted: 3,
    edgesDeleted: 2,
    vectorIndex: {
      attempted: 3,
    },
    exports: {
      prefix: `${tenantA}/exports/`,
      attempted: 1,
      deleted: 1,
      failed: 0,
    },
  });
  expect(typeof purge.vectorIndex.vectorizeConfigured).toBe("boolean");
  expect(typeof purge.exports.r2Configured).toBe("boolean");

  const purgedList = await getJson<MemoryResponse[]>(
    await worker.fetch("/v1/memories", {
      headers: tenantHeaders(tenantA),
    }),
  );
  expect(purgedList).toEqual([]);
  const purgedStats = await getJson<GraphStatsResponse>(
    await worker.fetch("/v1/graph/stats", {
      headers: tenantHeaders(tenantA),
    }),
  );
  expect(purgedStats).toMatchObject({
    activeMemories: 0,
    totalMemories: 0,
    totalEdges: 0,
    entityCount: 0,
    tagCount: 0,
  });
  const mismatchedPreview = await worker.fetch("/v1/imports/preview", {
    method: "POST",
    headers: {
      ...tenantHeaders(tenantA),
      "content-type": "application/json",
    },
    body: JSON.stringify({
      confirmTenantId: tenantB,
      mode: "replace",
      export: graphExportPayload,
    }),
  });
  expect(mismatchedPreview.status).toBe(409);
  expect(await mismatchedPreview.json()).toMatchObject({
    error: "tenant_confirmation_mismatch",
  });
  const mismatchedImport = await worker.fetch("/v1/imports", {
    method: "POST",
    headers: {
      ...tenantHeaders(tenantA),
      "content-type": "application/json",
    },
    body: JSON.stringify({
      confirmTenantId: tenantB,
      mode: "replace",
      export: graphExportPayload,
    }),
  });
  expect(mismatchedImport.status).toBe(409);
  expect(await mismatchedImport.json()).toMatchObject({
    error: "tenant_confirmation_mismatch",
  });
  const invalidImport = await worker.fetch("/v1/imports", {
    method: "POST",
    headers: {
      ...tenantHeaders(tenantA),
      "content-type": "application/json",
    },
    body: JSON.stringify({
      confirmTenantId: tenantA,
      mode: "replace",
      export: { version: 1, exportedAt: new Date().toISOString() },
    }),
  });
  expect(invalidImport.status).toBe(400);
  expect(await invalidImport.json()).toMatchObject({
    error: "invalid_graph_export",
  });
  const invalidPreview = await worker.fetch("/v1/imports/preview", {
    method: "POST",
    headers: {
      ...tenantHeaders(tenantA),
      "content-type": "application/json",
    },
    body: JSON.stringify({
      confirmTenantId: tenantA,
      mode: "replace",
      export: { version: 1, exportedAt: new Date().toISOString() },
    }),
  });
  expect(invalidPreview.status).toBe(400);
  expect(await invalidPreview.json()).toMatchObject({
    error: "invalid_graph_export",
  });
  const danglingPreview = await worker.fetch("/v1/imports/preview", {
    method: "POST",
    headers: {
      ...tenantHeaders(tenantA),
      "content-type": "application/json",
    },
    body: JSON.stringify({
      confirmTenantId: tenantA,
      mode: "merge",
      export: {
        ...graphExportPayload,
        edges: [
          {
            ...matchingEdges[0],
            sourceId: memoryA.id,
            targetId: "missing-memory",
          },
        ],
      },
    }),
  });
  expect(danglingPreview.status).toBe(400);
  expect(await danglingPreview.json()).toMatchObject({
    error: "graph_import_failed",
    message: "graph_export_contains_dangling_edges",
  });
  const danglingMerge = await worker.fetch("/v1/imports", {
    method: "POST",
    headers: {
      ...tenantHeaders(tenantA),
      "content-type": "application/json",
    },
    body: JSON.stringify({
      confirmTenantId: tenantA,
      mode: "merge",
      export: {
        ...graphExportPayload,
        edges: [
          {
            ...matchingEdges[0],
            sourceId: memoryA.id,
            targetId: "missing-memory",
          },
        ],
      },
    }),
  });
  expect(danglingMerge.status).toBe(400);
  expect(await danglingMerge.json()).toMatchObject({
    error: "graph_import_failed",
    message: "graph_export_contains_dangling_edges",
  });
  const restored = await getJson<GraphImportResponse>(
    await worker.fetch("/v1/imports", {
      method: "POST",
      headers: {
        ...tenantHeaders(tenantA),
        "content-type": "application/json",
      },
      body: JSON.stringify({
        confirmTenantId: tenantA,
        mode: "replace",
        export: graphExportPayload,
      }),
    }),
  );
  expect(restored).toMatchObject({
    tenantId: tenantA,
    mode: "replace",
    version: 1,
    memoriesImported: 2,
    edgesImported: 1,
    activeMemoriesIndexed: 2,
    replaced: {
      memoriesDeleted: 0,
      edgesDeleted: 0,
      vectorIndex: {
        attempted: 0,
      },
    },
  });
  const restoredList = await getJson<MemoryResponse[]>(
    await worker.fetch("/v1/memories", {
      headers: tenantHeaders(tenantA),
    }),
  );
  expect(restoredList.map((memory) => memory.id).sort()).toEqual(
    [memoryA.id, memoryB.id].sort(),
  );
  const restoredNeighbors = await getJson<EdgeResponse[]>(
    await worker.fetch(`/v1/graph/${memoryA.id}/neighbors`, {
      headers: tenantHeaders(tenantA),
    }),
  );
  expect(restoredNeighbors).toContainEqual(
    expect.objectContaining({
      sourceId: memoryB.id,
      targetId: memoryA.id,
      relationship: "supports",
      weight: 0.8,
    }),
  );
  const mergedMemory = {
    ...memoryA,
    id: `mem_merge_${crypto.randomUUID().replace(/-/g, "")}`,
    content: "Merged graph imports should preserve existing memories.",
    tags: ["merge"],
    metadata: { merged: true },
    entityIds: ["merged-graph"],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  const changedMemoryA = {
    ...memoryA,
    content: "Memory A was intentionally overwritten during graph restore.",
    tags: ["restored", "overwrite"],
    metadata: { restored: true },
    entityIds: ["restored-memory-a"],
    updatedAt: new Date().toISOString(),
  };
  const mergePayload = {
    version: 1,
    exportedAt: new Date().toISOString(),
    memories: [changedMemoryA, mergedMemory],
    edges: [
      {
        ...matchingEdges[0],
        sourceId: mergedMemory.id,
        targetId: memoryA.id,
        relationship: "extends",
        weight: 0.7,
      },
    ],
  };
  const mergePreview = await getJson<GraphImportPreviewResponse>(
    await worker.fetch("/v1/imports/preview", {
      method: "POST",
      headers: {
        ...tenantHeaders(tenantA),
        "content-type": "application/json",
      },
      body: JSON.stringify({
        confirmTenantId: tenantA,
        mode: "merge",
        export: mergePayload,
      }),
    }),
  );
  expect(mergePreview).toMatchObject({
    tenantId: tenantA,
    mode: "merge",
    conflictPolicy: "skip",
    version: 1,
    incoming: {
      memories: 2,
      edges: 1,
    },
    existing: {
      memories: 2,
      edges: 1,
    },
    impact: {
      memoriesImported: 1,
      memoriesSkipped: 1,
      memoriesOverwritten: 0,
      edgesImported: 1,
      wouldDelete: {
        memories: 0,
        edges: 0,
      },
      wouldReplace: false,
    },
    conflicts: {
      duplicateMemoryIds: [memoryA.id],
      duplicateMemoryIdsTruncated: false,
      changedMemoryIds: [memoryA.id],
      changedMemoryIdsTruncated: false,
      unchangedMemoryIds: [],
      unchangedMemoryIdsTruncated: false,
      fieldConflicts: [
        {
          id: memoryA.id,
          fields: ["content", "tags", "metadata", "entityIds"],
        },
      ],
      fieldConflictsTruncated: false,
    },
    candidates: {
      newMemoryIds: [mergedMemory.id],
      newMemoryIdsTruncated: false,
    },
  });
  const merged = await getJson<GraphImportResponse>(
    await worker.fetch("/v1/imports", {
      method: "POST",
      headers: {
        ...tenantHeaders(tenantA),
        "content-type": "application/json",
      },
      body: JSON.stringify({
        confirmTenantId: tenantA,
        mode: "merge",
        export: mergePayload,
      }),
    }),
  );
  expect(merged).toMatchObject({
    tenantId: tenantA,
    mode: "merge",
    version: 1,
    memoriesImported: 1,
    memoriesSkipped: 1,
    memoriesOverwritten: 0,
    edgesImported: 1,
    activeMemoriesIndexed: 1,
    merged: {
      memoriesSkipped: 1,
      memoriesOverwritten: 0,
    },
  });
  const mergedList = await getJson<MemoryResponse[]>(
    await worker.fetch("/v1/memories", {
      headers: tenantHeaders(tenantA),
    }),
  );
  expect(mergedList.map((memory) => memory.id).sort()).toEqual(
    [memoryA.id, memoryB.id, mergedMemory.id].sort(),
  );
  const skippedDuplicate = await getJson<MemoryResponse>(
    await worker.fetch(`/v1/memories/${memoryA.id}`, {
      headers: tenantHeaders(tenantA),
    }),
  );
  expect(skippedDuplicate.content).toBe(memoryA.content);
  expect(skippedDuplicate.tags).toEqual(memoryA.tags);
  const mergedNeighbors = await getJson<EdgeResponse[]>(
    await worker.fetch(`/v1/graph/${memoryA.id}/neighbors`, {
      headers: tenantHeaders(tenantA),
    }),
  );
  expect(mergedNeighbors).toContainEqual(
    expect.objectContaining({
      sourceId: mergedMemory.id,
      targetId: memoryA.id,
      relationship: "extends",
      weight: 0.7,
    }),
  );
  const overwritePreview = await getJson<GraphImportPreviewResponse>(
    await worker.fetch("/v1/imports/preview", {
      method: "POST",
      headers: {
        ...tenantHeaders(tenantA),
        "content-type": "application/json",
      },
      body: JSON.stringify({
        confirmTenantId: tenantA,
        mode: "merge",
        conflictPolicy: "overwrite",
        export: {
          version: 1,
          exportedAt: new Date().toISOString(),
          memories: [changedMemoryA],
          edges: [],
        },
      }),
    }),
  );
  expect(overwritePreview).toMatchObject({
    tenantId: tenantA,
    mode: "merge",
    conflictPolicy: "overwrite",
    impact: {
      memoriesImported: 0,
      memoriesSkipped: 0,
      memoriesOverwritten: 1,
      edgesImported: 0,
    },
    conflicts: {
      changedMemoryIds: [memoryA.id],
    },
  });
  const overwritten = await getJson<GraphImportResponse>(
    await worker.fetch("/v1/imports", {
      method: "POST",
      headers: {
        ...tenantHeaders(tenantA),
        "content-type": "application/json",
      },
      body: JSON.stringify({
        confirmTenantId: tenantA,
        mode: "merge",
        conflictPolicy: "overwrite",
        export: {
          version: 1,
          exportedAt: new Date().toISOString(),
          memories: [changedMemoryA],
          edges: [],
        },
      }),
    }),
  );
  expect(overwritten).toMatchObject({
    tenantId: tenantA,
    mode: "merge",
    memoriesImported: 0,
    memoriesSkipped: 0,
    memoriesOverwritten: 1,
    edgesImported: 0,
    activeMemoriesIndexed: 1,
    merged: {
      memoriesSkipped: 0,
      memoriesOverwritten: 1,
    },
  });
  const overwrittenMemory = await getJson<MemoryResponse>(
    await worker.fetch(`/v1/memories/${memoryA.id}`, {
      headers: tenantHeaders(tenantA),
    }),
  );
  expect(overwrittenMemory).toMatchObject({
    id: memoryA.id,
    content: changedMemoryA.content,
    tags: changedMemoryA.tags,
    metadata: changedMemoryA.metadata,
    entityIds: changedMemoryA.entityIds,
  });

  const semanticMergeMemoryA = {
    ...changedMemoryA,
    content:
      "Memory A imported from another graph adds semantic restore context.",
    tags: ["semantic", "overwrite"],
    metadata: { semantic: true, importedPriority: "high" },
    entityIds: ["restored-memory-a", "semantic-restore"],
    confidence: 0.95,
    importance: 0.9,
    updatedAt: new Date().toISOString(),
  };
  const semanticMergePreview = await getJson<GraphImportPreviewResponse>(
    await worker.fetch("/v1/imports/preview", {
      method: "POST",
      headers: {
        ...tenantHeaders(tenantA),
        "content-type": "application/json",
      },
      body: JSON.stringify({
        confirmTenantId: tenantA,
        mode: "merge",
        conflictPolicy: "semantic_merge",
        export: {
          version: 1,
          exportedAt: new Date().toISOString(),
          memories: [semanticMergeMemoryA],
          edges: [],
        },
      }),
    }),
  );
  expect(semanticMergePreview).toMatchObject({
    tenantId: tenantA,
    mode: "merge",
    conflictPolicy: "semantic_merge",
    impact: {
      memoriesImported: 0,
      memoriesSkipped: 0,
      memoriesOverwritten: 0,
      memoriesMerged: 1,
      edgesImported: 0,
    },
    conflicts: {
      changedMemoryIds: [memoryA.id],
    },
  });
  const semanticMerged = await getJson<GraphImportResponse>(
    await worker.fetch("/v1/imports", {
      method: "POST",
      headers: {
        ...tenantHeaders(tenantA),
        "content-type": "application/json",
      },
      body: JSON.stringify({
        confirmTenantId: tenantA,
        mode: "merge",
        conflictPolicy: "semantic_merge",
        export: {
          version: 1,
          exportedAt: new Date().toISOString(),
          memories: [semanticMergeMemoryA],
          edges: [],
        },
      }),
    }),
  );
  expect(semanticMerged).toMatchObject({
    tenantId: tenantA,
    mode: "merge",
    memoriesImported: 0,
    memoriesSkipped: 0,
    memoriesOverwritten: 0,
    memoriesMerged: 1,
    edgesImported: 0,
    activeMemoriesIndexed: 1,
    merged: {
      memoriesSkipped: 0,
      memoriesOverwritten: 0,
      memoriesMerged: 1,
    },
  });
  const semanticallyMergedMemory = await getJson<MemoryResponse>(
    await worker.fetch(`/v1/memories/${memoryA.id}`, {
      headers: tenantHeaders(tenantA),
    }),
  );
  expect(semanticallyMergedMemory.content).toContain(changedMemoryA.content);
  expect(semanticallyMergedMemory.content).toContain(
    semanticMergeMemoryA.content,
  );
  expect(semanticallyMergedMemory.tags).toEqual([
    "restored",
    "overwrite",
    "semantic",
  ]);
  expect(semanticallyMergedMemory.entityIds).toEqual([
    "restored-memory-a",
    "semantic-restore",
  ]);
  expect(semanticallyMergedMemory.metadata).toMatchObject({
    restored: true,
    semantic: true,
    importedPriority: "high",
    openmemoryImportMerge: {
      strategy: "semantic_merge",
      incomingSource: semanticMergeMemoryA.source,
    },
  });
  const tenantBListAfterPurge = await getJson<MemoryResponse[]>(
    await worker.fetch("/v1/memories", {
      headers: tenantHeaders(tenantB),
    }),
  );
  expect(tenantBListAfterPurge.map((memory) => memory.id)).toContain(
    untouchedTenantMemory.id,
  );
}, 45_000);

test("worker API moves memories between tenants through a Gemini archive", async () => {
  const worker = await startWorker();
  workers.push(worker);

  const source = `tenant-gemini-source-${crypto.randomUUID()}`;
  const target = `tenant-gemini-target-${crypto.randomUUID()}`;
  const name = await createMemory(worker, source, {
    content: "The user's name is Ada.",
    type: "profile",
    tags: ["identity"],
    metadata: { origin: "onboarding" },
  });
  const coffee = await createMemory(worker, source, {
    content: "Prefers dark roast coffee.",
    type: "preference",
    tags: ["coffee"],
  });

  const exported = await getJson<
    GraphExportResponse & { archive: string; text: string; profile: string }
  >(
    await worker.fetch("/v1/exports?profile=gemini", {
      method: "POST",
      headers: tenantHeaders(source),
    }),
  );
  expect(exported).toMatchObject({
    profile: "gemini",
    memoryCount: 2,
    edgeCount: 0,
  });
  expect(exported.key).toContain(`${source}/exports/`);
  expect(exported.key).toMatch(/-gemini\.zip$/);
  expect(exported.text).toContain(coffee.content);

  const importRequest = {
    method: "POST",
    headers: {
      ...tenantHeaders(target),
      "content-type": "application/json",
    },
    body: JSON.stringify({
      profile: "gemini",
      confirmTenantId: target,
      mode: "merge",
      export: { archive: exported.archive },
    }),
  };
  const preview = await getJson<GraphImportPreviewResponse>(
    await worker.fetch("/v1/imports/preview", importRequest),
  );
  expect(preview).toMatchObject({
    tenantId: target,
    mode: "merge",
    impact: { memoriesImported: 2, memoriesSkipped: 0 },
    gemini: { origin: "sidecar", parsed: 2, duplicates: 0 },
  });
  const statsAfterPreview = await getJson<GraphStatsResponse>(
    await worker.fetch("/v1/graph/stats", { headers: tenantHeaders(target) }),
  );
  expect(statsAfterPreview.totalMemories).toBe(0);

  const imported = await getJson<GraphImportResponse>(
    await worker.fetch("/v1/imports", importRequest),
  );
  expect(imported).toMatchObject({
    tenantId: target,
    mode: "merge",
    memoriesImported: 2,
    memoriesSkipped: 0,
    gemini: { origin: "sidecar", parsed: 2, duplicates: 0 },
  });
  for (const memory of [name, coffee]) {
    const restored = await getJson<MemoryResponse>(
      await worker.fetch(`/v1/memories/${memory.id}`, {
        headers: tenantHeaders(target),
      }),
    );
    expect(restored).toMatchObject({
      id: memory.id,
      content: memory.content,
      type: memory.type,
      tags: memory.tags,
      metadata: memory.metadata,
    });
  }

  const repeated = await getJson<GraphImportResponse>(
    await worker.fetch("/v1/imports", importRequest),
  );
  expect(repeated).toMatchObject({ memoriesImported: 0, memoriesSkipped: 2 });
  const finalStats = await getJson<GraphStatsResponse>(
    await worker.fetch("/v1/graph/stats", { headers: tenantHeaders(target) }),
  );
  expect(finalStats.totalMemories).toBe(2);
}, 45_000);

test("worker API supports memory lifecycle, profile context, MCP, and dashboard", async () => {
  const worker = await startWorker();
  workers.push(worker);

  const tenant = `tenant-alpha-${crypto.randomUUID()}`;
  const original = await createMemory(worker, tenant, {
    content: "Alex works at Google on search infrastructure.",
    tags: ["people", "work"],
    type: "fact",
    importance: 0.9,
  });

  const updated = await getJson<MemoryResponse>(
    await worker.fetch(`/v1/memories/${original.id}`, {
      method: "PATCH",
      headers: {
        ...tenantHeaders(tenant),
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        content: "Alex works at Stripe on payments infrastructure.",
        relationship: "updates",
        tags: ["people", "work"],
        importance: 0.95,
      }),
    }),
  );
  expect(updated.id).not.toBe(original.id);
  expect(updated.supersedesId).toBe(original.id);

  const currentSearch = await search(worker, tenant, {
    q: "where does Alex work",
  });
  expect(currentSearch.map((memory) => memory.id)).toContain(updated.id);
  expect(currentSearch.map((memory) => memory.id)).not.toContain(original.id);

  const historicalSearch = await search(worker, tenant, {
    q: "Google Alex",
    includeHistorical: true,
  });
  expect(historicalSearch.map((memory) => memory.id)).toContain(original.id);
  expect(
    historicalSearch.find((memory) => memory.id === original.id)?.status,
  ).toBe("superseded");

  const neighbors = await getJson<EdgeResponse[]>(
    await worker.fetch(`/v1/graph/${original.id}/neighbors`, {
      headers: tenantHeaders(tenant),
    }),
  );
  expect(neighbors).toContainEqual(
    expect.objectContaining({
      sourceId: updated.id,
      targetId: original.id,
      relationship: "updates",
    }),
  );

  const profile = await getJson<ProfileResponse>(
    await worker.fetch("/v1/profile", {
      headers: tenantHeaders(tenant),
    }),
  );
  expect(profile.summary).toContain("Stripe");
  expect(profile.summary).not.toContain("Google");

  const context = await getJson<ContextResponse>(
    await worker.fetch("/v1/context", {
      method: "POST",
      headers: {
        ...tenantHeaders(tenant),
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ q: "Alex payments", limit: 5 }),
    }),
  );
  expect(context.context).toContain("Profile");
  expect(context.context).toContain("Stripe");

  const forgotten = await getJson<MemoryResponse>(
    await worker.fetch(`/v1/memories/${updated.id}`, {
      method: "DELETE",
      headers: {
        ...tenantHeaders(tenant),
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
      },
      body: JSON.stringify({ reason: "test cleanup" }),
    }),
  );
  expect(forgotten.status).toBe("forgotten");

  const afterForget = await search(worker, tenant, {
    q: "Stripe Alex",
  });
  expect(afterForget.map((memory) => memory.id)).not.toContain(updated.id);

  const mcpTools = await getJson<JsonRpcResponse>(
    await worker.fetch("/mcp", {
      method: "POST",
      headers: {
        ...tenantHeaders(tenant),
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 0,
        method: "tools/list",
      }),
    }),
  );
  expect(JSON.stringify(mcpTools.result)).toContain("remember");
  expect(JSON.stringify(mcpTools.result)).toContain("recall");

  const mcpRemember = await getJson<JsonRpcResponse>(
    await worker.fetch("/mcp", {
      method: "POST",
      headers: {
        ...tenantHeaders(tenant),
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "remember",
          arguments: {
            content: "The OpenMemory UI is served by the Worker.",
            tags: ["ui"],
          },
        },
      }),
    }),
  );
  expect(JSON.stringify(mcpRemember.result)).toContain("Stored");

  const mcpRecall = await getJson<JsonRpcResponse>(
    await worker.fetch("/mcp", {
      method: "POST",
      headers: {
        ...tenantHeaders(tenant),
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "recall",
          arguments: { query: "Worker UI" },
        },
      }),
    }),
  );
  expect(JSON.stringify(mcpRecall.result)).toContain("OpenMemory UI");
  const rememberedId = JSON.stringify(mcpRemember.result).match(
    /Stored (mem_[\w-]+)/,
  )?.[1];
  expect(rememberedId).toBeTruthy();
  // Recall shows ids so MCP clients can forget what they just recalled.
  expect(JSON.stringify(mcpRecall.result)).toContain(`[${rememberedId}]`);

  const dashboard = await worker.fetch("/");
  expect(dashboard.status).toBe(200);
  const dashboardHtml = await dashboard.text();
  expect(dashboardHtml).toContain("Memories");
  expect(dashboardHtml).toContain("Operations");
  expect(dashboardHtml).toContain("/assets/");
}, 45_000);

test("MCP streamable HTTP compatibility covers handshake and optional surfaces", async () => {
  const worker = await startWorker();
  workers.push(worker);

  const tenant = `mcp-compat-${crypto.randomUUID()}`;
  const headers = {
    ...tenantHeaders(tenant),
    accept: "application/json, text/event-stream",
    "content-type": "application/json",
  };

  const initialized = await getJson<JsonRpcResponse>(
    await worker.fetch("/mcp", {
      method: "POST",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: "init",
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: {
            name: "openmemory-vitest-client",
            version: "0.0.0",
          },
        },
      }),
    }),
  );
  expect(initialized.error).toBeUndefined();
  expect(initialized.result).toMatchObject({
    serverInfo: {
      name: "openmemory",
    },
  });
  expect(JSON.stringify(initialized.result)).toContain("tools");

  const initializedNotification = await worker.fetch("/mcp", {
    method: "POST",
    headers,
    body: JSON.stringify({
      jsonrpc: "2.0",
      method: "notifications/initialized",
      params: {},
    }),
  });
  expect(initializedNotification.status).toBeGreaterThanOrEqual(200);
  expect(initializedNotification.status).toBeLessThan(300);

  const tools = await getJson<JsonRpcResponse>(
    await worker.fetch("/mcp", {
      method: "POST",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: "tools",
        method: "tools/list",
      }),
    }),
  );
  expect(tools.error).toBeUndefined();
  expect(JSON.stringify(tools.result)).toContain("remember");
  expect(JSON.stringify(tools.result)).toContain("recall");
  expect(JSON.stringify(tools.result)).toContain("profile");
  expect(JSON.stringify(tools.result)).toContain("forget");

  const remember = await getJson<JsonRpcResponse>(
    await worker.fetch("/mcp", {
      method: "POST",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: "remember",
        method: "tools/call",
        params: {
          name: "remember",
          arguments: {
            content:
              "MCP resources and prompts expose OpenMemory launch context.",
            tags: ["mcp", "resources"],
            type: "fact",
          },
        },
      }),
    }),
  );
  expect(JSON.stringify(remember.result)).toContain("Stored");

  const resources = await getJson<JsonRpcResponse>(
    await worker.fetch("/mcp", {
      method: "POST",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: "resources",
        method: "resources/list",
      }),
    }),
  );
  expect(resources.error).toBeUndefined();
  expect(JSON.stringify(resources.result)).toContain("openmemory://profile");
  expect(JSON.stringify(resources.result)).toContain("openmemory://recent");

  for (const uri of ["openmemory://profile", "openmemory://recent"]) {
    const resource = await getJson<JsonRpcResponse>(
      await worker.fetch("/mcp", {
        method: "POST",
        headers,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: uri,
          method: "resources/read",
          params: { uri },
        }),
      }),
    );
    expect(resource.error).toBeUndefined();
    expect(JSON.stringify(resource.result)).toContain("launch context");
  }

  const prompts = await getJson<JsonRpcResponse>(
    await worker.fetch("/mcp", {
      method: "POST",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: "prompts",
        method: "prompts/list",
      }),
    }),
  );
  expect(prompts.error).toBeUndefined();
  expect(JSON.stringify(prompts.result)).toContain("context");

  const contextPrompt = await getJson<JsonRpcResponse>(
    await worker.fetch("/mcp", {
      method: "POST",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: "context-prompt",
        method: "prompts/get",
        params: {
          name: "context",
          arguments: {
            query: "launch context",
            limit: "5",
          },
        },
      }),
    }),
  );
  expect(contextPrompt.error).toBeUndefined();
  expect(JSON.stringify(contextPrompt.result)).toContain("launch context");
}, 45_000);

test("worker emits operational headers and rate limits repeated requests", async () => {
  const worker = await startWorker({
    OPENMEMORY_RATE_LIMIT_PER_MINUTE: "2",
  });
  workers.push(worker);

  const tenant = `rate-limit-${crypto.randomUUID()}`;
  const clientIp = "192.0.2.42";
  const first = await worker.fetch("/v1/memories", {
    headers: {
      ...tenantHeaders(tenant),
      "cf-connecting-ip": clientIp,
      authorization: "Bearer rate-limit-token-1",
    },
  });
  const second = await worker.fetch("/v1/memories", {
    headers: {
      ...tenantHeaders(tenant),
      "cf-connecting-ip": clientIp,
      authorization: "Bearer rate-limit-token-2",
    },
  });
  const third = await worker.fetch("/v1/memories", {
    headers: {
      ...tenantHeaders(tenant),
      "cf-connecting-ip": clientIp,
      authorization: "Bearer rate-limit-token-3",
    },
  });

  expect(first.status).toBe(200);
  expect(first.headers.get("x-openmemory-request-id")).toMatch(
    /^[\da-f-]{36}$/,
  );
  expect(first.headers.get("x-ratelimit-limit")).toBe("2");
  expect(first.headers.get("x-ratelimit-remaining")).toBe("1");
  expect(first.headers.get("x-ratelimit-scope")).toBe("global");
  expect(first.headers.get("retry-after")).toBeNull();
  expect(second.status).toBe(200);
  expect(second.headers.get("x-ratelimit-remaining")).toBe("0");
  expect(second.headers.get("retry-after")).toBeNull();
  expect(third.status).toBe(429);
  expect(third.headers.get("retry-after")).not.toBeNull();
  expect(third.headers.get("retry-after")).not.toBe("0");
  expect(await third.json()).toMatchObject({
    error: "rate_limited",
  });
}, 45_000);

test("worker rate limits unauthenticated OAuth client registration per caller", async () => {
  // Keep in step with OAUTH_REGISTRATION_LIMITS in src/operational-controls.ts.
  const registrationsPerCallerPerMinute = 10;
  const worker = await startWorker();
  workers.push(worker);

  const register = (clientIp: string) =>
    worker.fetch("/api/auth/oauth2/register", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "cf-connecting-ip": clientIp,
      },
      body: JSON.stringify({
        client_name: "Registration limiter",
        redirect_uris: ["http://127.0.0.1/callback"],
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        scope: "openid profile memory:read memory:write",
      }),
    });

  // A client registering once, the way an MCP install does, still succeeds.
  const first = await register("192.0.2.60");
  expect(first.status).toBe(201);
  expect(((await first.json()) as OAuthClientResponse).client_id).toBeTruthy();

  let limited: Response | undefined;
  for (
    let attempt = 2;
    attempt <= registrationsPerCallerPerMinute + 1;
    attempt += 1
  ) {
    const response = await register("192.0.2.60");
    if (response.status === 429) {
      limited = response;
      break;
    }
    expect(response.status, `attempt ${attempt}`).toBe(201);
  }

  expect(limited, "a caller over the registration budget").toBeDefined();
  expect(limited?.headers.get("retry-after")).not.toBeNull();
  expect(await limited?.json()).toMatchObject({
    error: "rate_limited",
    retryAfterSeconds: expect.any(Number),
  });

  // The caller bucket stopped it, not the endpoint-wide one.
  expect((await register("192.0.2.61")).status).toBe(201);
}, 45_000);

test("worker API uses Better Auth session cookies as deployed tenant identity", async () => {
  const authOrigin = "http://openmemory.test";
  const localWorker = await startWorker({
    BETTER_AUTH_URL: authOrigin,
    BETTER_AUTH_SECRET: "test-secret-that-is-long-enough-for-better-auth",
  });
  const worker = {
    ...localWorker,
    baseUrl: authOrigin,
    fetch(path: string, init?: RequestInit) {
      const headers = new Headers(init?.headers);
      headers.set("host", "openmemory.test");
      headers.set("MF-Original-URL", `${authOrigin}${path}`);
      headers.set("origin", authOrigin);
      // Network destination stays loopback. Miniflare preserves this URL so
      // the worker exercises deployed OAuth rather than its localhost bypass.
      return localWorker.fetch(path, { ...init, headers });
    },
  };
  workers.push(worker);

  const email = `session-${crypto.randomUUID()}@example.com`;
  const signUp = await worker.fetch("/api/__test/session", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      name: "Session User",
      email,
    }),
  });
  await expectOk(signUp);

  const cookie = getCookieHeader(signUp);
  expect(cookie).toContain("better-auth");

  const session = await getJson<SessionResponse>(
    await worker.fetch("/api/auth/get-session", {
      headers: { cookie },
    }),
  );
  expect(session.user.email).toBe(email);

  const oauthClient = await getJson<OAuthClientResponse>(
    await worker.fetch("/api/auth/oauth2/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_name: "OpenMemory OAuth Token Flow",
        redirect_uris: ["http://127.0.0.1/callback"],
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        scope: "openid profile offline_access memory:read memory:write",
      }),
    }),
  );
  async function issueCode(consentingCookie = cookie) {
    const codeVerifier = `openmemory-${crypto.randomUUID()}-${crypto.randomUUID()}`;
    const codeChallenge = await pkceChallenge(codeVerifier);
    const authorization = await getRedirectUrl(
      await worker.fetch(
        `/api/auth/oauth2/authorize?${new URLSearchParams({
          response_type: "code",
          resource: `${authOrigin}/mcp`,
          client_id: oauthClient.client_id,
          redirect_uri: "http://127.0.0.1/callback",
          scope: "openid profile offline_access memory:read memory:write",
          state: "oauth-smoke",
          prompt: "consent",
          code_challenge: codeChallenge,
          code_challenge_method: "S256",
        })}`,
        {
          headers: { cookie: consentingCookie, accept: "application/json" },
          redirect: "manual",
        },
      ),
    );
    const callback =
      authorization.pathname === "/consent"
        ? new URL(
            (
              await getJson<OAuthRedirectResponse>(
                await worker.fetch("/api/auth/oauth2/consent", {
                  method: "POST",
                  headers: {
                    cookie: consentingCookie,
                    "content-type": "application/json",
                    accept: "application/json",
                  },
                  body: JSON.stringify({
                    accept: true,
                    scope:
                      "openid profile offline_access memory:read memory:write",
                    oauth_query: authorization.search.slice(1),
                  }),
                }),
              )
            ).url,
          )
        : authorization;
    expect(callback.searchParams.get("state")).toBe("oauth-smoke");
    const code = callback.searchParams.get("code");
    expect(code, callback.toString()).toBeTruthy();

    return () =>
      worker.fetch("/api/auth/oauth2/token", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          client_id: oauthClient.client_id,
          code: code ?? "",
          redirect_uri: "http://127.0.0.1/callback",
          code_verifier: codeVerifier,
          resource: `${authOrigin}/mcp`,
        }),
      });
  }
  async function issueToken(consentingCookie = cookie) {
    const exchange = await issueCode(consentingCookie);
    const tokenResponse = await exchange();
    expect(tokenResponse.status).toBe(200);
    return (await tokenResponse.json()) as {
      access_token: string;
      refresh_token?: string;
    };
  }
  const issuedToken = await issueToken();
  const delayedExchange = await issueCode();
  function refresh(token: string | undefined) {
    expect(typeof token).toBe("string");
    return worker.fetch("/api/auth/oauth2/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        client_id: oauthClient.client_id,
        refresh_token: token ?? "",
        resource: `${authOrigin}/mcp`,
      }),
    });
  }
  const callWithIssuedToken = (bearer = issuedToken.access_token) =>
    worker.fetch("/mcp", {
      method: "POST",
      headers: {
        authorization: `Bearer ${bearer}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "x-openmemory-user-id": "must-not-override-oauth",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
  const headerOnlyMcp = await worker.fetch("/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "x-openmemory-user-id": "must-not-authorize-deployed-mcp",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
  expect(headerOnlyMcp.status).toBe(401);
  expect((await callWithIssuedToken()).status).toBe(200);

  const connections = await getJson<OAuthConnectionResponse[]>(
    await worker.fetch("/v1/oauth/connections", {
      headers: { cookie },
    }),
  );
  expect(connections).toContainEqual(
    expect.objectContaining({
      clientId: oauthClient.client_id,
      name: "OpenMemory OAuth Token Flow",
      scopes: expect.arrayContaining(["memory:read", "memory:write"]),
    }),
  );

  const revoked = await getJson<OAuthRevokeResponse>(
    await worker.fetch(`/v1/oauth/connections/${oauthClient.client_id}`, {
      method: "DELETE",
      headers: { cookie },
    }),
  );
  expect(revoked).toEqual({
    clientId: oauthClient.client_id,
    revoked: true,
  });
  expect((await callWithIssuedToken()).status).toBe(401);
  const afterRevoke = await getJson<OAuthConnectionResponse[]>(
    await worker.fetch("/v1/oauth/connections", {
      headers: { cookie },
    }),
  );
  expect(afterRevoke.map((connection) => connection.clientId)).not.toContain(
    oauthClient.client_id,
  );

  expect((await refresh(issuedToken.refresh_token)).status).toBe(400);
  const reconsented = await issueToken();
  expect((await delayedExchange()).status).toBe(400);
  expect((await refresh(issuedToken.refresh_token)).status).toBe(400);
  expect((await callWithIssuedToken(reconsented.access_token)).status).toBe(
    200,
  );
  expect((await callWithIssuedToken()).status).toBe(401);
  const grants = await getJson<Array<{ id: string; clientId: string }>>(
    await worker.fetch("/api/auth/oauth2/get-consents", {
      headers: { cookie },
    }),
  );
  const grant = grants.find((item) => item.clientId === oauthClient.client_id);
  expect(grant).toBeDefined();
  for (const scopes of [
    ["memory:read"],
    ["openid", "profile", "memory:read", "memory:write"],
  ]) {
    const updated = await worker.fetch("/api/auth/oauth2/update-consent", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ id: grant?.id, update: { scopes } }),
    });
    expect(updated.status).toBe(200);
    expect((await callWithIssuedToken(reconsented.access_token)).status).toBe(
      401,
    );
  }
  expect((await refresh(reconsented.refresh_token)).status).toBe(400);
  const afterScopeChange = await issueToken();
  expect(
    (await callWithIssuedToken(afterScopeChange.access_token)).status,
  ).toBe(200);
  const providerDeleted = await worker.fetch(
    "/api/auth/oauth2/delete-consent",
    {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ id: grant?.id }),
    },
  );
  expect(providerDeleted.status).toBe(200);
  expect(
    (await callWithIssuedToken(afterScopeChange.access_token)).status,
  ).toBe(401);
  const afterProviderDelete = await issueToken();
  expect((await refresh(afterScopeChange.refresh_token)).status).toBe(400);
  const validRefresh = await refresh(afterProviderDelete.refresh_token);
  expect(validRefresh.status).toBe(200);
  const rotated = (await validRefresh.json()) as {
    access_token: string;
    refresh_token: string;
  };
  expect((await callWithIssuedToken(rotated.access_token)).status).toBe(200);
  expect(
    (await callWithIssuedToken(afterProviderDelete.access_token)).status,
  ).toBe(200);
  expect(
    (await callWithIssuedToken(afterScopeChange.access_token)).status,
  ).toBe(401);

  const unauthenticatedClients = await worker.fetch("/v1/oauth/clients");
  expect(unauthenticatedClients.status).toBe(401);

  const invalidClient = await worker.fetch("/v1/oauth/clients", {
    method: "POST",
    headers: {
      cookie,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      name: "Bad Redirect",
      redirectUris: ["ftp://example.com/callback"],
    }),
  });
  expect(invalidClient.status).toBe(400);
  expect(await invalidClient.json()).toMatchObject({
    error: "invalid_redirect_uri",
  });

  const unauthenticatedCreate = await worker.fetch("/v1/oauth/clients", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: '{"private-marker":',
  });
  expect(unauthenticatedCreate.status).toBe(401);
  expect(await unauthenticatedCreate.json()).toEqual({ error: "unauthorized" });

  for (const [contentType, body, expectedStatus, expectedError] of [
    ["application/json", '{"private-marker":', 400, "invalid_json"],
    ["application/json", "", 400, "invalid_json"],
    ["text/plain", "{}", 415, "unsupported_media_type"],
    [
      "application/x-www-form-urlencoded",
      "name=test",
      415,
      "unsupported_media_type",
    ],
    [
      "application/json",
      JSON.stringify({
        name: "Large",
        redirectUris: ["https://example.com/callback"],
        padding: "x".repeat(65536),
      }),
      413,
      "payload_too_large",
    ],
  ] as const) {
    const rejected = await worker.fetch("/v1/oauth/clients", {
      method: "POST",
      headers: { cookie, "content-type": contentType },
      body,
    });
    expect.soft(rejected.status).toBe(expectedStatus);
    expect
      .soft(await rejected.text())
      .toBe(JSON.stringify({ error: expectedError }));
  }

  for (const body of [
    null,
    [],
    { name: 123 },
    { redirectUris: "https://example.com/callback" },
    { redirectUris: [null] },
    { redirectUris: ["https://example.com/callback"], scopes: "memory:read" },
    { redirectUris: ["https://example.com/callback"], scopes: [null] },
  ]) {
    const invalidShape = await worker.fetch("/v1/oauth/clients", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    expect(invalidShape.status, JSON.stringify(body)).toBe(400);
    expect(await invalidShape.json()).toMatchObject({
      error: "invalid_client_input",
    });
  }

  const managedClient = await getJson<OAuthManagedClientResponse>(
    await worker.fetch("/v1/oauth/clients", {
      method: "POST",
      headers: {
        cookie,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        name: "Cursor MCP",
        redirectUris: ["http://127.0.0.1:39123/callback"],
      }),
    }),
  );
  expect(managedClient).toMatchObject({
    name: "Cursor MCP",
    redirectUris: ["http://127.0.0.1:39123/callback"],
    tokenEndpointAuthMethod: "none",
    grantTypes: ["authorization_code", "refresh_token"],
    responseTypes: ["code"],
    scopes: expect.arrayContaining(["memory:read", "memory:write"]),
    public: true,
    disabled: false,
    requirePKCE: true,
  });
  expect(JSON.stringify(managedClient)).not.toContain("secret");

  const listedClients = await getJson<OAuthManagedClientResponse[]>(
    await worker.fetch("/v1/oauth/clients", {
      headers: { cookie },
    }),
  );
  expect(listedClients).toContainEqual(
    expect.objectContaining({
      clientId: managedClient.clientId,
      name: "Cursor MCP",
    }),
  );

  const secondSignUp = await worker.fetch("/api/__test/session", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      name: "Other Session User",
      email: `other-${crypto.randomUUID()}@example.com`,
    }),
  });
  await expectOk(secondSignUp);
  const secondCookie = getCookieHeader(secondSignUp);
  const otherUserToken = await issueToken(secondCookie);
  expect((await callWithIssuedToken(otherUserToken.access_token)).status).toBe(
    200,
  );
  const disconnectFirstUser = await worker.fetch(
    `/v1/oauth/connections/${oauthClient.client_id}`,
    {
      method: "DELETE",
      headers: { cookie },
    },
  );
  expect(disconnectFirstUser.status).toBe(200);
  expect((await callWithIssuedToken(rotated.access_token)).status).toBe(401);
  expect((await callWithIssuedToken(otherUserToken.access_token)).status).toBe(
    200,
  );

  const otherUserClients = await getJson<OAuthManagedClientResponse[]>(
    await worker.fetch("/v1/oauth/clients", {
      headers: { cookie: secondCookie },
    }),
  );
  expect(otherUserClients.map((client) => client.clientId)).not.toContain(
    managedClient.clientId,
  );
  const crossUserDelete = await worker.fetch(
    `/v1/oauth/clients/${managedClient.clientId}`,
    {
      method: "DELETE",
      headers: { cookie: secondCookie },
    },
  );
  expect(crossUserDelete.status).toBe(404);

  const disabledClient = await getJson<OAuthDisableClientResponse>(
    await worker.fetch(`/v1/oauth/clients/${managedClient.clientId}`, {
      method: "DELETE",
      headers: { cookie },
    }),
  );
  expect(disabledClient).toEqual({
    clientId: managedClient.clientId,
    disabled: true,
    revoked: true,
  });
  const afterDisable = await getJson<OAuthManagedClientResponse[]>(
    await worker.fetch("/v1/oauth/clients", {
      headers: { cookie },
    }),
  );
  expect(afterDisable).toContainEqual(
    expect.objectContaining({
      clientId: managedClient.clientId,
      disabled: true,
    }),
  );

  const memory = await getJson<MemoryResponse>(
    await worker.fetch("/v1/memories", {
      method: "POST",
      headers: {
        cookie,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        content: "Cookie sessions identify the OpenMemory tenant.",
        tags: ["auth"],
      }),
    }),
  );
  expect(memory.content).toContain("Cookie sessions");

  const memories = await getJson<MemoryResponse[]>(
    await worker.fetch("/v1/memories", {
      headers: { cookie },
    }),
  );
  expect(memories.map((item) => item.id)).toContain(memory.id);

  // Real session identities must win over caller-controlled development headers.
  const foreignHeaders = {
    cookie: secondCookie,
    "x-openmemory-user-id": session.user.id,
    "content-type": "application/json",
  };
  for (const method of ["GET", "PATCH", "DELETE"]) {
    const response = await worker.fetch(`/v1/memories/${memory.id}`, {
      method,
      headers: foreignHeaders,
      ...(method === "PATCH"
        ? { body: JSON.stringify({ content: "Cross-user overwrite" }) }
        : {}),
    });
    expect(response.status, `cross-user ${method}`).toBe(404);
  }
  const foreignSearch = await getJson<SearchResponse[]>(
    await worker.fetch("/v1/search", {
      method: "POST",
      headers: foreignHeaders,
      body: JSON.stringify({ q: "Cookie sessions identify OpenMemory tenant" }),
    }),
  );
  expect(foreignSearch).toEqual([]);
  const foreignExport = await getJson<GraphExportResponse>(
    await worker.fetch("/v1/exports", {
      method: "POST",
      headers: foreignHeaders,
    }),
  );
  expect(foreignExport.memoryCount).toBe(0);
  expect(foreignExport.key).not.toContain(`${session.user.id}/exports/`);
  const ownMemory = await getJson<MemoryResponse>(
    await worker.fetch(`/v1/memories/${memory.id}`, { headers: { cookie } }),
  );
  expect(ownMemory.content).toBe(memory.content);
  expect(ownMemory.status).toBe("active");

  const readiness = await getJson<ReadinessResponse>(
    await worker.fetch("/v1/readiness", {
      headers: { cookie },
    }),
  );
  expect(readiness).toMatchObject({
    service: "openmemory-api",
    tenant: {
      id: session.user.id.toLowerCase(),
      source: "session",
    },
    auth: {
      mode: "session",
    },
    graph: {
      totalMemories: 1,
    },
    mcp: {
      authorizationServer: `${worker.baseUrl}/.well-known/oauth-authorization-server/api/auth`,
      protectedResource: `${worker.baseUrl}/.well-known/oauth-protected-resource/mcp`,
      tools: expect.arrayContaining([
        "remember",
        "recall",
        "profile",
        "forget",
      ]),
    },
  });
  expect(readiness.bindings.authDb).toBe(true);
  expect(readiness.rerank.status).toBe("disabled");
  const otherSession = await getJson<SessionResponse>(
    await worker.fetch("/api/auth/get-session", {
      headers: { cookie: secondCookie },
    }),
  );
  await expectOk(
    await worker.fetch("/api/__test/remove-invite", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: otherSession.user.email }),
    }),
  );
  expect((await callWithIssuedToken(otherUserToken.access_token)).status).toBe(
    401,
  );
  expect(
    await (
      await worker.fetch("/api/auth/get-session", {
        headers: { cookie: secondCookie },
      })
    ).json(),
  ).toBeNull();
  expect(
    (await worker.fetch("/v1/memories", { headers: { cookie: secondCookie } }))
      .status,
  ).toBe(401);
}, 45_000);

test("shared MCP requires explicit PKCE scope and current team grants", async () => {
  const authOrigin = "http://openmemory.test";
  const local = await startWorker({
    BETTER_AUTH_URL: authOrigin,
    BETTER_AUTH_SECRET: "test-secret-that-is-long-enough-for-better-auth",
  });
  workers.push(local);
  const request = (
    path: string,
    cookie = "",
    method = "GET",
    body?: unknown,
    bearer?: string,
  ) =>
    local.fetch(path, {
      method,
      headers: {
        host: "openmemory.test",
        "MF-Original-URL": `${authOrigin}${path}`,
        origin: authOrigin,
        cookie,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...(bearer
          ? {
              authorization: `Bearer ${bearer}`,
              "x-openmemory-user-id": "forged-owner",
            }
          : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: "manual",
    });
  const signup = async (name: string) => {
    const email = `${name}-${crypto.randomUUID()}@example.com`;
    const response = await request("/api/__test/session", "", "POST", {
      name,
      email,
    });
    await expectOk(response);
    const cookie = getCookieHeader(response);
    const account = await getJson<AccountResponse>(
      await request("/v1/account", cookie),
    );
    return { email, cookie, account };
  };
  const owner = await signup("SharedOwner"),
    reader = await signup("SharedReader");
  const workspaceId = owner.account.workspace.id,
    team = `/v1/workspaces/${workspaceId}`;
  const invitation = await getJson<{ invitationId: string; token: string }>(
    await request(`${team}/invitations`, owner.cookie, "POST", {
      email: reader.email,
    }),
  );
  const accepted = await getJson<{ memberId: string }>(
    await request(
      `/v1/workspace-invitations/${invitation.invitationId}/accept`,
      reader.cookie,
      "POST",
      { token: invitation.token },
    ),
  );
  const memory = await getJson<MemoryResponse>(
    await request("/v1/memories", owner.cookie, "POST", {
      content: "Shared MCP architecture decision",
      metadata: { secret: "never project" },
    }),
  );
  const share = await getJson<{ shareId: string }>(
    await request(`${team}/shares`, owner.cookie, "POST", {
      memoryId: memory.id,
      requestId: crypto.randomUUID(),
    }),
  );
  const scopes = "openid profile memory:read memory:shared:read";
  const client = await getJson<OAuthManagedClientResponse>(
    await request("/v1/oauth/clients", reader.cookie, "POST", {
      name: "Explicit shared reader",
      redirectUris: ["http://127.0.0.1/callback"],
      scopes: scopes.split(" "),
    }),
  );
  expect(client.scopes).toContain("memory:shared:read");
  const token = async (scope: string) => {
    const verifier = `openmemory-${crypto.randomUUID()}-${crypto.randomUUID()}`;
    const params = new URLSearchParams({
      response_type: "code",
      client_id: client.clientId,
      redirect_uri: "http://127.0.0.1/callback",
      scope,
      resource: `${authOrigin}/mcp`,
      prompt: "consent",
      state: "team-proof",
      code_challenge: await pkceChallenge(verifier),
      code_challenge_method: "S256",
    });
    const authorization = await getRedirectUrl(
      await request(`/api/auth/oauth2/authorize?${params}`, reader.cookie),
    );
    const callback =
      authorization.pathname === "/consent"
        ? new URL(
            (
              await getJson<OAuthRedirectResponse>(
                await request(
                  "/api/auth/oauth2/consent",
                  reader.cookie,
                  "POST",
                  {
                    accept: true,
                    scope,
                    oauth_query: authorization.search.slice(1),
                  },
                ),
              )
            ).url,
          )
        : authorization;
    expect(callback.searchParams.get("state")).toBe("team-proof");
    const code = callback.searchParams.get("code");
    expect(code).toBeTruthy();
    const response = await local.fetch("/api/auth/oauth2/token", {
      method: "POST",
      headers: {
        host: "openmemory.test",
        "MF-Original-URL": `${authOrigin}/api/auth/oauth2/token`,
        origin: authOrigin,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: client.clientId,
        code: code ?? "",
        redirect_uri: "http://127.0.0.1/callback",
        code_verifier: verifier,
        resource: `${authOrigin}/mcp`,
      }),
    });
    return (await getJson<{ access_token: string }>(response)).access_token;
  };
  const call = (bearer: string, name: string, args: Record<string, unknown>) =>
    request(
      "/mcp",
      "",
      "POST",
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      },
      bearer,
    );
  const personal = await token("openid profile memory:read");
  expect(
    (
      await call(personal, "shared_read", {
        workspaceId,
        shareId: share.shareId,
      })
    ).status,
  ).toBe(403);
  const shared = await token(scopes);
  const discovery = await getJson<{
    result: { content: Array<{ text: string }> };
  }>(await call(shared, "shared_workspaces", {}));
  const discovered = JSON.parse(
    discovery.result.content[0]?.text ?? "[]",
  ) as Array<{ id: string; name: string; role: string }>;
  expect(discovered).toContainEqual({
    id: workspaceId,
    name: owner.account.workspace.name,
    role: "member",
  });
  expect(
    discovered.every(
      (entry) => Object.keys(entry).sort().join(",") === "id,name,role",
    ),
  ).toBe(true);
  for (const [name, args] of [
    ["shared_list", { workspaceId }],
    ["shared_read", { workspaceId, shareId: share.shareId }],
    ["shared_search", { workspaceId, q: "architecture" }],
  ] as const) {
    const response = await call(shared, name, args);
    expect(response.headers.get("cache-control")).toContain("no-store");
    const result = await getJson<JsonRpcResponse>(response);
    expect(JSON.stringify(result.result)).toContain(memory.content);
    expect(JSON.stringify(result.result)).not.toContain("never project");
  }
  const privateRecall = await getJson<JsonRpcResponse>(
    await call(shared, "recall", { query: "Shared MCP architecture" }),
  );
  expect(JSON.stringify(privateRecall.result)).not.toContain(memory.content);
  await expectOk(
    await request(`${team}/shares/${share.shareId}`, owner.cookie, "DELETE"),
  );
  const revoked = await getJson<JsonRpcResponse>(
    await call(shared, "shared_read", { workspaceId, shareId: share.shareId }),
  );
  expect(JSON.stringify(revoked.result)).not.toContain(memory.content);
  const fresh = await getJson<{ shareId: string }>(
    await request(`${team}/shares`, owner.cookie, "POST", {
      memoryId: memory.id,
      requestId: crypto.randomUUID(),
    }),
  );
  await expectOk(
    await request(
      `${team}/members/${accepted.memberId}`,
      owner.cookie,
      "DELETE",
    ),
  );
  const removed = await getJson<JsonRpcResponse>(
    await call(shared, "shared_read", { workspaceId, shareId: fresh.shareId }),
  );
  expect(JSON.stringify(removed.result)).not.toContain(memory.content);
  await expectOk(
    await request(
      `/v1/oauth/connections/${client.clientId}`,
      reader.cookie,
      "DELETE",
    ),
  );
  expect((await call(shared, "shared_list", { workspaceId })).status).toBe(401);
}, 45_000);

test("shared pages bound results and continue without dropping authorized records", async () => {
  const worker = await startWorker({
    BETTER_AUTH_SECRET: "test-secret-that-is-long-enough-for-better-auth",
  });
  workers.push(worker);
  const signup = await worker.fetch("/api/__test/session", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      name: "Pagination",
      email: `pagination-${crypto.randomUUID()}@example.com`,
    }),
  });
  await expectOk(signup);
  const cookie = getCookieHeader(signup);
  const request = (path: string, body?: unknown) =>
    worker.fetch(path, {
      method: body === undefined ? "GET" : "POST",
      headers: { cookie, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const account = await getJson<AccountResponse>(await request("/v1/account"));
  const path = `/v1/workspaces/${account.workspace.id}/shares`;
  const expected = new Set<string>();
  for (let index = 0; index < 26; index++) {
    const memory = await getJson<MemoryResponse>(
      await request("/v1/memories", {
        content: `Shared pagination record ${index}`,
      }),
    );
    const share = await getJson<{ shareId: string }>(
      await request(path, {
        memoryId: memory.id,
        requestId: crypto.randomUUID(),
      }),
    );
    expected.add(share.shareId);
  }
  const started = performance.now();
  const first = await getJson<{
    items: Array<{ shareId: string }>;
    nextCursor?: string;
  }>(await request(path));
  const elapsed = performance.now() - started;
  expect(first.items).toHaveLength(25);
  expect(first.nextCursor).toBeTruthy();
  const next = await getJson<{
    items: Array<{ shareId: string }>;
    nextCursor?: string;
  }>(
    await request(
      `${path}?cursor=${encodeURIComponent(first.nextCursor ?? "")}`,
    ),
  );
  expect(next.items).toHaveLength(1);
  expect(next.nextCursor).toBeUndefined();
  expect(
    new Set([...first.items, ...next.items].map((item) => item.shareId)),
  ).toEqual(expected);
  console.info(
    JSON.stringify({
      event: "shared_page_local_latency",
      returned: first.items.length,
      elapsedMs: Number(elapsed.toFixed(2)),
      hostedEvidence: false,
    }),
  );
}, 30_000);

test("shared pagination crosses stale directory pages and account cleanup revokes every grant", async () => {
  const sharerEmail = `PageSharer-${crypto.randomUUID()}@example.com`;
  const worker = await startWorker({
    BETTER_AUTH_SECRET: "test-secret-that-is-long-enough-for-better-auth",
    OPENMEMORY_RATE_LIMIT_PER_MINUTE: "10000",
    OPENMEMORY_PRO_EMAILS: sharerEmail,
  });
  workers.push(worker);
  const signup = async (name: string, explicitEmail?: string) => {
    const email = explicitEmail ?? `${name}-${crypto.randomUUID()}@example.com`;
    const response = await worker.fetch("/api/__test/session", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name, email }),
    });
    await expectOk(response);
    const cookie = getCookieHeader(response);
    const request = (path: string, method = "GET", body?: unknown) =>
      worker.fetch(path, {
        method,
        headers: { cookie, "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    return {
      email,
      request,
      account: await getJson<AccountResponse>(await request("/v1/account")),
    };
  };
  const reader = await signup("PageReader");
  const sharer = await signup("PageSharer", sharerEmail);
  const outsider = await signup("PageOutsider");
  const team = `/v1/workspaces/${reader.account.workspace.id}`;
  const path = `${team}/shares`;
  const directoryCount = async (owner: string, workspace: string) =>
    getJson<{ count: number }>(
      await worker.fetch(
        `/api/__test/share-directory-count?${new URLSearchParams({ owner, workspace })}`,
      ),
    );

  const invitation = await getJson<{ invitationId: string; token: string }>(
    await reader.request(`${team}/invitations`, "POST", {
      email: sharer.email,
    }),
  );
  await expectOk(
    await sharer.request(
      `/v1/workspace-invitations/${invitation.invitationId}/accept`,
      "POST",
      { token: invitation.token },
    ),
  );
  for (const email of [sharer.email, reader.email]) {
    await expectOk(
      await worker.fetch("/api/__test/pro-email", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, enabled: true }),
      }),
    );
  }
  type Item = { shareId: string; memoryId: string; content: string };
  type Page = { items: Item[]; nextCursor?: string };
  const expected = new Set<string>();
  for (let index = 0; index < 127; index++) {
    const memory = await getJson<MemoryResponse>(
      await sharer.request("/v1/memories", "POST", {
        content: `Boundary canary ${index}`,
      }),
    );
    const share = await getJson<Item>(
      await sharer.request(path, "POST", {
        memoryId: memory.id,
        requestId: crypto.randomUUID(),
      }),
    );
    expected.add(share.shareId);
  }
  const collect = async (search = false) => {
    const items: Item[] = [];
    const cursors = new Set<string>();
    const sizes: number[] = [];
    let cursor: string | undefined;
    do {
      const page = await getJson<Page>(
        search
          ? await reader.request(`${team}/search`, "POST", {
              q: "Boundary canary",
              ...(cursor ? { cursor } : {}),
            })
          : await reader.request(
              `${path}${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`,
            ),
      );
      expect(page.items.length).toBeLessThanOrEqual(25);
      items.push(...page.items);
      sizes.push(page.items.length);
      cursor = page.nextCursor;
      if (cursor) {
        expect(cursors.has(cursor)).toBe(false);
        cursors.add(cursor);
      }
      expect(sizes.length).toBeLessThanOrEqual(10);
    } while (cursor);
    expect(new Set(items.map((item) => item.shareId)).size).toBe(items.length);
    return { items, sizes };
  };
  // Discover the real database order; UUIDs and second-resolution timestamps
  // must not make the stale prefix depend on creation order or wall-clock sleeps.
  const before = await collect();
  expect(before.items).toHaveLength(127);
  expect(new Set(before.items.map((item) => item.shareId))).toEqual(expected);
  expect(before.sizes).toEqual([25, 25, 25, 25, 25, 2]);
  expect(
    await directoryCount(sharer.account.user.id, reader.account.workspace.id),
  ).toEqual({ count: 127 });
  const stale = before.items.slice(0, 101);
  const live = before.items.slice(101);
  for (const item of stale) {
    await expectOk(
      await sharer.request(`/v1/memories/${item.memoryId}`, "DELETE", {}),
    );
    expect((await reader.request(`${path}/${item.shareId}`)).status).toBe(404);
  }
  expect(
    await directoryCount(sharer.account.user.id, reader.account.workspace.id),
  ).toEqual({ count: 127 });
  const remaining = new Set(live.map((item) => item.shareId));
  for (const search of [false, true]) {
    const after = await collect(search);
    expect(after.sizes).toEqual([0, 25, 1]);
    expect(new Set(after.items.map((item) => item.shareId))).toEqual(remaining);
  }
  const survivor = await getJson<MemoryResponse>(
    await outsider.request("/v1/memories", "POST", {
      content: "Unrelated pagination tenant",
    }),
  );
  const otherPath = `/v1/workspaces/${outsider.account.workspace.id}/shares`;
  const otherShare = await getJson<Item>(
    await outsider.request(otherPath, "POST", {
      memoryId: survivor.id,
      requestId: crypto.randomUUID(),
    }),
  );
  const oldPage = await getJson<Page>(await reader.request(path));
  expect(oldPage.nextCursor).toBeTruthy();
  const deleted = await getJson<AccountDeletionResponse>(
    await sharer.request("/v1/account", "DELETE", {
      confirmEmail: sharer.email,
      confirmTenantId: sharer.account.workspace.tenantId,
    }),
  );
  expect(deleted.controlPlane.userDeleted).toBe(true);
  expect(
    await directoryCount(sharer.account.user.id, reader.account.workspace.id),
  ).toEqual({ count: 0 });
  expect(
    await directoryCount(
      outsider.account.user.id,
      outsider.account.workspace.id,
    ),
  ).toEqual({ count: 1 });
  expect(deleted.graph.memoriesDeleted).toBe(127);
  expect((await sharer.request("/v1/account")).status).toBe(401);
  for (const item of before.items) {
    expect((await reader.request(`${path}/${item.shareId}`)).status).toBe(404);
  }
  for (const search of [false, true]) {
    expect(await collect(search)).toEqual({ items: [], sizes: [0] });
  }
  expect(
    await getJson<Page>(
      await reader.request(
        `${path}?cursor=${encodeURIComponent(oldPage.nextCursor ?? "")}`,
      ),
    ),
  ).toMatchObject({ items: [] });
  expect(
    (await getJson<AccountResponse>(await reader.request("/v1/account")))
      .workspace.id,
  ).toBe(reader.account.workspace.id);
  expect(
    await getJson<MemoryResponse>(
      await outsider.request(`/v1/memories/${survivor.id}`),
    ),
  ).toMatchObject({ content: survivor.content, status: "active" });
  expect(
    (await getJson<Page>(await outsider.request(otherPath))).items,
  ).toEqual([
    expect.objectContaining({
      shareId: otherShare.shareId,
      content: survivor.content,
    }),
  ]);
  expect(
    await getJson<Item>(
      await outsider.request(`${otherPath}/${otherShare.shareId}`),
    ),
  ).toMatchObject({ content: survivor.content });
}, 90_000);

test("team REST requires accepted membership and revokes selected-version access", async () => {
  const worker = await startWorker({
    BETTER_AUTH_SECRET: "test-secret-that-is-long-enough-for-better-auth",
  });
  workers.push(worker);
  const signup = async (name: string) => {
    const email = `${name}-${crypto.randomUUID()}@example.com`;
    const response = await worker.fetch("/api/__test/session", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name, email }),
    });
    await expectOk(response);
    const cookie = getCookieHeader(response);
    const request = (path: string, method = "GET", body?: unknown) =>
      worker.fetch(path, {
        method,
        headers: { cookie, "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    const account = await getJson<AccountResponse>(
      await request("/v1/account"),
    );
    return { email, cookie, request, account };
  };
  const owner = await signup("Owner"),
    member = await signup("Member"),
    outsider = await signup("Outsider");
  const team = `/v1/workspaces/${owner.account.workspace.id}`;
  expect(
    (
      await worker.fetch(`${team}/shares`, {
        headers: tenantHeaders(owner.account.user.id),
      })
    ).status,
  ).toBe(401);
  expect(
    (await owner.request(`${team}/shares`)).headers.get("cache-control"),
  ).toContain("no-store");
  expect(
    (
      await worker.fetch(`${team}/members`, {
        headers: { cookie: owner.cookie, origin: "https://evil.example" },
      })
    ).status,
  ).toBe(403);
  const invite = async () =>
    getJson<{ invitationId: string; token: string }>(
      await owner.request(`${team}/invitations`, "POST", {
        email: member.email,
        role: "member",
      }),
    );
  const ownerMemory = await getJson<MemoryResponse>(
    await owner.request("/v1/memories", "POST", {
      content: "Future accepted teammates may read this",
    }),
  );
  const ownerShare = await getJson<{ shareId: string }>(
    await owner.request(`${team}/shares`, "POST", {
      memoryId: ownerMemory.id,
      requestId: crypto.randomUUID(),
    }),
  );
  const ownerSharedPath = `${team}/shares/${ownerShare.shareId}`;
  const accept = (
    user: typeof member,
    invitation: { invitationId: string; token: string },
  ) =>
    user.request(
      `/v1/workspace-invitations/${invitation.invitationId}/accept`,
      "POST",
      { token: invitation.token },
    );
  const revokedInvite = await invite();
  await expectOk(
    await owner.request(
      `${team}/invitations/${revokedInvite.invitationId}`,
      "DELETE",
    ),
  );
  const revokedAccept = await accept(member, revokedInvite);
  expect(revokedAccept.status).toBe(404);
  expect(await revokedAccept.json()).toEqual({ error: "not_found" });
  const expiredInvite = await invite();
  await expectOk(
    await worker.fetch("/api/__test/expire-invitation", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ invitationId: expiredInvite.invitationId }),
    }),
  );
  const expiredAccept = await accept(member, expiredInvite);
  expect(expiredAccept.status).toBe(404);
  expect(await expiredAccept.json()).toEqual({ error: "not_found" });
  const first = await invite();
  expect((await member.request(ownerSharedPath)).status).toBe(404);
  expect((await member.request(`${team}/shares`)).status).toBe(404);
  const wrongUserAccept = await accept(outsider, first);
  expect(wrongUserAccept.status).toBe(404);
  expect(await wrongUserAccept.json()).toEqual({ error: "not_found" });
  expect((await outsider.request(`${team}/shares`)).status).toBe(404);
  expect(
    (
      await getJson<Array<{ id: string }>>(
        await outsider.request("/v1/workspaces"),
      )
    ).map((entry) => entry.id),
  ).toEqual([outsider.account.workspace.id]);
  // The rejected attempt did not burn the invitation for its real recipient.
  const accepted = await getJson<{ memberId: string }>(
    await accept(member, first),
  );
  const replayedAccept = await accept(member, first);
  expect(replayedAccept.status).toBe(404);
  expect(await replayedAccept.json()).toEqual({ error: "not_found" });
  // A grant made before acceptance includes future accepted recipients.
  expect(
    (await getJson<{ content: string }>(await member.request(ownerSharedPath)))
      .content,
  ).toBe("Future accepted teammates may read this");
  const selected = await getJson<MemoryResponse>(
    await member.request("/v1/memories", "POST", {
      content: "Shared architecture selected version",
      tags: ["team"],
      metadata: { secret: "private metadata" },
    }),
  );
  const privateMemory = await getJson<MemoryResponse>(
    await member.request("/v1/memories", "POST", {
      content: "Private neighbor must never leak",
    }),
  );
  const intent = { memoryId: selected.id, requestId: crypto.randomUUID() };
  const shared = await getJson<{ shareId: string }>(
    await member.request(`${team}/shares`, "POST", intent),
  );
  const retry = await getJson<{ shareId: string }>(
    await member.request(`${team}/shares`, "POST", intent),
  );
  expect(retry.shareId).toBe(shared.shareId);
  const read = await getJson<Record<string, unknown>>(
    await owner.request(`${team}/shares/${shared.shareId}`),
  );
  expect(Object.keys(read).sort()).toEqual(
    [
      "shareId",
      "workspaceId",
      "ownerUserId",
      "memoryId",
      "content",
      "type",
      "tags",
    ].sort(),
  );
  expect(read.content).toBe("Shared architecture selected version");
  const page = await getJson<{ items: unknown[] }>(
    await owner.request(`${team}/search`, "POST", { q: "architecture" }),
  );
  expect(page.items).toEqual([read]);
  expect((await owner.request(`/v1/memories/${selected.id}`)).status).toBe(404);
  expect((await owner.request(`/v1/memories/${privateMemory.id}`)).status).toBe(
    404,
  );
  expect(
    (await outsider.request(`${team}/shares/${shared.shareId}`)).status,
  ).toBe(404);
  expect(
    (
      await owner.request(`${team}/shares`, "POST", {
        memoryId: selected.id,
        requestId: crypto.randomUUID(),
      })
    ).status,
  ).toBe(409);
  await expectOk(
    await owner.request(`${team}/shares/${shared.shareId}`, "DELETE"),
  );
  await expectOk(await owner.request(`${team}/shares/${shared.shareId}`)); // Team owner cannot revoke someone else's grant.
  expect(
    (
      await member.request(`${team}/invitations`, "POST", {
        email: outsider.email,
      })
    ).status,
  ).toBe(403);
  await expectOk(
    await owner.request(`${team}/members/${accepted.memberId}`, "DELETE"),
  );
  expect((await owner.request(`${team}/shares/${shared.shareId}`)).status).toBe(
    404,
  );
  expect((await member.request(`${team}/shares`)).status).toBe(404);
  expect((await member.request(ownerSharedPath)).status).toBe(404);
  const second = await invite();
  const rejoined = await getJson<{ memberId: string }>(
    await member.request(
      `/v1/workspace-invitations/${second.invitationId}/accept`,
      "POST",
      { token: second.token },
    ),
  );
  expect(rejoined.memberId).not.toBe(accepted.memberId);
  // Fresh recipient acceptance restores access to another current member's live grant.
  await expectOk(await member.request(ownerSharedPath));
  expect((await owner.request(`${team}/shares/${shared.shareId}`)).status).toBe(
    404,
  );
  const fresh = await getJson<{ shareId: string }>(
    await member.request(`${team}/shares`, "POST", {
      memoryId: selected.id,
      requestId: crypto.randomUUID(),
    }),
  );
  await expectOk(await owner.request(`${team}/shares/${fresh.shareId}`));
  await expectOk(
    await member.request(`${team}/shares/${fresh.shareId}`, "DELETE"),
  );
  expect((await owner.request(`${team}/shares/${fresh.shareId}`)).status).toBe(
    404,
  );
  const wrongName = await owner.request(team, "DELETE", {
    confirmWorkspaceId: owner.account.workspace.id,
    confirmName: "wrong",
  });
  expect(wrongName.status).toBe(409);
  expect(await wrongName.json()).toEqual({
    error: "workspace_confirmation_mismatch",
  });
  await expectOk(
    await owner.request(team, "DELETE", {
      confirmWorkspaceId: owner.account.workspace.id,
      confirmName: owner.account.workspace.name,
    }),
  );
  expect((await member.request(`${team}/shares`)).status).toBe(404);
  await expectOk(await member.request(`/v1/memories/${privateMemory.id}`));
  const replacement = await getJson<AccountResponse>(
    await owner.request("/v1/account"),
  );
  expect(replacement.workspace.id).not.toBe(owner.account.workspace.id);
}, 45_000);

test("accepted shared reads stay read-only and sharer account deletion preserves other tenants", async () => {
  const worker = await startWorker({
    BETTER_AUTH_SECRET: "test-secret-that-is-long-enough-for-better-auth",
  });
  workers.push(worker);
  const signup = async (name: string) => {
    const email = `${name}-${crypto.randomUUID()}@example.com`;
    const response = await worker.fetch("/api/__test/session", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name, email }),
    });
    await expectOk(response);
    const cookie = getCookieHeader(response);
    const request = (path: string, method = "GET", body?: unknown) =>
      worker.fetch(path, {
        method,
        headers: { cookie, "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    const account = await getJson<AccountResponse>(
      await request("/v1/account"),
    );
    return { email, request, account };
  };
  const owner = await signup("SurvivingOwner");
  const member = await signup("DepartingSharer");
  const outsider = await signup("UnrelatedTenant");
  const team = `/v1/workspaces/${owner.account.workspace.id}`;
  const invitation = await getJson<{ invitationId: string; token: string }>(
    await owner.request(`${team}/invitations`, "POST", { email: member.email }),
  );
  await expectOk(
    await member.request(
      `/v1/workspace-invitations/${invitation.invitationId}/accept`,
      "POST",
      { token: invitation.token },
    ),
  );
  const selected = await getJson<MemoryResponse>(
    await member.request("/v1/memories", "POST", {
      content: "Departure canary selected memory",
      metadata: { secret: "private-canary" },
    }),
  );
  const survivor = await getJson<MemoryResponse>(
    await outsider.request("/v1/memories", "POST", {
      content: "Unrelated tenant survives account deletion",
    }),
  );
  const shared = await getJson<{ shareId: string }>(
    await member.request(`${team}/shares`, "POST", {
      memoryId: selected.id,
      requestId: crypto.randomUUID(),
    }),
  );
  const sharedPath = `${team}/shares/${shared.shareId}`;
  expect(
    await getJson<Record<string, unknown>>(await owner.request(sharedPath)),
  ).toMatchObject({
    content: selected.content,
    ownerUserId: member.account.user.id,
  });
  for (const method of ["PATCH", "DELETE"]) {
    expect(
      (
        await owner.request(
          `/v1/memories/${selected.id}`,
          method,
          method === "PATCH" ? { content: "Unauthorized replacement" } : {},
        )
      ).status,
    ).toBe(404);
  }
  expect(
    await getJson<SearchResponse[]>(
      await owner.request("/v1/search", "POST", { q: "Departure canary" }),
    ),
  ).toEqual([]);
  expect(
    await getJson<GraphExportResponse>(
      await owner.request("/v1/exports", "POST"),
    ),
  ).toMatchObject({ memoryCount: 0 });
  expect(
    await getJson<MemoryResponse>(
      await member.request(`/v1/memories/${selected.id}`),
    ),
  ).toMatchObject({ content: selected.content, status: "active" });
  expect(
    (
      await getJson<{ items: Array<{ shareId: string }> }>(
        await owner.request(`${team}/shares`),
      )
    ).items,
  ).toEqual([expect.objectContaining({ shareId: shared.shareId })]);
  expect(
    (
      await getJson<{ items: Array<{ shareId: string }> }>(
        await owner.request(`${team}/search`, "POST", {
          q: "Departure canary",
        }),
      )
    ).items,
  ).toEqual([expect.objectContaining({ shareId: shared.shareId })]);
  const deletion = await getJson<AccountDeletionResponse>(
    await member.request("/v1/account", "DELETE", {
      confirmEmail: member.email,
      confirmTenantId: member.account.workspace.tenantId,
    }),
  );
  expect(deletion.controlPlane.userDeleted).toBe(true);
  expect(deletion.graph.memoriesDeleted).toBe(1);
  expect((await member.request("/v1/account")).status).toBe(401);
  expect((await owner.request(sharedPath)).status).toBe(404);
  expect(
    (await getJson<{ items: unknown[] }>(await owner.request(`${team}/shares`)))
      .items,
  ).toEqual([]);
  expect(
    (
      await getJson<{ items: unknown[] }>(
        await owner.request(`${team}/search`, "POST", {
          q: "Departure canary",
        }),
      )
    ).items,
  ).toEqual([]);
  expect(
    (await getJson<AccountResponse>(await owner.request("/v1/account")))
      .workspace.id,
  ).toBe(owner.account.workspace.id);
  expect(
    await getJson<MemoryResponse>(
      await outsider.request(`/v1/memories/${survivor.id}`),
    ),
  ).toMatchObject({ content: survivor.content, status: "active" });
}, 45_000);

test("failed share directory cleanup denies access and a retry completes revocation", async () => {
  const worker = await startWorker({
    BETTER_AUTH_SECRET: "test-secret-that-is-long-enough-for-better-auth",
  });
  workers.push(worker);
  const signup = async (name: string) => {
    const email = `${name}-${crypto.randomUUID()}@example.com`;
    const response = await worker.fetch("/api/__test/session", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name, email }),
    });
    await expectOk(response);
    const cookie = getCookieHeader(response);
    const request = (path: string, method = "GET", body?: unknown) =>
      worker.fetch(path, {
        method,
        headers: { cookie, "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    return {
      email,
      request,
      account: await getJson<AccountResponse>(await request("/v1/account")),
    };
  };
  const owner = await signup("RetryOwner"),
    reader = await signup("RetryReader"),
    outsider = await signup("RetryOutsider");
  const team = `/v1/workspaces/${owner.account.workspace.id}`;
  const path = `${team}/shares`;
  const invitation = await getJson<{ invitationId: string; token: string }>(
    await owner.request(`${team}/invitations`, "POST", { email: reader.email }),
  );
  await expectOk(
    await reader.request(
      `/v1/workspace-invitations/${invitation.invitationId}/accept`,
      "POST",
      { token: invitation.token },
    ),
  );
  const memory = await getJson<MemoryResponse>(
    await owner.request("/v1/memories", "POST", {
      content: "Revocation retry canary",
    }),
  );
  const share = await getJson<{ shareId: string }>(
    await owner.request(path, "POST", {
      memoryId: memory.id,
      requestId: crypto.randomUUID(),
    }),
  );
  const sharedPath = `${path}/${share.shareId}`;
  const survivor = await getJson<MemoryResponse>(
    await outsider.request("/v1/memories", "POST", {
      content: "Unrelated retry tenant",
    }),
  );
  const otherPath = `/v1/workspaces/${outsider.account.workspace.id}/shares`;
  const otherShare = await getJson<{ shareId: string }>(
    await outsider.request(otherPath, "POST", {
      memoryId: survivor.id,
      requestId: crypto.randomUUID(),
    }),
  );
  const directoryCount = async () =>
    getJson<{ count: number }>(
      await worker.fetch(
        `/api/__test/share-directory-count?${new URLSearchParams({ owner: owner.account.user.id, workspace: owner.account.workspace.id })}`,
      ),
    );
  expect(
    await getJson<{ content: string }>(await reader.request(sharedPath)),
  ).toMatchObject({ content: memory.content });
  expect(await directoryCount()).toEqual({ count: 1 });
  await expectOk(
    await worker.fetch("/api/__test/block-share-delete", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ shareId: share.shareId }),
    }),
  );
  const failed = await owner.request(sharedPath, "DELETE");
  expect(failed.status).toBe(503);
  expect(await failed.json()).toEqual({ error: "workspace_unavailable" });
  // The failure is not atomic: the authoritative DO grant is already revoked,
  // while D1 still has the directory row. That row must never authorize reads.
  expect(await directoryCount()).toEqual({ count: 1 });
  const assertDenied = async () => {
    expect((await reader.request(sharedPath)).status).toBe(404);
    expect(
      (await getJson<{ items: unknown[] }>(await reader.request(path))).items,
    ).toEqual([]);
    expect(
      (
        await getJson<{ items: unknown[] }>(
          await reader.request(`${team}/search`, "POST", {
            q: "Revocation retry",
          }),
        )
      ).items,
    ).toEqual([]);
  };
  await assertDenied();
  expect(
    await getJson<{ content: string }>(
      await outsider.request(`${otherPath}/${otherShare.shareId}`),
    ),
  ).toMatchObject({ content: survivor.content });
  await expectOk(
    await worker.fetch("/api/__test/block-share-delete", { method: "DELETE" }),
  );
  expect(
    await getJson<{ revoked: boolean }>(
      await owner.request(sharedPath, "DELETE"),
    ),
  ).toEqual({ revoked: true });
  expect(await directoryCount()).toEqual({ count: 0 });
  await assertDenied();
  expect(
    await getJson<{ revoked: boolean }>(
      await owner.request(sharedPath, "DELETE"),
    ),
  ).toEqual({ revoked: true });
  await assertDenied();
  expect(
    await getJson<MemoryResponse>(
      await owner.request(`/v1/memories/${memory.id}`),
    ),
  ).toMatchObject({ content: memory.content, status: "active" });
  expect(
    await getJson<MemoryResponse>(
      await outsider.request(`/v1/memories/${survivor.id}`),
    ),
  ).toMatchObject({ content: survivor.content, status: "active" });
  expect(
    (
      await getJson<{ items: Array<{ shareId: string }> }>(
        await outsider.request(otherPath),
      )
    ).items,
  ).toEqual([expect.objectContaining({ shareId: otherShare.shareId })]);
  expect(
    await getJson<{ content: string }>(
      await outsider.request(`${otherPath}/${otherShare.shareId}`),
    ),
  ).toMatchObject({ content: survivor.content });
}, 45_000);

test("worker API manages account workspace and team members", async () => {
  const worker = await startWorker({
    BETTER_AUTH_SECRET: "test-secret-that-is-long-enough-for-better-auth",
  });
  workers.push(worker);

  const email = `workspace-${crypto.randomUUID()}@example.com`;
  const signUp = await worker.fetch("/api/__test/session", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      name: "Workspace Owner",
      email,
    }),
  });
  await expectOk(signUp);
  const cookie = getCookieHeader(signUp);

  const account = await getJson<AccountResponse>(
    await worker.fetch("/v1/account", {
      headers: { cookie },
    }),
  );
  expect(account.user.email).toBe(email);
  expect(account.user.name).toBe("Workspace Owner");
  expect(account.workspace.tenantId).toBe(account.user.id.toLowerCase());
  expect(account.members).toContainEqual(
    expect.objectContaining({
      email,
      role: "owner",
      status: "active",
      userId: account.user.id,
    }),
  );

  const renamed = await getJson<AccountResponse>(
    await worker.fetch("/v1/account/workspace", {
      method: "PATCH",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ name: "Research Memory Team" }),
    }),
  );
  expect(renamed.workspace.name).toBe("Research Memory Team");

  const updatedProfile = await getJson<AccountResponse>(
    await worker.fetch("/v1/account/profile", {
      method: "PATCH",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ name: "Research Lead" }),
    }),
  );
  expect(updatedProfile.user.name).toBe("Research Lead");

  const inviteEmail = `teammate-${crypto.randomUUID()}@example.com`;
  const invited = await getJson<WorkspaceMemberResponse>(
    await worker.fetch("/v1/account/members", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ email: inviteEmail, role: "admin" }),
    }),
  );
  expect(invited).toMatchObject({
    email: inviteEmail,
    role: "admin",
    status: "invited",
  });

  const withInvite = await getJson<AccountResponse>(
    await worker.fetch("/v1/account", {
      headers: { cookie },
    }),
  );
  expect(withInvite.members.map((member) => member.email)).toContain(
    inviteEmail,
  );

  const owner = withInvite.members.find((member) => member.role === "owner");
  expect(owner).toBeTruthy();
  const removeOwner = await worker.fetch(`/v1/account/members/${owner?.id}`, {
    method: "DELETE",
    headers: { cookie },
  });
  expect(removeOwner.status).toBe(403);

  const afterRemove = await getJson<AccountResponse>(
    await worker.fetch(`/v1/account/members/${invited.id}`, {
      method: "DELETE",
      headers: { cookie },
    }),
  );
  expect(afterRemove.members.map((member) => member.id)).not.toContain(
    invited.id,
  );

  const firstAccountMemory = await getJson<MemoryResponse>(
    await worker.fetch("/v1/memories", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({
        content: "Account deletion must purge session-backed graph data.",
        tags: ["privacy"],
      }),
    }),
  );
  const secondAccountMemory = await getJson<MemoryResponse>(
    await worker.fetch("/v1/memories", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({
        content: "Account deletion should remove related graph edges too.",
        tags: ["privacy"],
      }),
    }),
  );
  await expectOk(
    await worker.fetch("/v1/graph/edges", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({
        sourceId: firstAccountMemory.id,
        targetId: secondAccountMemory.id,
        relationship: "supports",
      }),
    }),
  );
  const accountExport = await getJson<GraphExportResponse>(
    await worker.fetch("/v1/exports", {
      method: "POST",
      headers: { cookie },
    }),
  );
  expect(accountExport.key).toContain(`${account.workspace.tenantId}/exports/`);

  const mismatchedDeletion = await worker.fetch("/v1/account", {
    method: "DELETE",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({
      confirmEmail: "wrong@example.com",
      confirmTenantId: account.workspace.tenantId,
    }),
  });
  expect(mismatchedDeletion.status).toBe(409);
  expect(await mismatchedDeletion.json()).toMatchObject({
    error: "account_confirmation_mismatch",
  });

  const accountDeletion = await getJson<AccountDeletionResponse>(
    await worker.fetch("/v1/account", {
      method: "DELETE",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({
        confirmEmail: email,
        confirmTenantId: account.workspace.tenantId,
      }),
    }),
  );
  expect(accountDeletion).toMatchObject({
    email,
    tenantId: account.workspace.tenantId,
    controlPlane: {
      userDeleted: true,
      sessionsDeleted: 1,
      ownedWorkspacesDeleted: 1,
    },
    graph: {
      memoriesDeleted: 2,
      vectorIndex: {
        attempted: 2,
      },
      exports: {
        prefix: `${account.workspace.tenantId}/exports/`,
        attempted: 1,
        deleted: 1,
        failed: 0,
      },
    },
  });
  expect(accountDeletion.graph.edgesDeleted).toBeGreaterThanOrEqual(1);

  const accountAfterDeletion = await worker.fetch("/v1/account", {
    headers: { cookie },
  });
  expect(accountAfterDeletion.status).toBe(401);
  const purgedAccountGraph = await getJson<MemoryResponse[]>(
    await worker.fetch("/v1/memories", {
      headers: tenantHeaders(account.workspace.tenantId),
    }),
  );
  expect(purgedAccountGraph).toEqual([]);
}, 45_000);

test("ingestion extracts entities, links graph neighbors, and improves recall", async () => {
  const worker = await startWorker();
  workers.push(worker);

  const tenant = `tenant-rag-${crypto.randomUUID()}`;
  const anchor = await createMemory(worker, tenant, {
    content: "Boris maintains Graph Indexing for OpenMemory retrieval.",
    tags: ["architecture"],
  });

  const ingested = await getJson<IngestResponse>(
    await worker.fetch("/v1/ingest", {
      method: "POST",
      headers: {
        ...tenantHeaders(tenant),
        "content-type": "application/json",
      },
      body: JSON.stringify({
        content:
          "Graph Indexing improves recall quality by expanding related memories.",
        source: "conversation",
      }),
    }),
  );
  expect(ingested.memory.entityIds).toContain("graph-indexing");
  expect(ingested.edges).toContainEqual(
    expect.objectContaining({
      sourceId: ingested.memory.id,
      targetId: anchor.id,
      relationship: "shares_entity",
    }),
  );

  const results = await search(worker, tenant, {
    q: "Boris",
    limit: 5,
  });
  expect(results).toContainEqual(
    expect.objectContaining({
      id: ingested.memory.id,
      reason: "graph",
    }),
  );
}, 45_000);

test("memory extraction worker enriches relationships into graph edges", async () => {
  const worker = await startWorker();
  workers.push(worker);

  const tenant = `tenant-extraction-${crypto.randomUUID()}`;
  const anchor = await createMemory(worker, tenant, {
    content: "RAG recall uses Vectorize semantic candidates.",
    tags: ["retrieval"],
  });
  const source = await createMemory(worker, tenant, {
    content:
      "Graph Indexing depends on RAG. Vectorize supports Graph Indexing.",
    tags: ["architecture"],
  });

  const enriched = await waitForExtractedMemory(worker, tenant, source.id);
  expect(enriched.entityIds).toEqual(
    expect.arrayContaining(["graph-indexing", "rag", "vectorize"]),
  );
  expect(enriched.metadata.extraction).toMatchObject({
    strategy: "deterministic-worker-v1",
  });

  const neighbors = await getJson<EdgeResponse[]>(
    await worker.fetch(`/v1/graph/${source.id}/neighbors`, {
      headers: tenantHeaders(tenant),
    }),
  );
  expect(neighbors).toContainEqual(
    expect.objectContaining({
      sourceId: source.id,
      targetId: anchor.id,
      relationship: "depends_on",
    }),
  );
}, 45_000);

test("source ingestion chunks documents, preserves provenance, and links chunk graph", async () => {
  const worker = await startWorker();
  workers.push(worker);

  const tenant = `tenant-source-${crypto.randomUUID()}`;
  const anchor = await createMemory(worker, tenant, {
    content: "Boris maintains Graph Indexing for OpenMemory retrieval.",
    tags: ["architecture"],
  });

  const source = await getJson<SourceIngestResponse>(
    await worker.fetch("/v1/sources", {
      method: "POST",
      headers: {
        ...tenantHeaders(tenant),
        "content-type": "application/json",
      },
      body: JSON.stringify({
        title: "OpenMemory architecture notes",
        source: "architecture-doc",
        tags: ["docs"],
        chunkSize: 450,
        overlap: 80,
        content: [
          "Graph Indexing is the retrieval strategy Boris uses to connect related OpenMemory memories.",
          "It links source chunks to canonical facts so recall can expand through Durable Object graph edges.",
          "Workers AI creates embeddings and Vectorize supplies semantic candidates when Cloudflare bindings are available.",
          "The RAG pipeline keeps graph currentness separate from raw document chunks so outdated facts can be superseded.",
          "Document ingestion should preserve provenance, source ids, chunk boundaries, titles, and relationships between adjacent chunks.",
          "Graph Indexing also helps a later query about Boris discover nearby source material even when the exact chunk does not mention every keyword.",
        ].join(" "),
      }),
    }),
  );

  expect(source.sourceId).toMatch(/^src_/);
  expect(source.chunkCount).toBeGreaterThan(1);
  expect(source.memories).toHaveLength(source.chunkCount);
  expect(source.memories[0]?.metadata).toMatchObject({
    sourceId: source.sourceId,
    title: "OpenMemory architecture notes",
    chunkIndex: 0,
    chunkCount: source.chunkCount,
  });
  expect(source.memories[0]?.metadata.ingestion).toMatchObject({
    strategy: "chunked-source-v1",
  });
  expect(source.edges).toContainEqual(
    expect.objectContaining({
      sourceId: source.memories[0]?.id,
      targetId: source.memories[1]?.id,
      relationship: "next_chunk",
    }),
  );
  expect(source.edges).toContainEqual(
    expect.objectContaining({
      targetId: anchor.id,
      relationship: "shares_entity",
    }),
  );
  const stats = await getJson<GraphStatsResponse>(
    await worker.fetch("/v1/graph/stats", {
      headers: tenantHeaders(tenant),
    }),
  );
  expect(stats.activeMemories).toBe(source.chunkCount + 1);
  expect(stats.totalEdges).toBeGreaterThanOrEqual(source.chunkCount);
  expect(stats.entityCount).toBeGreaterThan(0);

  const results = await search(worker, tenant, {
    q: "Workers AI Vectorize source chunks",
    limit: 5,
  });
  expect(
    results.some((result) => result.metadata.sourceId === source.sourceId),
  ).toBe(true);
}, 45_000);

test("conversation ingestion preserves turns, conversation id, and graph links", async () => {
  const worker = await startWorker();
  workers.push(worker);

  const tenant = `tenant-conversation-${crypto.randomUUID()}`;
  const conversationId = `chat-${crypto.randomUUID()}`;
  const anchor = await createMemory(worker, tenant, {
    content: "Atlas launch decisions should be recoverable across AI chats.",
    tags: ["atlas", "launch"],
  });

  const transcript = await getJson<SourceIngestResponse>(
    await worker.fetch("/v1/conversations", {
      method: "POST",
      headers: {
        ...tenantHeaders(tenant),
        "content-type": "application/json",
      },
      body: JSON.stringify({
        conversationId,
        title: "Atlas planning chat",
        tags: ["chat", "atlas"],
        chunkSize: 450,
        overlap: 80,
        messages: [
          {
            role: "system",
            content: "Keep durable project decisions concise.",
            timestamp: "2026-07-18T20:00:00.000Z",
          },
          {
            role: "user",
            content:
              "Atlas launch is moving to Tuesday and the dashboard should show launch evidence.",
            timestamp: "2026-07-18T20:01:00.000Z",
          },
          {
            role: "assistant",
            content:
              "I will remember that Atlas launch moved to Tuesday and link it to evidence dashboard work.",
            timestamp: "2026-07-18T20:02:00.000Z",
          },
          {
            role: "user",
            content:
              "Make sure future recall connects this conversation with launch decisions.",
            timestamp: "2026-07-18T20:03:00.000Z",
          },
        ],
      }),
    }),
  );

  expect(transcript.sourceId).toMatch(/^src_/);
  expect(transcript.chunkCount).toBeGreaterThan(0);
  expect(transcript.memories[0]).toMatchObject({
    conversationId,
    source: "conversation",
    type: "episode",
  });
  expect(transcript.memories[0]?.tags).toContain("conversation");
  expect(transcript.memories[0]?.metadata).toMatchObject({
    sourceId: transcript.sourceId,
    title: "Atlas planning chat",
    conversationId,
    messageStartIndex: 0,
    ingestion: {
      strategy: "conversation-transcript-v1",
    },
  });
  expect(transcript.memories[0]?.content).toContain("user @");
  expect(transcript.edges).toContainEqual(
    expect.objectContaining({
      targetId: anchor.id,
      relationship: "shares_entity",
    }),
  );

  const results = await search(worker, tenant, {
    q: "Atlas launch Tuesday conversation evidence",
    limit: 5,
  });
  expect(
    results.some((result) => result.conversationId === conversationId),
  ).toBe(true);
}, 45_000);

test("async source ingestion queues a durable job and completes the graph pipeline", async () => {
  const worker = await startWorker();
  workers.push(worker);

  const tenant = `tenant-async-source-${crypto.randomUUID()}`;
  const anchor = await createMemory(worker, tenant, {
    content: "Boris maintains Graph Indexing for async OpenMemory retrieval.",
    tags: ["architecture"],
  });

  const queued = await getJson<SourceIngestJobResponse>(
    await worker.fetch("/v1/sources/async", {
      method: "POST",
      headers: {
        ...tenantHeaders(tenant),
        "content-type": "application/json",
      },
      body: JSON.stringify({
        title: "Async source notes",
        source: "async-architecture-doc",
        tags: ["docs", "async"],
        chunkSize: 450,
        overlap: 80,
        content: [
          "Graph Indexing connects queued source chunks with existing memories.",
          "Cloudflare Queues accepts the ingestion request before heavier chunking and embedding work starts.",
          "Cloudflare Workflows coordinates the durable processing step so retries do not lose source provenance.",
          "Boris should be discoverable through graph expansion after the async source job completes.",
        ].join(" "),
      }),
    }),
  );

  expect(queued.sourceId).toMatch(/^src_/);
  expect(queued.status).toBe("queued");
  expect(queued.metadata).toMatchObject({
    strategy: "queue-workflow-source-ingestion-v1",
  });

  const completed = await waitForSourceJob(worker, tenant, queued.sourceId);
  expect(completed.status).toBe("completed");
  expect(completed.result).toMatchObject({
    sourceId: queued.sourceId,
  });
  expect(completed.result?.chunkCount).toBeGreaterThan(0);
  expect(completed.result?.memoryIds.length).toBe(completed.result?.chunkCount);

  const neighbors = await getJson<EdgeResponse[]>(
    await worker.fetch(`/v1/graph/${anchor.id}/neighbors`, {
      headers: tenantHeaders(tenant),
    }),
  );
  expect(neighbors).toContainEqual(
    expect.objectContaining({
      targetId: anchor.id,
      relationship: "shares_entity",
    }),
  );

  const results = await search(worker, tenant, {
    q: "queued durable workflows source provenance",
    limit: 5,
  });
  expect(
    results.some((result) => result.metadata.sourceId === queued.sourceId),
  ).toBe(true);
}, 60_000);

test("async conversation ingestion queues a durable transcript job", async () => {
  const worker = await startWorker();
  workers.push(worker);

  const tenant = `tenant-async-conversation-${crypto.randomUUID()}`;
  const conversationId = `chat-async-${crypto.randomUUID()}`;

  const queued = await getJson<SourceIngestJobResponse>(
    await worker.fetch("/v1/conversations/async", {
      method: "POST",
      headers: {
        ...tenantHeaders(tenant),
        "content-type": "application/json",
      },
      body: JSON.stringify({
        conversationId,
        title: "Async transcript notes",
        tags: ["chat", "async"],
        messages: [
          {
            role: "user",
            content:
              "OpenMemory should ingest AI chat transcripts through Cloudflare Queues.",
          },
          {
            role: "assistant",
            content:
              "The transcript pipeline should preserve role order and conversation ids.",
          },
        ],
      }),
    }),
  );

  expect(queued.sourceId).toMatch(/^src_/);
  expect(queued.status).toBe("queued");
  expect(queued.metadata).toMatchObject({
    kind: "conversation",
    conversationId,
    strategy: "queue-workflow-conversation-ingestion-v1",
  });

  const completed = await waitForSourceJob(worker, tenant, queued.sourceId);
  expect(completed.status).toBe("completed");
  expect(completed.result).toMatchObject({
    sourceId: queued.sourceId,
    chunkCount: 1,
  });

  const results = await search(worker, tenant, {
    q: "AI chat transcripts role order conversation ids",
    limit: 5,
  });
  expect(
    results.some((result) => result.conversationId === conversationId),
  ).toBe(true);
}, 60_000);

test("recall benchmark preserves ranking quality across MemoryBench-style fixtures", async () => {
  const worker = await startWorker();
  workers.push(worker);

  const tenant = `tenant-benchmark-${crypto.randomUUID()}`;
  const targetSpecs = [
    {
      key: "maya-review",
      query: "Maya TypeScript review preference",
      content: "Maya prefers concise TypeScript code reviews.",
      tags: ["people", "reviews"],
      type: "preference",
      importance: 0.9,
    },
    {
      key: "atlas-day",
      query: "Atlas launch moved day",
      content: "The Atlas launch decision was moved to Tuesday.",
      tags: ["projects", "launch"],
      type: "decision",
      importance: 0.85,
    },
    {
      key: "boris-retrieval",
      query: "Boris retrieval",
      content: "Boris maintains Graph Indexing for OpenMemory retrieval.",
      tags: ["architecture"],
      type: "fact",
      importance: 0.8,
    },
    {
      key: "nina-standup",
      query: "Nina standup agenda preference",
      content: "Nina prefers morning standups with written agendas.",
      tags: ["people", "meetings"],
      type: "preference",
      importance: 0.82,
    },
    {
      key: "hermes-export",
      query: "Hermes graph backup export target",
      content: "The Hermes ingestion workflow exports graph backups to R2.",
      tags: ["projects", "ingestion"],
      type: "decision",
      importance: 0.88,
    },
    {
      key: "chunk-metadata",
      query: "source chunk title index metadata",
      content:
        "OpenMemory source chunks preserve title and chunk index metadata.",
      tags: ["docs", "sources"],
      type: "insight",
      importance: 0.78,
    },
    {
      key: "ada-timezone",
      query: "Ada timezone planning",
      content: "Ada plans retrospectives in Mountain time after lunch.",
      tags: ["people", "calendar"],
      type: "preference",
      importance: 0.77,
    },
    {
      key: "phoenix-owner",
      query: "Phoenix search owner",
      content: "Phoenix search relevance is owned by Priya.",
      tags: ["projects", "search"],
      type: "fact",
      importance: 0.86,
    },
    {
      key: "security-review",
      query: "security review requirement before launch",
      content: "Security review must pass before the public launch checklist.",
      tags: ["launch", "security"],
      type: "decision",
      importance: 0.9,
    },
    {
      key: "mcp-scope",
      query: "MCP client write scope",
      content: "MCP clients need memory:write scope to store new facts.",
      tags: ["mcp", "oauth"],
      type: "fact",
      importance: 0.83,
    },
    {
      key: "dashboard-theme",
      query: "dashboard shadcn theme baseline",
      content: "The hosted dashboard should keep shadcn defaults as baseline.",
      tags: ["ui", "shadcn"],
      type: "preference",
      importance: 0.74,
    },
    {
      key: "queue-dlq",
      query: "failed source ingestion queue destination",
      content:
        "Failed source ingestion jobs retry before landing in the dead-letter queue.",
      tags: ["queues", "operations"],
      type: "insight",
      importance: 0.79,
    },
  ] as const;
  const targets = new Map<string, MemoryResponse>();
  for (const spec of targetSpecs) {
    targets.set(
      spec.key,
      await createMemory(worker, tenant, {
        content: spec.content,
        tags: [...spec.tags],
        type: spec.type,
        importance: spec.importance,
      }),
    );
  }

  await getJson<IngestResponse>(
    await worker.fetch("/v1/ingest", {
      method: "POST",
      headers: {
        ...tenantHeaders(tenant),
        "content-type": "application/json",
      },
      body: JSON.stringify({
        content:
          "Graph Indexing expands related OpenMemory memories during recall.",
        source: "benchmark",
      }),
    }),
  );

  for (const content of [
    "The coffee machine requires descaling every Friday.",
    "Atlas coffee chat moved to Thursday.",
    "Hermes courier schedule is unrelated to graph exports.",
    "Maya likes long-form prose in book club notes.",
    "Phoenix office search badges are printed near reception.",
    "OAuth client lunches do not require memory scopes.",
    "The dashboard theme party uses confetti outside the app.",
    "Queue trivia night starts after operations office hours.",
  ]) {
    await createMemory(worker, tenant, {
      content,
      tags: ["distractor"],
    });
  }

  const cases = targetSpecs.map((spec) => ({
    key: spec.key,
    query: spec.query,
    targetId: targets.get(spec.key)?.id ?? "",
  }));

  const reciprocalRanks = await Promise.all(
    cases.map(async (benchmarkCase) => {
      const results = await search(worker, tenant, {
        q: benchmarkCase.query,
        limit: 5,
      });
      return reciprocalRank(results, benchmarkCase.targetId);
    }),
  );
  const hitAt3 = await Promise.all(
    cases.map(async (benchmarkCase) => {
      const results = await search(worker, tenant, {
        q: benchmarkCase.query,
        limit: 3,
      });
      return results.some((result) => result.id === benchmarkCase.targetId)
        ? 1
        : 0;
    }),
  );
  const meanReciprocalRank =
    reciprocalRanks.reduce((total, rank) => total + rank, 0) /
    reciprocalRanks.length;
  const hitAt3Rate =
    hitAt3.reduce<number>((total, hit) => total + hit, 0) / hitAt3.length;

  await appendBenchmarkReport({
    type: "recall-quality",
    tenant,
    cases: cases.length,
    meanReciprocalRank,
    meanReciprocalRankThreshold: 0.84,
    hitAt3Rate,
    hitAt3Threshold: 0.9,
  });

  expect(meanReciprocalRank).toBeGreaterThanOrEqual(0.84);
  expect(hitAt3Rate).toBeGreaterThanOrEqual(0.9);
}, 45_000);

test("deterministic reranker prefers important and confident current memories", async () => {
  const worker = await startWorker();
  workers.push(worker);

  const tenant = `tenant-rerank-${crypto.randomUUID()}`;
  const lowSignal = await createMemory(worker, tenant, {
    content: "Atlas launch owner is Riley.",
    tags: ["atlas"],
    confidence: 0.2,
    importance: 0.1,
  });
  const highSignal = await createMemory(worker, tenant, {
    content: "Atlas launch owner is Morgan.",
    tags: ["atlas"],
    confidence: 0.95,
    importance: 0.95,
  });

  const results = await search(worker, tenant, {
    q: "Atlas launch owner",
    limit: 2,
  });

  expect(results.map((result) => result.id)).toEqual([
    highSignal.id,
    lowSignal.id,
  ]);
}, 45_000);

const requestedScaleGraphSize = Number(process.env.OPENMEMORY_SCALE_GRAPH_SIZE);
// One write per memory: a local tenant is on the pro plan, 5,000 writes a day.
const scaleGraphSize = Number.isFinite(requestedScaleGraphSize)
  ? Math.floor(Math.max(220, Math.min(5_000, requestedScaleGraphSize)))
  : 220;
// Seeding one memory per request makes hundreds of round trips through the local
// dev server, which under heavy load can drop or stall one. Only those transport
// failures are retried, on a fresh worker; a wrong result still fails at once.
const scaleTestOptions = {
  timeout: 300_000,
  retry: {
    count: 2,
    condition: /Network connection lost|aborted due to timeout/,
  },
};

test(
  "graph stats and recall stay bounded on a larger local graph",
  scaleTestOptions,
  async () => {
    const graphSize = scaleGraphSize;
    const worker = await startWorker({
      OPENMEMORY_RATE_LIMIT_PER_MINUTE: String(graphSize + 50),
    });
    workers.push(worker);

    const tenant = `tenant-scale-${crypto.randomUUID()}`;
    const topics = ["Atlas", "Borealis", "Cosmos", "Delta"];
    const seeds = Array.from({ length: graphSize }, (_, index) => {
      const topic = topics[index % topics.length]!;
      return {
        content: `${topic} project memory ${index}: Graph Indexing connects source chunks, decisions, and retrieval notes.`,
        tags: ["scale", topic.toLowerCase()],
        importance: index % 10 === 0 ? 0.9 : 0.5,
      };
    });
    // The last 220 are saved one by one, which links them into the graph. Any
    // before those arrive in one import, so a larger graph needs no more round
    // trips.
    const imported = seeds.slice(0, -220);
    if (imported.length > 0) {
      const now = new Date().toISOString();
      await expectOk(
        await worker.fetch("/v1/imports", {
          method: "POST",
          headers: {
            ...tenantHeaders(tenant),
            "content-type": "application/json",
          },
          body: JSON.stringify({
            confirmTenantId: tenant,
            mode: "merge",
            export: {
              version: 1,
              exportedAt: now,
              memories: imported.map((seed) => ({
                ...seed,
                id: crypto.randomUUID(),
                source: "import",
                metadata: {},
                type: "fact",
                status: "active",
                isLatest: true,
                confidence: 0.8,
                entityIds: [],
                createdAt: now,
                updatedAt: now,
              })),
              edges: [],
            },
          }),
          signal: AbortSignal.timeout(60_000),
        }),
      );
    }
    for (const seed of seeds.slice(-220)) {
      // Every tenth save starts a batch of local extraction workflows, which can
      // hold the next request past the default 10 seconds on a busy machine.
      await createMemory(worker, tenant, seed, AbortSignal.timeout(60_000));
    }

    const stats = await getJson<GraphStatsResponse>(
      await worker.fetch("/v1/graph/stats", {
        headers: tenantHeaders(tenant),
      }),
    );
    expect(stats.activeMemories).toBe(graphSize);
    expect(stats.totalMemories).toBe(graphSize);
    expect(stats.tagCount).toBeGreaterThanOrEqual(5);
    expect(stats.relationshipDistribution.length).toBeGreaterThan(0);
    expect(stats.graphDensity).toBeGreaterThan(0);

    const startedAt = performance.now();
    const results = await search(worker, tenant, {
      q: "Atlas Graph Indexing retrieval notes",
      limit: 10,
    });
    const elapsedMs = performance.now() - startedAt;

    await appendBenchmarkReport({
      type: "graph-scale",
      tenant,
      graphSize,
      activeMemories: stats.activeMemories,
      totalEdges: stats.totalEdges,
      relationshipCount: stats.relationshipCount,
      graphDensity: stats.graphDensity,
      recallLimit: 10,
      recallResultCount: results.length,
      recallElapsedMs: Number(elapsedMs.toFixed(2)),
      recallElapsedThresholdMs: 7_500,
    });

    expect(results).toHaveLength(10);
    expect(results[0]?.content).toContain("Atlas");
    expect(elapsedMs).toBeLessThan(7_500);
  },
);

test("multi-tenant signup isolates users and enforces free/pro tier limits with GitHub upgrade CTA", async () => {
  const proEmail = `pro-${crypto.randomUUID()}@example.com`;
  const worker = await startWorker({
    BETTER_AUTH_SECRET: "test-secret-that-is-long-enough-for-better-auth",
    OPENMEMORY_RATE_LIMIT_PER_MINUTE: "10000",
    OPENMEMORY_PRO_EMAILS: proEmail,
    OPENMEMORY_SUPPORT_REPO: "andrew-bierman/openmemory",
  });
  workers.push(worker);

  const signup = async (name: string, email: string) => {
    const response = await worker.fetch("/api/__test/session", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name, email }),
    });
    await expectOk(response);
    const cookie = getCookieHeader(response);
    const request = (path: string, method = "GET", body?: unknown) =>
      worker.fetch(path, {
        method,
        headers: { cookie, "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    return { email, request };
  };

  const freeA = await signup(
    "FreeA",
    `free-a-${crypto.randomUUID()}@example.com`,
  );
  const freeB = await signup(
    "FreeB",
    `free-b-${crypto.randomUUID()}@example.com`,
  );
  const proUser = await signup("ProUser", proEmail);

  const accountA = await getJson<{
    plan: string;
    limits: {
      dailyWrites: number;
      dailyExports: number;
      maxMemoryChars: number;
    };
    usage: {
      dailyWrites: number;
      dailyExports: number;
      activeMemories: number;
    };
    limitRequestUrl?: string;
  }>(await freeA.request("/v1/account"));
  expect(accountA.plan).toBe("free");
  expect(accountA.limits.dailyWrites).toBe(50);
  expect(accountA.limitRequestUrl).toMatch(
    /^https:\/\/github\.com\/andrew-bierman\/openmemory\/issues\/new\?/,
  );

  const accountPro = await getJson<{
    plan: string;
    limits: { dailyWrites: number };
  }>(await proUser.request("/v1/account"));
  expect(accountPro.plan).toBe("pro");
  expect(accountPro.limits.dailyWrites).toBe(5000);

  // Tenant isolation: FreeA memory is invisible to FreeB
  await expectOk(
    await freeA.request("/v1/memories", "POST", {
      content: "FreeA secret tenant memory",
    }),
  );
  const freeBMemories = await getJson<Array<{ content: string }>>(
    await freeB.request("/v1/memories"),
  );
  expect(freeBMemories).toEqual([]);

  // Oversized memory rejected with 429 + GitHub upgrade CTA on free tier
  const oversized = await freeA.request("/v1/memories", "POST", {
    content: "x".repeat(accountA.limits.maxMemoryChars + 1),
  });
  expect(oversized.status).toBe(400);
  const oversizedBody = (await oversized.json()) as {
    error: string;
    plan: string;
    limitRequestUrl?: string;
    message: string;
  };
  expect(oversizedBody.error).toBe("memory_content_too_large");
  expect(oversizedBody.plan).toBe("free");
  expect(oversizedBody.limitRequestUrl).toBe(accountA.limitRequestUrl);
  expect(oversizedBody.message).toContain(accountA.limitRequestUrl!);

  // Exhaust remaining daily writes on freeA (1 already written -> 49 more)
  for (let i = 1; i < accountA.limits.dailyWrites; i += 1) {
    await expectOk(
      await freeA.request("/v1/memories", "POST", {
        content: `FreeA memory ${i}`,
      }),
    );
  }
  const overDailyWrites = await freeA.request("/v1/memories", "POST", {
    content: "FreeA over daily write quota",
  });
  expect(overDailyWrites.status).toBe(429);
  const writeLimitBody = (await overDailyWrites.json()) as {
    error: string;
    limitRequestUrl?: string;
  };
  expect(writeLimitBody.error).toBe("daily_write_limit_exceeded");
  expect(writeLimitBody.limitRequestUrl).toBe(accountA.limitRequestUrl);

  // FreeA daily export quota
  for (let i = 0; i < accountA.limits.dailyExports; i += 1) {
    await expectOk(await freeA.request("/v1/exports", "POST", {}));
  }
  const overExports = await freeA.request("/v1/exports", "POST", {});
  expect(overExports.status).toBe(429);
  const exportLimitBody = (await overExports.json()) as {
    error: string;
    limitRequestUrl?: string;
  };
  expect(exportLimitBody.error).toBe("daily_export_limit_exceeded");
  expect(exportLimitBody.limitRequestUrl).toBe(accountA.limitRequestUrl);

  // Pro user bypasses free-tier 50 daily write cap
  for (let i = 0; i < 52; i += 1) {
    await expectOk(
      await proUser.request("/v1/memories", "POST", {
        content: `Pro memory ${i}`,
      }),
    );
  }
}, 90_000);

test("Frontier Memory Phase 1: procedures MCP resource, bi-temporal asOf, 2-hop PPR, and MemRL feedback", async () => {
  const worker = await startWorker();
  workers.push(worker);

  const tenant = `tenant-frontier-${crypto.randomUUID()}`;
  const jsonHeaders = {
    ...tenantHeaders(tenant),
    "content-type": "application/json",
  };
  const mcpHeaders = {
    ...jsonHeaders,
    accept: "application/json, text/event-stream",
  };

  // 1. Tri-Memory procedure + openmemory://procedures MCP resource
  const procedure = await createMemory(worker, tenant, {
    content:
      "Always capture a D1 Time Travel checkpoint before remote SQL migrations.",
    tags: ["d1", "ops"],
    type: "procedure",
    importance: 0.9,
  });
  expect(procedure.type).toBe("procedure");
  expect(procedure.accessCount).toBe(0);
  expect(procedure.utilityQ).toBe(0.9);

  const resources = await getJson<JsonRpcResponse>(
    await worker.fetch("/mcp", {
      method: "POST",
      headers: mcpHeaders,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: "res-list",
        method: "resources/list",
      }),
    }),
  );
  expect(resources.error).toBeUndefined();
  expect(JSON.stringify(resources.result)).toContain("openmemory://procedures");

  const procResource = await getJson<JsonRpcResponse>(
    await worker.fetch("/mcp", {
      method: "POST",
      headers: mcpHeaders,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: "res-read-proc",
        method: "resources/read",
        params: { uri: "openmemory://procedures" },
      }),
    }),
  );
  expect(procResource.error).toBeUndefined();
  expect(JSON.stringify(procResource.result)).toContain(
    "Time Travel checkpoint",
  );

  // 2. Bi-Temporal supersession + asOf point-in-time queries on /v1/recall, /v1/context, and MCP recall
  const t1 = "2026-01-10T00:00:00.000Z";
  const tMid = "2026-03-10T00:00:00.000Z";
  const t2 = "2026-06-10T00:00:00.000Z";
  const v1 = await createMemory(worker, tenant, {
    content: "Samir works at Acme Search as a staff engineer.",
    tags: ["people"],
    type: "fact",
    importance: 0.85,
    validFrom: t1,
  });
  const v2 = await getJson<MemoryResponse>(
    await worker.fetch(`/v1/memories/${v1.id}`, {
      method: "PATCH",
      headers: jsonHeaders,
      body: JSON.stringify({
        content: "Samir works at Cloudflare Edge as a principal engineer.",
        relationship: "updates",
        tags: ["people"],
        importance: 0.9,
        validFrom: t2,
      }),
    }),
  );
  expect(v2.supersedesId).toBe(v1.id);

  const storedV1 = await getJson<MemoryResponse>(
    await worker.fetch(`/v1/memories/${v1.id}`, {
      headers: tenantHeaders(tenant),
    }),
  );
  expect(storedV1.status).toBe("superseded");
  expect(storedV1.validUntil).toBe(t2);
  expect(storedV1.supersededAt).toBeTruthy();

  const liveRecall = await getJson<SearchResponse[]>(
    await worker.fetch("/v1/recall", {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ q: "where does Samir work", limit: 5 }),
    }),
  );
  expect(liveRecall.map((m) => m.id)).toContain(v2.id);
  expect(liveRecall.map((m) => m.id)).not.toContain(v1.id);

  const historicalRecall = await getJson<SearchResponse[]>(
    await worker.fetch("/v1/recall", {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({
        q: "where does Samir work",
        limit: 5,
        asOf: tMid,
      }),
    }),
  );
  expect(historicalRecall[0]?.id).toBe(v1.id);
  expect(historicalRecall.map((m) => m.id)).not.toContain(v2.id);

  const historicalContext = await getJson<ContextResponse>(
    await worker.fetch("/v1/context", {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({
        q: "where does Samir work",
        limit: 5,
        includeProfile: true,
        asOf: tMid,
      }),
    }),
  );
  expect(historicalContext.context).toContain("Acme Search");
  expect(historicalContext.context).not.toContain("Cloudflare Edge");

  const mcpHistoricalRecall = await getJson<JsonRpcResponse>(
    await worker.fetch("/mcp", {
      method: "POST",
      headers: mcpHeaders,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: "mcp-asof",
        method: "tools/call",
        params: {
          name: "recall",
          arguments: {
            query: "where does Samir work",
            limit: 5,
            asOf: tMid,
          },
        },
      }),
    }),
  );
  expect(mcpHistoricalRecall.error).toBeUndefined();
  expect(JSON.stringify(mcpHistoricalRecall.result)).toContain("Acme Search");
  expect(JSON.stringify(mcpHistoricalRecall.result)).not.toContain(
    "Cloudflare Edge",
  );

  // Invalid ISO timestamps must return 400 invalid_request (never 500)
  const invalidAsOfRes = await worker.fetch("/v1/recall", {
    method: "POST",
    headers: jsonHeaders,
    body: JSON.stringify({ q: "Samir", asOf: "not-a-timestamp" }),
  });
  expect(invalidAsOfRes.status).toBe(400);
  const invalidAsOfBody = (await invalidAsOfRes.json()) as {
    error: string;
    issues: unknown[];
  };
  expect(invalidAsOfBody.error).toBe("invalid_request");
  expect(Array.isArray(invalidAsOfBody.issues)).toBe(true);

  const invalidValidFromRes = await worker.fetch("/v1/memories", {
    method: "POST",
    headers: jsonHeaders,
    body: JSON.stringify({ content: "Bad timestamp", validFrom: "nope" }),
  });
  expect(invalidValidFromRes.status).toBe(400);

  // 3. 2-Hop PPR associative recall over typed edges
  const hopSeed = await createMemory(worker, tenant, {
    content: "Kestrel billing daemon is maintained by Elena Vance.",
    tags: ["chain"],
    type: "fact",
  });
  const hopBridge = await createMemory(worker, tenant, {
    content: "Elena Vance owns the Helios Ledger service.",
    tags: ["chain"],
    type: "fact",
  });
  const hopTarget = await createMemory(worker, tenant, {
    content: "Helios Ledger settles invoices in Swiss Francs via ISO-20022.",
    tags: ["chain"],
    type: "decision",
    importance: 0.85,
  });
  await addEdge(worker, tenant, {
    sourceId: hopSeed.id,
    targetId: hopBridge.id,
    relationship: "depends_on",
    weight: 0.9,
  });
  await addEdge(worker, tenant, {
    sourceId: hopBridge.id,
    targetId: hopTarget.id,
    relationship: "supports",
    weight: 0.9,
  });

  const pprRecall = await getJson<SearchResponse[]>(
    await worker.fetch("/v1/recall", {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ q: "Kestrel billing daemon", limit: 5 }),
    }),
  );
  expect(pprRecall.map((m) => m.id)).toContain(hopTarget.id);

  // 4. MemRL Q-utility reinforcement via POST /v1/memories/:id/feedback
  const beforeFeedback = await getJson<MemoryResponse>(
    await worker.fetch(`/v1/memories/${hopTarget.id}`, {
      headers: tenantHeaders(tenant),
    }),
  );
  const afterNegative = await getJson<MemoryResponse>(
    await worker.fetch(`/v1/memories/${hopTarget.id}/feedback`, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ helpful: false, weight: 0.5 }),
    }),
  );
  expect(afterNegative.utilityQ).toBeLessThan(beforeFeedback.utilityQ ?? 1);

  const afterPositive = await getJson<MemoryResponse>(
    await worker.fetch(`/v1/memories/${hopTarget.id}/feedback`, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ helpful: true, weight: 0.5 }),
    }),
  );
  expect(afterPositive.utilityQ).toBeGreaterThan(afterNegative.utilityQ ?? 0);
  expect(afterPositive.accessCount).toBeGreaterThan(
    afterNegative.accessCount ?? 0,
  );

  // Missing memory feedback returns 404
  const missingFeedbackRes = await worker.fetch(
    "/v1/memories/mem_missing_feedback/feedback",
    {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ helpful: true }),
    },
  );
  expect(missingFeedbackRes.status).toBe(404);
}, 45_000);

test("paginates /v1/memories and /v1/graph/edges without silent truncation and filters hidden memories", async () => {
  const worker = await startWorker();
  workers.push(worker);

  const tenant = `pagination-${crypto.randomUUID()}`;
  const otherTenant = `pagination-other-${crypto.randomUUID()}`;

  const unauthedEdges = await worker.fetch("/v1/graph/edges");
  expect(unauthedEdges.status).toBe(401);

  const created: MemoryResponse[] = [];
  for (let index = 0; index < 30; index += 1) {
    created.push(
      await createMemory(worker, tenant, {
        content: `paginated memory item ${String(index).padStart(2, "0")}`,
        tags: ["pagination"],
      }),
    );
  }

  // Durable Object SQLite rejects LIKE patterns over 50 bytes, which only shows
  // up in workerd, so search for a longer phrase here.
  const longPhrase =
    "A Deliberately Long Phrase That Runs Well Past The Fifty Byte Pattern Limit";
  const longMatch = await createMemory(worker, otherTenant, {
    content: `Intro. ${longPhrase}. Outro.`,
    tags: [],
  });
  for (const status of ["active", "all"]) {
    const longSearchRes = await worker.fetch(
      `/v1/memories?status=${status}&q=${encodeURIComponent(longPhrase.toLowerCase())}`,
      { headers: tenantHeaders(otherTenant) },
    );
    expect(longSearchRes.status).toBe(200);
    const longSearch = (await longSearchRes.json()) as {
      items: MemoryResponse[];
    };
    expect(longSearch.items.map((item) => item.id)).toEqual([longMatch.id]);
  }

  // Default GET /v1/memories returns all 30 (no 25-item truncation!) with pagination headers.
  const defaultMemoriesRes = await worker.fetch("/v1/memories", {
    headers: tenantHeaders(tenant),
  });
  expect(defaultMemoriesRes.status).toBe(200);
  expect(defaultMemoriesRes.headers.get("x-total-count")).toBe("30");
  expect(defaultMemoriesRes.headers.get("x-has-more")).toBe("false");
  const defaultMemories = (await defaultMemoriesRes.json()) as MemoryResponse[];
  expect(defaultMemories).toHaveLength(30);

  // Offset pagination returns non-overlapping deterministic pages.
  const page1Res = await worker.fetch("/v1/memories?limit=12&offset=0", {
    headers: tenantHeaders(tenant),
  });
  expect(page1Res.headers.get("x-total-count")).toBe("30");
  expect(page1Res.headers.get("x-has-more")).toBe("true");
  const page1 = (await page1Res.json()) as MemoryResponse[];
  expect(page1).toHaveLength(12);

  const page2Res = await worker.fetch("/v1/memories?limit=12&offset=12", {
    headers: tenantHeaders(tenant),
  });
  expect(page2Res.headers.get("x-total-count")).toBe("30");
  expect(page2Res.headers.get("x-has-more")).toBe("true");
  const page2 = (await page2Res.json()) as MemoryResponse[];
  expect(page2).toHaveLength(12);

  const page3Res = await worker.fetch("/v1/memories?limit=12&offset=24", {
    headers: tenantHeaders(tenant),
  });
  expect(page3Res.headers.get("x-total-count")).toBe("30");
  expect(page3Res.headers.get("x-has-more")).toBe("false");
  const page3 = (await page3Res.json()) as MemoryResponse[];
  expect(page3).toHaveLength(6);

  const pagedIds = [...page1, ...page2, ...page3].map((item) => item.id);
  expect(new Set(pagedIds).size).toBe(30);
  expect(pagedIds).toEqual(defaultMemories.map((item) => item.id));

  // Add real persisted edges across nodes.
  for (let index = 0; index < 8; index += 1) {
    await addEdge(worker, tenant, {
      sourceId: created[index]!.id,
      targetId: created[index + 1]!.id,
      relationship: "supports",
      weight: Number((0.95 - index * 0.05).toFixed(2)),
    });
  }

  // Forget created[0] -> edge touching forgotten memory is excluded from GET /v1/graph/edges.
  const forgetRes = await worker.fetch(`/v1/memories/${created[0]!.id}`, {
    method: "DELETE",
    headers: {
      ...tenantHeaders(tenant),
      "content-type": "application/json",
    },
    body: JSON.stringify({ reason: "test-visibility" }),
  });
  expect(forgetRes.status).toBe(200);

  // Supersede created[1] -> active edge listing excludes superseded endpoint, historical includes it.
  const updateRes = await worker.fetch(`/v1/memories/${created[1]!.id}`, {
    method: "PATCH",
    headers: {
      ...tenantHeaders(tenant),
      "content-type": "application/json",
    },
    body: JSON.stringify({
      content: "updated paginated memory 01",
      relationship: "updates",
    }),
  });
  expect(updateRes.status).toBe(200);

  const activeEdgesRes = await worker.fetch(
    "/v1/graph/edges?limit=3&offset=0",
    {
      headers: tenantHeaders(tenant),
    },
  );
  expect(activeEdgesRes.status).toBe(200);
  const activeTotal = Number(activeEdgesRes.headers.get("x-total-count"));
  expect(activeTotal).toBe(6);
  expect(activeEdgesRes.headers.get("x-has-more")).toBe("true");
  const activeEdgesPage1 = (await activeEdgesRes.json()) as EdgeResponse[];
  expect(activeEdgesPage1).toHaveLength(3);
  expect(activeEdgesPage1[0]!.weight).toBeGreaterThanOrEqual(
    activeEdgesPage1[1]!.weight,
  );
  expect(
    activeEdgesPage1.every(
      (edge) =>
        edge.sourceId !== created[0]!.id &&
        edge.targetId !== created[0]!.id &&
        edge.sourceId !== created[1]!.id &&
        edge.targetId !== created[1]!.id,
    ),
  ).toBe(true);

  const activeEdgesPage2Res = await worker.fetch(
    "/v1/graph/edges?limit=3&offset=3",
    {
      headers: tenantHeaders(tenant),
    },
  );
  expect(activeEdgesPage2Res.headers.get("x-has-more")).toBe("false");
  const activeEdgesPage2 = (await activeEdgesPage2Res.json()) as EdgeResponse[];
  expect(activeEdgesPage2).toHaveLength(3);

  const historicalEdgesRes = await worker.fetch(
    "/v1/graph/edges?includeHistorical=true",
    {
      headers: tenantHeaders(tenant),
    },
  );
  expect(historicalEdgesRes.status).toBe(200);
  const historicalEdges = (await historicalEdgesRes.json()) as EdgeResponse[];
  expect(Number(historicalEdgesRes.headers.get("x-total-count"))).toBe(
    historicalEdges.length,
  );
  // Historical includes the updates edge and the edge from superseded created[1] -> created[2],
  // while still excluding edges touching forgotten created[0].
  expect(historicalEdges.some((edge) => edge.relationship === "updates")).toBe(
    true,
  );
  expect(
    historicalEdges.some(
      (edge) =>
        edge.sourceId === created[1]!.id && edge.targetId === created[2]!.id,
    ),
  ).toBe(true);
  expect(
    historicalEdges.every(
      (edge) =>
        edge.sourceId !== created[0]!.id && edge.targetId !== created[0]!.id,
    ),
  ).toBe(true);

  // Tenant isolation check.
  const otherEdgesRes = await worker.fetch("/v1/graph/edges", {
    headers: tenantHeaders(otherTenant),
  });
  expect(otherEdgesRes.status).toBe(200);
  expect(otherEdgesRes.headers.get("x-total-count")).toBe("0");
  expect(await otherEdgesRes.json()).toEqual([]);
}, 60_000);

test("dream journal analyzes, applies, reverts graph proposals and enforces Pro gate on useAi", async () => {
  const worker = await startWorker({
    OPENMEMORY_LOCAL_PLAN: "free",
  });
  workers.push(worker);

  const tenant = `dream-tenant-${crypto.randomUUID()}`;
  const headers = {
    ...tenantHeaders(tenant),
    "content-type": "application/json",
  };

  // Seed duplicate pair, unlinked related facts, and 3 related episodes
  const dupA = await createMemory(worker, tenant, {
    content:
      "Release workflow runs bun verify and wrangler tests before deploy",
    tags: ["release"],
  });
  const dupB = await createMemory(worker, tenant, {
    content:
      "Release workflow runs bun verify and wrangler tests before deploy to edge",
    tags: ["release", "ci"],
  });
  const ep1 = await createMemory(worker, tenant, {
    content: "Migration drill: snapshot D1 bookmark before applying schema.",
    tags: ["d1-runbook"],
    type: "episode",
  });
  const ep2 = await createMemory(worker, tenant, {
    content: "Migration drill: verify Drizzle checksums locally before deploy.",
    tags: ["d1-runbook"],
    type: "episode",
  });
  const ep3 = await createMemory(worker, tenant, {
    content: "Migration drill: check /health/ready after D1 rollout finishes.",
    tags: ["d1-runbook"],
    type: "episode",
  });

  // Free tier must receive 403 pro_plan_required for useAi: true
  const proGateRes = await worker.fetch("/v1/dream/analyze", {
    method: "POST",
    headers,
    body: JSON.stringify({ useAi: true }),
  });
  expect(proGateRes.status).toBe(403);
  expect(await proGateRes.json()).toMatchObject({
    error: "pro_plan_required",
    plan: "free",
  });

  // Deterministic analysis works on free tier
  const analyzeRes = await worker.fetch("/v1/dream/analyze", {
    method: "POST",
    headers,
    body: JSON.stringify({ useAi: false }),
  });
  expect(analyzeRes.status).toBe(201);
  const run = (await analyzeRes.json()) as {
    id: string;
    status: string;
    useAi: boolean;
    aiUsed: boolean;
    proposals: Array<{ id: string; kind: string; status: string }>;
  };
  expect(run.id).toMatch(/^dream_/);
  expect(run.status).toBe("pending");
  expect(run.useAi).toBe(false);
  expect(run.aiUsed).toBe(false);
  expect(run.proposals.some((p) => p.kind === "merge_duplicate")).toBe(true);
  expect(run.proposals.some((p) => p.kind === "distill_procedure")).toBe(true);

  // List dream runs returns our saved run
  const runs = await getJson<Array<{ id: string; status: string }>>(
    await worker.fetch("/v1/dream/runs?limit=10", {
      headers: tenantHeaders(tenant),
    }),
  );
  expect(runs[0]).toMatchObject({ id: run.id, status: "pending" });

  // Apply the dream run atomically
  const applied = await getJson<{
    run: { id: string; status: string };
    appliedProposalIds: string[];
    createdMemoryIds: string[];
    supersededMemoryIds: string[];
  }>(
    await worker.fetch(`/v1/dream/runs/${run.id}/apply`, {
      method: "POST",
      headers,
      body: JSON.stringify({}),
    }),
  );
  expect(applied.run.status).toBe("applied");
  expect(applied.appliedProposalIds.length).toBeGreaterThanOrEqual(2);
  expect(applied.createdMemoryIds).toHaveLength(1);
  expect(applied.supersededMemoryIds).toContain(dupA.id);

  const createdProcId = applied.createdMemoryIds[0]!;
  const createdProc = await getJson<MemoryResponse>(
    await worker.fetch(`/v1/memories/${createdProcId}`, {
      headers: tenantHeaders(tenant),
    }),
  );
  expect(createdProc.type).toBe("procedure");
  expect(createdProc.status).toBe("active");

  const dupAAfterApply = await getJson<MemoryResponse>(
    await worker.fetch(`/v1/memories/${dupA.id}`, {
      headers: tenantHeaders(tenant),
    }),
  );
  expect(dupAAfterApply.status).toBe("superseded");
  expect(dupAAfterApply.isLatest).toBe(false);

  const dupBAfterApply = await getJson<MemoryResponse>(
    await worker.fetch(`/v1/memories/${dupB.id}`, {
      headers: tenantHeaders(tenant),
    }),
  );
  expect(dupBAfterApply.tags).toEqual(
    expect.arrayContaining(["release", "ci"]),
  );

  // Revert the dream run (1-click Undo)
  const reverted = await getJson<{
    run: { id: string; status: string };
    revertedProposalIds: string[];
    restoredMemoryIds: string[];
    deletedMemoryIds: string[];
  }>(
    await worker.fetch(`/v1/dream/runs/${run.id}/revert`, {
      method: "POST",
      headers: tenantHeaders(tenant),
    }),
  );
  expect(reverted.run.status).toBe("reverted");
  expect(reverted.restoredMemoryIds).toContain(dupA.id);
  expect(reverted.deletedMemoryIds).toEqual([createdProcId]);

  // Verify restored duplicate is active again and distilled procedure is hidden
  const dupAAfterRevert = await getJson<MemoryResponse>(
    await worker.fetch(`/v1/memories/${dupA.id}`, {
      headers: tenantHeaders(tenant),
    }),
  );
  expect(dupAAfterRevert.status).toBe("active");
  expect(dupAAfterRevert.isLatest).toBe(true);

  const undoneProc = await getJson<MemoryResponse>(
    await worker.fetch(`/v1/memories/${createdProcId}`, {
      headers: tenantHeaders(tenant),
    }),
  );
  expect(undoneProc.status).toBe("forgotten");

  // The merge and its undo are both in the kept memory's history
  const history = await getJson<{
    raw: MemoryResponse;
    revisions: { cause: string }[];
  }>(
    await worker.fetch(`/v1/memories/${dupB.id}/history`, {
      headers: tenantHeaders(tenant),
    }),
  );
  expect(history.raw.id).toBe(dupB.id);
  expect(history.revisions.map((revision) => revision.cause)).toEqual(
    expect.arrayContaining(["dream_apply", "dream_revert"]),
  );
  const missingHistory = await worker.fetch("/v1/memories/nope/history", {
    headers: tenantHeaders(tenant),
  });
  expect(missingHistory.status).toBe(404);

  // A lens over HTTP: saved, assigned, read through, and refused when unknown
  const putLens = await worker.fetch("/v1/lenses/picked", {
    method: "PUT",
    headers,
    body: JSON.stringify({ match: "assigned", consolidated: true }),
  });
  expect(putLens.status).toBe(200);
  const assignLens = await worker.fetch("/v1/lenses/picked/memories", {
    method: "POST",
    headers,
    body: JSON.stringify({ include: [ep1.id] }),
  });
  expect(assignLens.status).toBe(200);
  const scoped = await getJson<MemoryResponse[]>(
    await worker.fetch("/v1/search", {
      method: "POST",
      headers,
      body: JSON.stringify({ q: ep1.content, lens: "picked" }),
    }),
  );
  expect(scoped.map((memory) => memory.id)).toEqual([ep1.id]);
  const unknownLens = await worker.fetch("/v1/search", {
    method: "POST",
    headers,
    body: JSON.stringify({ q: ep1.content, lens: "nope" }),
  });
  expect(unknownLens.status).toBe(404);

  // Original episodes remain intact
  for (const ep of [ep1, ep2, ep3]) {
    const record = await getJson<MemoryResponse>(
      await worker.fetch(`/v1/memories/${ep.id}`, {
        headers: tenantHeaders(tenant),
      }),
    );
    expect(record.status).toBe("active");
  }
}, 60_000);

test("auth helpers keep tenant headers local-only", () => {
  const local = new Request("http://127.0.0.1:54150/v1/memories");
  const deployed = new Request("https://openmemory.example/v1/memories");

  expect(isLocalDevelopmentRequest(local)).toBe(true);
  expect(isLocalDevelopmentRequest(deployed)).toBe(false);

  expect(
    resolveTenant(tenantHeaders("local-user"), {
      allowHeaderTenant: isLocalDevelopmentRequest(local),
    }),
  ).toEqual({ tenantId: "local-user" });

  expect(
    resolveTenant(tenantHeaders("deployed-user"), {
      allowHeaderTenant: isLocalDevelopmentRequest(deployed),
    }),
  ).toMatchObject({
    error: "header_tenant_disabled",
  });
});

test("snapshots and sandboxes let a tenant experiment without breaking the main graph", async () => {
  const worker = await startWorker({ OPENMEMORY_LOCAL_PLAN: "free" });
  workers.push(worker);
  const tenant = `snap-a-${crypto.randomUUID()}`;
  const intruder = `snap-b-${crypto.randomUUID()}`;
  const json = (tenantId: string, extra: Record<string, string> = {}) => ({
    ...tenantHeaders(tenantId),
    "content-type": "application/json",
    ...extra,
  });

  await createMemory(worker, tenant, {
    content: "Main graph remembers the kayak trip to Lake Tahoe.",
    tags: ["travel"],
  });

  // A lens with a hand-picked memory, to survive the purge below.
  const picked = await createMemory(worker, tenant, {
    content: "Paddle sizing chart for the kayak.",
    tags: ["gear"],
  });
  const lensCalls = [
    ["PUT", "/v1/lenses/trip", { name: "Trip", includeTags: ["travel"] }],
    ["POST", "/v1/lenses/trip/memories", { include: [picked.id] }],
  ] as const;
  for (const [method, path, body] of lensCalls) {
    const response = await worker.fetch(path, {
      method,
      headers: json(tenant),
      body: JSON.stringify(body),
    });
    expect(response.status).toBe(200);
  }
  const listTrip = () =>
    worker.fetch("/v1/memories?lens=trip", { headers: tenantHeaders(tenant) });
  const tripBefore = await getJson<{ items: MemoryResponse[] }>(
    await listTrip(),
  );
  expect(tripBefore.items).toHaveLength(2);

  // Named snapshot CRUD.
  const snapshot = await getJson<{
    id: string;
    reason: string;
    memoryCount: number;
  }>(
    await worker.fetch("/v1/snapshots", {
      method: "POST",
      headers: json(tenant),
      body: JSON.stringify({ label: "before experiment" }),
    }),
  );
  expect(snapshot).toMatchObject({ reason: "manual", memoryCount: 2 });
  const listed = await getJson<{
    snapshots: Array<{ id: string; label: string }>;
    limits: { maxSnapshots: number };
  }>(await worker.fetch("/v1/snapshots", { headers: tenantHeaders(tenant) }));
  expect(listed.snapshots).toEqual([
    expect.objectContaining({ id: snapshot.id, label: "before experiment" }),
  ]);
  expect(listed.limits.maxSnapshots).toBe(3);

  // Another tenant cannot see, restore or delete it.
  const foreignDelete = await worker.fetch(`/v1/snapshots/${snapshot.id}`, {
    method: "DELETE",
    headers: tenantHeaders(intruder),
  });
  expect(foreignDelete.status).toBe(404);

  // Free plan caps sandboxes at one.
  const sandbox = await getJson<{ id: string; tenantId: string }>(
    await worker.fetch("/v1/sandboxes", {
      method: "POST",
      headers: json(tenant),
      body: JSON.stringify({ name: "agent experiment" }),
    }),
  );
  expect(sandbox.tenantId).toBe(`${tenant}~sbx-${sandbox.id}`);
  const secondSandbox = await worker.fetch("/v1/sandboxes", {
    method: "POST",
    headers: json(tenant),
    body: JSON.stringify({ name: "too many" }),
  });
  expect(secondSandbox.status).toBe(429);
  expect(await secondSandbox.json()).toMatchObject({
    error: "sandbox_limit_exceeded",
    limit: 1,
  });

  // Writes in the sandbox stay out of the main graph and vice versa.
  const sandboxed = { "x-openmemory-sandbox": sandbox.id };
  const sandboxWrite = await worker.fetch("/v1/memories", {
    method: "POST",
    headers: json(tenant, sandboxed),
    body: JSON.stringify({ content: "Sandbox-only note about rocket fuel." }),
  });
  expect(sandboxWrite.status).toBe(201);
  await createMemory(worker, tenant, {
    content: "Main-only note about garden compost.",
  });
  const parentSearch = await search(worker, tenant, { q: "rocket fuel" });
  expect(parentSearch.map((hit) => hit.content).join(" ")).not.toContain(
    "rocket",
  );
  const sandboxSearch = await getJson<SearchResponse[]>(
    await worker.fetch("/v1/search", {
      method: "POST",
      headers: json(tenant, sandboxed),
      body: JSON.stringify({ q: "garden compost" }),
    }),
  );
  expect(sandboxSearch.map((hit) => hit.content).join(" ")).not.toContain(
    "compost",
  );

  // MCP agents can be pointed at the sandbox with a query parameter.
  const mcpSandboxRecall = await getJson<JsonRpcResponse>(
    await worker.fetch(`/mcp?sandbox=${sandbox.id}`, {
      method: "POST",
      headers: {
        ...tenantHeaders(tenant),
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "recall", arguments: { query: "rocket fuel" } },
      }),
    }),
  );
  expect(JSON.stringify(mcpSandboxRecall.result)).toContain("rocket fuel");
  const mcpParentRecall = await getJson<JsonRpcResponse>(
    await worker.fetch("/mcp", {
      method: "POST",
      headers: {
        ...tenantHeaders(tenant),
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "recall", arguments: { query: "rocket fuel" } },
      }),
    }),
  );
  expect(JSON.stringify(mcpParentRecall.result)).not.toContain("rocket fuel");

  // Forged or foreign sandbox ids are rejected.
  const forged = await worker.fetch("/v1/memories", {
    headers: { ...tenantHeaders(intruder), ...sandboxed },
  });
  expect(forged.status).toBe(404);
  expect(await forged.json()).toMatchObject({ error: "sandbox_not_found" });
  const malformed = await worker.fetch("/v1/memories", {
    headers: { ...tenantHeaders(tenant), "x-openmemory-sandbox": "../x" },
  });
  expect(malformed.status).toBe(400);
  const foreignMcp = await worker.fetch(`/mcp?sandbox=${sandbox.id}`, {
    method: "POST",
    headers: {
      ...tenantHeaders(intruder),
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/list" }),
  });
  expect(foreignMcp.status).toBe(404);
  const nested = await worker.fetch("/v1/snapshots", {
    headers: { ...tenantHeaders(tenant), ...sandboxed },
  });
  expect(nested.status).toBe(409);
  // Plugins live on the parent graph only.
  const sandboxPlugins = await worker.fetch("/v1/plugins", {
    headers: { ...tenantHeaders(tenant), ...sandboxed },
  });
  expect(sandboxPlugins.status).toBe(409);
  expect(await sandboxPlugins.json()).toMatchObject({
    error: "sandbox_not_supported",
  });
  // Sandbox writes and recalls are charged to the owner's daily counters.
  const readUsage = async (extra: Record<string, string> = {}) =>
    (
      await getJson<{
        usage: { dailyWrites: number; activeMemories: number };
      }>(
        await worker.fetch("/v1/readiness", {
          headers: { ...tenantHeaders(tenant), ...extra },
        }),
      )
    ).usage;
  const ownerBefore = await readUsage();
  const chargedWrite = await worker.fetch("/v1/memories", {
    method: "POST",
    headers: json(tenant, sandboxed),
    body: JSON.stringify({ content: "Another sandbox-only note." }),
  });
  expect(chargedWrite.status).toBe(201);
  const ownerAfter = await readUsage();
  expect(ownerAfter.dailyWrites).toBe(ownerBefore.dailyWrites + 1);
  expect(ownerAfter.activeMemories).toBe(ownerBefore.activeMemories);
  expect((await readUsage(sandboxed)).dailyWrites).toBe(ownerAfter.dailyWrites);
  // So are sandbox edges.
  const { id: chargedId } = await getJson<{ id: string }>(chargedWrite);
  const sandboxMemories = await getJson<Array<{ id: string }>>(
    await worker.fetch("/v1/memories", { headers: json(tenant, sandboxed) }),
  );
  const linkedId = sandboxMemories.find(({ id }) => id !== chargedId)?.id;
  const sandboxEdge = await worker.fetch("/v1/graph/edges", {
    method: "POST",
    headers: json(tenant, sandboxed),
    body: JSON.stringify({
      sourceId: chargedId,
      targetId: linkedId,
      relationship: "relates_to",
    }),
  });
  expect(sandboxEdge.status).toBe(201);
  expect((await readUsage()).dailyWrites).toBe(ownerAfter.dailyWrites + 1);

  // Promote: preview leaves the parent alone; apply merges and snapshots.
  const promotePreview = await getJson<{
    preview: boolean;
    impact: { memoriesImported: number };
  }>(
    await worker.fetch(`/v1/sandboxes/${sandbox.id}/promote`, {
      method: "POST",
      headers: json(tenant),
      body: JSON.stringify({ preview: true }),
    }),
  );
  // Only what changed since the fork is promoted: two sandbox notes.
  expect(promotePreview).toMatchObject({
    preview: true,
    impact: { memoriesImported: 2 },
  });
  expect(
    (await search(worker, tenant, { q: "rocket fuel" }))
      .map((hit) => hit.content)
      .join(" "),
  ).not.toContain("rocket");
  const promoted = await worker.fetch(`/v1/sandboxes/${sandbox.id}/promote`, {
    method: "POST",
    headers: json(tenant),
    body: JSON.stringify({}),
  });
  expect(promoted.status).toBe(201);
  expect(promoted.headers.get("x-openmemory-safety-snapshot")).toMatch(
    /^snap_/,
  );
  expect(await promoted.json()).toMatchObject({
    mode: "merge",
    memoriesImported: 2,
    safetySnapshot: { status: "created" },
  });
  expect(
    (await search(worker, tenant, { q: "rocket fuel" }))
      .map((hit) => hit.content)
      .join(" "),
  ).toContain("rocket");

  // Tenant purge always takes a fresh safety snapshot and keeps snapshots.
  const purge = await worker.fetch("/v1/tenant", {
    method: "DELETE",
    headers: json(tenant),
    body: JSON.stringify({ confirmTenantId: tenant }),
  });
  expect(purge.status).toBe(200);
  expect(await purge.json()).toMatchObject({
    safetySnapshot: { status: "created" },
  });

  // Restore the named snapshot: preview first, then apply.
  const mismatch = await worker.fetch(`/v1/snapshots/${snapshot.id}/restore`, {
    method: "POST",
    headers: json(tenant),
    body: JSON.stringify({ confirmTenantId: intruder }),
  });
  expect(mismatch.status).toBe(409);
  const restorePreview = await getJson<{
    preview: boolean;
    incoming: { memories: number };
    existing: { memories: number };
  }>(
    await worker.fetch(`/v1/snapshots/${snapshot.id}/restore`, {
      method: "POST",
      headers: json(tenant),
      body: JSON.stringify({ confirmTenantId: tenant, preview: true }),
    }),
  );
  expect(restorePreview).toMatchObject({
    preview: true,
    incoming: { memories: 2 },
    existing: { memories: 0 },
    lensesRestored: [{ id: "trip", name: "Trip" }],
  });
  expect((await listTrip()).status).toBe(404);
  const restored = await worker.fetch(`/v1/snapshots/${snapshot.id}/restore`, {
    method: "POST",
    headers: json(tenant),
    body: JSON.stringify({ confirmTenantId: tenant }),
  });
  expect(restored.status).toBe(201);
  expect(await restored.json()).toMatchObject({
    mode: "replace",
    memoriesImported: 2,
    pluginsNotRestored: [],
    lensesRestored: [{ id: "trip", name: "Trip" }],
    lensesNotRestored: [],
  });
  expect(await getJson(await listTrip())).toMatchObject({
    items: tripBefore.items.map(({ id, content, tags }) => ({
      id,
      content,
      tags,
    })),
  });
  const afterRestore = await search(worker, tenant, { q: "kayak Tahoe" });
  expect(afterRestore.map((hit) => hit.content).join(" ")).toContain("kayak");

  // Deleting the sandbox frees the slot and makes the header stop resolving.
  const removed = await worker.fetch(`/v1/sandboxes/${sandbox.id}`, {
    method: "DELETE",
    headers: tenantHeaders(tenant),
  });
  expect(removed.status).toBe(200);
  const stale = await worker.fetch("/v1/memories", {
    headers: { ...tenantHeaders(tenant), ...sandboxed },
  });
  expect(stale.status).toBe(404);
  const deleted = await worker.fetch(`/v1/snapshots/${snapshot.id}`, {
    method: "DELETE",
    headers: tenantHeaders(tenant),
  });
  expect(deleted.status).toBe(200);
}, 120_000);

test("memory and edge listings page by cursor with filters, isolation and sandboxes", async () => {
  const worker = await startWorker();
  workers.push(worker);
  const tenant = `page-a-${crypto.randomUUID()}`;
  const other = `page-b-${crypto.randomUUID()}`;
  type Page = {
    items: Array<{ id: string; content: string; type: string }>;
    nextCursor: string | null;
    totalEstimate?: number;
    totalIsLowerBound?: boolean;
  };
  const list = (tenantId: string, query: string, extra = {}) =>
    worker.fetch(`/v1/memories?${query}`, {
      headers: { ...tenantHeaders(tenantId), ...extra },
    });

  const created: string[] = [];
  for (const [index, content] of [
    "Deploy reached 100% done",
    "Deploy reached 100 percent",
    "Rename to snake_case",
    "Rename to snakeXcase",
    "Decision: adopt keyset pagination",
    "Prefers dark mode",
  ].entries()) {
    const memory = await createMemory(worker, tenant, {
      content,
      type: index === 4 ? "decision" : index === 5 ? "preference" : "fact",
      tags: index % 2 === 0 ? ["even"] : ["odd"],
    });
    created.push(memory.id);
  }
  await createMemory(worker, other, { content: "Other tenant 100% private" });

  // Legacy callers keep the bare array and count headers.
  const legacy = await list(tenant, "limit=2&offset=0");
  expect(legacy.status).toBe(200);
  expect(Array.isArray(await legacy.json())).toBe(true);
  expect(legacy.headers.get("x-total-count")).toBe("6");

  // Cursor pages cover every memory exactly once.
  const seen: string[] = [];
  let cursor: string | null = null;
  let first: Page | undefined;
  do {
    const response = await list(
      tenant,
      `format=page&limit=4&sort=created&order=asc${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
    );
    const page = await getJson<Page>(response);
    first ??= page;
    seen.push(...page.items.map((item) => item.id));
    cursor = page.nextCursor;
  } while (cursor);
  expect(new Set(seen).size).toBe(seen.length);
  expect([...seen].sort()).toEqual([...created].sort());
  expect(first?.totalEstimate).toBe(6);
  expect(first?.totalIsLowerBound).toBe(false);

  // Filters and escaped search.
  const percent = await getJson<Page>(await list(tenant, "q=100%25"));
  expect(percent.items.map((item) => item.content)).toEqual([
    "Deploy reached 100% done",
  ]);
  const underscore = await getJson<Page>(await list(tenant, "q=e_c"));
  expect(underscore.items.map((item) => item.content)).toEqual([
    "Rename to snake_case",
  ]);
  const decisions = await getJson<Page>(await list(tenant, "type=decision"));
  expect(decisions.items.map((item) => item.type)).toEqual(["decision"]);
  const even = await getJson<Page>(await list(tenant, "tag=even&limit=200"));
  expect(even.items).toHaveLength(3);

  // Tenant isolation: search never crosses tenants, cursors are tenant-bound.
  const otherSearch = await getJson<Page>(await list(other, "q=100%25"));
  expect(otherSearch.items.map((item) => item.content)).toEqual([
    "Other tenant 100% private",
  ]);
  const firstPage = await getJson<Page>(
    await list(tenant, "format=page&limit=2"),
  );
  const tenantCursor = encodeURIComponent(firstPage.nextCursor ?? "");
  const foreignCursor = await list(other, `limit=2&cursor=${tenantCursor}`);
  expect(foreignCursor.status).toBe(400);
  expect(await foreignCursor.json()).toMatchObject({ error: "invalid_cursor" });

  // Tampered cursors and invalid params are 400s.
  const tampered = await list(tenant, `limit=2&cursor=${tenantCursor}x`);
  expect(tampered.status).toBe(400);
  expect(await tampered.json()).toMatchObject({ error: "invalid_cursor" });
  const withOffset = await list(tenant, "format=page&offset=10");
  expect(withOffset.status).toBe(400);
  expect(await withOffset.json()).toMatchObject({
    error: "invalid_memory_query",
  });
  expect((await list(tenant, "sort=bogus")).status).toBe(400);
  const clamped = await getJson<Page>(
    await list(tenant, "format=page&limit=999"),
  );
  expect(clamped.items).toHaveLength(6);

  // Sandboxes: the new params run against the sandbox graph.
  const sandbox = await getJson<{ id: string }>(
    await worker.fetch("/v1/sandboxes", {
      method: "POST",
      headers: { ...tenantHeaders(tenant), "content-type": "application/json" },
      body: JSON.stringify({ name: "pagination" }),
    }),
  );
  const sandboxed = { "x-openmemory-sandbox": sandbox.id };
  const sandboxWrite = await worker.fetch("/v1/memories", {
    method: "POST",
    headers: {
      ...tenantHeaders(tenant),
      ...sandboxed,
      "content-type": "application/json",
    },
    body: JSON.stringify({ content: "Sandbox-only 100% experiment" }),
  });
  expect(sandboxWrite.status).toBe(201);
  const sandboxSearch = await getJson<Page>(
    await list(tenant, "q=100%25&sort=created&order=asc", sandboxed),
  );
  expect(sandboxSearch.items.map((item) => item.content)).toEqual([
    "Deploy reached 100% done",
    "Sandbox-only 100% experiment",
  ]);
  const parentSearch = await getJson<Page>(await list(tenant, "q=experiment"));
  expect(parentSearch.items).toHaveLength(0);
  // A parent cursor does not position a scan in the sandbox.
  const parentCursorInSandbox = await list(
    tenant,
    `limit=2&cursor=${tenantCursor}`,
    sandboxed,
  );
  expect(parentCursorInSandbox.status).toBe(400);

  // Edge listing pages by cursor too; neighbors report truncation.
  for (const targetId of created.slice(1)) {
    await addEdge(worker, tenant, {
      sourceId: created[0],
      targetId,
      relationship: "relates_to",
    });
  }
  type EdgePage = {
    items: Array<{ sourceId: string; targetId: string }>;
    nextCursor: string | null;
  };
  const edgeKeys = new Set<string>();
  let edgeCursor: string | null = null;
  do {
    const page: EdgePage = await getJson<EdgePage>(
      await worker.fetch(
        `/v1/graph/edges?format=page&limit=2${edgeCursor ? `&cursor=${encodeURIComponent(edgeCursor)}` : ""}`,
        { headers: tenantHeaders(tenant) },
      ),
    );
    for (const edge of page.items) {
      edgeKeys.add(`${edge.sourceId}>${edge.targetId}`);
    }
    edgeCursor = page.nextCursor;
  } while (edgeCursor);
  for (const targetId of created.slice(1)) {
    expect(edgeKeys.has(`${created[0]}>${targetId}`)).toBe(true);
  }
  const neighbors = await worker.fetch(
    `/v1/graph/${created[0]}/neighbors?format=page&limit=2`,
    { headers: tenantHeaders(tenant) },
  );
  expect(neighbors.headers.get("x-openmemory-truncated")).toBe("true");
  expect(await neighbors.json()).toMatchObject({ truncated: true });
}, 120_000);

test("forgotten memories disappear from neighbors and graph stats", async () => {
  const worker = await startWorker();
  workers.push(worker);
  const tenant = `tenant-forget-graph-${crypto.randomUUID()}`;

  const kept = await createMemory(worker, tenant, {
    content: "kept memory about gardening",
    tags: ["kept-tag"],
    entityIds: ["kept-entity"],
  });
  const gone = await createMemory(worker, tenant, {
    content: "secret memory to forget",
    tags: ["gone-tag"],
    entityIds: ["gone-entity"],
  });
  await addEdge(worker, tenant, {
    sourceId: gone.id,
    targetId: kept.id,
    relationship: "supports",
  });
  const getStats = async () =>
    getJson<Record<string, unknown>>(
      await worker.fetch("/v1/graph/stats", { headers: tenantHeaders(tenant) }),
    );
  const before = await getStats();
  expect(before).toMatchObject({ totalEdges: 1 });

  const forgetRes = await worker.fetch(`/v1/memories/${gone.id}`, {
    method: "DELETE",
    headers: {
      ...tenantHeaders(tenant),
      "content-type": "application/json",
    },
    body: JSON.stringify({ reason: "test" }),
  });
  expect(forgetRes.status).toBe(200);

  for (const id of [kept.id, gone.id]) {
    const page = await getJson<{ items: unknown[] }>(
      await worker.fetch(`/v1/graph/${id}/neighbors?format=page`, {
        headers: tenantHeaders(tenant),
      }),
    );
    expect(page).toMatchObject({ items: [], truncated: false });
  }

  expect(await getStats()).toMatchObject({
    totalMemories: 2,
    forgottenMemories: 1,
    totalEdges: 0,
    relationshipCount: 0,
    relationshipDistribution: [],
    graphDensity: 0,
    entityCount: (before.entityCount as number) - 1,
    tagCount: (before.tagCount as number) - 1,
  });
}, 90_000);

async function createMemory(
  worker: WorkerProcess,
  tenantId: string,
  body: Record<string, unknown>,
  signal?: AbortSignal,
) {
  const response = await worker.fetch("/v1/memories", {
    method: "POST",
    headers: {
      ...tenantHeaders(tenantId),
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
    ...(signal ? { signal } : {}),
  });
  expect(response.status, await response.clone().text()).toBe(201);
  return getJson<MemoryResponse>(response);
}

async function addEdge(
  worker: WorkerProcess,
  tenantId: string,
  body: Record<string, unknown>,
) {
  const response = await worker.fetch("/v1/graph/edges", {
    method: "POST",
    headers: {
      ...tenantHeaders(tenantId),
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
  expect(response.status).toBe(201);
  return getJson<EdgeResponse>(response);
}

async function search(
  worker: WorkerProcess,
  tenantId: string,
  body: Record<string, unknown>,
) {
  return getJson<SearchResponse[]>(
    await worker.fetch("/v1/search", {
      method: "POST",
      headers: {
        ...tenantHeaders(tenantId),
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    }),
  );
}

async function waitForSourceJob(
  worker: WorkerProcess,
  tenantId: string,
  sourceId: string,
) {
  const startedAt = Date.now();
  let latest: SourceIngestJobResponse | undefined;

  while (Date.now() - startedAt < 30_000) {
    latest = await getJson<SourceIngestJobResponse>(
      await worker.fetch(`/v1/sources/${sourceId}`, {
        headers: tenantHeaders(tenantId),
      }),
    );

    if (latest.status === "completed") {
      return latest;
    }
    if (latest.status === "failed") {
      throw new Error(
        `Async source ingestion failed: ${JSON.stringify(latest)}`,
      );
    }

    await sleep(500);
  }

  throw new Error(
    `Timed out waiting for source ingestion job: ${JSON.stringify(latest)}`,
  );
}

async function waitForExtractedMemory(
  worker: WorkerProcess,
  tenantId: string,
  memoryId: string,
) {
  const startedAt = Date.now();
  let latest: MemoryResponse | undefined;

  while (Date.now() - startedAt < 20_000) {
    latest = await getJson<MemoryResponse>(
      await worker.fetch(`/v1/memories/${memoryId}`, {
        headers: tenantHeaders(tenantId),
      }),
    );
    const extraction = latest.metadata.extraction as
      Record<string, unknown> | undefined;
    if (
      typeof extraction === "object" &&
      extraction !== null &&
      "relationships" in extraction &&
      extraction.strategy === "deterministic-worker-v1"
    ) {
      return latest;
    }
    await sleep(500);
  }

  throw new Error(
    `Timed out waiting for memory extraction: ${JSON.stringify(latest)}`,
  );
}

function tenantHeaders(tenantId: string) {
  return { "x-openmemory-user-id": tenantId };
}

function reciprocalRank(results: SearchResponse[], targetId: string) {
  const index = results.findIndex((result) => result.id === targetId);
  return index === -1 ? 0 : 1 / (index + 1);
}

async function appendBenchmarkReport(entry: Record<string, unknown>) {
  const reportPath = process.env.OPENMEMORY_BENCHMARK_REPORT;
  if (!reportPath) {
    return;
  }
  const resolvedReportPath = reportPath.startsWith("/")
    ? reportPath
    : join(repoRoot, reportPath);

  await mkdir(dirname(resolvedReportPath), { recursive: true });
  await appendFile(
    resolvedReportPath,
    `${JSON.stringify({
      generatedAt: new Date().toISOString(),
      commit: process.env.GITHUB_SHA ?? process.env.CI_COMMIT_SHA,
      ...entry,
    })}\n`,
  );
}

type MemoryResponse = {
  id: string;
  content: string;
  source: string;
  conversationId?: string;
  tags: string[];
  metadata: Record<string, unknown>;
  type: string;
  status: string;
  isLatest: boolean;
  confidence: number;
  importance: number;
  validFrom?: string;
  validUntil?: string;
  supersededAt?: string;
  accessCount?: number;
  lastAccessedAt?: string;
  utilityQ?: number;
  entityIds: string[];
  supersedesId?: string;
  forgottenAt?: string;
  forgetReason?: string;
  createdAt: string;
  updatedAt: string;
};

type SearchResponse = MemoryResponse & {
  reason: "semantic" | "keyword" | "graph";
  score: number;
};

type EdgeResponse = {
  sourceId: string;
  targetId: string;
  relationship: string;
  weight: number;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
};

type ProfileResponse = {
  summary: string;
};

type ContextResponse = {
  context: string;
};

type JsonRpcResponse = {
  result?: unknown;
  error?: unknown;
};

type OAuthMetadataResponse = {
  issuer: string;
  authorization_endpoint: string;
  registration_endpoint: string;
  scopes_supported: string[];
};

type ProtectedResourceMetadataResponse = {
  resource: string;
  authorization_servers: string[];
  scopes_supported: string[];
  bearer_methods_supported: string[];
};

type OAuthClientResponse = {
  client_id: string;
  token_endpoint_auth_method: string;
};

type OAuthRedirectResponse = {
  url: string;
};

type OAuthConnectionResponse = {
  clientId: string;
  name: string;
  scopes: string[];
};

type OAuthManagedClientResponse = {
  clientId: string;
  name: string;
  redirectUris: string[];
  tokenEndpointAuthMethod: string;
  grantTypes: string[];
  responseTypes: string[];
  scopes: string[];
  public: boolean;
  disabled: boolean;
  requirePKCE: boolean;
  createdAt?: string;
  updatedAt?: string;
};

type OAuthRevokeResponse = {
  clientId: string;
  revoked: boolean;
};

type OAuthDisableClientResponse = {
  clientId: string;
  disabled: boolean;
  revoked: boolean;
};

type AccountResponse = {
  user: {
    id: string;
    email: string;
    name: string;
  };
  workspace: {
    id: string;
    name: string;
    tenantId: string;
  };
  members: WorkspaceMemberResponse[];
};

type AccountDeletionResponse = {
  userId: string;
  email: string;
  tenantId: string;
  controlPlane: {
    oauthAccessTokensDeleted: number;
    oauthRefreshTokensDeleted: number;
    oauthConsentsDeleted: number;
    oauthClientsDeleted: number;
    sessionsDeleted: number;
    authAccountsDeleted: number;
    ownedWorkspacesDeleted: number;
    workspaceMembershipsDeleted: number;
    userDeleted: boolean;
  };
  graph: {
    memoriesDeleted: number;
    edgesDeleted: number;
    tagsDeleted: number;
    entitiesDeleted: number;
    ingestionJobsDeleted: number;
    vectorIndex: {
      attempted: number;
      deleted: number;
      vectorizeConfigured: boolean;
    };
    exports: TenantExportCleanupResponse;
    purgedAt: string;
  };
  deletedAt: string;
};

type WorkspaceMemberResponse = {
  id: string;
  email: string;
  role: "owner" | "admin" | "member";
  status: "active" | "invited";
  userId?: string;
};

type SessionResponse = {
  user: {
    id: string;
    email: string;
  };
};

type ReadinessResponse = {
  service: "openmemory-api";
  tenant: {
    id: string;
    source: "session" | "local-header";
    localDevelopment: boolean;
  };
  graph: {
    activeMemories: number;
    totalMemories: number;
    totalEdges: number;
    relationshipTypes: number;
    graphDensity: number;
  };
  relationships: {
    catalogSize: number;
    top: Array<{
      relationship: string;
      label: string;
      category: string;
      count: number;
    }>;
  };
  bindings: {
    authDb: boolean;
    durableObjects: boolean;
    vectorize: boolean;
    workersAi: boolean;
    r2Exports: boolean;
  };
  auth: {
    mode: "session" | "local-development-header";
  };
  mcp: {
    endpoint: string;
    authorizationServer: string;
    protectedResource: string;
    tools: string[];
  };
  rateLimit: {
    enabled: boolean;
    limitPerMinute: number;
  };
  semanticIndex: SemanticIndexResponse;
  rerank: {
    configured: boolean;
    workersAiConfigured: boolean;
    model?: string;
    timeoutMs: number;
    status: "enabled" | "disabled" | "misconfigured";
  };
};

type IngestResponse = {
  memory: MemoryResponse;
  edges: EdgeResponse[];
};

type SourceIngestResponse = {
  sourceId: string;
  chunkCount: number;
  memories: MemoryResponse[];
  edges: EdgeResponse[];
};

type SourceIngestJobResponse = {
  sourceId: string;
  status: "queued" | "processing" | "completed" | "failed";
  metadata: Record<string, unknown>;
  result?: {
    sourceId: string;
    chunkCount: number;
    memoryIds: string[];
    edgeCount: number;
  };
  error?: Record<string, unknown>;
};

type TenantPurgeResponse = {
  tenantId: string;
  memoriesDeleted: number;
  edgesDeleted: number;
  tagsDeleted: number;
  entitiesDeleted: number;
  ingestionJobsDeleted: number;
  vectorIndex: {
    attempted: number;
    deleted: number;
    vectorizeConfigured: boolean;
  };
  exports: TenantExportCleanupResponse;
  purgedAt: string;
};

type GraphStatsResponse = {
  totalMemories: number;
  activeMemories: number;
  historicalMemories: number;
  forgottenMemories: number;
  totalEdges: number;
  relationshipCount: number;
  relationshipDistribution: Array<{
    relationship: string;
    label: string;
    category: string;
    count: number;
    averageWeight: number;
  }>;
  graphDensity: number;
  entityCount: number;
  tagCount: number;
  generatedAt: string;
};

type GraphRelationshipResponse = {
  relationship: string;
  category: string;
  direction: string;
  label: string;
  defaultWeight: number;
  description: string;
};

type GraphExportResponse = {
  key: string;
  bytes: number;
  memoryCount: number;
  edgeCount: number;
  writtenToR2: boolean;
};

type GraphImportResponse = {
  tenantId: string;
  mode: "replace" | "merge";
  version: 1;
  memoriesImported: number;
  memoriesSkipped?: number;
  memoriesOverwritten?: number;
  memoriesMerged?: number;
  edgesImported: number;
  activeMemoriesIndexed: number;
  merged?: {
    memoriesSkipped: number;
    memoriesOverwritten: number;
    memoriesMerged?: number;
  };
  replaced?: {
    memoriesDeleted: number;
    edgesDeleted: number;
    tagsDeleted: number;
    entitiesDeleted: number;
    ingestionJobsDeleted: number;
    vectorIndex: {
      attempted: number;
      deleted: number;
      vectorizeConfigured: boolean;
    };
    purgedAt: string;
  };
  importedAt: string;
};

type GraphImportPreviewResponse = {
  tenantId: string;
  mode: "replace" | "merge";
  conflictPolicy: "skip" | "overwrite" | "semantic_merge";
  version: 1;
  previewedAt: string;
  incoming: {
    memories: number;
    edges: number;
  };
  existing: {
    memories: number;
    edges: number;
    tags: number;
    entities: number;
    ingestionJobs: number;
  };
  impact: {
    memoriesImported: number;
    memoriesSkipped: number;
    memoriesOverwritten?: number;
    memoriesMerged?: number;
    edgesImported: number;
    wouldDelete: {
      memories: number;
      edges: number;
      tags: number;
      entities: number;
      ingestionJobs: number;
    };
    wouldReplace: boolean;
  };
  conflicts: {
    duplicateMemoryIds: string[];
    duplicateMemoryIdsTruncated: boolean;
    changedMemoryIds: string[];
    changedMemoryIdsTruncated: boolean;
    unchangedMemoryIds: string[];
    unchangedMemoryIdsTruncated: boolean;
    fieldConflicts: Array<{
      id: string;
      fields: string[];
    }>;
    fieldConflictsTruncated: boolean;
  };
  candidates: {
    newMemoryIds: string[];
    newMemoryIdsTruncated: boolean;
  };
};

type IndexRepairResponse = {
  attempted: number;
  expectedVectors: number;
  failed: number;
  indexed: number;
  skipped: number;
  errorSample: Array<{
    vectorId?: string;
    error: string;
  }>;
  purgeableMemories: number;
  semanticIndex: SemanticIndexResponse;
  staleVectors: {
    attempted: number;
    deleted: number;
    vectorizeConfigured: boolean;
  };
  tenantId: string;
  vectorizeConfigured: boolean;
};

type SemanticIndexResponse = {
  configured: boolean;
  workersAiConfigured: boolean;
  vectorizeConfigured: boolean;
  expectedVectors: number;
  staleVectorCandidates: number;
  checkedVectorSample: number;
  missingVectorSample: string[];
  staleVectorSample: string[];
  repairRecommended: boolean;
  status: "current" | "needs_repair" | "unchecked" | "unconfigured";
};

type TenantExportCleanupResponse = {
  r2Configured: boolean;
  prefix: string;
  attempted: number;
  deleted: number;
  failed: number;
  error?: string;
};
