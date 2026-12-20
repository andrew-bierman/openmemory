import { expect, test } from "@playwright/test";

const API_URL = "http://127.0.0.1:54150";

test("self-serve user sees Free tier quotas and GitHub upgrade CTA, then Pro tier after promotion", async ({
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

  // Header shows Free tier usage summary and GitHub upgrade CTA.
  await expect(page.getByText(/Free tier · 0\/50 writes today/)).toBeVisible();
  const headerCta = page.getByRole("link", {
    name: "Request a higher limit on GitHub",
  });
  await expect(headerCta).toBeVisible();
  await expect(headerCta).toHaveAttribute(
    "href",
    /^https:\/\/github\.com\/andrew-bierman\/openmemory\/issues\/new\?/,
  );
  await expect(headerCta).toHaveAttribute("target", "_blank");

  // Settings tab shows the Usage & tier card with Free limits and upgrade CTA.
  await page
    .getByRole("navigation", { name: "Main navigation" })
    .getByRole("button", { name: "Settings", exact: true })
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

  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(page.getByText(/Pro tier · 0\/5000 writes today/)).toBeVisible();
  await expect(page.getByText("0 / 25000")).toBeVisible();
  await expect(page.getByText("600 req/min")).toBeVisible();
});
