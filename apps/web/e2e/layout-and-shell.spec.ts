import { expect, type Page, test } from "@playwright/test";

const API_URL = "http://127.0.0.1:54150";

const VIEW_CHECKS = [
  {
    view: "recall",
    path: /:\d+\/(?:\?|$)/,
    navLabel: "Memories",
    heading: "Memories",
  },
  {
    view: "graph",
    path: /\/brain$/,
    navLabel: "Brain",
    heading: "Knowledge Map",
  },
  {
    view: "ingest",
    path: /\/ingest$/,
    navLabel: "Ingest",
    heading: "Ingest Source",
  },
  {
    view: "lab",
    path: /\/lab$/,
    navLabel: "Memory Lab",
    heading: "Memory Lab",
  },
  { view: "mcp", path: /\/connect$/, navLabel: "MCP Setup", heading: "MCP" },
  {
    view: "operations",
    path: /\/operations$/,
    navLabel: "Operations",
    heading: "Operations",
  },
  {
    view: "admin",
    path: /\/settings$/,
    navLabel: "Settings",
    heading: "Account",
  },
] as const;

async function assertNoOverflowOrClippedControls(page: Page, context: string) {
  await expect
    .poll(
      () =>
        page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
      { message: `Horizontal overflow on ${context}` },
    )
    .toBe(true);

  const clipped = await page.evaluate(() => {
    const viewportWidth = window.innerWidth;
    const issues: string[] = [];
    for (const el of document.querySelectorAll(
      "button, input, select, textarea, a",
    )) {
      const htmlEl = el as HTMLElement;
      const style = window.getComputedStyle(htmlEl);
      if (
        style.display === "none" ||
        style.visibility === "hidden" ||
        style.opacity === "0" ||
        htmlEl.closest("[hidden]") ||
        htmlEl.closest(".overflow-x-auto")
      ) {
        continue;
      }
      const rect = htmlEl.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      if (rect.right > viewportWidth + 2 || rect.left < -2) {
        issues.push(
          `${htmlEl.tagName.toLowerCase()}(${(htmlEl.getAttribute("aria-label") || htmlEl.textContent || "").trim().slice(0, 30)}) left=${Math.round(rect.left)} right=${Math.round(rect.right)} vw=${viewportWidth}`,
        );
      }
    }
    return issues;
  });
  expect(clipped, `Clipped controls on ${context}`).toEqual([]);
}

test("desktop (1440x900) shell, scroll reset vs preserve, theme toggle, and zero overflow across all views and /login", async ({
  page,
}) => {
  const tenant = `layout-e2e-${crypto.randomUUID()}`;
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));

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
      window.localStorage.setItem("openmemory:theme", "light");
    },
    { apiUrl: API_URL, tenantId: tenant },
  );
  await page.reload({ waitUntil: "networkidle" });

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

  // Theme toggle switches .dark class and persists across reload.
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.classList.contains("dark")),
    )
    .toBe(false);
  await page.getByRole("button", { name: "Toggle theme" }).click();
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.classList.contains("dark")),
    )
    .toBe(true);
  // Record any frame where hydration strips the `.dark` class that
  // /theme-init.js applied before first paint.
  await page.addInitScript(() => {
    const state = window as unknown as { __darkRemovals: number };
    state.__darkRemovals = 0;
    new MutationObserver((records) => {
      for (const record of records) {
        if (
          record.target === document.documentElement &&
          record.oldValue?.split(/\s+/).includes("dark") &&
          !document.documentElement.classList.contains("dark")
        ) {
          state.__darkRemovals += 1;
        }
      }
    }).observe(document, {
      attributeFilter: ["class"],
      attributeOldValue: true,
      subtree: true,
    });
  });
  const themeInit = await page.request.get("/theme-init.js");
  expect(themeInit.ok()).toBe(true);
  expect(await themeInit.text()).toContain("openmemory:theme");
  await page.reload({ waitUntil: "networkidle" });
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.classList.contains("dark")),
    )
    .toBe(true);
  expect(
    await page.evaluate(
      () => (window as unknown as { __darkRemovals: number }).__darkRemovals,
    ),
  ).toBe(0);
  await page.getByRole("button", { name: "Toggle theme" }).click();
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.classList.contains("dark")),
    )
    .toBe(false);

  // Analytics collapsible starts collapsed and expands cleanly on demand.
  await expect(page.locator(".recharts-wrapper")).toHaveCount(0);
  await page.getByRole("button", { name: /Analytics & graph health/i }).click();
  await expect(page.locator(".recharts-wrapper")).toHaveCount(3);

  // Scroll preservation inside Memories: filtering & sorting must NOT jump scrollY to 0.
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

  // Top-level view switch MUST reset scroll to top (scrollY === 0).
  const nav = page.getByRole("navigation", { name: "Main navigation" });
  await nav.getByRole("link", { name: "Settings", exact: true }).click();
  await expect(page).toHaveURL(/\/settings$/);
  await expect
    .poll(() => page.evaluate(() => Math.round(window.scrollY)))
    .toBe(0);

  await nav.getByRole("link", { name: "Memories", exact: true }).click();
  await page.getByLabel("Search memory records").fill("");
  // Returning to the Memories route remounts it with analytics collapsed.
  await expect(page.locator(".recharts-wrapper")).toHaveCount(0);

  // Desktop (1440x900): check zero horizontal overflow, no clipped controls, & above-the-fold heading across all views.
  for (const check of VIEW_CHECKS) {
    await nav.getByRole("link", { name: check.navLabel, exact: true }).click();
    await expect(page).toHaveURL(check.path);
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
      const box = await heading.boundingBox();
      expect(box, `${check.view} heading bounding box`).not.toBeNull();
      expect(box!.y).toBeLessThan(260);
    }
    await assertNoOverflowOrClippedControls(page, `desktop view=${check.view}`);
  }

  // + Remember quick-capture dialog works from header and closes cleanly.
  await nav.getByRole("link", { name: "Memories", exact: true }).click();
  const capturedNote = `Dialog capture ${crypto.randomUUID()}`;
  await page.getByRole("button", { name: "Remember", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.locator("#content").fill(capturedNote);
  await page.getByRole("button", { name: "Save memory", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator("tbody")).toContainText(capturedNote);

  // /login on desktop: zero overflow and crisp copy.
  await page.goto(`${API_URL}/login`, { waitUntil: "networkidle" });
  await expect(
    page.getByRole("heading", { name: "Sign in to OpenMemory" }),
  ).toBeVisible();
  await assertNoOverflowOrClippedControls(page, "desktop /login");

  expect(pageErrors).toEqual([]);
});

for (const device of [
  { name: "tablet", width: 768, height: 1024 },
  { name: "mobile", width: 390, height: 844 },
] as const) {
  test(`${device.name} (${device.width}x${device.height}, touch) drawer nav, all views, signed-in Settings + TeamPanel, and /login have zero overflow`, async ({
    browser,
  }) => {
    const context = await browser.newContext({
      viewport: { width: device.width, height: device.height },
      hasTouch: true,
    });
    const page = await context.newPage();
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));

    const email = `device-${device.name}-${crypto.randomUUID()}@example.com`;
    try {
      const signup = await context.request.post(
        `${API_URL}/api/__test/session`,
        {
          headers: { origin: API_URL },
          data: { name: `Device ${device.name}`, email },
        },
      );
      expect(signup.ok(), await signup.text()).toBe(true);

      const memRes = await context.request.post(`${API_URL}/v1/memories`, {
        headers: { origin: API_URL },
        data: {
          type: "fact",
          tags: ["device-qa", "responsive"],
          content:
            "Responsive check memory https://openmemory.example.com/v1/long_token_abcdefghijklmnopqrstuvwxyz0123456789/details",
        },
      });
      expect(memRes.ok(), await memRes.text()).toBe(true);

      await page.addInitScript((api) => {
        window.localStorage.setItem("openmemory:apiUrl", api);
      }, API_URL);
      await page.goto("/", { waitUntil: "networkidle" });

      await expect(page.locator("aside.sidebar")).toBeHidden();
      const menuBtn = page.getByRole("button", { name: "Open navigation" });
      const menuBox = await menuBtn.boundingBox();
      expect(menuBox?.width ?? 0).toBeGreaterThanOrEqual(40);
      expect(menuBox?.height ?? 0).toBeGreaterThanOrEqual(40);

      for (const check of VIEW_CHECKS) {
        await menuBtn.click();
        const drawer = page.getByRole("dialog");
        await expect(drawer).toBeVisible();
        await drawer
          .getByRole("link", { name: check.navLabel, exact: true })
          .click();
        await expect(drawer).toHaveCount(0);
        await expect(page).toHaveURL(check.path);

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
          const headingBox = await heading.boundingBox();
          expect(headingBox).not.toBeNull();
          expect(headingBox!.y).toBeLessThan(180);
        }

        if (check.view === "admin") {
          await expect(page.getByLabel("Team sharing")).toBeVisible();
        }

        await assertNoOverflowOrClippedControls(
          page,
          `${device.name} view=${check.view}`,
        );
      }

      // Check /login on tablet & mobile too
      await page.goto(`${API_URL}/login`, { waitUntil: "networkidle" });
      await expect(
        page.getByRole("heading", { name: "Sign in to OpenMemory" }),
      ).toBeVisible();
      await assertNoOverflowOrClippedControls(page, `${device.name} /login`);

      expect(pageErrors).toEqual([]);
    } finally {
      const accRes = await context.request.get(`${API_URL}/v1/account`, {
        headers: { origin: API_URL },
      });
      if (accRes.ok()) {
        const acc = (await accRes.json()) as {
          workspace: { tenantId: string };
        };
        await context.request.delete(`${API_URL}/v1/account`, {
          headers: { origin: API_URL },
          data: {
            confirmEmail: email,
            confirmTenantId: acc.workspace.tenantId,
          },
        });
      }
      await context.close();
    }
  });
}
