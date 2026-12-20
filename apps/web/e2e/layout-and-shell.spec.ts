import { expect, test } from "@playwright/test";

const API_URL = "http://127.0.0.1:54150";

const VIEW_CHECKS = [
  { view: "recall", navLabel: "Memories", heading: "Memories" },
  { view: "graph", navLabel: "Brain", heading: "Knowledge Map" },
  { view: "ingest", navLabel: "Ingest", heading: "Ingest Source" },
  { view: "lab", navLabel: "Memory Lab", heading: "Memory Lab" },
  { view: "mcp", navLabel: "MCP Setup", heading: "MCP" },
  { view: "operations", navLabel: "Operations", heading: "Operations" },
  { view: "admin", navLabel: "Settings", heading: "Account" },
] as const;

test("shadcn sidebar-07 shell has zero horizontal overflow, zero sidebar double-scroll, and above-the-fold view headings", async ({
  page,
}) => {
  const tenant = `layout-e2e-${crypto.randomUUID()}`;
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));

  // Seed one memory with long unbroken tokens to stress overflow & wrapping.
  const seedResponse = await fetch(`${API_URL}/v1/memories`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-openmemory-user-id": tenant,
    },
    body: JSON.stringify({
      type: "fact",
      tags: ["layout-test", "overflow-regression-guard"],
      content:
        "Layout test memory with a very long URL https://openmemory.example.com/v1/workspaces/tenant_abcdefghijklmnopqrstuvwxyz0123456789/memories/inspect?detail=full",
    }),
  });
  expect(seedResponse.ok, await seedResponse.text()).toBe(true);

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.evaluate(
    ({ apiUrl, tenantId }) => {
      window.localStorage.setItem("openmemory:apiUrl", apiUrl);
      window.localStorage.setItem("openmemory:tenantId", tenantId);
    },
    { apiUrl: API_URL, tenantId: tenant },
  );
  await page.reload({ waitUntil: "networkidle" });

  // No duplicate horizontal .tabs bar and zero banned .eyebrow kickers.
  await expect(page.locator(".tabs")).toHaveCount(0);
  await expect(page.locator(".eyebrow")).toHaveCount(0);

  // Desktop sidebar must NOT vertically double-scroll at 1440x900.
  const sidebarMetrics = await page.evaluate(() => {
    const aside = document.querySelector("aside.sidebar");
    if (!aside) return null;
    return {
      clientHeight: aside.clientHeight,
      scrollHeight: aside.scrollHeight,
      width: Math.round(aside.getBoundingClientRect().width),
    };
  });
  expect(sidebarMetrics).not.toBeNull();
  expect(sidebarMetrics!.width).toBe(240);
  expect(sidebarMetrics!.scrollHeight).toBeLessThanOrEqual(
    sidebarMetrics!.clientHeight + 2,
  );

  // Desktop collapse/expand toggle transitions cleanly to 64px rail and back.
  await page.getByRole("button", { name: "Collapse sidebar" }).click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        Math.round(
          document.querySelector("aside.sidebar")?.getBoundingClientRect()
            .width ?? 0,
        ),
      ),
    )
    .toBe(64);
  await page.getByRole("button", { name: "Expand sidebar" }).click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        Math.round(
          document.querySelector("aside.sidebar")?.getBoundingClientRect()
            .width ?? 0,
        ),
      ),
    )
    .toBe(240);

  // Analytics collapsible starts collapsed and expands cleanly on demand.
  await expect(page.locator(".recharts-wrapper")).toHaveCount(0);
  await page.getByRole("button", { name: /Analytics & graph health/i }).click();
  await expect(page.locator(".recharts-wrapper")).toHaveCount(3);

  // Scroll preservation: typing/filtering/sorting search params must NOT slam scrollY back to 0.
  await page.evaluate(() => window.scrollTo(0, 320));
  await expect
    .poll(() => page.evaluate(() => window.scrollY))
    .toBeGreaterThanOrEqual(200);
  await page.getByLabel("Search memory records").fill("Layout test");
  await expect(page).toHaveURL(/memorySearch=Layout/);
  await expect
    .poll(() => page.evaluate(() => window.scrollY))
    .toBeGreaterThanOrEqual(200);
  await page.getByRole("button", { name: /Updated/ }).click();
  await expect(page).toHaveURL(/memorySort=updatedAt\.asc/);
  await expect
    .poll(() => page.evaluate(() => window.scrollY))
    .toBeGreaterThanOrEqual(200);
  await page.getByLabel("Search memory records").fill("");
  await page.evaluate(() => window.scrollTo(0, 0));

  await page.getByRole("button", { name: /Analytics & graph health/i }).click();
  await expect(page.locator(".recharts-wrapper")).toHaveCount(0);

  // Desktop (1440x900): check zero horizontal overflow & above-the-fold heading across all views.
  const nav = page.getByRole("navigation", { name: "Main navigation" });
  for (const check of VIEW_CHECKS) {
    await nav
      .getByRole("button", { name: check.navLabel, exact: true })
      .click();
    await expect(page).toHaveURL(new RegExp(`view=${check.view}`));

    await expect(
      page.getByRole("heading", {
        exact: true,
        level: 1,
        name: check.navLabel,
      }),
    ).toBeVisible();
    const heading = page.locator("main").getByRole("heading", {
      exact: true,
      name: check.heading,
    });
    await expect(heading).toBeVisible();
    await expect(page.locator(".eyebrow")).toHaveCount(0);

    // Every non-recall view's main heading must render above the fold right below the 56px header.
    if (check.view !== "recall") {
      const box = await heading.boundingBox();
      expect(box, `${check.view} heading bounding box`).not.toBeNull();
      expect(
        box!.y,
        `${check.view} heading should be above the fold (y < 260)`,
      ).toBeLessThan(260);
    }

    await expect
      .poll(
        () =>
          page.evaluate(
            () => document.documentElement.scrollWidth <= window.innerWidth,
          ),
        { message: `1440x900 horizontal overflow on view=${check.view}` },
      )
      .toBe(true);
  }

  // + Remember quick-capture dialog works from header and closes cleanly.
  await nav.getByRole("button", { name: "Memories", exact: true }).click();
  const capturedNote = `Dialog capture ${crypto.randomUUID()}`;
  await page.getByRole("button", { name: "Remember", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.locator("#content").fill(capturedNote);
  await page.getByRole("button", { name: "Save memory", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator("tbody")).toContainText(capturedNote);

  // Mobile (390x844): hidden desktop sidebar, >=40px touch target, drawer navigation, zero overflow, above-the-fold heading.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator("aside.sidebar")).toBeHidden();
  const mobileMenuBtn = page.getByRole("button", { name: "Open navigation" });
  const menuBox = await mobileMenuBtn.boundingBox();
  expect(menuBox?.width ?? 0).toBeGreaterThanOrEqual(40);
  expect(menuBox?.height ?? 0).toBeGreaterThanOrEqual(40);
  await expect(
    page.getByRole("button", { name: "Refresh", exact: true }),
  ).toBeVisible();

  for (const check of VIEW_CHECKS) {
    await page.evaluate(() => window.scrollTo(0, 0));
    await mobileMenuBtn.click();
    const drawer = page.getByRole("dialog");
    await expect(drawer).toBeVisible();
    await drawer
      .getByRole("button", { name: check.navLabel, exact: true })
      .click();
    await expect(drawer).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp(`view=${check.view}`));

    await expect(
      page.getByRole("heading", {
        exact: true,
        level: 1,
        name: check.navLabel,
      }),
    ).toBeVisible();
    const heading = page.locator("main").getByRole("heading", {
      exact: true,
      name: check.heading,
    });
    await expect(heading).toBeVisible();

    if (check.view !== "recall") {
      const mobileHeadingBox = await heading.boundingBox();
      expect(
        mobileHeadingBox,
        `mobile ${check.view} heading bounding box`,
      ).not.toBeNull();
      expect(
        mobileHeadingBox!.y,
        `mobile ${check.view} heading should be near top (y < 180)`,
      ).toBeLessThan(180);
    }

    await expect
      .poll(
        () =>
          page.evaluate(
            () => document.documentElement.scrollWidth <= window.innerWidth,
          ),
        { message: `390x844 horizontal overflow on view=${check.view}` },
      )
      .toBe(true);
  }

  expect(pageErrors).toEqual([]);
});
