import { expect, test } from "@playwright/test";

const API_URL = "http://127.0.0.1:54150";

test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

test("mobile sidebar opens as a sheet, navigates, and closes without overflow", async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.addInitScript(
    ({ api, tenant }) => {
      window.localStorage.setItem("openmemory:apiUrl", api);
      window.localStorage.setItem("openmemory:tenantId", tenant);
    },
    { api: API_URL, tenant: `mobile-${crypto.randomUUID()}` },
  );
  await page.goto("/", { waitUntil: "networkidle" });

  const trigger = page.locator('[data-slot="sidebar-trigger"]');
  const box = await trigger.boundingBox();
  expect(box?.height ?? 0).toBeGreaterThanOrEqual(40);
  await expect(page.locator('[data-slot="sidebar-container"]')).toHaveCount(0);

  await trigger.click();
  const sheet = page.getByRole("dialog");
  await expect(sheet).toBeVisible();
  for (const link of await sheet.getByRole("link").all()) {
    const linkBox = await link.boundingBox();
    expect(linkBox?.height ?? 0).toBeGreaterThanOrEqual(40);
  }
  await sheet.getByRole("link", { name: "Settings", exact: true }).click();
  await expect(sheet).toHaveCount(0);
  await expect(page).toHaveURL(/\/settings$/);
  await expect(page.getByTestId("active-view-title")).toHaveText("Settings");
  expect(await page.evaluate(() => window.scrollY)).toBe(0);

  await trigger.click();
  await page.getByRole("dialog").getByTestId("nav-user").click();
  await expect(page.getByRole("menuitemradio", { name: "Dark" })).toBeVisible();
  await page.keyboard.press("Escape");

  const metrics = await page.evaluate(() => ({
    overflow:
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
    nestedScrollers: [...document.querySelectorAll("main *")].filter((el) => {
      const style = getComputedStyle(el);
      return (
        /(auto|scroll)/.test(style.overflowY) &&
        el.scrollHeight > el.clientHeight + 1 &&
        el.clientHeight > 200
      );
    }).length,
  }));
  expect(metrics.overflow).toBeLessThanOrEqual(0);
  expect(metrics.nestedScrollers).toBe(0);
  expect(pageErrors).toEqual([]);
});
