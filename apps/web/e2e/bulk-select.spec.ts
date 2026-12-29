import { expect, type Page, test } from "@playwright/test";

const API_URL = "http://127.0.0.1:54150";

test.describe.configure({ mode: "serial", timeout: 180_000 });

test("memories can be multi-selected and forgotten in one batch", async ({
  page,
}) => {
  const tenant = `bulk-select-e2e-${crypto.randomUUID()}`;
  await seedMemories(tenant);
  await useLocalTenant(page, tenant);
  await page.goto("/");
  await expect(page.getByTestId("memory-count")).toContainText("6 memories");
  const bar = page.getByTestId("bulk-action-bar");
  await expect(bar).toBeHidden();

  // x selects the active row from the keyboard.
  await page.keyboard.press("j");
  await page.keyboard.press("x");
  await expect(bar).toContainText("1 memory selected");

  // Shift-click selects a range from the last toggled row.
  const boxes = page.getByRole("checkbox", { name: /^Select memory:/ });
  await boxes.nth(3).click({ modifiers: ["Shift"] });
  await expect(bar).toContainText("4 memories selected");

  // The header checkbox selects everything loaded, then clears.
  const all = page.getByRole("checkbox", {
    name: "Select all loaded memories",
  });
  await all.click();
  await expect(bar).toContainText("6 memories selected");
  await all.click();
  await expect(bar).toBeHidden();

  // Forgetting asks for confirmation first.
  await boxes.nth(0).click();
  await boxes.nth(1).click();
  await expect(bar).toContainText("2 memories selected");
  await bar.getByRole("button", { name: "Forget selected" }).click();
  await bar.getByRole("button", { name: "Cancel" }).click();
  await expect(bar).toContainText("2 memories selected");
  await bar.getByRole("button", { name: "Forget selected" }).click();
  await bar.getByRole("button", { name: /Confirm forget 2/ }).click();

  // The batch is forgotten and the selection is gone.
  await expect(bar).toBeHidden();
  await expect(page.getByTestId("memory-count")).toContainText("4 memories");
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
  for (let index = 0; index < 6; index += 1) {
    const response = await fetch(`${API_URL}/v1/memories`, {
      body: JSON.stringify({
        content: `Bulk memory ${String(index).padStart(3, "0")} about navigation`,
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
