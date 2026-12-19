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
  const failedAssets: string[] = [];

  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    const text = message.text();
    // Unauthenticated hosted dashboard visits receive expected 401s on /v1/* queries.
    if (
      text.includes("401") ||
      text.includes("Unauthorized") ||
      text.includes("Failed to load resource")
    ) {
      return;
    }
    consoleErrors.push(text);
  });
  page.on("response", (response) => {
    const pathname = new URL(response.url()).pathname;
    if (pathname.startsWith("/assets/") && response.status() >= 400) {
      failedAssets.push(`${response.status()} ${pathname}`);
    }
  });

  const rootResponse = await page.goto("/", { waitUntil: "networkidle" });
  expect(rootResponse).not.toBeNull();
  expect(rootResponse!.status()).toBe(200);

  const rootHeaders = rootResponse!.headers();
  expect(rootHeaders["x-content-type-options"]).toBe("nosniff");
  expect(rootHeaders["strict-transport-security"]).toBeTruthy();
  expect(
    rootHeaders["x-frame-options"] === "DENY" ||
      rootHeaders["content-security-policy"]?.includes(
        "frame-ancestors 'none'",
      ),
  ).toBe(true);

  await expect(
    page.getByRole("heading", { name: "OpenMemory", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Memory Dashboard" }),
  ).toBeVisible();

  const nav = page.getByRole("navigation", { name: "Main navigation" });
  for (const label of [
    "Sources",
    "Knowledge Map",
    "Operations",
    "Admin",
    "MCP",
  ]) {
    await nav.getByRole("button", { name: new RegExp(label, "i") }).click();
  }
  await expect(page).toHaveURL(/view=mcp/);
  await expect(page.locator("body")).toContainText("/mcp");
  await expect(page.locator("body")).toContainText(
    "oauth-protected-resource/mcp",
  );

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

  expect(failedAssets).toEqual([]);
  expect(pageErrors).toEqual([]);
  expect(consoleErrors).toEqual([]);
});
