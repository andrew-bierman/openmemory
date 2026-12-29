import { expect, type Page, test } from "@playwright/test";

const API_URL = "http://127.0.0.1:54150";

test.describe.configure({ mode: "serial", timeout: 180_000 });

test("global shortcuts open help, navigate by chord and step through the inspector", async ({
  page,
}) => {
  const tenant = `global-keys-e2e-${crypto.randomUUID()}`;
  await seedMemories(tenant);
  await useLocalTenant(page, tenant);
  await page.goto("/");
  await expect(page.getByTestId("memory-count")).toContainText("3 memories");

  // ? opens the shortcuts list, Escape closes it.
  await page.keyboard.press("?");
  const help = page.getByTestId("shortcuts-dialog");
  await expect(help).toContainText("Go to Brain");
  await page.keyboard.press("Escape");
  await expect(help).toBeHidden();

  // The palette lists the same dialog as a command.
  await page.keyboard.press("Control+k");
  await page.getByRole("option", { name: "Keyboard shortcuts" }).click();
  await expect(help).toBeVisible();
  await page.keyboard.press("Escape");

  // c opens the capture dialog.
  await page.keyboard.press("c");
  await expect(page.getByRole("dialog", { name: "Remember" })).toBeVisible();
  await page.keyboard.press("Escape");

  // g then b goes to the Brain, g then m comes back.
  await page.keyboard.press("g");
  await page.keyboard.press("b");
  await expect(page).toHaveURL(/\/brain/);
  await page.keyboard.press("g");
  await page.keyboard.press("m");
  await expect(page).toHaveURL(/\/$/);

  // ] and [ step through the loaded memories in the inspector; Escape closes.
  await page.keyboard.press("j");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/memories\/mem_/);
  // Wait for the inspector (and its key handler) to mount before stepping.
  await expect(page.getByTestId("memory-inspector")).toContainText(
    "Shortcut memory",
  );
  const first = page.url();
  await page.keyboard.press("]");
  await expect(page).not.toHaveURL(first);
  await expect(page.getByTestId("memory-inspector")).toContainText(
    "Shortcut memory",
  );
  await page.keyboard.press("[");
  await expect(page).toHaveURL(first);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("memory-inspector")).toBeHidden();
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
        content: `Shortcut memory ${String(index).padStart(3, "0")} about navigation`,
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
