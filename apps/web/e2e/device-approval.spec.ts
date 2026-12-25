import { expect, type Page, test } from "@playwright/test";

const API_URL = "http://127.0.0.1:54150";
const ACCOUNT = "owner@example.com";
const PENDING = {
  user_code: "ABCD2345",
  status: "pending",
  client_id: "client-1",
  scope: "openid offline_access memory:read memory:write",
};

type Reply = { status?: number; body: unknown } | "offline";
type Mocks = {
  approve?: Reply;
  clientName?: string;
  deny?: Reply;
  device?: Reply;
  session?: Reply;
};

const failure = (error: string, status = 400): Reply => ({
  status,
  // Must never reach the page.
  body: { error, error_description: "<b id=injected>server text</b>" },
});

/** Mocks the auth API and records every device request the page makes. */
async function mockApi(page: Page, mocks: Mocks = {}) {
  const calls: { path: string; body: unknown }[] = [];
  await page.route(`${API_URL}/api/auth/**`, async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace("/api/auth", "");
    if (path.startsWith("/device"))
      calls.push({
        path: path + url.search,
        body: route.request().postDataJSON(),
      });
    const replies: Record<string, Reply> = {
      "/get-session": mocks.session ?? {
        body: { session: {}, user: { email: ACCOUNT, name: "Owner" } },
      },
      "/device": mocks.device ?? { body: PENDING },
      "/device/approve": mocks.approve ?? { body: { success: true } },
      "/device/deny": mocks.deny ?? { body: { success: true } },
      "/oauth2/public-client": {
        body: { client_name: mocks.clientName ?? "Backfill CLI" },
      },
      "/capabilities": { body: { emailOTP: true, socialProviders: [] } },
    };
    const reply = replies[path] ?? { status: 404, body: {} };
    if (reply === "offline") return route.abort("connectionrefused");
    return route.fulfill({ status: reply.status ?? 200, json: reply.body });
  });
  return calls;
}

async function openReview(page: Page, code = "ABCD2345") {
  await page.goto(`${API_URL}/device?user_code=${code}`);
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(
    page.getByRole("heading", { name: "Allow this device?" }),
  ).toBeFocused();
}

test("a typed code leads to a review that only Allow approves", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 740 });
  const calls = await mockApi(page);
  await page.goto(`${API_URL}/device`);
  await page.getByLabel("Device code").fill(" abcd 2345 ");
  await page.getByLabel("Device code").press("Enter");

  await expect(
    page.getByRole("heading", { name: "Allow this device?" }),
  ).toBeFocused();
  const review = page.locator("#reviewStep");
  await expect(page.locator("#reviewCode")).toHaveText("ABCD-2345");
  await expect(review).toContainText("not verified): Backfill CLI");
  await expect(review).toContainText(ACCOUNT);
  await expect(review).toContainText("Read your memories");
  await expect(review).toContainText("Add, change and forget your memories");
  await expect(page.locator("#scopes")).toHaveText(PENDING.scope);
  await expect(review).toContainText("if someone sent you this link");
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(360);

  // Nothing is decided by opening the review or by a stray Enter.
  await page.keyboard.press("Enter");
  expect(calls).toEqual([{ path: "/device?user_code=ABCD2345", body: null }]);

  await page.getByRole("button", { name: "Allow" }).click();
  await expect(
    page.getByRole("heading", { name: "Device allowed" }),
  ).toBeFocused();
  await expect(page.locator("#endText")).toContainText("Return to your device");
  expect(calls.slice(1)).toEqual([
    { path: "/device/approve", body: { userCode: "ABCD2345" } },
  ]);
});

test("a link prefills the code but looks nothing up until Continue", async ({
  page,
}) => {
  const calls = await mockApi(page);
  await page.goto(`${API_URL}/device?user_code=abcd-2345`);
  await expect(page.getByLabel("Device code")).toHaveValue("ABCD-2345");
  await expect(page.locator("#codeAccount")).toHaveText(ACCOUNT);
  expect(calls).toEqual([]);
});

test("a signed-out visitor signs in and comes back with the code", async ({
  page,
}) => {
  const calls = await mockApi(page, { session: { body: null } });
  await page.goto(`${API_URL}/device?user_code=ABCD2345`);
  await expect(page).toHaveURL(
    `${API_URL}/login?redirect=${encodeURIComponent("/device?user_code=ABCD2345")}`,
  );
  expect(calls).toEqual([]);

  // Finish the email sign-in on the real login page.
  await page.route(`${API_URL}/api/auth/email-otp/**`, (route) =>
    route.fulfill({ json: { success: true } }),
  );
  await page.route(`${API_URL}/api/auth/sign-in/email-otp`, (route) =>
    route.fulfill({ json: { token: "t" } }),
  );
  await page.route(`${API_URL}/api/auth/get-session`, (route) =>
    route.fulfill({ json: { user: { email: ACCOUNT } } }),
  );
  await page.getByLabel("Email", { exact: true }).fill(ACCOUNT);
  await page.getByRole("button", { name: "Send sign-in code" }).click();
  await page.getByLabel("Email code").fill("123456");
  await page.getByRole("button", { name: "Verify and sign in" }).click();
  await expect(page).toHaveURL(`${API_URL}/device?user_code=ABCD2345`);
  await expect(page.getByLabel("Device code")).toHaveValue("ABCD-2345");
});

test("typing a code while signed out goes through sign-in", async ({
  page,
}) => {
  await mockApi(page, { session: { body: null } });
  await page.goto(`${API_URL}/device`);
  await page.getByLabel("Device code").fill("abcd-2345");
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page).toHaveURL(
    `${API_URL}/login?redirect=${encodeURIComponent("/device?user_code=ABCD2345")}`,
  );
});

test("Deny ends the request without approving it", async ({ page }) => {
  const calls = await mockApi(page);
  await openReview(page);
  await page.getByRole("button", { name: "Deny" }).click();
  await expect(
    page.getByRole("heading", { name: "Request denied" }),
  ).toBeFocused();
  expect(calls.map(({ path }) => path)).toEqual([
    "/device?user_code=ABCD2345",
    "/device/deny",
  ]);
});

test("Allow and Deny are disabled while a decision is in flight", async ({
  page,
}) => {
  await mockApi(page);
  let release = () => {};
  const held = new Promise<void>((done) => {
    release = done;
  });
  await page.route(`${API_URL}/api/auth/device/approve`, async (route) => {
    await held;
    await route.fulfill({ json: { success: true } });
  });
  await openReview(page);
  await page.getByRole("button", { name: "Allow" }).click();
  await expect(page.getByRole("button", { name: "Allow" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Deny" })).toBeDisabled();
  await expect(page.getByRole("status")).toHaveText("Allowing…");
  release();
  await expect(
    page.getByRole("heading", { name: "Device allowed" }),
  ).toBeVisible();
});

test("a hostile client name, client id and scope render as text", async ({
  page,
}) => {
  const clientName = '<img src=x id="injected"> Trusted App';
  await mockApi(page, {
    clientName,
    device: {
      body: {
        ...PENDING,
        client_id: "https://Client.Example.COM/<b id=injected>/metadata.json",
        scope: "memory:read <b/id=injected>",
      },
    },
  });
  await openReview(page);
  await expect(page.locator("#clientName")).toHaveText(clientName);
  await expect(page.locator("#clientSite")).toHaveText("client.example.com");
  await expect(page.locator("#scopes")).toContainText("<b/id=injected>");
  await expect(page.locator("#injected")).toHaveCount(0);
});

for (const [name, device, heading] of [
  ["expired", failure("expired_token"), "This code has expired"],
  [
    "approved",
    { body: { ...PENDING, status: "approved" } },
    "This code was already used",
  ],
  [
    "denied",
    { body: { user_code: "ABCD2345", status: "denied" } },
    "This code was already used",
  ],
  [
    "someone else's",
    { body: { user_code: "ABCD2345", status: "pending" } },
    "This code belongs to another account",
  ],
] as [string, Reply, string][]) {
  test(`${name} code ends without offering Allow`, async ({ page }) => {
    await mockApi(page, { device });
    await page.goto(`${API_URL}/device?user_code=ABCD2345`);
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByRole("heading", { name: heading })).toBeFocused();
    await expect(page.getByRole("button", { name: "Allow" })).toHaveCount(0);
    await expect(page.locator("#injected")).toHaveCount(0);
    await page.getByRole("button", { name: "Enter another code" }).click();
    await expect(page.getByLabel("Device code")).toHaveValue("");
  });
}

for (const [name, mocks, message] of [
  ["unknown code", { device: failure("invalid_request") }, "not recognized"],
  ["network failure", { device: "offline" }, "Could not reach OpenMemory"],
  [
    "server error",
    { device: failure("server_error", 500) },
    "Something went wrong",
  ],
  [
    "session outage",
    { session: { status: 503, body: {} } },
    "Something went wrong",
  ],
] as [string, Mocks, string][]) {
  test(`${name} keeps the form with a fixed message`, async ({ page }) => {
    await mockApi(page, mocks);
    await page.goto(`${API_URL}/device?user_code=ABCD2345`);
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByRole("alert")).toContainText(message);
    await expect(page.getByRole("alert")).not.toContainText("server text");
    await expect(page.getByLabel("Device code")).toHaveValue("ABCD-2345");
    await expect(page.getByRole("button", { name: "Continue" })).toBeEnabled();
  });
}

for (const [name, approve, heading] of [
  ["expired", failure("expired_token"), "This code has expired"],
  ["already decided", failure("invalid_request"), "This code was already used"],
  [
    "another account's",
    failure("access_denied", 403),
    "This code belongs to another account",
  ],
] as [string, Reply, string][]) {
  test(`Allow on a code that is now ${name} says so`, async ({ page }) => {
    await mockApi(page, { approve });
    await openReview(page);
    await page.getByRole("button", { name: "Allow" }).click();
    await expect(page.getByRole("heading", { name: heading })).toBeFocused();
    await expect(page.locator("#injected")).toHaveCount(0);
  });
}

test("a failed Allow can be retried", async ({ page }) => {
  await mockApi(page, { approve: "offline" });
  await openReview(page);
  const allow = page.getByRole("button", { name: "Allow" });
  await allow.click();
  await expect(page.getByRole("alert")).toContainText(
    "Could not reach OpenMemory",
  );
  await expect(allow).toBeEnabled();
  await page.route(`${API_URL}/api/auth/device/approve`, (route) =>
    route.fulfill({ json: { success: true } }),
  );
  await allow.click();
  await expect(
    page.getByRole("heading", { name: "Device allowed" }),
  ).toBeVisible();
});

test("a session that ended during review goes back to sign-in", async ({
  page,
}) => {
  await mockApi(page, { approve: failure("unauthorized", 401) });
  await openReview(page);
  await page.getByRole("button", { name: "Allow" }).click();
  await expect(page).toHaveURL(
    `${API_URL}/login?redirect=${encodeURIComponent("/device?user_code=ABCD2345")}`,
  );
});

test("approving on the real page signs the real device in", async ({
  page,
}) => {
  const headers = { origin: API_URL };
  const signIn = await page.request.post(`${API_URL}/api/__test/session`, {
    headers,
    data: {
      name: "Device E2E",
      email: `device-${crypto.randomUUID()}@example.com`,
    },
  });
  expect(signIn.ok(), await signIn.text()).toBe(true);

  const grant = "urn:ietf:params:oauth:grant-type:device_code";
  const scope = "openid offline_access memory:read memory:write";
  const resource = `${API_URL}/mcp`;
  const registered = await page.request.post(
    `${API_URL}/api/auth/oauth2/register`,
    {
      headers,
      data: {
        client_name: "OpenMemory CLI on testbox",
        grant_types: [grant, "refresh_token"],
        response_types: [],
        token_endpoint_auth_method: "none",
        scope,
      },
    },
  );
  expect(registered.ok(), await registered.text()).toBe(true);
  const { client_id } = (await registered.json()) as { client_id: string };
  const started = await page.request.post(`${API_URL}/api/auth/device/code`, {
    headers,
    form: { client_id, scope, resource },
  });
  expect(started.ok(), await started.text()).toBe(true);
  const device = (await started.json()) as {
    device_code: string;
    verification_uri_complete: string;
  };

  await page.goto(device.verification_uri_complete);
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.locator("body")).toContainText("OpenMemory CLI on testbox");
  const approved = page.waitForResponse(/\/api\/auth\/device\/approve$/);
  await page.getByRole("button", { name: "Allow" }).click();
  expect((await approved).status()).toBe(200);

  const token = await page.request.post(`${API_URL}/api/auth/oauth2/token`, {
    headers,
    form: {
      grant_type: grant,
      device_code: device.device_code,
      client_id,
      resource,
    },
  });
  expect(token.ok(), await token.text()).toBe(true);
  expect(await token.json()).toMatchObject({
    token_type: "Bearer",
    access_token: expect.any(String),
    refresh_token: expect.any(String),
  });
});
