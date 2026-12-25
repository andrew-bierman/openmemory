import { expect, type Page, test } from "@playwright/test";

const API_URL = "http://127.0.0.1:54150";
const LARGE_GRAPH = 2_400;
const PAGE_SIZE = 200;

test.describe.configure({ timeout: 180_000 });

test("Brain loads past 1,000 nodes by default and lists them in steps", async ({
  page,
}) => {
  const pageLimits: string[] = [];
  await routeLargeGraph(page, pageLimits);
  await useLocalTenant(page, `large-graph-${crypto.randomUUID()}`);
  await page.goto("/brain");

  await expect(page.getByTestId("graph-load-status")).toContainText(
    "Loaded 2,400 of ~2,400 memories",
    { timeout: 60_000 },
  );
  const nodeCount = page.getByTestId("graph-node-count");
  await expect(nodeCount).toContainText("2,400 nodes", { timeout: 60_000 });
  await expect(nodeCount).not.toContainText("cap hides");
  // Pages stay at the API's 200-row maximum however large the graph is.
  expect(new Set(pageLimits)).toEqual(new Set([String(PAGE_SIZE)]));

  await expect(page.locator(".graph-node-card")).toHaveCount(100);
  await expect(page.getByTestId("node-card-count")).toHaveText(
    "Listing 100 of 2,400 nodes",
  );
  await page.getByRole("button", { name: "Show more", exact: true }).click();
  await expect(page.locator(".graph-node-card")).toHaveCount(200);

  // An explicit lower cap still says what it leaves out.
  await page.goto("/brain?graphLimit=1000");
  await expect(page.getByTestId("graph-load-status")).toContainText(
    "Loaded 1,000 of ~2,400 memories",
    { timeout: 60_000 },
  );
  await page.getByRole("button", { name: "Load all" }).click();
  await expect(nodeCount).toContainText("2,400 nodes", { timeout: 60_000 });
});

test("Brain shows placeholders, not zero, until memories arrive", async ({
  page,
}) => {
  await useLocalTenant(page, `brain-loading-${crypto.randomUUID()}`);
  let release!: () => void;
  const barrier = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(`${API_URL}/v1/**`, async (route) => {
    await barrier;
    await route.continue();
  });
  await page.goto("/brain");
  const status = page.getByTestId("graph-load-status");
  await expect(status).toContainText("Loading memories…");
  await expect(status).toContainText("— edges");
  await expect(status).not.toContainText("0");
  await expect(page.getByTestId("knowledge-map-skeleton")).toBeVisible();
  await expect(page.getByText("No memories match this filter.")).toHaveCount(0);
  release();
  // This tenant really is empty, so a resolved zero is shown as zero.
  await expect(status).toContainText("Loaded 0 of ~0 memories");
  await expect(status).toContainText("0 edges");
});

test("a failed Brain load offers Retry and recovers", async ({ page }) => {
  const tenant = `brain-retry-${crypto.randomUUID()}`;
  await createMemory(tenant, "Recovered after retry");
  await useLocalTenant(page, tenant);
  let failing = true;
  await page.route(`${API_URL}/v1/memories?*`, (route) =>
    failing ? route.fulfill({ body: "down", status: 503 }) : route.continue(),
  );
  await page.goto("/brain");
  await expect(page.getByText("The knowledge map could not load.")).toBeVisible(
    { timeout: 30_000 },
  );
  failing = false;
  await page
    .getByRole("region", { name: "Graph loading status" })
    .getByRole("button", { name: "Retry" })
    .click();
  await expect(page.getByTestId("graph-node-count")).toContainText("1 nodes");
});

test("memories written elsewhere appear on window focus without a Refresh button", async ({
  page,
}) => {
  const tenant = `focus-${crypto.randomUUID()}`;
  await createMemory(tenant, "First focus memory");
  await page.clock.install();
  await useLocalTenant(page, tenant);
  await page.goto("/");
  const count = page.getByTestId("memory-count");
  await expect(count).toContainText("1 memory");
  await expect(page.getByRole("button", { name: /refresh/i })).toHaveCount(0);

  await createMemory(tenant, "Second focus memory");
  // Past the 15s staleTime, coming back to the window refetches.
  await page.clock.fastForward(20_000);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(count).toContainText("2 memories");
});

async function useLocalTenant(page: Page, tenant: string) {
  await page.addInitScript(
    ({ apiUrl, tenantId }) => {
      window.localStorage.setItem("openmemory:apiUrl", apiUrl);
      window.localStorage.setItem("openmemory:tenantId", tenantId);
    },
    { apiUrl: API_URL, tenantId: tenant },
  );
}

async function createMemory(tenant: string, content: string) {
  const response = await fetch(`${API_URL}/v1/memories`, {
    body: JSON.stringify({ content, tags: [], type: "fact" }),
    headers: {
      "content-type": "application/json",
      "x-openmemory-user-id": tenant,
    },
    method: "POST",
  });
  expect(response.ok).toBe(true);
}

/** Serves a synthetic graph with the API's page shape and page maximum. */
async function routeLargeGraph(page: Page, limits: string[]) {
  const headers = {
    "access-control-allow-credentials": "true",
    "access-control-allow-origin": "http://127.0.0.1:54152",
  };
  const id = (index: number) => `mem-${String(index).padStart(5, "0")}`;
  await page.route(`${API_URL}/v1/memories?*`, async (route) => {
    const params = new URL(route.request().url()).searchParams;
    if (route.request().method() !== "GET") {
      return route.fallback();
    }
    limits.push(params.get("limit") ?? "");
    const start = Number(params.get("cursor") ?? 0);
    const end = Math.min(LARGE_GRAPH, start + PAGE_SIZE);
    const items = Array.from({ length: end - start }, (_, offset) => {
      const index = start + offset;
      const at = new Date(Date.UTC(2026, 0, 1) - index * 60_000).toISOString();
      return {
        accessCount: 0,
        confidence: 1,
        content: `Chunk ${index} of source ${index % 136}`,
        createdAt: at,
        entityIds: [],
        id: id(index),
        importance: 0.5,
        isLatest: true,
        metadata: {},
        status: "active",
        tags: [`source-${index % 136}`],
        type: "fact",
        updatedAt: at,
        utilityQ: 0.5,
        version: 1,
      };
    });
    await route.fulfill({
      headers,
      json: {
        items,
        nextCursor: end < LARGE_GRAPH ? String(end) : null,
        totalEstimate: LARGE_GRAPH,
      },
    });
  });
  await page.route(`${API_URL}/v1/graph/edges?*`, (route) =>
    route.fulfill({
      headers,
      json: {
        items: Array.from({ length: LARGE_GRAPH - 136 }, (_, index) => ({
          createdAt: "2026-01-01T00:00:00.000Z",
          metadata: {},
          relationship: "next_chunk",
          sourceId: id(index),
          targetId: id(index + 136),
          weight: 0.8,
        })),
        nextCursor: null,
        totalEstimate: LARGE_GRAPH - 136,
      },
    }),
  );
}
