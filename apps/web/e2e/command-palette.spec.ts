import { expect, type Page, test } from "@playwright/test";

const API_URL = "http://127.0.0.1:54150";

test.describe.configure({ mode: "serial", timeout: 180_000 });

test("the command palette finds memories and runs commands from the keyboard", async ({
  page,
}) => {
  const tenant = `palette-e2e-${crypto.randomUUID()}`;
  await seedMemories(tenant);
  await useLocalTenant(page, tenant);
  await page.goto("/");
  await expect(page.getByTestId("memory-count")).toContainText("3 memories");

  // The shortcut opens the palette and puts the cursor in the search field.
  await page.keyboard.press("Control+k");
  const search = page.getByRole("combobox", {
    name: "Search memories and commands",
  });
  await expect(search).toBeVisible();
  await expect(search).toBeFocused();

  // An empty query shows the recent memories.
  await expect(page.getByRole("option").first()).toContainText("Palette");

  // Typing filters the loaded memories without waiting for the server.
  await search.fill("needle");
  const needle = page.getByRole("option", { name: /needle/ });
  await expect(needle).toHaveCount(1);
  await expect(needle).toContainText("needle");

  // The keyboard chooses the result: the memory opens in the inspector.
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/memories\/mem_/);
  await expect(page.getByTestId("memory-inspector")).toContainText(
    "needle",
  );

  // The sidebar opens the same palette.
  await page.getByRole("button", { name: "Search" }).click();
  await expect(search).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(search).toBeHidden();
});

test("the palette jumps to another section and captures a memory", async ({
  page,
}) => {
  const tenant = `palette-nav-e2e-${crypto.randomUUID()}`;
  await seedMemories(tenant);
  await useLocalTenant(page, tenant);
  await page.goto("/");
  // The count only appears once the app is hydrated and the rows are loaded,
  // which is also when the keyboard shortcut starts listening.
  await expect(page.getByTestId("memory-count")).toContainText("3 memories");

  await page.keyboard.press("Control+k");
  const search = page.getByRole("combobox", {
    name: "Search memories and commands",
  });
  await expect(search).toBeVisible();

  // A command runs from the palette.
  await search.fill("brain");
  const brain = page.getByRole("option", { name: "Brain" });
  await expect(brain).toBeVisible();
  await brain.click();
  await expect(page).toHaveURL(/\/brain$/);

  // The capture action opens the remember dialog.
  await page.keyboard.press("Control+k");
  await expect(search).toBeVisible();
  await search.fill("capture");
  await page.getByRole("option", { name: "Capture a memory" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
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
  const bodies = [
    { content: "Palette memory about needle signals", type: "fact" },
    { content: "Palette memory about coffee", type: "fact" },
    { content: "Palette memory about tea", type: "decision" },
  ];
  for (const body of bodies) {
    const response = await fetch(`${API_URL}/v1/memories`, {
      body: JSON.stringify(body),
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
