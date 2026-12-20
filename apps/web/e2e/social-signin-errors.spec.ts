import { expect, test } from "@playwright/test";

const API_URL = "http://127.0.0.1:54150";

test("a failed provider callback lands on the login page with a readable message", async ({
  page,
}) => {
  await page.goto(`${API_URL}/api/auth/callback/github?error=access_denied`);
  await expect(page).toHaveURL(`${API_URL}/login`);
  await expect(page.getByRole("alert")).toContainText("could not be verified");
});

test("shows fixed messages and never reflects the query string", async ({
  page,
}) => {
  for (const [error, message] of [
    ["access_denied", "Sign-in was cancelled"],
    ["account_not_linked", "Sign in with an email code"],
    ["constructor", "Sign-in could not be completed"],
    ["<b>injected</b>", "Sign-in could not be completed"],
  ] as const) {
    await page.goto(
      `${API_URL}/login?${new URLSearchParams({ error, error_description: "Call 555-0100 now" })}`,
    );
    await expect(page.getByRole("alert")).toContainText(message);
    await expect(page.locator("body")).not.toContainText("555-0100");
    await expect(page.locator("body")).not.toContainText("injected");
  }
});

test("retries the provider from the same login URL, without the old error", async ({
  page,
}) => {
  // The local Worker has no GitHub credentials, so stand in for those two calls.
  await page.route("**/api/auth/capabilities", (route) =>
    route.fulfill({
      json: { emailOTP: true, socialProviders: ["github"] },
    }),
  );
  let body: Record<string, string> = {};
  await page.route("**/api/auth/sign-in/social", (route) => {
    body = route.request().postDataJSON();
    return route.fulfill({ status: 503, json: { message: "stubbed" } });
  });
  await page.goto(
    `${API_URL}/login?redirect=%2Fconnect&error=access_denied&error_description=no`,
  );
  await expect(page).toHaveURL(`${API_URL}/login?redirect=%2Fconnect`);
  await page.getByRole("button", { name: "Continue with GitHub" }).click();
  await expect(page.getByRole("alert")).toContainText("stubbed");
  expect(body.errorCallbackURL).toBe(`${API_URL}/login?redirect=%2Fconnect`);
});

test("keeps a pending OAuth request intact after a failed provider sign-in", async ({
  page,
}) => {
  const query = "?client_id=abc&exp=9999999999&sig=a%2Bb%3D";
  await page.goto(`${API_URL}/login${query}&error=access_denied`);
  await expect(page.getByRole("alert")).toContainText("Sign-in was cancelled");
  await expect(page).toHaveURL(`${API_URL}/login${query}`);
});
