import { expect, type Page, test } from "@playwright/test";
import { trackPageErrors } from "./page-errors";

const API_URL = "http://127.0.0.1:54150";

test.describe("Web UX enhancements", () => {
  test("keyboard shortcuts dialog opens on ? and ignores text inputs", async ({
    page,
  }) => {
    const tenant = `ux-shortcuts-${crypto.randomUUID()}`;
    const pageErrors = trackPageErrors(page);

    await seedChain(tenant);
    await useLocalTenant(page, tenant);
    await expect(page.getByTestId("memory-count")).toHaveText("4 memories");

    const recallInput = page.getByLabel("Recall query");
    await recallInput.click();
    await page.keyboard.press("?");
    await expect(page.getByTestId("shortcuts-dialog")).toBeHidden();
    await expect(recallInput).toHaveValue(/\?$/);

    // Blur the input before pressing the global ? shortcut.
    await recallInput.evaluate((element) => {
      if (element instanceof HTMLElement) {
        element.blur();
      }
    });
    await page.keyboard.press("?");

    const dialog = page.getByTestId("shortcuts-dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("Keyboard shortcuts");
    await expect(dialog).toContainText("Go to Brain");

    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    expect(pageErrors).toEqual([]);
  });

  test("RecallForm Clear date clears draft and submitted as-of date", async ({
    page,
  }) => {
    const tenant = `ux-recall-date-${crypto.randomUUID()}`;
    const pageErrors = trackPageErrors(page);

    await seedChain(tenant);
    await useLocalTenant(page, tenant);
    // The count only renders from client data, so it proves the form has
    // hydrated. Filling the server-rendered input earlier sets the DOM value
    // without React state, and the Clear button never appears.
    await expect(page.getByTestId("memory-count")).toHaveText("4 memories");

    const dateInput = page.getByLabel("Recall as of date");
    const clearButton = page.getByRole("button", { name: "Clear as-of date" });

    await expect(clearButton).toBeHidden();
    await dateInput.fill("2026-07-01");
    await expect(clearButton).toBeVisible();
    await clearButton.click();
    await expect(dateInput).toHaveValue("");
    await expect(clearButton).toBeHidden();

    // Submit a recall with an as-of date, then clear it to re-run without recallAsOf.
    await page.getByLabel("Recall query").fill("cloudflare graph");
    await dateInput.fill("2026-07-01");
    await page
      .locator(".toolbar")
      .getByRole("button", { exact: true, name: "Recall" })
      .click();

    await expect(page).toHaveURL(/recallQuery=cloudflare(?:%20|\+)graph/);
    await expect(page).toHaveURL(/recallAsOf=2026-07-01/);
    await expect(clearButton).toBeVisible();

    await clearButton.click();
    await expect(dateInput).toHaveValue("");
    await expect(clearButton).toBeHidden();
    await expect(page).toHaveURL(/recallQuery=cloudflare(?:%20|\+)graph/);
    await expect(page).not.toHaveURL(/recallAsOf=/);
    await expect(page.locator("pre.context").first()).toContainText(
      "OpenMemory uses Durable Objects",
    );
    expect(pageErrors).toEqual([]);
  });

  test("CopyTextButton copies context and shows transient Copied feedback", async ({
    context,
    page,
  }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    const tenant = `ux-copy-${crypto.randomUUID()}`;
    const pageErrors = trackPageErrors(page);

    await seedChain(tenant);
    await useLocalTenant(page, tenant);

    await page.getByLabel("Recall query").fill("cloudflare graph");
    await page
      .locator(".toolbar")
      .getByRole("button", { exact: true, name: "Recall" })
      .click();

    const contextPre = page.locator("pre.context").first();
    await expect(contextPre).toContainText("OpenMemory uses Durable Objects");

    const copyButton = page.getByRole("button", { name: "Copy context" });
    await expect(copyButton).toBeVisible();
    await expect(copyButton).toHaveText("Copy");

    await copyButton.click();
    await expect(copyButton).toHaveText("Copied");
    await expect(page.getByText("Copied to clipboard")).toBeVisible();

    const clipboardText = await page.evaluate(() =>
      navigator.clipboard.readText(),
    );
    expect(clipboardText).toContain("OpenMemory uses Durable Objects");

    // Transient confirmation reverts back to "Copy" after 1.5s.
    await expect(copyButton).toHaveText("Copy", { timeout: 5_000 });
    expect(pageErrors).toEqual([]);
  });

  test("Brain neighborhood isolation filters hops and Clear filters resets", async ({
    page,
  }) => {
    const tenant = `ux-brain-hops-${crypto.randomUUID()}`;
    const pageErrors = trackPageErrors(page);

    await seedChain(tenant);
    await useLocalTenant(page, tenant);

    await page
      .getByRole("navigation", { name: "Main navigation" })
      .getByRole("link", { exact: true, name: "Brain" })
      .click();
    await expect(page).toHaveURL(/\/brain(?:\?|$)/);

    const neighborhoodSelect = page.getByLabel("Filter graph neighborhood");
    const clearFiltersButton = page.getByRole("button", {
      name: "Clear filters",
    });

    await expect(page.locator(".graph-node-card")).toHaveCount(4);
    await expect(neighborhoodSelect).toBeDisabled();
    await expect(clearFiltersButton).toBeHidden();

    // Select the root "decision" node in the 4-node chain:
    // decision -> insight -> preference -> fact. Match on a tag: the card
    // truncates the memory content.
    await page
      .locator(".graph-node-card", { hasText: "architecture" })
      .click();
    await expect(neighborhoodSelect).toBeEnabled();

    await neighborhoodSelect.selectOption("1");
    await expect(page.locator(".graph-node-card")).toHaveCount(2);
    await expect(page.getByTestId("graph-node-count")).toContainText("2 nodes");
    await expect(clearFiltersButton).toBeVisible();

    await neighborhoodSelect.selectOption("2");
    await expect(page.locator(".graph-node-card")).toHaveCount(3);
    await expect(page.getByTestId("graph-node-count")).toContainText("3 nodes");

    await clearFiltersButton.click();
    await expect(neighborhoodSelect).toHaveValue("0");
    await expect(clearFiltersButton).toBeHidden();
    await expect(page.locator(".graph-node-card")).toHaveCount(4);
    await expect(page.getByTestId("graph-node-count")).toContainText("4 nodes");
    expect(pageErrors).toEqual([]);
  });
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
  await page.reload({ waitUntil: "networkidle" });
}

async function seedChain(tenant: string) {
  const memories = await Promise.all([
    apiJson<{ id: string }>(tenant, "/v1/memories", {
      method: "POST",
      body: JSON.stringify({
        type: "decision",
        tags: ["architecture", "cloudflare"],
        content:
          "OpenMemory uses Durable Objects as the tenant-scoped graph authority on Cloudflare.",
      }),
    }),
    apiJson<{ id: string }>(tenant, "/v1/memories", {
      method: "POST",
      body: JSON.stringify({
        type: "insight",
        tags: ["rag", "vectorize", "graph"],
        content:
          "Recall combines graph traversal, keyword matching, and Vectorize semantic retrieval.",
      }),
    }),
    apiJson<{ id: string }>(tenant, "/v1/memories", {
      method: "POST",
      body: JSON.stringify({
        type: "preference",
        tags: ["ui", "shadcn"],
        content:
          "The control plane should use shadcn primitives, TanStack data flows, charts, and an explorer view.",
      }),
    }),
    apiJson<{ id: string }>(tenant, "/v1/memories", {
      method: "POST",
      body: JSON.stringify({
        type: "fact",
        tags: ["mcp"],
        // Shared names or tags draw extra links (stored and inferred), which
        // would shortcut the chain the neighborhood test counts hops along.
        content: "assistants reach the service through its native endpoint.",
      }),
    }),
  ]);

  await Promise.all([
    apiJson(tenant, "/v1/graph/edges", {
      method: "POST",
      body: JSON.stringify({
        sourceId: memories[0].id,
        targetId: memories[1].id,
        relationship: "supports",
        weight: 0.91,
        metadata: { seededBy: "ux-enhancements-e2e" },
      }),
    }),
    apiJson(tenant, "/v1/graph/edges", {
      method: "POST",
      body: JSON.stringify({
        sourceId: memories[1].id,
        targetId: memories[2].id,
        relationship: "uses",
        weight: 0.78,
        metadata: { seededBy: "ux-enhancements-e2e" },
      }),
    }),
    apiJson(tenant, "/v1/graph/edges", {
      method: "POST",
      body: JSON.stringify({
        sourceId: memories[2].id,
        targetId: memories[3].id,
        relationship: "extends",
        weight: 0.64,
        metadata: { seededBy: "ux-enhancements-e2e" },
      }),
    }),
  ]);
}

async function apiJson<T>(
  tenant: string,
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const response = await fetch(`${API_URL}${path}`, {
    ...init,
    headers: {
      "content-type": "application/json",
      "x-openmemory-user-id": tenant,
      ...init.headers,
    },
  });

  if (!response.ok) {
    throw new Error(
      `${init.method ?? "GET"} ${path} failed: ${await response.text()}`,
    );
  }

  return response.json() as Promise<T>;
}
