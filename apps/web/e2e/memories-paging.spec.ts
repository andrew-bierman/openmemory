import { expect, type Page, test } from "@playwright/test";

const API_URL = "http://127.0.0.1:54150";
// The table requests 50 rows per page, so 65 memories need a second page.
const SEEDED_COUNT = 65;

// Seeding 65 memories plus several reloads needs more than the 90s default
// on a loaded machine.
test.describe.configure({ mode: "serial", timeout: 180_000 });

test("memories table pages, filters, sorts and searches on the server", async ({
  page,
}) => {
  const tenant = `paging-e2e-${crypto.randomUUID()}`;
  await seedManyMemories(tenant);
  const memoryRequests: URL[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.origin === API_URL && url.pathname === "/v1/memories") {
      memoryRequests.push(url);
    }
  });
  await useLocalTenant(page, tenant);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");

  const count = page.getByTestId("memory-count");
  await expect(count).toContainText(`${SEEDED_COUNT} memories`);
  await expect(count).toContainText("50 loaded");
  // The first request is one 50-row page, not a full load.
  expect(
    memoryRequests.some(
      (url) =>
        url.searchParams.get("format") === "page" &&
        url.searchParams.get("limit") === "50" &&
        !url.searchParams.has("cursor"),
    ),
  ).toBe(true);

  // Infinite scroll: reaching the end of the list loads the second page.
  await expect
    .poll(async () => {
      await page.evaluate(() =>
        window.scrollTo(0, document.documentElement.scrollHeight),
      );
      return page.getByText(`All ${SEEDED_COUNT} loaded`).isVisible();
    })
    .toBe(true);
  expect(memoryRequests.some((url) => url.searchParams.has("cursor"))).toBe(
    true,
  );
  // The oldest memory (from the second page) is reachable at the end.
  await expect
    .poll(async () => {
      await page.evaluate(() =>
        window.scrollTo(0, document.documentElement.scrollHeight),
      );
      return page
        .getByRole("button", { name: /^Paged memory 000 / })
        .isVisible();
    })
    .toBe(true);

  // Changing a filter brings the top of the list back into view.
  const scrolledY = await page.evaluate(() => Math.round(window.scrollY));
  await page.getByLabel("Filter memories by type").click();
  await page.getByRole("option", { name: "decision" }).click();
  await expect(page).toHaveURL(/memoryType=decision/);
  await expect(count).toContainText("12 memories");
  const listTop = () =>
    page.evaluate(() =>
      Math.round(
        document
          .querySelector('[aria-labelledby="memory-records-title"]')
          ?.getBoundingClientRect().top ?? -1,
      ),
    );
  await expect.poll(listTop).toBeGreaterThanOrEqual(0);
  // The list's top edge is back in the viewport (the shorter result set may
  // also shrink the page, so it need not sit flush under the header).
  await expect.poll(listTop).toBeLessThan(800);
  expect(await page.evaluate(() => Math.round(window.scrollY))).toBeLessThan(
    scrolledY,
  );
  expect(
    memoryRequests.some((url) => url.searchParams.get("type") === "decision"),
  ).toBe(true);

  // Sorting by signals is a server sort; the 6-tag memory comes first.
  await page.getByLabel("Filter memories by type").click();
  await page.getByRole("option", { name: "All types" }).click();
  await page.getByRole("button", { name: /Signals/ }).click();
  await expect(page).toHaveURL(/memorySort=signals\.desc/);
  await expect(
    page.getByRole("columnheader", { name: /Signals/ }),
  ).toHaveAttribute("aria-sort", "descending");
  await expect(page.locator("tbody tr").first()).toContainText("needle-signal");
  expect(
    memoryRequests.some(
      (url) =>
        url.searchParams.get("sort") === "signals" &&
        url.searchParams.get("order") === "desc",
    ),
  ).toBe(true);

  // Search is debounced into `q`, survives reload, and is shareable.
  await page.getByLabel("Search memory records").fill("needle-signal");
  await expect(page).toHaveURL(/memorySearch=needle-signal/);
  await expect(count).toHaveText(/^1 memory/);
  expect(
    memoryRequests.some((url) => url.searchParams.get("q") === "needle-signal"),
  ).toBe(true);
  await page.reload();
  await expect(page.getByLabel("Search memory records")).toHaveValue(
    "needle-signal",
  );
  await expect(count).toHaveText(/^1 memory/);

  // Status filter maps to `status`; nothing is forgotten in this tenant.
  await page.goto("/?memoryStatus=forgotten");
  await expect(page.getByLabel("Filter memories by status")).toHaveText(
    "Forgotten",
  );
  await expect(count).toContainText("0 memories");
  await expect(
    page.getByText("No memories match these filters."),
  ).toBeVisible();
  await page.getByLabel("Filter memories by status").click();
  await page.getByRole("option", { name: "Active" }).click();
  await expect(page).not.toHaveURL(/memoryStatus=/);
  await expect(count).toContainText(`${SEEDED_COUNT} memories`);
});

test("Brain renders every seeded memory and reports an explicit node cap", async ({
  page,
}) => {
  const tenant = `paging-brain-e2e-${crypto.randomUUID()}`;
  await seedManyMemories(tenant);
  await useLocalTenant(page, tenant);
  await page.goto("/brain");

  const status = page.getByTestId("graph-load-status");
  await expect(status).toContainText(
    `Loaded ${SEEDED_COUNT} of ~${SEEDED_COUNT} memories`,
  );
  const nodeCount = page.getByTestId("graph-node-count");
  await expect(nodeCount).toContainText(`${SEEDED_COUNT} nodes`);
  const rendered = Number(
    (await nodeCount.textContent())?.match(/(\d+) nodes/)?.[1] ?? 0,
  );
  expect(rendered).toBeGreaterThan(18);
  await expect(page.locator(".graph-node-card")).toHaveCount(SEEDED_COUNT);

  // A lower cap is explicit: the header says how many nodes it hides.
  await page.goto("/brain?graphLimit=25");
  await expect(page.getByLabel("Node cap")).toContainText("25 nodes");
  await expect(nodeCount).toContainText("25 nodes");
  await expect(nodeCount).toContainText(`cap hides 40 of ${SEEDED_COUNT}`);
  await page.getByLabel("Node cap").click();
  await page.getByRole("option", { name: "All nodes" }).click();
  await expect(page).toHaveURL(/graphLimit=all/);
  await expect(nodeCount).toContainText(`${SEEDED_COUNT} nodes`);
  await expect(nodeCount).not.toContainText("cap hides");
});

async function useLocalTenant(page: Page, tenant: string) {
  await page.goto("/");
  await page.evaluate(
    ({ apiUrl, tenantId }) => {
      window.localStorage.setItem("openmemory:apiUrl", apiUrl);
      window.localStorage.setItem("openmemory:tenantId", tenantId);
    },
    { apiUrl: API_URL, tenantId: tenant },
  );
}

/** 65 memories: every fifth is a decision, one carries six tags. */
async function seedManyMemories(tenant: string) {
  const bodies = Array.from({ length: SEEDED_COUNT }, (_, index) => {
    const label = String(index).padStart(3, "0");
    if (index === 30) {
      return {
        content: `Paged memory ${label} needle-signal with many tags`,
        tags: ["alpha", "beta", "gamma", "delta", "epsilon", "zeta"],
        type: "fact",
      };
    }
    return {
      content: `Paged memory ${label} about pagination`,
      tags: [`batch-${index % 7}`],
      type: index % 5 === 0 ? "decision" : "fact",
    };
  });
  // Sequential batches keep creation order (and `updatedAt`) predictable.
  for (let start = 0; start < bodies.length; start += 10) {
    await Promise.all(
      bodies.slice(start, start + 10).map((body) => createMemory(tenant, body)),
    );
  }
}

async function createMemory(
  tenant: string,
  body: { content: string; tags: string[]; type: string },
) {
  // Local wrangler can restart mid-request under load; retry server errors.
  for (let attempt = 1; ; attempt += 1) {
    const response = await fetch(`${API_URL}/v1/memories`, {
      body: JSON.stringify(body),
      headers: {
        "content-type": "application/json",
        "x-openmemory-user-id": tenant,
      },
      method: "POST",
    });
    if (response.ok) {
      return response.json() as Promise<{ id: string }>;
    }
    if (response.status < 500 || attempt >= 3) {
      throw new Error(`POST /v1/memories failed: ${await response.text()}`);
    }
  }
}
