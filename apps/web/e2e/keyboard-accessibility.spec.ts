import { expect, test } from "@playwright/test";

const API_URL = "http://127.0.0.1:54150";

test("the dashboard skips to the content and names the memory a row acts on", async ({
  page,
}) => {
  const tenant = `a11y-e2e-${crypto.randomUUID()}`;
  const headers = {
    "content-type": "application/json",
    "x-openmemory-user-id": tenant,
  };
  const created = await page.request.post(`${API_URL}/v1/memories`, {
    headers,
    data: {
      content: "Keyboard users reach the content quickly.",
      type: "fact",
    },
  });
  expect(created.ok(), await created.text()).toBe(true);

  await page.goto("/");
  await page.evaluate(
    ({ apiUrl, tenantId }) => {
      window.localStorage.setItem("openmemory:apiUrl", apiUrl);
      window.localStorage.setItem("openmemory:tenantId", tenantId);
    },
    { apiUrl: API_URL, tenantId: tenant },
  );
  await page.goto("/", { waitUntil: "networkidle" });

  // The first Tab lands on the skip link, and it moves focus to the content.
  await page.keyboard.press("Tab");
  const skip = page.getByRole("link", { name: "Skip to main content" });
  await expect(skip).toBeFocused();
  await expect(skip).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(page.locator("#main-content")).toBeFocused();

  // The row actions say which memory they act on.
  const inspect = page.getByRole("button", { name: /^Inspect memory:/ });
  await expect(inspect).toHaveCount(1);
  await expect(inspect).toHaveAccessibleName(
    "Inspect memory: Keyboard users reach the content quickly.",
  );
});
