import { expect, type Locator, type Page, test } from "@playwright/test";
import {
  API_URL,
  apiJson,
  chooseLens,
  createMemory,
  deleteLens,
  expectRows,
  listMemories,
  openWorkspace,
  saveLens,
  settledMemories,
  type StoredMemory,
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

const preview = (page: Page) => page.getByTestId("lens-preview");

async function openNewLens(page: Page) {
  await page.getByTestId("lens-menu").click();
  await page.getByRole("menuitem", { name: "New lens…" }).click();
  const dialog = page.getByRole("dialog", { name: "New lens" });
  await expect(dialog).toBeVisible();
  return dialog;
}

/** Tabs until `target` has focus, as someone without a mouse would. */
async function tabTo(page: Page, target: Locator) {
  for (let presses = 0; presses < 60; presses += 1) {
    if (await target.evaluate((node) => node === document.activeElement)) {
      return;
    }
    await page.keyboard.press("Tab");
  }
  throw new Error("The keyboard never reached the control.");
}

test("a coding lens is made, used and left with the keyboard alone", async ({
  page,
}) => {
  const tenant = `lens-keyboard-e2e-${crypto.randomUUID()}`;
  const errors = trackErrors(page);
  const writes = trackMemoryWrites(page);
  for (const content of CODE) await createMemory(tenant, content, ["code"]);
  for (const content of HOME) await createMemory(tenant, content, ["home"]);
  await openWorkspace(page, tenant);
  await expectRows(page, [...CODE, ...HOME]);

  await page.getByTestId("lens-menu").focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("menu")).toBeVisible();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "New lens" });
  await expect(preview(page)).toContainText("Holds 5 memories");
  await tabTo(page, dialog.getByRole("button", { name: "Coding" }));
  await page.keyboard.press("Enter");
  await expect(dialog.getByLabel("Name")).toHaveValue("Coding");
  await expect(dialog).toContainText("Id: coding");
  // The starter saved nothing and chose no rule.
  const create = dialog.getByRole("button", { name: "Create lens" });
  await expect(create).toBeDisabled();
  await expect(dialog.getByTestId("lens-everything")).toBeVisible();

  await tabTo(page, dialog.getByRole("button", { name: "Add code" }));
  await page.keyboard.press("Enter");
  await expect(preview(page)).toContainText("Holds 3 memories");
  await expect(preview(page).getByRole("listitem")).toHaveCount(3);
  await expect(dialog.getByTestId("lens-everything")).toHaveCount(0);
  await tabTo(page, create);
  await page.keyboard.press("Enter");

  await expect(dialog).toHaveCount(0);
  await expect(banner(page)).toContainText("Lens · Coding");
  expect(lensInUrl(page)).toBe("coding");
  await expectRows(page, CODE);
  const exit = banner(page).getByRole("button", { name: "Exit" });
  await tabTo(page, exit);
  await page.keyboard.press("Enter");
  await expectRows(page, [...CODE, ...HOME]);
  expect(writes).toEqual([]);
  expect(errors).toEqual([]);
});

test("a lens made in another tab is never overwritten by one with its name", async ({
  context,
  page,
}) => {
  const tenant = `lens-taken-e2e-${crypto.randomUUID()}`;
  for (const content of CODE) await createMemory(tenant, content, ["code"]);
  for (const content of HOME) await createMemory(tenant, content, ["home"]);
  await openWorkspace(page, tenant);
  const second = await openNewLens(page);
  await second.getByLabel("Name").fill("Coding");
  await second.getByRole("button", { name: "Add home" }).click();
  await expect(preview(page)).toContainText("Holds 2 memories");

  const other = await context.newPage();
  await openWorkspace(other, tenant);
  const first = await openNewLens(other);
  await first.getByLabel("Name").fill("Coding");
  await first.getByRole("button", { name: "Add code" }).click();
  await first.getByRole("button", { name: "Create lens" }).click();
  await expect(banner(other)).toContainText("Coding");

  await second.getByRole("button", { name: "Create lens" }).click();
  await expect(second.getByRole("alert")).toHaveText(
    "The id “coding” is taken. Choose another name.",
  );
  await expect(second).toBeVisible();
  const { lenses } = await apiJson<{
    lenses: Array<{ id: string; includeTags: string[] }>;
  }>(tenant, "/v1/lenses");
  expect(lenses).toEqual([
    expect.objectContaining({ id: "coding", includeTags: ["code"] }),
  ]);

  await second.getByLabel("Name").fill("Coding at home");
  await second.getByRole("button", { name: "Create lens" }).click();
  await expect(banner(page)).toContainText("Coding at home");
  await expectRows(page, HOME);
});

test("a lens without a rule needs a clear yes, and closing returns focus", async ({
  page,
}) => {
  const tenant = `lens-rules-e2e-${crypto.randomUUID()}`;
  await seed(tenant);
  await openWorkspace(page, tenant, "/?lens=coding");
  await page.getByTestId("lens-menu").click();
  await page.getByRole("menuitem", { name: "Edit lens…" }).click();
  const dialog = page.getByRole("dialog", { name: "Edit lens" });
  await expect(preview(page)).toContainText("Holds 3 memories");
  const save = dialog.getByRole("button", { name: "Save lens" });
  await expect(save).toBeEnabled();

  await dialog.getByRole("button", { name: "Remove code" }).click();
  await expect(dialog.getByTestId("lens-everything")).toContainText(
    "this lens holds everything",
  );
  await expect(preview(page)).toContainText("Holds 5 memories");
  await expect(save).toBeDisabled();
  await dialog.getByLabel("Save a lens that holds everything").check();
  await expect(save).toBeEnabled();
  // Another change takes the yes back.
  await dialog.getByLabel("Name").fill("Coding and more");
  await expect(save).toBeDisabled();

  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId("lens-menu")).toBeFocused();
  await expectRows(page, CODE);

  await page.getByTestId("lens-menu").click();
  await page.getByRole("menuitem", { name: "Edit lens…" }).click();
  await dialog.getByRole("button", { name: "Remove code" }).click();
  await dialog.getByLabel("Save a lens that holds everything").check();
  await save.click();
  await expect(dialog).toHaveCount(0);
  await expectRows(page, [...CODE, ...HOME]);
  await expect(banner(page)).toContainText("Coding");
});

test("one memory is kept out, handed back to the rules, and put in by hand", async ({
  page,
}) => {
  const tenant = `lens-assign-e2e-${crypto.randomUUID()}`;
  const writes = trackMemoryWrites(page);
  await seed(tenant);
  const byId = (items: StoredMemory[]) =>
    [...items].sort((left, right) => left.id.localeCompare(right.id));
  const before = byId(await settledMemories(tenant));
  await openWorkspace(page, tenant, "/?lens=coding");
  await expectRows(page, CODE);
  const [kept = "", ...others] = CODE;
  await page
    .locator("tbody tr", { hasText: kept })
    .getByRole("button", { name: /Inspect/ })
    .click();
  const assignment = page.getByRole("region", { name: "Lens for this memory" });
  await expect(assignment.getByLabel("Lens")).toHaveValue("coding");
  await assignment.getByRole("button", { name: "Keep out" }).click();
  await expectRows(page, others);
  await assignment.getByRole("button", { name: "Let rules decide" }).click();
  await expectRows(page, CODE);

  await assignment.getByLabel("Lens").selectOption("house");
  await assignment.getByRole("button", { name: "Put in" }).click();
  await expect(page.getByText("This memory is in “House”")).toBeVisible();
  // The menu stays reachable from the far end of the page.
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await chooseLens(page, "House");
  await expectRows(page, [...HOME, kept]);
  expect(byId(await listMemories(tenant))).toEqual(before);
  expect(writes).toEqual([]);
});

test("deleting the active lens returns to all memories and deletes none", async ({
  page,
}) => {
  const tenant = `lens-delete-e2e-${crypto.randomUUID()}`;
  const errors = trackErrors(page);
  const writes = trackMemoryWrites(page);
  await seed(tenant);
  await openWorkspace(page, tenant, "/?lens=coding");
  await expectRows(page, CODE);
  await page.getByTestId("lens-menu").click();
  await page.getByRole("menuitem", { name: "Delete lens…" }).click();
  const dialog = page.getByRole("dialog", { name: "Delete “Coding”?" });
  await expect(dialog).toContainText("No memory is deleted.");
  await dialog.getByRole("button", { name: "Delete lens" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(banner(page)).toHaveCount(0);
  expect(lensInUrl(page)).toBeNull();
  await expectRows(page, [...CODE, ...HOME]);
  await expect(
    page.getByRole("region", { name: "Memory metrics" }),
  ).toContainText("5 total");
  await page.getByTestId("lens-menu").click();
  await expect(page.getByRole("menuitemradio")).toHaveText([
    "All memories",
    "House",
  ]);
  expect(writes).toEqual([]);
  expect(errors).toEqual([]);
});

test("a memory saved in a lens joins it unless unticked, and a failure can be retried", async ({
  page,
}) => {
  const tenant = `lens-remember-e2e-${crypto.randomUUID()}`;
  const writes = trackMemoryWrites(page);
  await seed(tenant);
  await openWorkspace(page, tenant, "/?lens=coding");
  await expectRows(page, CODE);
  const remember = async (content: string, joins: boolean) => {
    await page.getByRole("button", { name: "Remember" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Remember" });
    await dialog.getByLabel("Memory").fill(content);
    const box = dialog.getByLabel("Also put it in “Coding”");
    await expect(box).toBeChecked();
    if (!joins) await box.uncheck();
    await dialog.getByRole("button", { name: "Save memory" }).click();
    await expect(dialog).toHaveCount(0);
  };

  const joined = "Releases are tagged on Tuesdays.";
  await remember(joined, true);
  await expectRows(page, [...CODE, joined]);
  const outside = "The bicycle needs a new chain.";
  await remember(outside, false);
  await expect(page.getByText("Memory saved", { exact: true })).toBeVisible();
  await expectRows(page, [...CODE, joined]);

  // Only the second request fails, once.
  await page.route(
    `${API_URL}/v1/lenses/coding/memories`,
    (route) => route.abort(),
    { times: 1 },
  );
  const late = "Hotfixes skip the release train.";
  await remember(late, true);
  await expect(
    page.getByText("Memory saved, but it is not in “Coding”"),
  ).toBeVisible();
  await expectRows(page, [...CODE, joined]);
  await page.getByRole("button", { name: "Try again" }).click();
  await expectRows(page, [...CODE, joined, late]);

  const items = await listMemories(tenant);
  for (const content of [joined, outside, late]) {
    const saved = items.filter((item) => item.content === content);
    expect(saved).toHaveLength(1);
    expect(saved[0]?.tags).not.toContain("coding");
    expect(saved[0]?.tags).not.toContain("code");
  }
  expect(writes).toEqual([]);
});

for (const width of [390, 768, 1440]) {
  test(`a long lens name and unusual tags fit at ${width} pixels`, async ({
    page,
  }) => {
    const tenant = `lens-width-e2e-${crypto.randomUUID()}`;
    const name = "Überlange".repeat(14).slice(0, 120);
    const tags = ["école", "🚀 launch", "x".repeat(80)];
    await createMemory(tenant, "Launch notes for the école.", tags);
    await saveLens(tenant, "long", { includeTags: tags, name });
    await page.setViewportSize({ height: 900, width });
    await openWorkspace(page, tenant, "/?lens=long");
    const fits = async () => {
      const overflow = await page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);
    };
    await expect(banner(page)).toContainText("Überlange");
    await expect(
      banner(page).getByRole("button", { name: "Exit" }),
    ).toBeInViewport();
    await fits();
    await page.getByTestId("lens-menu").click();
    await expect(page.getByRole("menu")).toBeVisible();
    await fits();
    await page.getByRole("menuitem", { name: "Edit lens…" }).click();
    const dialog = page.getByRole("dialog", { name: "Edit lens" });
    await expect(preview(page)).toContainText("Holds 1 memory");
    // Names whatever sticks out, not just that something does.
    expect(
      await dialog.evaluate((node) => {
        const edge = node.getBoundingClientRect().left + node.clientWidth;
        return node.scrollWidth <= node.clientWidth
          ? []
          : [...node.querySelectorAll("*")]
              .filter((item) => item.getBoundingClientRect().right > edge)
              .map((item) => `${item.tagName} ${item.id} ${item.className}`);
      }),
    ).toEqual([]);
    await page.keyboard.press("Escape");
    await page.goto("/brain?lens=long", { waitUntil: "networkidle" });
    await expect(
      page.getByRole("region", { exact: true, name: "Compare" }),
    ).toBeVisible();
    await fits();
  });
}
