import { expect, type Page, test } from "@playwright/test";

const API_URL = "http://127.0.0.1:54150";

async function useLocalTenant(page: Page, tenant: string) {
  await page.addInitScript(
    ({ apiUrl, tenantId }) => {
      window.localStorage.setItem("openmemory:apiUrl", apiUrl);
      window.localStorage.setItem("openmemory:tenantId", tenantId);
    },
    { apiUrl: API_URL, tenantId: tenant },
  );
}

async function createMemory(tenant: string, content: string) {
  const response = await fetch(`${API_URL}/v1/memories`, {
    body: JSON.stringify({ content, tags: ["routes"], type: "fact" }),
    headers: {
      "content-type": "application/json",
      "x-openmemory-user-id": tenant,
    },
    method: "POST",
  });
  expect(response.ok, await response.clone().text()).toBe(true);
  return (await response.json()) as { id: string };
}

const title = (page: Page) => page.getByTestId("active-view-title");

test("direct path navigation and deep links render the right route", async ({
  page,
}) => {
  const tenant = `routes-e2e-${crypto.randomUUID()}`;
  const memory = await createMemory(
    tenant,
    `Deep link memory ${crypto.randomUUID()}`,
  );
  await useLocalTenant(page, tenant);

  for (const [path, heading, navLabel] of [
    ["/brain", "Brain", "Brain"],
    ["/ingest", "Ingest", "Ingest"],
    ["/lab", "Memory Lab", "Lab"],
    ["/connect", "MCP Setup", "Connect"],
    ["/operations", "Operations", "Operations"],
    ["/settings", "Settings", "Settings"],
  ] as const) {
    await page.goto(path);
    await expect(title(page)).toHaveText(heading);
    await expect(
      page
        .getByRole("navigation", { name: "Main navigation" })
        .getByRole("link", { exact: true, name: navLabel }),
    ).toHaveAttribute("aria-current", "page");
  }

  await page.goto(`/brain/${memory.id}`, { waitUntil: "networkidle" });
  await expect(title(page)).toHaveText("Brain");
  await expect(page.getByLabel("Selected memory graph detail")).toContainText(
    "Deep link memory",
  );

  await page.goto(`/memories/${memory.id}`, { waitUntil: "networkidle" });
  await expect(
    page.getByRole("heading", { name: "Memory Detail" }),
  ).toBeVisible();

  await page.goto("/connect/cursor");
  await expect(title(page)).toHaveText("MCP Setup");
  await expect(page.getByTestId("mcp-client-snippet")).toContainText(
    "mcpServers",
  );
  await page
    .getByRole("navigation", { name: "MCP clients" })
    .getByRole("link", { name: "VS Code" })
    .click();
  await expect(page).toHaveURL(/\/connect\/vscode$/);
  await expect(page.getByTestId("mcp-client-snippet")).toContainText(
    ".vscode/mcp.json",
  );

  // Cursor exposes a 1-click deeplink with base64 JSON config.
  await page
    .getByRole("navigation", { name: "MCP clients" })
    .getByRole("link", { name: "Cursor" })
    .click();
  await expect(page).toHaveURL(/\/connect\/cursor$/);
  const deeplink = page.getByRole("link", { name: "Add to Cursor" });
  await expect(deeplink).toHaveAttribute(
    "href",
    /^cursor:\/\/anysphere\.cursor-deeplink\/mcp\/install\?name=openmemory&config=/,
  );

  // Claude Code shows a copyable CLI command.
  await page.goto("/connect/claude-code", { waitUntil: "networkidle" });
  const snippet = page.getByTestId("mcp-client-snippet");
  await expect(snippet).toContainText(
    "claude mcp add --transport http openmemory",
  );
  await page
    .context()
    .grantPermissions(["clipboard-read", "clipboard-write"])
    .catch(() => undefined);
  await snippet.getByRole("button", { name: /^Copy/ }).first().click();
  await expect(snippet.getByRole("status").first()).toHaveText(
    /Copied|Copy failed/,
  );
  await expect(
    page.getByRole("button", { name: /Advanced: Manual OAuth client/ }),
  ).toHaveAttribute("aria-expanded", "false");

  await page.goto("/lab/research", { waitUntil: "networkidle" });
  await expect(title(page)).toHaveText("Memory Lab");
  await expect(page.locator("#labHopDepth")).toHaveValue("3");
  await page.goto("/lab/balanced", { waitUntil: "networkidle" });
  await expect(page.locator("#labHopDepth")).toHaveValue("2");

  await page.goto("/connect/not-a-client");
  await expect(
    page.getByRole("link", { name: "Go to Memories" }),
  ).toBeVisible();
});

test("legacy ?view= URLs redirect to path routes", async ({ page }) => {
  for (const [legacy, expected] of [
    ["/?view=graph", /\/brain$/],
    ["/?view=admin", /\/settings$/],
    ["/?view=mcp", /\/connect$/],
    ["/?view=lab", /\/lab$/],
    ["/?view=ingest", /\/ingest$/],
    ["/?view=operations", /\/operations$/],
    ["/?view=recall", /:\d+\/$/],
  ] as const) {
    await page.goto(legacy);
    await expect(page).toHaveURL(expected);
  }
});

test("top-level navigation resets scroll; in-view filters preserve it", async ({
  page,
}) => {
  const tenant = `scroll-e2e-${crypto.randomUUID()}`;
  for (let index = 0; index < 8; index++) {
    await createMemory(tenant, `Scroll memory ${index} ${crypto.randomUUID()}`);
  }
  await useLocalTenant(page, tenant);
  await page.setViewportSize({ width: 1280, height: 600 });
  await page.goto("/", { waitUntil: "networkidle" });
  await expect(page.locator("tbody tr").first()).toBeVisible();

  const scrollY = () => page.evaluate(() => Math.round(window.scrollY));
  await page.evaluate(() => window.scrollTo(0, 300));
  await expect.poll(scrollY).toBeGreaterThanOrEqual(200);
  await page.getByLabel("Search memory records").fill("Scroll memory");
  await expect(page).toHaveURL(/memorySearch=Scroll/);
  await expect.poll(scrollY).toBeGreaterThanOrEqual(200);

  await page
    .getByRole("navigation", { name: "Main navigation" })
    .getByRole("link", { exact: true, name: "Settings" })
    .click();
  await expect(page).toHaveURL(/\/settings$/);
  await expect.poll(scrollY).toBe(0);
});

test("Worker serves route-specific SSR HTML without loopback leakage", async ({
  request,
}) => {
  for (const [path, heading] of [
    ["/", "Memories"],
    ["/brain", "Brain"],
    ["/settings", "Settings"],
    ["/connect", "MCP Setup"],
  ] as const) {
    const response = await request.get(`${API_URL}${path}`, {
      headers: { accept: "text/html" },
    });
    expect(response.status(), path).toBe(200);
    const html = await response.text();
    expect(html, path).toMatch(
      new RegExp(`data-testid="active-view-title"[^>]*>${heading}<`),
    );
    expect(html, path).toContain("/theme-init.js");
    expect(html, path).not.toContain("127.0.0.1");
    expect(html, path).not.toContain("localhost:");
  }
});
