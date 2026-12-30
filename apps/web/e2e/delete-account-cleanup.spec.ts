import { expect, type Page, test } from "@playwright/test";

const API_URL = "http://127.0.0.1:54150";
const headers = { origin: API_URL };

async function signIn(page: Page, email: string) {
  const response = await page
    .context()
    .request.post(`${API_URL}/api/__test/session`, {
      headers,
      data: { name: "Delete Retry E2E", email },
    });
  expect(response.ok(), await response.text()).toBe(true);
  const session = page.waitForResponse((seen) =>
    seen.url().startsWith(`${API_URL}/api/auth/get-session`),
  );
  await page.goto("/settings");
  await session;
  await expect(page.getByTestId("nav-user-detail")).toHaveText(email);
}

test("delete account shows cleanup failure and stays usable for a retry", async ({
  page,
}) => {
  const email = `delete-retry-${crypto.randomUUID()}@example.com`;
  await page.addInitScript(
    (api) => window.localStorage.setItem("openmemory:apiUrl", api),
    API_URL,
  );
  await signIn(page, email);

  const accountResponse = await page
    .context()
    .request.get(`${API_URL}/v1/account`, { headers });
  expect(accountResponse.ok(), await accountResponse.text()).toBe(true);
  const account = (await accountResponse.json()) as {
    user: { email: string };
    workspace: { tenantId: string };
  };

  const memoryText = `Delete retry E2E memory ${crypto.randomUUID()}`;
  const memoryResponse = await page
    .context()
    .request.post(`${API_URL}/v1/memories`, {
      headers,
      data: { content: memoryText, type: "fact" },
    });
  expect(memoryResponse.ok(), await memoryResponse.text()).toBe(true);

  const exportResponse = await page
    .context()
    .request.post(`${API_URL}/v1/exports`, { headers });
  expect(exportResponse.ok(), await exportResponse.text()).toBe(true);
  const exported = (await exportResponse.json()) as { key: string };
  const prefix = `${account.workspace.tenantId}/exports/`;
  expect(exported.key.startsWith(prefix)).toBe(true);

  const faultResponse = await page
    .context()
    .request.post(`${API_URL}/api/__test/r2-delete-failure`, {
      headers,
      data: { prefix, failures: 1 },
    });
  expect(faultResponse.ok(), await faultResponse.text()).toBe(true);

  try {
    await page
      .getByRole("button", { name: "Delete account", exact: true })
      .first()
      .click();
    const form = page
      .locator("form")
      .filter({ has: page.getByLabel("Confirm email") });
    const confirmEmail = form.getByLabel("Confirm email");
    const confirmTenant = form.getByLabel("Confirm tenant id");
    await expect(confirmEmail).toBeVisible();
    await confirmEmail.fill(email);
    await confirmTenant.fill(account.workspace.tenantId);
    const submit = form.getByRole("button", {
      name: "Delete account",
      exact: true,
    });
    await expect(submit).toBeEnabled();

    const [failedDelete] = await Promise.all([
      page.waitForResponse(
        (response) =>
          response.url().endsWith("/v1/account") &&
          response.request().method() === "DELETE",
      ),
      submit.click(),
    ]);
    expect(failedDelete.status()).toBe(500);
    const failure = (await failedDelete.json()) as {
      error: string;
      exports: { failed: number };
      message: string;
    };
    expect(failure.error).toBe("export_cleanup_failed");
    expect(failure.exports.failed).toBeGreaterThan(0);

    const alert = page.getByRole("alert");
    await expect(alert).toBeVisible();
    await expect(alert).toContainText(
      "Some stored exports or snapshots could not be deleted",
    );
    await expect(alert).toContainText("retry account deletion");

    // The account and its memory survive the failed cleanup.
    const stillThere = await page
      .context()
      .request.get(`${API_URL}/v1/account`, { headers });
    expect(stillThere.status()).toBe(200);
    const memoriesResponse = await page
      .context()
      .request.get(`${API_URL}/v1/memories`, { headers });
    expect(memoriesResponse.ok(), await memoriesResponse.text()).toBe(true);
    expect(await memoriesResponse.text()).toContain(memoryText);

    // The form retains its confirmations and remains ready for the retry.
    await expect(confirmEmail).toBeEditable();
    await expect(confirmTenant).toBeEditable();
    await expect(confirmEmail).toHaveValue(email);
    await expect(confirmTenant).toHaveValue(account.workspace.tenantId);
    await expect(submit).toBeEnabled();

    const [retriedDelete] = await Promise.all([
      page.waitForResponse(
        (response) =>
          response.url().endsWith("/v1/account") &&
          response.request().method() === "DELETE",
      ),
      submit.click(),
    ]);
    expect(retriedDelete.status()).toBe(200);
    const deleted = (await retriedDelete.json()) as {
      graph: { exports: { attempted: number; deleted: number; failed: number } };
    };
    expect(deleted.graph.exports).toMatchObject({
      attempted: 1,
      deleted: 1,
      failed: 0,
    });
    await expect(page.getByTestId("nav-user-detail")).toHaveText(/^Tenant /);
    expect(
      (
        await page
          .context()
          .request.get(`${API_URL}/v1/account`, { headers })
      ).status(),
    ).toBe(401);
  } finally {
    await page
      .context()
      .request.delete(`${API_URL}/api/__test/r2-delete-failure`, { headers });
  }
});
