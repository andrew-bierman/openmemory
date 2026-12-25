import { expect, type Page, test } from "@playwright/test";

const API_URL = "http://127.0.0.1:54150";
const TENANT_API = `${API_URL}/v1/**`;
const SESSION_API = `${API_URL}/api/auth/get-session*`;
const LOADING = '[data-load-state="loading"]';

test.describe.configure({ timeout: 180_000 });

for (const seeded of [3, 0]) {
  test(`memories dashboard holds back counts until they load (${seeded} memories)`, async ({
    page,
  }) => {
    const tenant = `loading-memories-${crypto.randomUUID()}`;
    await seedMemories(tenant, seeded);
    await useLocalTenant(page, tenant);
    await recordText(page, '[aria-label="Memory metrics"]');
    const api = await holdRequests(page, TENANT_API);
    await page.goto("/");
    await expect.poll(api.heldCount).toBeGreaterThan(0);

    const metrics = page.getByLabel("Memory metrics");
    const analytics = page.getByRole("button", {
      name: /Analytics & graph health/,
    });
    const count = page.getByTestId("memory-count");
    const onboarding = page.getByRole("heading", {
      name: "Start your memory graph",
    });
    await expect(metrics.locator(LOADING).first()).toBeVisible();
    await expect(metrics).toContainText("Loading");
    await expect(metrics).not.toContainText(/\d/);
    await expect(analytics).not.toContainText(/\d+ captures/);
    await expect(count).toHaveText("Loading memories…");
    await expect(onboarding).toHaveCount(0);
    await expect(page.getByText("No profile yet.")).toHaveCount(0);
    // No earlier frame, hydration included, showed a number either.
    expect(
      (await recordedText(page)).filter((text) => /\d/.test(text)),
    ).toEqual([]);
    const loadingHeight = (await metrics.boundingBox())?.height;

    api.release();
    await expect(metrics).toContainText(`${seeded} total · 0 historical`);
    await expect(analytics).toContainText(`${seeded} captures (7d)`);
    await expect(metrics.locator(LOADING)).toHaveCount(0);
    expect((await metrics.boundingBox())?.height).toBe(loadingHeight);
    if (seeded === 0) {
      await expect(onboarding).toBeVisible();
    } else {
      await expect(count).toHaveText(`${seeded} memories`);
    }
  });
}

test("mobile table columns keep their width from skeleton to rows", async ({
  page,
}) => {
  await page.setViewportSize({ height: 844, width: 390 });
  const tenant = `loading-columns-${crypto.randomUUID()}`;
  await seedMemories(tenant, 2);
  await useLocalTenant(page, tenant);
  const api = await holdRequests(page, TENANT_API);
  await page.goto("/");
  await expect.poll(api.heldCount).toBeGreaterThan(0);
  const header = page.getByRole("columnheader", { name: "Memory" });
  await expect(page.getByTestId("memory-count")).toHaveText(
    "Loading memories…",
  );
  const loadingWidth = (await header.boundingBox())?.width ?? 0;
  api.release();
  await expect(page.getByTestId("memory-count")).toHaveText("2 memories");
  expect((await header.boundingBox())?.width).toBe(loadingWidth);
  expect(loadingWidth).toBeGreaterThan(150);
});

test("a failed count shows as unavailable, not zero or an endless skeleton", async ({
  page,
}) => {
  await useLocalTenant(page, `loading-error-${crypto.randomUUID()}`);
  await page.route(TENANT_API, (route) => route.abort());
  await page.goto("/");
  const metrics = page.getByLabel("Memory metrics");
  await expect(metrics).toContainText("Unavailable");
  await expect(metrics.locator(LOADING)).toHaveCount(0);
  await expect(metrics).not.toContainText(/\d/);
  await expect(page.getByTestId("memory-count")).toHaveText(
    "Memory count unavailable",
  );

  await page.goto("/operations");
  const readiness = page.getByLabel("Operations readiness");
  await expect(readiness).toContainText("Unavailable");
  await expect(readiness.locator(LOADING)).toHaveCount(0);
  await expect(readiness.getByLabel("Needs attention")).toHaveCount(0);
  await expect(readiness).not.toContainText("Needs review");
  await expect(readiness).not.toContainText("No readiness warnings");
});

test("operations shows no zero counts or warnings while readiness loads", async ({
  page,
}) => {
  await useLocalTenant(page, `loading-operations-${crypto.randomUUID()}`);
  await recordText(page, '[aria-label="Operations readiness"]');
  const falseStatus =
    /0\/0|\b0 (edges|tools|current|stale|configured)\b|Needs review|No readiness warnings/;
  const api = await holdRequests(page, TENANT_API);
  await page.goto("/operations");
  await expect.poll(api.heldCount).toBeGreaterThan(0);

  const readiness = page.getByLabel("Operations readiness");
  await expect(readiness.locator(LOADING).first()).toBeVisible();
  await expect(readiness).not.toContainText(falseStatus);
  await expect(readiness.getByLabel("Needs attention")).toHaveCount(0);
  expect(
    (await recordedText(page)).filter((text) => falseStatus.test(text)),
  ).toEqual([]);

  api.release();
  // An empty tenant really has zero edges and vectors.
  await expect(readiness).toContainText("0 edges");
  await expect(readiness).toContainText("0 current · 0 stale");
  await expect(readiness).toContainText(/[1-9]\d* configured/);
  await expect(readiness.locator(LOADING)).toHaveCount(0);
});

test("settings shows placeholders until the session and quotas load", async ({
  page,
}) => {
  const email = `loading-settings-${crypto.randomUUID()}@example.com`;
  const signup = await page
    .context()
    .request.post(`${API_URL}/api/__test/session`, {
      data: { email, name: "Loading" },
      headers: { origin: API_URL },
    });
  expect(signup.ok(), await signup.text()).toBe(true);
  await page.addInitScript(
    (api) => window.localStorage.setItem("openmemory:apiUrl", api),
    API_URL,
  );
  const session = await holdRequests(page, SESSION_API);
  const api = await holdRequests(page, TENANT_API);
  await page.goto("/settings");
  await expect.poll(session.heldCount).toBeGreaterThan(0);

  const card = (name: string) =>
    page
      .locator(".admin-card")
      .filter({ has: page.getByRole("heading", { exact: true, name }) });
  const usage = card("Usage & tier");
  const grants = card("MCP client access");
  const expectPlaceholders = async () => {
    await expect(usage.locator(LOADING).first()).toBeVisible();
    await expect(usage).not.toContainText(/\d|Free|Sign in to view/);
    await expect(grants.locator(LOADING).first()).toBeVisible();
    await expect(grants).not.toContainText(/\d|No authorized clients/);
  };
  await expectPlaceholders();
  await expect(card("Account")).not.toContainText(/Signed out|Not signed in/);

  session.release();
  await expect(page.getByTestId("nav-user-detail")).toHaveText(email);
  await expect.poll(api.heldCount).toBeGreaterThan(0);
  await expectPlaceholders();

  api.release();
  await expect(usage).toContainText("0 / 250");
  await expect(usage).toContainText("Free");
  await expect(grants).toContainText("No authorized clients.");
  await expect(usage.locator(LOADING)).toHaveCount(0);
  await expect(grants.locator(LOADING)).toHaveCount(0);
});

/** Holds matching requests at a barrier until `release`. */
async function holdRequests(page: Page, url: string) {
  let open!: () => void;
  let held = 0;
  const barrier = new Promise<void>((resolve) => {
    open = resolve;
  });
  await page.route(url, async (route) => {
    held += 1;
    await barrier;
    // A held request may have been aborted by a remount in the meantime.
    await route.continue().catch(() => undefined);
  });
  return {
    heldCount: () => held,
    // The route stays: once open it passes requests straight through, while
    // unrouting here would race the requests being let go.
    release: open,
  };
}

type RecordingWindow = Window & { recordedText?: string[] };

/** Records every text the element shows, so a one-frame flash is caught. */
async function recordText(page: Page, selector: string) {
  await page.addInitScript((target) => {
    const texts: string[] = [];
    (window as RecordingWindow).recordedText = texts;
    new MutationObserver(() => {
      const text = document.querySelector(target)?.textContent;
      if (text && texts.at(-1) !== text) {
        texts.push(text);
      }
    }).observe(document, {
      characterData: true,
      childList: true,
      subtree: true,
    });
  }, selector);
}

function recordedText(page: Page) {
  return page.evaluate(() => (window as RecordingWindow).recordedText ?? []);
}

async function useLocalTenant(page: Page, tenant: string) {
  await page.addInitScript(
    ({ apiUrl, tenantId }) => {
      window.localStorage.setItem("openmemory:apiUrl", apiUrl);
      window.localStorage.setItem("openmemory:tenantId", tenantId);
    },
    { apiUrl: API_URL, tenantId: tenant },
  );
}

async function seedMemories(tenant: string, count: number) {
  for (let index = 0; index < count; index += 1) {
    const response = await fetch(`${API_URL}/v1/memories`, {
      body: JSON.stringify({
        content: `Loading state memory ${crypto.randomUUID()}`,
        tags: [`loading-${index}`],
        type: "fact",
      }),
      headers: {
        "content-type": "application/json",
        "x-openmemory-user-id": tenant,
      },
      method: "POST",
    });
    expect(response.ok, await response.text()).toBe(true);
  }
}
