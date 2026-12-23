import { expect, test } from "@playwright/test";
import { trackPageErrors } from "./page-errors";

const API_URL = "http://127.0.0.1:54150";

type MemoryResponse = {
  id: string;
  content: string;
  status: string;
  tags: string[];
  importance: number;
};

test("updating a memory supersedes the old row and deleting it moves it to forgotten", async ({
  page,
}) => {
  const tenant = `memory-lifecycle-e2e-${crypto.randomUUID()}`;
  const pageErrors = trackPageErrors(page);
  const headers = {
    "content-type": "application/json",
    "x-openmemory-user-id": tenant,
  };
  const originalContent = "Original release checklist memory.";
  const updatedContent = "Updated release checklist memory.";

  const createdResponse = await page.request.post(`${API_URL}/v1/memories`, {
    headers,
    data: { content: originalContent, tags: ["original"], type: "fact" },
  });
  expect(createdResponse.ok(), await createdResponse.text()).toBe(true);
  const created = (await createdResponse.json()) as MemoryResponse;

  const patchResponse = await page.request.patch(
    `${API_URL}/v1/memories/${created.id}`,
    {
      headers,
      data: {
        content: updatedContent,
        relationship: "updates",
        tags: ["updated", "checklist"],
        importance: 0.9,
      },
    },
  );
  expect(patchResponse.ok(), await patchResponse.text()).toBe(true);
  const updated = (await patchResponse.json()) as MemoryResponse;
  expect(updated.id).not.toBe(created.id);
  expect(updated.content).toBe(updatedContent);
  expect(updated.tags).toEqual(
    expect.arrayContaining(["updated", "checklist"]),
  );
  expect(updated.importance).toBe(0.9);

  // A superseding update keeps the old row as history, not active.
  const oldResponse = await page.request.get(
    `${API_URL}/v1/memories/${created.id}`,
    { headers },
  );
  expect(oldResponse.ok(), await oldResponse.text()).toBe(true);
  expect(((await oldResponse.json()) as MemoryResponse).status).toBe(
    "superseded",
  );

  await page.goto("/");
  await page.evaluate(
    ({ apiUrl, tenantId }) => {
      window.localStorage.setItem("openmemory:apiUrl", apiUrl);
      window.localStorage.setItem("openmemory:tenantId", tenantId);
    },
    { apiUrl: API_URL, tenantId: tenant },
  );

  // The active dashboard shows only the updated memory.
  await page.goto("/", { waitUntil: "networkidle" });
  await expect(page.getByTestId("memory-count")).toContainText("1 memory");
  const table = page.locator("tbody");
  const activeRow = table.locator("tr").filter({ hasText: updatedContent });
  await expect(activeRow).toBeVisible();
  await expect(
    activeRow.getByText(updatedContent, { exact: true }),
  ).toBeVisible();
  await expect(table.getByText(originalContent)).toHaveCount(0);

  // The detail view shows the updated content and tags plus the old neighbor.
  await page.goto(`/memories/${updated.id}`, { waitUntil: "networkidle" });
  const inspector = page.getByTestId("memory-inspector");
  const detailArticle = inspector.locator("article");
  await expect(
    detailArticle.getByText(updatedContent, { exact: true }),
  ).toBeVisible();
  await expect(
    detailArticle.getByText("updated", { exact: true }),
  ).toBeVisible();
  await expect(
    detailArticle.getByText("checklist", { exact: true }),
  ).toBeVisible();
  await expect(
    detailArticle.getByText("active", { exact: true }),
  ).toBeVisible();

  const neighbors = inspector.getByRole("list", {
    name: "Graph neighbor relationships",
  });
  const supersededNeighbor = neighbors
    .getByRole("listitem")
    .filter({ hasText: originalContent });
  await expect(supersededNeighbor).toBeVisible();
  await expect(
    supersededNeighbor.getByText(originalContent, { exact: true }),
  ).toBeVisible();
  await expect(
    supersededNeighbor.getByText("updates", { exact: true }),
  ).toBeVisible();

  // The superseded filter still exposes the old row with its status.
  await page.goto("/?memoryStatus=superseded", { waitUntil: "networkidle" });
  await expect(page.getByTestId("memory-count")).toContainText("1 memory");
  const supersededRow = page.locator("tbody tr").filter({
    hasText: originalContent,
  });
  await expect(supersededRow).toBeVisible();
  await expect(supersededRow).toContainText("superseded");

  // Forget the updated memory from its detail view.
  await page.goto(`/memories/${updated.id}`, { waitUntil: "networkidle" });
  await inspector.getByRole("button", { name: "Forget", exact: true }).click();
  await expect
    .poll(async () => {
      const response = await page.request.get(
        `${API_URL}/v1/memories/${updated.id}`,
        { headers },
      );
      expect(response.ok(), await response.text()).toBe(true);
      return ((await response.json()) as MemoryResponse).status;
    })
    .toBe("forgotten");
  await expect(detailArticle).toContainText(updatedContent);
  await expect(
    detailArticle.getByText("forgotten", { exact: true }),
  ).toBeVisible();
  await expect(
    detailArticle.getByRole("button", { name: "Forget", exact: true }),
  ).toHaveCount(0);

  // The forgotten filter shows it; the active list no longer does.
  await page.goto("/?memoryStatus=forgotten", { waitUntil: "networkidle" });
  await expect(page.getByTestId("memory-count")).toContainText("1 memory");
  const forgottenRow = table.locator("tr").filter({ hasText: updatedContent });
  await expect(forgottenRow).toBeVisible();
  await expect(forgottenRow).toContainText("forgotten");

  await page.goto("/", { waitUntil: "networkidle" });
  await expect(
    page.getByRole("heading", { name: "Start your memory graph" }),
  ).toBeVisible();
  await expect(page.getByText(updatedContent)).toHaveCount(0);

  expect(pageErrors).toEqual([]);
});
