import { expect, test } from "@playwright/test";

const HOSTED_API = "https://openmemory.example";

test.describe("landing page", () => {
  test.beforeEach(async ({ page }) => {
    await page.route(`${HOSTED_API}/**`, async (route) => {
      const url = new URL(route.request().url());
      await route.fulfill({
        status: url.pathname === "/api/auth/get-session" ? 200 : 401,
        contentType: "application/json",
        body:
          url.pathname === "/api/auth/get-session"
            ? "null"
            : JSON.stringify({ error: "unauthorized" }),
      });
    });
    await page.addInitScript(
      (api) => window.localStorage.setItem("openmemory:apiUrl", api),
      HOSTED_API,
    );
  });

  test("signed-out visitors get the landing page with a GitHub-first CTA", async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    const brainErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error" && message.text().includes("[landing]")) {
        brainErrors.push(message.text());
      }
    });
    await page.goto("/", { waitUntil: "networkidle" });

    // The hero Brain Atlas demo must actually render a WebGL canvas, not the
    // static logo fallback.
    await expect(
      page
        .getByRole("img", { name: "Interactive Brain Atlas demo" })
        .locator("canvas"),
    ).toHaveCount(1, { timeout: 20_000 });
    expect(brainErrors).toEqual([]);

    const landing = page.getByTestId("landing-page");
    await expect(landing).toBeVisible();
    await expect(
      landing.getByRole("heading", { level: 1, name: /One memory for every/ }),
    ).toBeVisible();
    await expect(
      landing.getByRole("link", { name: "Continue with GitHub" }).first(),
    ).toHaveAttribute("href", new RegExp(`^${HOSTED_API}/login`));
    await expect(
      landing.getByRole("link", { name: "GitHub" }).last(),
    ).toHaveAttribute("href", "https://github.com/andrew-bierman/openmemory");
    await expect(page.getByTestId("active-view-title")).toHaveCount(0);

    const question = landing.getByRole("button", {
      name: "Is OpenMemory free?",
    });
    await expect(question).toHaveAttribute("aria-expanded", "false");
    await question.click();
    await expect(question).toHaveAttribute("aria-expanded", "true");
    await expect(landing.getByText(/250 memories/).last()).toBeVisible();
    expect(pageErrors).toEqual([]);
  });

  test("landing fits a phone without horizontal overflow", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/", { waitUntil: "networkidle" });
    await expect(page.getByTestId("landing-page")).toBeVisible();
    const overflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });
});
