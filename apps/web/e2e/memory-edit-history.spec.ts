import { expect, type Page, test } from "@playwright/test";
import { trackPageErrors } from "./page-errors";

const API_URL = "http://127.0.0.1:54150";

const ORIGINAL = "Release trains leave every Friday.";
const EDITED = "Release trains leave every Monday.";
const EXPIRY = "2099-01-01T00:00:00.000Z";

type MemoryResponse = {
  id: string;
  content: string;
  importance: number;
  status: string;
  supersedesId?: string;
  tags: string[];
  validUntil?: string;
};

function tenantHeaders(tenant: string) {
  return {
    "content-type": "application/json",
    "x-openmemory-user-id": tenant,
  };
}

async function seedMemory(page: Page, tenant: string) {
  const response = await page.request.post(`${API_URL}/v1/memories`, {
    data: {
      content: ORIGINAL,
      tags: ["release"],
      type: "fact",
      validUntil: EXPIRY,
    },
    headers: tenantHeaders(tenant),
  });
  expect(response.ok(), await response.text()).toBe(true);
  return (await response.json()) as MemoryResponse;
}

async function readMemory(page: Page, tenant: string, id: string) {
  const response = await page.request.get(`${API_URL}/v1/memories/${id}`, {
    headers: tenantHeaders(tenant),
  });
  expect(response.ok(), await response.text()).toBe(true);
  return (await response.json()) as MemoryResponse;
}

async function openInspector(page: Page, tenant: string, id: string) {
  await page.goto("/");
  await page.evaluate(
    ({ apiUrl, tenantId }) => {
      window.localStorage.setItem("openmemory:apiUrl", apiUrl);
      window.localStorage.setItem("openmemory:tenantId", tenantId);
    },
    { apiUrl: API_URL, tenantId: tenant },
  );
  await page.goto(`/memories/${id}`, { waitUntil: "networkidle" });
  const inspector = page.getByTestId("memory-inspector");
  await expect(
    inspector.locator("article").getByText(ORIGINAL, { exact: true }),
  ).toBeVisible();
  return inspector;
}

test("editing a memory moves the inspector to the new version and keeps the old one in its history", async ({
  page,
}) => {
  const tenant = `memory-edit-e2e-${crypto.randomUUID()}`;
  const pageErrors = trackPageErrors(page);
  const created = await seedMemory(page, tenant);
  const inspector = await openInspector(page, tenant, created.id);

  await inspector.getByRole("button", { name: "Edit", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Edit memory" });
  const save = dialog.getByRole("button", { name: "Save changes" });
  await expect(dialog.getByLabel("Memory", { exact: true })).toHaveValue(
    ORIGINAL,
  );
  await expect(save).toBeDisabled();

  // A bad value is explained and nothing is sent.
  await dialog.getByLabel("Importance (0 to 1)").fill("7");
  await expect(dialog.getByRole("alert")).toHaveText(
    "Use a number from 0 to 1.",
  );

  await dialog.getByLabel("Importance (0 to 1)").fill("0.9");
  await dialog.getByLabel("Tags").fill("release, schedule-e2e");
  await dialog.getByLabel("Memory", { exact: true }).fill(EDITED);
  await save.click();
  await expect(dialog).toHaveCount(0);

  // The inspector follows the new version, which has an id of its own.
  const article = inspector.locator("article");
  await expect(article.getByText(EDITED, { exact: true })).toBeVisible();
  await expect(
    article.getByText("schedule-e2e", { exact: true }),
  ).toBeVisible();
  await expect(page).not.toHaveURL(new RegExp(`/memories/${created.id}`));
  const newId = new URL(page.url()).pathname.split("/").at(-1) ?? "";
  const updated = await readMemory(page, tenant, newId);
  expect(updated).toMatchObject({
    content: EDITED,
    importance: 0.9,
    status: "active",
    supersedesId: created.id,
    // Editing must not make a temporary memory permanent.
    validUntil: EXPIRY,
  });
  expect((await readMemory(page, tenant, created.id)).status).toBe(
    "superseded",
  );

  const table = page.locator("tbody");
  await expect(table.getByText(EDITED, { exact: true })).toBeVisible();
  await expect(table.getByText(ORIGINAL)).toHaveCount(0);

  // The history is only asked for once it is opened.
  const history = inspector.getByTestId("memory-history");
  const list = history.getByRole("list", { name: "Version history" });
  await expect(list).toHaveCount(0);
  const historyRequest = page.waitForRequest(
    `${API_URL}/v1/memories/${newId}/history*`,
  );
  await history.getByRole("button", { name: "Version history" }).click();
  await historyRequest;
  await expect(
    list.getByRole("listitem").filter({ hasText: "First stored" }),
  ).toContainText(EDITED);
  const replaced = list
    .getByRole("listitem")
    .filter({ hasText: "Earlier version, replaced" });
  await expect(replaced).toContainText(ORIGINAL);

  // The old version opens read-only.
  await replaced.getByRole("button", { name: /^Inspect memory/ }).click();
  await expect(page).toHaveURL(new RegExp(`/memories/${created.id}`));
  await expect(article.getByText(ORIGINAL, { exact: true })).toBeVisible();
  await expect(article.getByText("superseded", { exact: true })).toBeVisible();
  await expect(
    article.getByRole("button", { name: "Edit", exact: true }),
  ).toHaveCount(0);
  expect(pageErrors).toEqual([]);
});

test("a refused edit is reported in the dialog and keeps what was typed", async ({
  page,
}) => {
  const tenant = `memory-edit-refused-e2e-${crypto.randomUUID()}`;
  const pageErrors = trackPageErrors(page);
  const created = await seedMemory(page, tenant);
  const inspector = await openInspector(page, tenant, created.id);
  const message = "Daily write limit (100) reached for free plan.";
  await page.route(`${API_URL}/v1/memories/${created.id}`, async (route) => {
    if (route.request().method() !== "PATCH") {
      await route.continue();
      return;
    }
    await route.fulfill({
      headers: {
        "access-control-allow-credentials": "true",
        "access-control-allow-origin": new URL(page.url()).origin,
      },
      json: { error: "daily_write_limit_exceeded", message },
      status: 429,
    });
  });

  await inspector.getByRole("button", { name: "Edit", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Edit memory" });
  await dialog.getByLabel("Memory", { exact: true }).fill(EDITED);
  await dialog.getByRole("button", { name: "Save changes" }).click();
  await expect(dialog.getByRole("alert")).toContainText(message);
  await expect(dialog.getByLabel("Memory", { exact: true })).toHaveValue(
    EDITED,
  );

  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(
    inspector.locator("article").getByText(ORIGINAL, { exact: true }),
  ).toBeVisible();
  expect((await readMemory(page, tenant, created.id)).status).toBe("active");
  expect(pageErrors).toEqual([]);
});
