import { expect, type Page, test } from "@playwright/test";

const API = "http://127.0.0.1:54150";
const headers = { origin: API };

test("recent recall queries stay with the account that typed them", async ({
  page,
}) => {
  await page.addInitScript(
    (api) => window.localStorage.setItem("openmemory:apiUrl", api),
    API,
  );
  const secret = `acquisition plan ${crypto.randomUUID()}`;
  const recent = page.getByRole("group", { name: "Recent recall queries" });
  const first = `recall-a-${crypto.randomUUID()}@example.com`;

  await signInAs(page, first);
  await page.getByLabel("Recall query").fill(secret);
  await page
    .locator(".toolbar")
    .getByRole("button", { exact: true, name: "Recall" })
    .click();
  await expect(page).toHaveURL(/recallQuery=/);
  // The active query is not offered as recent, so look from the bare page.
  await page.goto("/");
  await expect(recent).toContainText(secret);

  // A second account takes over the browser without signing the first one out.
  await signInAs(page, `recall-b-${crypto.randomUUID()}@example.com`);
  await expect(page.getByLabel("Recall query")).toBeVisible();
  await expect(page.getByRole("button", { name: secret })).toHaveCount(0);

  // The first account still has its own list.
  await signInAs(page, first);
  await expect(recent).toContainText(secret);
});

async function signInAs(page: Page, email: string) {
  const response = await page
    .context()
    .request.post(`${API}/api/__test/session`, {
      headers,
      data: { email, name: email },
    });
  expect(response.ok(), await response.text()).toBe(true);
  const session = page.waitForResponse((seen) =>
    seen.url().startsWith(`${API}/api/auth/get-session`),
  );
  await page.goto("/");
  await session;
}
