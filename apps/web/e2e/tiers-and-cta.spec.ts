import { expect, test } from "@playwright/test";

const API_URL = "http://127.0.0.1:54150";

test("self-serve user sees Free tier badge, tucked Usage & tier quotas + GitHub CTA, then Pro tier after promotion", async ({
  page,
}) => {
  const email = `ui-tier-${crypto.randomUUID()}@example.com`;

  // Sign up directly via /login without pre-provisioning (multi-tenant open signup).
  await page.goto(`${API_URL}/login`);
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
  await expect(page).toHaveURL(/\/(\?view=recall)?$/);

  await page.addInitScript(
    (api) => localStorage.setItem("openmemory:apiUrl", api),
    API_URL,
  );
  await page.goto("/");

  // Top header stays calm (no permanent quota strip when usage is well below 80%).
  await expect(page.getByText(/writes today/)).toHaveCount(0);

  // Sidebar footer shows compact Free badge + subtle upgrade link.
  const navUser = page.getByTestId("nav-user");
  await expect(navUser.getByText("Free", { exact: true })).toBeVisible();
  await navUser.click();
  const sidebarCta = page.getByRole("menuitem", { name: "Upgrade on GitHub" });
  await expect(sidebarCta).toBeVisible();
  await expect(sidebarCta).toHaveAttribute(
    "href",
    /^https:\/\/github\.com\/andrew-bierman\/openmemory\/issues\/new\?/,
  );
  await expect(sidebarCta).toHaveAttribute("target", "_blank");
  await page.keyboard.press("Escape");

  // Settings tab shows the Usage & tier card with Free limits and upgrade CTA.
  await page
    .getByRole("navigation", { name: "Main navigation" })
    .getByRole("link", { name: "Settings", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Usage & tier" }),
  ).toBeVisible();
  await expect(page.getByText("0 / 250")).toBeVisible();
  await expect(page.getByText("60 req/min")).toBeVisible();
  const adminCta = page
    .locator(".admin-card")
    .getByRole("link", { name: /Request more usage \/ Pro tier on GitHub/ });
  await expect(adminCta).toBeVisible();
  await expect(adminCta).toHaveAttribute(
    "href",
    /^https:\/\/github\.com\/andrew-bierman\/openmemory\/issues\/new\?/,
  );

  // Promote user to Pro via OPENMEMORY_PRO_EMAILS and verify UI reflects Pro tier.
  const promoted = await page.request.post(`${API_URL}/api/__test/pro-email`, {
    data: { email, enabled: true },
  });
  expect(promoted.ok()).toBe(true);

  // Coming back to the window refetches usage; there is no Refresh button.
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(navUser.getByText("Pro", { exact: true })).toBeVisible();
  await expect(page.getByText("0 / 25000")).toBeVisible();
  await expect(page.getByText("600 req/min")).toBeVisible();
});
