import { expect, type Page, test } from "@playwright/test";
import { trackPageErrors } from "./page-errors";

const API_URL = "http://127.0.0.1:54150";
const WEB_URL = "http://127.0.0.1:54152";

/**
 * Signs in through the real passwordless flow: the login page sends the code,
 * the local mailbox fixture exposes it, and the browser verifies it. An
 * address with no account yet signs up on the same path.
 */
async function signInWithEmailOtp(page: Page, email: string) {
  await page.goto(`${API_URL}/login`);
  await expect(page.locator("#email")).toBeVisible();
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
}

/** Captures a memory through the dashboard's Remember dialog. */
async function createMemory(page: Page, content: string) {
  await page.getByRole("button", { name: "Remember", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.locator("#content").fill(content);
  await page.getByRole("button", { name: "Save memory", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
}

async function recall(page: Page, query: string) {
  await page.getByLabel("Recall query").fill(query);
  await page
    .locator(".toolbar")
    .getByRole("button", { name: "Recall", exact: true })
    .click();
  await expect(page).toHaveURL(/recallQuery=/);
}

/** Hex-only ids keep every URL and regex assertion free of escaping. */
const uniqueMarker = () => crypto.randomUUID().replaceAll("-", "");

test("sign-up, returning sign-in keeps memories, table search, and two-user isolation", async ({
  browser,
  page,
}) => {
  const email = `e2e-main-flows-${crypto.randomUUID()}@example.com`;
  const marker = uniqueMarker();
  const memoryText = `Main flows E2E memory ${marker}`;
  const missingMarker = uniqueMarker();
  const pageErrors = trackPageErrors(page);
  const memoryQueries: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.origin === API_URL && url.pathname === "/v1/memories") {
      const query = url.searchParams.get("q");
      if (query) memoryQueries.push(query);
    }
  });
  await page.addInitScript(
    (api) => window.localStorage.setItem("openmemory:apiUrl", api),
    API_URL,
  );

  await test.step("sign up with a fresh email through the OTP flow", async () => {
    await signInWithEmailOtp(page, email);
    await page.goto(WEB_URL);
    await expect(page.getByTestId("nav-user-detail")).toHaveText(email);
    await expect(
      page.getByTestId("nav-user").getByText("Free", { exact: true }),
    ).toBeVisible();
  });

  await test.step("create a memory through the dashboard", async () => {
    await createMemory(page, memoryText);
    await expect(page.locator("tbody").getByText(memoryText)).toBeVisible();
    await expect(page.getByTestId("memory-count")).toHaveText(/^1 memory/);
  });

  await test.step("sign out drops the session", async () => {
    await page.getByTestId("nav-user").click();
    await page.getByRole("menuitem", { name: "Sign out" }).click();
    await expect(page.getByTestId("nav-user-detail")).toHaveText(/^Tenant /);
    // The cookie is gone, not just the client state: a reload stays signed out.
    await page.reload({ waitUntil: "networkidle" });
    await expect(page.getByTestId("nav-user-detail")).toHaveText(/^Tenant /);
  });

  await test.step("the returning user still sees the memory", async () => {
    await signInWithEmailOtp(page, email);
    await page.goto(WEB_URL);
    await expect(page.getByTestId("nav-user-detail")).toHaveText(email);
    await expect(page.locator("tbody").getByText(memoryText)).toBeVisible();
    await expect(page.getByTestId("memory-count")).toHaveText(/^1 memory/);

    await recall(page, memoryText);
    await expect(page.locator("pre.context").first()).toContainText(memoryText);
  });

  await test.step("table search finds the memory and misses other terms", async () => {
    await page.getByLabel("Search memory records").fill(marker);
    await expect(page).toHaveURL(new RegExp(`memorySearch=${marker}`));
    await expect(page.getByTestId("memory-count")).toHaveText(/^1 memory/);
    await expect(page.locator("tbody").getByText(memoryText)).toBeVisible();

    await page.getByLabel("Search memory records").fill(missingMarker);
    await expect(page).toHaveURL(new RegExp(`memorySearch=${missingMarker}`));
    await expect(page.getByTestId("memory-count")).toHaveText(/^0 memories/);
    await expect(
      page.getByText("No memories match these filters."),
    ).toBeVisible();
    await expect(page.locator("tbody").getByText(memoryText)).toHaveCount(0);

    // Clearing the filter brings the memory back: the miss hid it, not lost it.
    await page.getByLabel("Search memory records").fill("");
    await expect(page.getByTestId("memory-count")).toHaveText(/^1 memory/);
    // Both terms were searched by the server, not filtered in the browser.
    expect(memoryQueries).toContain(marker);
    expect(memoryQueries).toContain(missingMarker);
  });

  await test.step("a second user cannot see the first user's memory", async () => {
    // Its own context: separate cookies, so this is a real second identity.
    const context = await browser.newContext();
    const secondPage = await context.newPage();
    const secondPageErrors = trackPageErrors(secondPage);
    const secondEmail = `e2e-main-flows-b-${crypto.randomUUID()}@example.com`;
    const secondMarker = uniqueMarker();
    const secondMemoryText = `Main flows E2E memory ${secondMarker}`;
    try {
      await secondPage.addInitScript(
        (api) => window.localStorage.setItem("openmemory:apiUrl", api),
        API_URL,
      );
      await signInWithEmailOtp(secondPage, secondEmail);
      await secondPage.goto(WEB_URL);
      await expect(secondPage.getByTestId("nav-user-detail")).toHaveText(
        secondEmail,
      );
      // A new tenant starts empty instead of showing the first user's memory.
      await expect(
        secondPage.getByText("Start your memory graph"),
      ).toBeVisible();
      await expect(
        secondPage.locator("tbody").getByText(memoryText),
      ).toHaveCount(0);

      // The second user's own memory proves their tenant works.
      await createMemory(secondPage, secondMemoryText);
      await expect(
        secondPage.locator("tbody").getByText(secondMemoryText),
      ).toBeVisible();
      await expect(secondPage.getByTestId("memory-count")).toHaveText(
        /^1 memory/,
      );
      await expect(
        secondPage.locator("tbody").getByText(memoryText),
      ).toHaveCount(0);

      await secondPage.getByLabel("Search memory records").fill(marker);
      await expect(secondPage).toHaveURL(new RegExp(`memorySearch=${marker}`));
      await expect(secondPage.getByTestId("memory-count")).toHaveText(
        /^0 memories/,
      );
      await expect(
        secondPage.getByText("No memories match these filters."),
      ).toBeVisible();
      await expect(
        secondPage.locator("tbody").getByText(memoryText),
      ).toHaveCount(0);

      // Recall for the first user's text returns none of their memories.
      const contextResponse = secondPage.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname === "/v1/context" &&
          (response.request().postData() ?? "").includes(marker),
      );
      await recall(secondPage, memoryText);
      const payload = (await (await contextResponse).json()) as {
        context: string;
        memories: { content: string }[];
      };
      // The response echoes the query, so only the recalled rows and the
      // assembled context can be checked for the first user's memory.
      expect(payload.memories.map((memory) => memory.content)).not.toContain(
        memoryText,
      );
      expect(
        payload.memories.some((memory) => memory.content.includes(marker)),
      ).toBe(false);
      expect(payload.context).not.toContain(memoryText);
      expect(payload.context).not.toContain(marker);
      // Wait for the panel to leave its loading state, so the UI assertion
      // below reads the finished result instead of the previous render.
      await expect(secondPage.locator("pre.context").first()).not.toHaveText(
        "Assembling graph context...",
      );
      await expect(secondPage.locator("pre.context").first()).not.toContainText(
        memoryText,
      );

      // Control: the second user's own recall still works.
      await recall(secondPage, secondMemoryText);
      await expect(secondPage.locator("pre.context").first()).toContainText(
        secondMemoryText,
      );

      expect(secondPageErrors).toEqual([]);
    } finally {
      await context.close();
    }
  });

  expect(pageErrors).toEqual([]);
});
