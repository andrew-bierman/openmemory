import { expect, type Page, test } from "@playwright/test";
import {
  API_URL,
  apiJson,
  chooseLens,
  createMemory,
  expectRows,
  openWorkspace,
  saveLens,
  settledMemories,
  type StoredMemory,
  trackErrors,
  trackMemoryWrites,
} from "./lens-support";

const KEPT =
  "The falcon service deploys to production with Wrangler every Friday afternoon after the smoke tests pass.";
const DUPLICATE =
  "The falcon service deploys to production with Wrangler every Friday afternoon after smoke tests pass.";
const OTHER = "Quarterly budget reviews happen in the blue meeting room.";

type DreamRun = {
  id: string;
  lens?: string;
  nonDestructive?: boolean;
  proposals: Array<{ kind: string; status: string }>;
};

async function seedOverlap(tenant: string) {
  const memories = [
    await createMemory(tenant, DUPLICATE, ["code"]),
    await createMemory(tenant, KEPT, ["code"]),
    await createMemory(tenant, OTHER, ["code"]),
  ];
  return memories.map((memory) => memory.id);
}

/** What must never change while someone tries a lens. */
async function records(tenant: string, ids: readonly string[]) {
  return Promise.all(
    ids.map(async (id) => {
      const memory = await apiJson<StoredMemory>(
        tenant,
        `/v1/memories/${encodeURIComponent(id)}`,
      );
      return {
        content: memory.content,
        createdAt: memory.createdAt,
        id: memory.id,
        isLatest: memory.isLatest,
        status: memory.status,
        tags: memory.tags,
        updatedAt: memory.updatedAt,
      };
    }),
  );
}

const dreaming = (page: Page) =>
  page.getByRole("region", { exact: true, name: "Dreaming / Graph-Weaver" });
const compare = (page: Page) =>
  page.getByRole("region", { exact: true, name: "Compare" });

/** Bodies of the analyses the page asks for. */
function trackAnalyses(page: Page) {
  const bodies: unknown[] = [];
  page.on("request", (request) => {
    if (
      request.method() === "POST" &&
      request.url() === `${API_URL}/v1/dream/analyze`
    ) {
      bodies.push(request.postDataJSON());
    }
  });
  return bodies;
}

test("dreaming in a consolidated lens hides a duplicate, changes no memory, and undoes", async ({
  page,
}) => {
  const tenant = `lens-dream-e2e-${crypto.randomUUID()}`;
  const errors = trackErrors(page);
  const writes = trackMemoryWrites(page);
  const analyses = trackAnalyses(page);
  const ids = await seedOverlap(tenant);
  await saveLens(tenant, "tidy", {
    consolidated: true,
    includeTags: ["code"],
    name: "Tidy",
  });
  await settledMemories(tenant);
  const before = await records(tenant, ids);
  await openWorkspace(page, tenant, "/brain?lens=tidy");
  await expect(compare(page)).toContainText("Nothing is hidden.");
  await expect(
    dreaming(page).getByRole("button", { name: "Rewrite memories" }),
  ).toHaveCount(0);

  await dreaming(page).getByRole("button", { name: "Find overlaps" }).click();
  const proposals = dreaming(page).getByRole("region", {
    name: "Proposed graph operations",
  });
  await expect(proposals).toContainText("hide in this lens");
  await expect(proposals).toContainText("already hides these suggestions");
  await expect(proposals).not.toContainText("merge");
  await proposals.getByRole("button", { name: /^Apply selected/ }).click();
  await expect(
    dreaming(page).getByText(/^Applied \d+ operations/),
  ).toBeVisible();
  expect(analyses).toEqual([
    { lens: "tidy", nonDestructive: true, useAi: false },
  ]);

  // The list names the hidden memory and what the lens shows instead.
  const hidden = compare(page)
    .getByRole("region", { name: "Hidden in this lens" })
    .getByRole("listitem");
  await expect(hidden).toHaveCount(1);
  await expect(hidden).toContainText("Duplicate");
  await expect(hidden).toContainText(KEPT);
  await expect(hidden).toContainText(DUPLICATE);
  expect(await records(tenant, ids)).toEqual(before);

  // Recall on the Memories page leaves it out too, though history is on.
  const memoriesPage = await page.context().newPage();
  await openWorkspace(
    memoriesPage,
    tenant,
    "/?lens=tidy&recallQuery=falcon%20service%20deploys",
  );
  const recalled = memoriesPage.locator("pre.context").first();
  await expect(recalled).toContainText(KEPT);
  await expect(recalled).not.toContainText(DUPLICATE);
  await memoriesPage.close();

  // The same question, with and without the lens.
  const recalls: string[] = [];
  page.on("request", (request) => {
    if (request.url() === `${API_URL}/v1/context`) {
      recalls.push(request.method());
    }
  });
  await expect(compare(page)).toContainText("Uses two of today’s recalls.");
  await compare(page)
    .getByLabel("Ask all memories and this lens the same question")
    .fill("falcon service deploys");
  await compare(page).getByRole("button", { name: "Compare" }).click();
  const everything = compare(page).getByRole("region", {
    name: "All memories",
  });
  const inLens = compare(page).getByRole("region", {
    exact: true,
    name: "Tidy",
  });
  await expect(everything).toContainText(KEPT);
  await expect(everything).toContainText(DUPLICATE);
  await expect(everything.getByText("Only in all memories")).toHaveCount(1);
  await expect(inLens.getByText(/falcon service/)).toHaveCount(1);
  await expect(inLens.getByText("Only in the lens")).toHaveCount(0);
  expect(recalls.filter((method) => method === "POST")).toHaveLength(2);

  // The answer the API gives once the day's recalls are used up.
  await page.route(`${API_URL}/v1/context`, (route) =>
    route.fulfill({
      headers: {
        "access-control-allow-credentials": "true",
        "access-control-allow-origin": new URL(page.url()).origin,
      },
      json: { error: "daily_recall_limit_exceeded", message: "Limit reached." },
      status: 429,
    }),
  );
  await compare(page).getByRole("button", { name: "Compare" }).click();
  await expect(compare(page).getByRole("alert")).toHaveText(
    "You have used all of today’s recalls. They reset at midnight UTC.",
  );
  await page.unroute(`${API_URL}/v1/context`);

  await dreaming(page)
    .getByRole("button", { name: "Undo", exact: true })
    .first()
    .click();
  await expect(compare(page)).toContainText("Nothing is hidden.");
  expect(await records(tenant, ids)).toEqual(before);
  await page
    .getByRole("navigation", { name: "Main navigation" })
    .getByRole("link", { name: "Memories", exact: true })
    .click();
  await expectRows(page, [KEPT, DUPLICATE, OTHER]);
  expect(writes).toEqual([]);
  expect(errors).toEqual([]);
});

test("without a lens the first choice leaves memories alone, and rewriting keeps its Undo", async ({
  page,
}) => {
  const tenant = `lens-rewrite-e2e-${crypto.randomUUID()}`;
  const errors = trackErrors(page);
  const analyses = trackAnalyses(page);
  const ids = await seedOverlap(tenant);
  await settledMemories(tenant);
  const before = await records(tenant, ids);
  await openWorkspace(page, tenant, "/brain");
  await expect(page.getByRole("button", { name: /clean/i })).toHaveCount(0);

  await dreaming(page).getByRole("button", { name: "Find overlaps" }).click();
  const proposals = dreaming(page).getByRole("region", {
    name: "Proposed graph operations",
  });
  await expect(proposals).toContainText("mark as duplicate");
  await expect(proposals).toContainText("no visible effect here");
  await proposals.getByRole("button", { name: "Make such a lens" }).click();
  const form = page.getByRole("dialog", { name: "New lens" });
  await expect(
    form.getByRole("switch", { name: "Hide what dreaming found redundant" }),
  ).toBeChecked();
  await page.keyboard.press("Escape");
  await expect(form).toHaveCount(0);
  await proposals.getByRole("button", { name: "Close" }).click();

  await dreaming(page)
    .getByRole("button", { name: "Rewrite memories" })
    .click();
  await expect(proposals).toContainText("Applying rewrites stored memories");
  await expect(proposals.getByText("merge", { exact: true })).toBeVisible();
  expect(analyses).toEqual([
    { nonDestructive: true, useAi: false },
    { nonDestructive: false, useAi: false },
  ]);
  const applied = page.waitForResponse((response) =>
    /\/v1\/dream\/runs\/[^/]+\/apply$/.test(response.url()),
  );
  await proposals.getByRole("button", { name: /^Apply selected/ }).click();
  const result = (await (await applied).json()) as {
    safetySnapshot?: { snapshotId?: string; status: string };
    supersededMemoryIds: string[];
  };
  expect(result.supersededMemoryIds).toHaveLength(1);
  expect(result.safetySnapshot).toMatchObject({
    snapshotId: expect.any(String),
    status: "created",
  });
  const [superseded = ""] = result.supersededMemoryIds;
  const rewritten = await records(tenant, [superseded]);
  expect(rewritten[0]?.status).toBe("superseded");

  await dreaming(page)
    .getByRole("button", { name: "Undo", exact: true })
    .first()
    .click();
  await expect(dreaming(page).getByRole("status")).toContainText("Reverted");
  const restored = await records(tenant, ids);
  expect(
    restored.map(({ content, id, isLatest, status, tags }) => ({
      content,
      id,
      isLatest,
      status,
      tags,
    })),
  ).toEqual(
    before.map(({ content, id, isLatest, status, tags }) => ({
      content,
      id,
      isLatest,
      status,
      tags,
    })),
  );
  expect(errors).toEqual([]);
});

test("an analysis that returns after a lens switch cannot be applied", async ({
  page,
}) => {
  const tenant = `lens-switch-e2e-${crypto.randomUUID()}`;
  const errors = trackErrors(page);
  await seedOverlap(tenant);
  await saveLens(tenant, "one", { includeTags: ["code"], name: "One" });
  await saveLens(tenant, "two", { includeTags: ["code"], name: "Two" });
  await openWorkspace(page, tenant, "/brain?lens=one");
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  // The real response, only later.
  await page.route(`${API_URL}/v1/dream/analyze`, async (route) => {
    const response = await route.fetch();
    await held;
    await route.fulfill({ response });
  });
  await dreaming(page).getByRole("button", { name: "Find overlaps" }).click();
  await expect(dreaming(page)).toContainText("Looking for overlaps");
  await page.getByTestId("lens-menu").click();
  await page.getByRole("menuitemradio", { name: "Two" }).click();
  await expect(page.getByTestId("lens-banner")).toContainText("Two");
  const returned = page.waitForResponse(`${API_URL}/v1/dream/analyze`);
  release();
  await returned;

  // Its run is in the journal of its own lens only.
  await expect(dreaming(page)).toContainText("No dream runs in this lens yet.");
  await expect(
    dreaming(page).getByRole("button", { name: /^Apply selected/ }),
  ).toHaveCount(0);
  await dreaming(page)
    .getByRole("switch", { name: "Show runs outside this lens" })
    .click();
  const journal = dreaming(page).getByRole("region", { name: "Dream Journal" });
  await expect(journal.getByRole("listitem")).toHaveCount(1);
  await expect(journal).toContainText("in lens One");
  await expect(
    dreaming(page).getByRole("button", { name: /^Apply selected/ }),
  ).toHaveCount(0);
  const runs = await apiJson<DreamRun[]>(tenant, "/v1/dream/runs");
  expect(runs).toHaveLength(1);
  expect(runs[0]?.lens).toBe("one");
  expect(
    runs[0]?.proposals.every((proposal) => proposal.status === "pending"),
  ).toBe(true);
  expect(errors).toEqual([]);
});

type Failing = "apply" | "undo";

const FAILURE = {
  apply: {
    path: "apply",
    reason: "No lens has this id.",
    toast: "Applying the dream run failed",
  },
  undo: {
    path: "revert",
    reason: "must name a sandbox owned by the authenticated tenant",
    toast: "Undoing the dream run failed",
  },
} as const;

const errorToasts = (page: Page) =>
  page.locator('[data-sonner-toast][data-type="error"]');

/**
 * Opens lens One with an apply or undo one click away, and returns what makes
 * the API itself refuse it: apply needs the run's lens, undo needs its sandbox.
 */
async function prepareFailure(page: Page, tenant: string, action: Failing) {
  let headers: Record<string, string> = {};
  let query = "lens=one";
  let sandboxId = "";
  if (action === "undo") {
    ({ id: sandboxId } = await apiJson<{ id: string }>(
      tenant,
      "/v1/sandboxes",
      { body: JSON.stringify({ name: "Doomed" }), method: "POST" },
    ));
    headers = { "x-openmemory-sandbox": sandboxId };
    query += `&sandbox=${sandboxId}`;
  }
  const inScope = <T>(path: string, method: string, body?: unknown) =>
    apiJson<T>(tenant, path, {
      body: body === undefined ? undefined : JSON.stringify(body),
      headers,
      method,
    });
  for (const content of [DUPLICATE, KEPT]) {
    await inScope("/v1/memories", "POST", {
      content,
      tags: ["code"],
      type: "fact",
    });
  }
  for (const [id, name] of [
    ["one", "One"],
    ["two", "Two"],
  ]) {
    await inScope(`/v1/lenses/${id}`, "PUT", { includeTags: ["code"], name });
  }
  if (action === "undo") {
    const run = await inScope<DreamRun>("/v1/dream/analyze", "POST", {
      lens: "one",
      nonDestructive: true,
      useAi: false,
    });
    await inScope(`/v1/dream/runs/${run.id}/apply`, "POST", {});
  }
  await openWorkspace(page, tenant, `/brain?${query}`);
  if (action === "apply") {
    await dreaming(page).getByRole("button", { name: "Find overlaps" }).click();
  }
  const button = dreaming(page).getByRole("button", {
    name: action === "apply" ? /^Apply selected/ : /^Undo$/,
  });
  await expect(button).toBeEnabled();
  return {
    breakIt: () =>
      action === "apply"
        ? apiJson(tenant, "/v1/lenses/one", { method: "DELETE" })
        : apiJson(tenant, `/v1/sandboxes/${sandboxId}`, { method: "DELETE" }),
    button,
  };
}

/**
 * Clicks, and lets the API refuse the request only once it is on its way.
 * Breaking it before the click could take the button away with it.
 */
async function failInFlight(
  page: Page,
  action: Failing,
  { breakIt, button }: Awaited<ReturnType<typeof prepareFailure>>,
  whileHeld: () => Promise<void> = async () => {},
) {
  const route = new RegExp(`/v1/dream/runs/[^/]+/${FAILURE[action].path}$`);
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  // The real request, only later.
  await page.route(route, async (intercepted) => {
    if (intercepted.request().method() === "POST") {
      await held;
    }
    await intercepted.continue();
  });
  const sent = page.waitForRequest(
    (request) => request.method() === "POST" && route.test(request.url()),
  );
  await button.click();
  await sent;
  await whileHeld();
  await breakIt();
  const returned = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" && route.test(response.url()),
  );
  release();
  expect((await returned).status()).toBe(404);
}

for (const action of ["apply", "undo"] as const) {
  const failure = FAILURE[action];

  test(`a failed ${action} is still reported after a lens switch`, async ({
    page,
  }) => {
    const tenant = `lens-gone-${action}-e2e-${crypto.randomUUID()}`;
    const errors = trackErrors(page);
    const prepared = await prepareFailure(page, tenant, action);
    await failInFlight(page, action, prepared, async () => {
      await chooseLens(page, "Two");
      await expect(page.getByTestId("lens-banner")).toContainText("Two");
    });

    await expect(errorToasts(page)).toHaveCount(1);
    await expect(errorToasts(page)).toContainText(failure.toast);
    await expect(errorToasts(page)).toContainText(failure.reason);
    await expect(dreaming(page).getByRole("alert")).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test(`a failed ${action} with its panel open is reported inline only`, async ({
    page,
  }) => {
    const tenant = `lens-inline-${action}-e2e-${crypto.randomUUID()}`;
    const errors = trackErrors(page);
    const prepared = await prepareFailure(page, tenant, action);
    await failInFlight(page, action, prepared);

    await expect(dreaming(page).getByRole("alert")).toContainText(
      failure.reason,
    );
    // A toast would render a moment after the alert and then dismiss itself, so
    // count once: a retrying assertion would pass after it is gone.
    await page.waitForTimeout(1_000);
    expect(await errorToasts(page).count()).toBe(0);
    expect(errors).toEqual([]);
  });
}
