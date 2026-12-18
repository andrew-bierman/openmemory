import { expect, test } from "@playwright/test";

const API_URL = "http://127.0.0.1:54150";
const WEB_URL = "http://127.0.0.1:54152";

test("dashboard renders without console errors and /consent blocks cross-origin framing", async ({
  page,
}) => {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => pageErrors.push(error.message));

  await page.goto(`${API_URL}/`);
  await expect(page.locator("#root, body")).toBeVisible();
  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);

  // Navigate to the separate Vite dev origin and attempt to iframe /consent on API_URL.
  await page.goto(`${WEB_URL}/`);
  await page.setContent(
    `<!doctype html><html><body><iframe id="victim" src="${API_URL}/consent"></iframe></body></html>`,
  );
  await page.waitForTimeout(500);
  const frame = page.frameLocator("#victim");
  await expect(frame.locator("#approve")).toHaveCount(0);
});
