import { expect, test } from "@playwright/test";
import { trackPageErrors } from "./page-errors";

const API_URL = "http://127.0.0.1:54150";

test("sign-in preserves redirect, persists session across reload, runs core dashboard flows, and signs out", async ({
  page,
  request,
}) => {
  const email = `e2e-signin-${crypto.randomUUID()}@example.com`;
  const memoryText = `Sign-in E2E memory ${crypto.randomUUID()}`;
  const pageErrors = trackPageErrors(page);

  await page.goto(
    `${API_URL}/login?redirect=${encodeURIComponent("/?view=admin")}`,
  );
  await expect(page.locator("#email")).toBeVisible();
  await page.locator("#email").fill(email);
  await page.getByRole("button", { name: "Send sign-in code" }).click();
  await expect(page.locator("#verifyForm")).toBeVisible();

  const captured = (await (
    await page.request.get(
      `${API_URL}/api/__test/otp?email=${encodeURIComponent(email)}`,
    )
  ).json()) as { otp: string };
  expect(captured.otp).toMatch(/^\d{6}$/);

  await page.locator("#otp").fill(captured.otp);
  await page.getByRole("button", { name: "Verify and sign in" }).click();
  await expect(page).toHaveURL(/\/settings$/);

  await page.addInitScript(
    (api) => window.localStorage.setItem("openmemory:apiUrl", api),
    API_URL,
  );
  await page.goto("/");

  // Authenticated state is visible immediately and survives a full page reload.
  await expect(page.getByTestId("nav-user-detail")).toHaveText(email);
  await expect(
    page.getByTestId("nav-user").getByText("Free", { exact: true }),
  ).toBeVisible();

  await page.reload({ waitUntil: "networkidle" });
  await expect(page.getByTestId("nav-user-detail")).toHaveText(email);

  // Core dashboard capture (via + Remember dialog) -> recall -> settings usage -> sign-out flow.
  await page.getByRole("button", { name: "Remember", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.locator("#content").fill(memoryText);
  await page.getByRole("button", { name: "Save memory", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator("tbody").getByText(memoryText)).toBeVisible();

  await page.getByLabel("Recall query").fill(memoryText);
  await page
    .locator(".toolbar")
    .getByRole("button", { name: "Recall", exact: true })
    .click();
  await expect(page.locator("pre.context").first()).toContainText(memoryText);

  await page
    .getByRole("navigation", { name: "Main navigation" })
    .getByRole("link", { name: "Settings", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Usage & tier" }),
  ).toBeVisible();
  await expect(page.getByText("1 / 250")).toBeVisible();
  await expect(page.getByText("1 / 50")).toBeVisible();

  // `request` has its own cookie jar, so only this copied cookie identifies it.
  const sessionCookie = (await page.context().cookies(API_URL)).find(
    ({ name }) => name === "better-auth.session_token",
  );
  const replay = {
    headers: { cookie: `${sessionCookie?.name}=${sessionCookie?.value}` },
  };
  const beforeSignOut = await request.get(`${API_URL}/v1/account`, replay);
  expect(beforeSignOut.status()).toBe(200);
  expect(await beforeSignOut.json()).toMatchObject({ user: { email } });

  await page.getByTestId("nav-user").click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(page.getByTestId("nav-user-detail")).toHaveText(/^Tenant /);

  // The server dropped the session, not just the browser's copy of the cookie.
  expect((await request.get(`${API_URL}/v1/account`, replay)).status()).toBe(
    401,
  );
  const replayedSession = await request.get(
    `${API_URL}/api/auth/get-session`,
    replay,
  );
  expect(await replayedSession.json()).toBeNull();

  await page.reload({ waitUntil: "networkidle" });
  await expect(page.getByTestId("nav-user-detail")).toHaveText(/^Tenant /);
  expect(pageErrors).toEqual([]);
});

test("login page surfaces real delivery error and keeps OTP form hidden when email sending fails", async ({
  page,
}) => {
  const email = `e2e-fail-${crypto.randomUUID()}@example.com`;
  const toggled = await page.request.post(
    `${API_URL}/api/__test/email-delivery-mode`,
    { data: { fail: true } },
  );
  expect(toggled.ok()).toBe(true);

  try {
    await page.goto(`${API_URL}/login`);
    await expect(page.locator("#email")).toBeVisible();
    await page.locator("#email").fill(email);
    await page.getByRole("button", { name: "Send sign-in code" }).click();

    await expect(page.locator("#error")).toBeVisible();
    await expect(page.locator("#error")).toContainText(
      "Unable to send sign-in email right now",
    );
    await expect(page.locator("#verifyForm")).toBeHidden();
    await expect(
      page.getByRole("button", { name: "Send sign-in code" }),
    ).toBeEnabled();
  } finally {
    await page.request.post(`${API_URL}/api/__test/email-delivery-mode`, {
      data: { fail: false },
    });
  }
});

test("hosted dashboard shows prominent sign-in onboarding without firing unauthorized tenant requests", async ({
  page,
}) => {
  const hostedApi = "https://openmemory.example";
  const unauthorizedV1Calls: string[] = [];

  await page.route(`${hostedApi}/**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/auth/get-session") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: "null",
      });
      return;
    }
    if (url.pathname.startsWith("/v1/")) {
      unauthorizedV1Calls.push(url.pathname);
    }
    await route.fulfill({
      status: 401,
      contentType: "application/json",
      body: JSON.stringify({ error: "header_tenant_disabled" }),
    });
  });

  await page.addInitScript(
    (api) => window.localStorage.setItem("openmemory:apiUrl", api),
    hostedApi,
  );
  await page.goto("/?view=admin", { waitUntil: "networkidle" });

  const banner = page.getByTestId("hosted-signin-banner");
  await expect(banner).toBeVisible();
  await expect(
    banner.getByRole("link", { name: "Sign in with GitHub or email" }),
  ).toHaveAttribute(
    "href",
    `${hostedApi}/login?redirect=${encodeURIComponent("/settings")}`,
  );
  await expect(
    page
      .locator('[data-slot="sidebar-footer"]')
      .getByRole("link", { name: "Sign in", exact: true }),
  ).toHaveAttribute("href", /^https:\/\/openmemory\.example\/login/);
  await expect(page.locator("#apiUrl")).toHaveCount(0);
  await expect(page.locator("#content")).toHaveCount(0);
  expect(unauthorizedV1Calls).toEqual([]);
});
