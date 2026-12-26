import { expect, type Page, test } from "@playwright/test";
import {
  API_URL,
  chooseLens,
  createMemory,
  deleteLens,
  expectRows,
  openWorkspace,
  saveLens,
  trackErrors,
  trackMemoryWrites,
} from "./lens-support";

const CODE = [
  "Falcon service deploys with Wrangler.",
  "Falcon tests run on Vitest.",
  "Falcon code review needs one approval.",
];
const HOME = [
  "The kitchen boiler is serviced in March.",
  "Garden gate code is on the fridge.",
];

async function seed(tenant: string) {
  for (const content of CODE) await createMemory(tenant, content, ["code"]);
  for (const content of HOME) await createMemory(tenant, content, ["home"]);
  await saveLens(tenant, "coding", { includeTags: ["code"], name: "Coding" });
  await saveLens(tenant, "house", { includeTags: ["home"], name: "House" });
}

const banner = (page: Page) => page.getByTestId("lens-banner");
const lensInUrl = (page: Page) => new URL(page.url()).searchParams.get("lens");

async function recall(page: Page, question: string) {
  await page.getByLabel("Recall query").fill(question);
  await page.getByRole("button", { name: "Recall", exact: true }).click();
  await expect(page.locator("pre.context").first()).not.toContainText(
    "Assembling",
  );
}

test("an active lens narrows the table, recall, profile and Brain until Exit", async ({
  page,
}) => {
  const tenant = `lens-e2e-${crypto.randomUUID()}`;
  const errors = trackErrors(page);
  const writes = trackMemoryWrites(page);
  await seed(tenant);
  await openWorkspace(page, tenant);
  await expectRows(page, [...CODE, ...HOME]);
  await expect(banner(page)).toHaveCount(0);

  await chooseLens(page, "Coding");
  await expect(banner(page)).toContainText("Lens · Coding");
  expect(lensInUrl(page)).toBe("coding");
  await expectRows(page, CODE);
  // The figures that still count everything say so.
  const metrics = page.getByRole("region", { name: "Memory metrics" });
  await expect(metrics).toContainText("All memories");
  await expect(metrics).toContainText("5 total");
  for (const content of HOME) {
    await expect(page.getByText(content)).toHaveCount(0);
  }

  // Recall for something outside the lens finds none of it.
  const contextRead = page.waitForResponse((response) =>
    response.url().includes("/v1/context"),
  );
  await recall(page, "kitchen boiler serviced");
  const context = (await (await contextRead).json()) as {
    memories: Array<{ content: string }>;
  };
  expect(context.memories.map((memory) => memory.content)).not.toEqual(
    expect.arrayContaining([expect.stringContaining("boiler")]),
  );
  await expect(page.locator("pre.context").first()).not.toContainText("boiler");

  // The lens stays on across pages, a reload and Back.
  const nav = page.getByRole("navigation", { name: "Main navigation" });
  await nav.getByRole("link", { name: "Brain", exact: true }).click();
  await expect(page).toHaveURL(/\/brain\?.*lens=coding/);
  await expect(page.getByTestId("graph-load-status")).toContainText(
    "Loaded 3 of 3 memories",
  );
  await expect(page.locator(".graph-node-card")).toHaveCount(3);
  await page.reload({ waitUntil: "networkidle" });
  await expect(banner(page)).toContainText("Coding");
  await expect(page.locator(".graph-node-card")).toHaveCount(3);
  await page.goBack();
  await expect(page).toHaveURL(/\/\?.*lens=coding/);
  await expectRows(page, CODE);

  await banner(page).getByRole("button", { name: "Exit" }).click();
  await expect(banner(page)).toHaveCount(0);
  expect(lensInUrl(page)).toBeNull();
  await expectRows(page, [...CODE, ...HOME]);
  await expect(metrics).not.toContainText("All memories");
  expect(writes).toEqual([]);
  expect(errors).toEqual([]);
});

test("a link to a lens that is gone lists nothing until all memories are chosen", async ({
  page,
}) => {
  const tenant = `lens-gone-e2e-${crypto.randomUUID()}`;
  const errors = trackErrors(page);
  await seed(tenant);
  await openWorkspace(page, tenant, "/?lens=gone");
  await expect(page.getByTestId("missing-lens")).toContainText(
    "This lens no longer exists",
  );
  await expect(banner(page)).toContainText("The lens “gone” no longer exists");
  await expect(page.locator("tbody tr")).toHaveCount(0);
  for (const content of [...CODE, ...HOME]) {
    await expect(page.getByText(content)).toHaveCount(0);
  }
  await page
    .getByRole("navigation", { name: "Main navigation" })
    .getByRole("link", { name: "Brain", exact: true })
    .click();
  await expect(page.getByTestId("missing-lens")).toBeVisible();
  await expect(page.locator(".graph-node-card")).toHaveCount(0);

  await page.goBack();
  await page
    .getByTestId("missing-lens")
    .getByRole("button", { name: "Show all memories" })
    .click();
  await expectRows(page, [...CODE, ...HOME]);
  expect(lensInUrl(page)).toBeNull();
  expect(errors).toEqual([]);
});

test("a lens deleted elsewhere is named as gone, and an empty one as empty", async ({
  page,
}) => {
  const tenant = `lens-empty-e2e-${crypto.randomUUID()}`;
  await seed(tenant);
  await saveLens(tenant, "none", { includeTags: ["nothing"], name: "None" });
  await openWorkspace(page, tenant, "/?lens=none");
  await expect(
    page.getByText("This lens holds no memories yet."),
  ).toBeVisible();
  await expect(page.getByText("Start your memory graph")).toHaveCount(0);

  await deleteLens(tenant, "none");
  await page.reload({ waitUntil: "networkidle" });
  await expect(page.getByTestId("missing-lens")).toBeVisible();
});

test("a slow lens never shows its rows under the name of the next one", async ({
  page,
}) => {
  const tenant = `lens-slow-e2e-${crypto.randomUUID()}`;
  await seed(tenant);
  await openWorkspace(page, tenant);
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  // The real response, only later.
  await page.route(`${API_URL}/v1/memories?*lens=*`, async (route) => {
    await held;
    await route.continue().catch(() => {});
  });

  await chooseLens(page, "Coding");
  await expect(banner(page)).toContainText("Coding");
  await expect(page.locator("tbody tr[data-index]")).toHaveCount(0);
  await chooseLens(page, "House");
  await expect(banner(page)).toContainText("House");
  await expect(page.locator("tbody tr[data-index]")).toHaveCount(0);
  release();
  await expectRows(page, HOME);
  for (const content of CODE) {
    await expect(page.getByText(content)).toHaveCount(0);
  }
});

test("forking a sandbox leaves the lens behind and keeps the same lenses", async ({
  page,
}) => {
  const tenant = `lens-fork-e2e-${crypto.randomUUID()}`;
  const errors = trackErrors(page);
  await seed(tenant);
  await openWorkspace(page, tenant, "/?lens=coding");
  await expectRows(page, CODE);

  await page.getByTestId("sandbox-switcher").click();
  await page.getByRole("menuitem", { name: /Fork to sandbox/ }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name").fill("Lens trial");
  await dialog.getByRole("button", { name: "Fork", exact: true }).click();
  await expect(page.getByTestId("sandbox-banner")).toContainText("Lens trial");
  await expect(banner(page)).toHaveCount(0);
  expect(lensInUrl(page)).toBeNull();
  await expectRows(page, [...CODE, ...HOME]);

  await page.getByTestId("lens-menu").click();
  await expect(page.getByRole("menuitemradio")).toHaveText([
    "All memories",
    "Coding",
    "House",
  ]);
  await page.getByRole("menuitemradio", { name: "House" }).click();
  await expect(page.getByTestId("sandbox-banner")).toBeVisible();
  await expect(banner(page)).toContainText("House");
  await expectRows(page, HOME);
  expect(errors).toEqual([]);
});
