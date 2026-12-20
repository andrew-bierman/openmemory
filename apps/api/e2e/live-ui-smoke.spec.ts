import { expect, test } from "@playwright/test";

test.use({ trace: "off", screenshot: "off", video: "off" });

test.skip(
  process.env.OPENMEMORY_LIVE_UI_SMOKE !== "true",
  "Set OPENMEMORY_LIVE_UI_SMOKE=true to run unauthenticated hosted UI smoke.",
);

test("hosted UI shell, navigation, security headers, /login, and /consent load cleanly", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  const failedResponses: string[] = [];

  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    const text = message.text();
    // Unauthenticated hosted dashboard visits receive expected 401s on /v1/* queries.
    if (text.includes("401") || text.includes("Unauthorized")) {
      return;
    }
    consoleErrors.push(text);
  });
  page.on("response", (response) => {
    const status = response.status();
    const pathname = new URL(response.url()).pathname;
    if (status >= 500 || (pathname.startsWith("/assets/") && status >= 400)) {
      failedResponses.push(`${status} ${response.url()}`);
    }
  });

  const rootResponse = await page.goto("/", { waitUntil: "networkidle" });
  expect(rootResponse).not.toBeNull();
  expect(rootResponse!.status()).toBe(200);

  // Signed-out `/` is the landing page; its Brain Atlas demo loads the same
  // lazy 3D renderer chunks as /brain, so a broken production chunk shows up
  // here as a missing canvas (plus a logged "[landing]" console error).
  const brainDemo = page.getByRole("img", {
    name: "Interactive Brain Atlas demo",
  });
  if ((await brainDemo.count()) > 0) {
    await expect(brainDemo.locator("canvas")).toHaveCount(1, {
      timeout: 20_000,
    });
  }

  const rootHeaders = rootResponse!.headers();
  expect(rootHeaders["x-content-type-options"]).toBe("nosniff");
  expect(rootHeaders["strict-transport-security"]).toBeTruthy();
  expect(
    rootHeaders["x-frame-options"] === "DENY" ||
      rootHeaders["content-security-policy"]?.includes(
        "frame-ancestors 'none'",
      ),
  ).toBe(true);

  // Signed-out `/` is the landing page (the dashboard needs a session).
  await expect(page.getByTestId("landing-page")).toBeVisible();
  await expect(
    page.getByRole("heading", { level: 1, name: /One memory for every/ }),
  ).toBeVisible();

  // Workspace routes still server-render for signed-out visitors; MCP setup
  // must show the endpoint and its OAuth discovery URL.
  const connectResponse = await page.goto("/connect", {
    waitUntil: "networkidle",
  });
  expect(connectResponse!.status()).toBe(200);
  await expect(page.getByTestId("active-view-title")).toHaveText("MCP Setup");
  await expect(page.locator("body")).toContainText("/mcp");
  await expect(page.locator("body")).toContainText(
    "oauth-protected-resource/mcp",
  );
  await page.getByRole("link", { name: "Cursor", exact: true }).click();
  await expect(page).toHaveURL(/\/connect\/cursor$/);

  const capResponse = await page.request.get("/api/auth/capabilities");
  expect(capResponse.status()).toBe(200);
  const capabilities = (await capResponse.json()) as {
    emailOTP: unknown;
    socialProviders: unknown;
  };
  expect(typeof capabilities.emailOTP).toBe("boolean");
  expect(Array.isArray(capabilities.socialProviders)).toBe(true);

  const loginResponse = await page.goto("/login", { waitUntil: "networkidle" });
  expect(loginResponse).not.toBeNull();
  expect(loginResponse!.status()).toBe(200);
  await expect(page).toHaveTitle(/OpenMemory Login/);
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await expect(page.locator("#email")).toBeVisible();
  await expect(page.locator("#password")).toHaveCount(0);

  const consentResponse = await page.goto("/consent", {
    waitUntil: "networkidle",
  });
  expect(consentResponse).not.toBeNull();
  expect(consentResponse!.status()).toBe(200);
  await expect(page).toHaveTitle(/OpenMemory Consent/);

  expect(failedResponses).toEqual([]);
  expect(pageErrors).toEqual([]);
  expect(consoleErrors).toEqual([]);
});
