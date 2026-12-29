import { expect, type Page, test } from "@playwright/test";

const API_URL = "http://127.0.0.1:54150";

test.describe.configure({ mode: "serial", timeout: 180_000 });

test("the memory table is navigable from the keyboard", async ({ page }) => {
  const tenant = `table-keys-e2e-${crypto.randomUUID()}`;
  await seedMemories(tenant);
  await useLocalTenant(page, tenant);
  await page.goto("/");
  await expect(page.getByTestId("memory-count")).toContainText("3 memories");

  // The slash key puts the cursor in the search field.
  await page.keyboard.press("/");
  await expect(page.getByLabel("Search memory records")).toBeFocused();
  await page.keyboard.press("Escape");
  await page.locator("body").click({ position: { x: 5, y: 5 } });

  // j moves the active row down, k moves it back up.
  await page.keyboard.press("j");
  const activeRow = page.locator("tr[data-active='true']");
  await expect(activeRow).toHaveCount(1);
  await expect(activeRow).toHaveAttribute("data-index", "0");
  await page.keyboard.press("j");
  await expect(activeRow).toHaveAttribute("data-index", "1");
  await page.keyboard.press("k");
  await expect(activeRow).toHaveAttribute("data-index", "0");

  // The active row is announced for screen readers.
  await expect(page.getByTestId("memory-active-row")).toContainText(
    "Row 1 of 3",
  );

  // Enter opens the active memory in the inspector.
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/memories\/mem_/);
  await expect(page.getByTestId("memory-inspector")).toContainText(
    "Keyboard memory",
  );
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

async function seedMemories(tenant: string) {
  for (let index = 0; index < 3; index += 1) {
    const response = await fetch(`${API_URL}/v1/memories`, {
      body: JSON.stringify({
        content: `Keyboard memory ${String(index).padStart(3, "0")} about navigation`,
        type: "fact",
      }),
      headers: {
        "content-type": "application/json",
        "x-openmemory-user-id": tenant,
      },
      method: "POST",
    });
    if (!response.ok) {
      throw new Error(`POST /v1/memories failed: ${await response.text()}`);
    }
  }
}
