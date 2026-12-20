import { expect, test } from "@playwright/test";

const API_URL = "http://127.0.0.1:54150";

test("forgotten memories no longer offer Forget in the table or detail view", async ({
  page,
}) => {
  const tenant = `forgot-e2e-${crypto.randomUUID()}`;
  const headers = {
    "content-type": "application/json",
    "x-openmemory-user-id": tenant,
  };
  const create = async (content: string) => {
    const response = await page.request.post(`${API_URL}/v1/memories`, {
      headers,
      data: { content, type: "fact" },
    });
    expect(response.ok(), await response.text()).toBe(true);
    return (await response.json()) as { id: string };
  };
  const gone = await create("This memory has been forgotten.");
  await create("This memory is still active.");
  const forgotten = await page.request.delete(
    `${API_URL}/v1/memories/${gone.id}`,
    { headers, data: { reason: "e2e" } },
  );
  expect(forgotten.ok(), await forgotten.text()).toBe(true);

  await page.goto("/");
  await page.evaluate(
    ({ apiUrl, tenantId }) => {
      window.localStorage.setItem("openmemory:apiUrl", apiUrl);
      window.localStorage.setItem("openmemory:tenantId", tenantId);
    },
    { apiUrl: API_URL, tenantId: tenant },
  );

  // Active rows still offer Forget.
  await page.goto("/", { waitUntil: "networkidle" });
  await expect(
    page.getByRole("button", { name: "Forget", exact: true }),
  ).toHaveCount(1);

  await page.goto("/?memoryStatus=forgotten", { waitUntil: "networkidle" });
  await expect(
    page.getByText("This memory has been forgotten.").first(),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Forget", exact: true }),
  ).toHaveCount(0);

  await page.goto(`/memories/${gone.id}`, { waitUntil: "networkidle" });
  const inspector = page.getByTestId("memory-inspector");
  await expect(inspector).toContainText("This memory has been forgotten.");
  await expect(
    inspector.getByRole("button", { name: "Forget", exact: true }),
  ).toHaveCount(0);
});
