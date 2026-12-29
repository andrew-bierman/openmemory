import { expect, test } from "@playwright/test";
import { trackPageErrors } from "./page-errors";

const API_URL = "http://127.0.0.1:54150";
const WEB_URL = "http://127.0.0.1:54152";

test("dashboard, /login, and /consent enforce framing security headers and top-level rendering", async ({
  page,
}) => {
  const consoleErrors: string[] = [];
  const pageErrors = trackPageErrors(page);
  page.on("console", (message) => {
    if (
      message.type() === "error" &&
      !message.text().includes("401") &&
      !message.text().includes("Unauthorized")
    ) {
      consoleErrors.push(message.text());
    }
  });
  for (const path of ["/", "/login", "/consent"] as const) {
    const response = await page.goto(`${API_URL}${path}`, {
      waitUntil: "networkidle",
    });
    expect(response, `${path} response`).not.toBeNull();
    expect(response!.status(), `${path} status`).toBe(200);
    const headers = response!.headers();
    expect(headers["x-frame-options"], `${path} x-frame-options`).toBe("DENY");
    const csp = headers["content-security-policy"] ?? "";
    expect(csp, `${path} content-security-policy`).toContain(
      "frame-ancestors 'none'",
    );
    expect(csp, `${path} content-security-policy default-src`).toContain(
      "default-src 'self'",
    );
    expect(csp, `${path} content-security-policy base-uri`).toContain(
      "base-uri 'self'",
    );
    expect(csp, `${path} content-security-policy form-action`).toContain(
      "form-action 'self'",
    );
    if (path === "/") {
      expect(csp, `${path} content-security-policy object-src`).toContain(
        "object-src 'none'",
      );
      expect(csp, `${path} script-src excludes unsafe-inline`).not.toMatch(
        /script-src[^;]*'unsafe-inline'/,
      );
      expect(csp, `${path} script-src excludes unsafe-eval`).not.toMatch(
        /script-src[^;]*'unsafe-eval'/,
      );
    }
  }

  // Confirm /consent renders top-level with its authorization controls.
  await expect(page).toHaveTitle(/OpenMemory Consent/);
  await expect(page.locator("#approve")).toBeVisible();
  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);

  // Navigate to the separate Vite dev origin and attempt to iframe /consent on API_URL.
  await page.goto(`${WEB_URL}/`, { waitUntil: "networkidle" });
  const framedResponse = page.waitForResponse(
    (response) => response.url() === `${API_URL}/consent`,
  );
  await page.setContent(
    `<!doctype html><html><body><iframe id="victim" src="${API_URL}/consent"></iframe></body></html>`,
  );
  const response = await framedResponse;
  expect(response.headers()["x-frame-options"]).toBe("DENY");
  expect(response.headers()["content-security-policy"]).toContain(
    "frame-ancestors 'none'",
  );
  const frame = page.frameLocator("#victim");
  await expect(frame.locator("#approve")).toHaveCount(0);
});
