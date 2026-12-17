import { expect, test } from "@playwright/test";

const API_URL = "http://127.0.0.1:54150";

test("auth capabilities expose emailOTP and login completes passwordless sign-in", async ({
  page,
}) => {
  const email = `ui-auth-cap-${crypto.randomUUID()}@example.com`;
  const provisioned = await page.request.post(`${API_URL}/api/__test/session`, {
    headers: { origin: API_URL },
    data: { name: "Auth Capabilities E2E", email },
  });
  expect(provisioned.ok(), await provisioned.text()).toBe(true);
  await page.context().clearCookies();

  const capabilitiesResponse = await page.request.get(
    `${API_URL}/api/auth/capabilities`,
  );
  expect(capabilitiesResponse.status()).toBe(200);
  expect(await capabilitiesResponse.json()).toEqual({
    emailOTP: true,
    socialProviders: [],
  });

  await page.goto(`${API_URL}/login`);
  await expect(page.locator("#email")).toBeVisible();
  await expect(page.locator("#password")).toHaveCount(0);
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
});
