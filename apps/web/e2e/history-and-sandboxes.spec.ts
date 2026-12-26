import { expect, type Page, test } from "@playwright/test";
import { isAbortedClientEntryImport } from "./page-errors";

const API_URL = "http://127.0.0.1:54150";

type MemoryRow = { id: string; status: string };

async function apiJson<T>(
  tenant: string,
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const response = await fetch(`${API_URL}${path}`, {
    ...init,
    headers: {
      "content-type": "application/json",
      "x-openmemory-user-id": tenant,
      ...init.headers,
    },
  });
  if (!response.ok) {
    throw new Error(
      `${init.method ?? "GET"} ${path} failed: ${await response.text()}`,
    );
  }
  return response.json() as Promise<T>;
}

function createMemory(tenant: string, content: string) {
  return apiJson<MemoryRow>(tenant, "/v1/memories", {
    body: JSON.stringify({ content, tags: ["e2e"], type: "fact" }),
    method: "POST",
  });
}

async function memoryStatus(tenant: string, id: string) {
  return (await apiJson<MemoryRow>(tenant, `/v1/memories/${id}`)).status;
}

async function openWorkspace(page: Page, tenant: string, path = "/") {
  await page.goto("/");
  await page.evaluate(
    ({ apiUrl, tenantId }) => {
      window.localStorage.setItem("openmemory:apiUrl", apiUrl);
      window.localStorage.setItem("openmemory:tenantId", tenantId);
    },
    { apiUrl: API_URL, tenantId: tenant },
  );
  await page.goto(path, { waitUntil: "networkidle" });
}

function trackErrors(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (error) => {
    if (!isAbortedClientEntryImport(error.message)) {
      errors.push(error.message);
    }
  });
  page.on("response", (response) => {
    if (response.status() >= 500) {
      errors.push(`${response.status()} ${response.url()}`);
    }
  });
  return errors;
}

test("fork a sandbox, write inside it, then promote the change to Main", async ({
  page,
}) => {
  const tenant = `sbx-e2e-${crypto.randomUUID()}`;
  const errors = trackErrors(page);
  await createMemory(tenant, "Main graph baseline memory for sandboxes.");
  await openWorkspace(page, tenant);
  await expect(page.getByTestId("active-graph-name")).toHaveText("Main");

  // Fork from the sidebar switcher.
  await page.getByTestId("sandbox-switcher").click();
  await page.getByRole("menuitem", { name: /Fork to sandbox/ }).click();
  const forkDialog = page.getByRole("dialog");
  await expect(forkDialog.getByTestId("sandbox-quota")).toContainText(
    /0 of \d+ sandboxes/,
  );
  await forkDialog.getByLabel("Name").fill("Tagging experiment");
  await forkDialog.getByRole("button", { name: "Fork", exact: true }).click();
  await expect(page).toHaveURL(/[?&]sandbox=[a-z0-9]{12}/);
  const sandboxId = new URL(page.url()).searchParams.get("sandbox");
  const banner = page.getByTestId("sandbox-banner");
  await expect(banner).toContainText("Tagging experiment");

  // The sandbox stays active across navigation.
  const nav = page.getByRole("navigation", { name: "Main navigation" });
  await nav.getByRole("link", { name: "Connect", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/connect\\?sandbox=${sandboxId}`));
  await expect(page.getByTestId("mcp-sandbox-badge")).toBeVisible();
  await expect(
    page.getByText(`/mcp?sandbox=${sandboxId}`).first(),
  ).toBeVisible();
  await nav.getByRole("link", { name: "Memories", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/\\?sandbox=${sandboxId}`));

  // Write inside the sandbox.
  const sandboxOnly = `Sandbox-only memory ${crypto.randomUUID()}`;
  await page.getByRole("button", { name: "Remember", exact: true }).click();
  await page.locator("#content").fill(sandboxOnly);
  await page.getByRole("button", { name: "Save memory", exact: true }).click();
  await expect(page.locator("tbody").getByText(sandboxOnly)).toBeVisible();

  // Main never sees it.
  await banner.getByRole("button", { name: "Exit" }).click();
  await expect(page).not.toHaveURL(/sandbox=/);
  await expect(page.getByTestId("sandbox-banner")).toHaveCount(0);
  await expect(
    page.locator("tbody").getByText("Main graph baseline memory"),
  ).toBeVisible();
  await expect(page.locator("tbody").getByText(sandboxOnly)).toHaveCount(0);

  // Back into the sandbox, then promote.
  await page.getByTestId("sandbox-switcher").click();
  await page.getByRole("menuitemradio", { name: "Tagging experiment" }).click();
  await expect(banner).toContainText("Tagging experiment");
  await banner.getByRole("button", { name: "Promote" }).click();
  const promoteDialog = page.getByRole("dialog");
  const preview = promoteDialog.getByRole("list", { name: "Promote preview" });
  await expect(preview).toContainText("New1");
  await expect(preview).toContainText("Changed0");
  await promoteDialog
    .getByRole("button", { name: "Promote", exact: true })
    .click();
  await expect(promoteDialog.getByTestId("promote-result")).toBeVisible();
  await expect(promoteDialog).toContainText("Main was snapshotted first.");
  await expect(
    page.getByText(/Promoted Tagging experiment to Main/),
  ).toBeVisible();
  await promoteDialog.getByRole("button", { name: "Go to Main" }).click();
  await expect(page).not.toHaveURL(/sandbox=/);
  await expect(page.locator("tbody").getByText(sandboxOnly)).toBeVisible();

  // The promote left a safety snapshot in History.
  await nav.getByRole("link", { name: "History", exact: true }).click();
  await expect(page.getByTestId("snapshot-row").first()).toContainText(
    "Before promote",
  );

  expect(errors).toEqual([]);
});

test("snapshot, forget, restore, and undo the restore from its toast", async ({
  page,
}) => {
  const tenant = `hist-e2e-${crypto.randomUUID()}`;
  const errors = trackErrors(page);
  const kept = await createMemory(tenant, "Remember the release checklist.");
  await createMemory(tenant, "Second memory so the graph is not trivial.");
  await apiJson(tenant, "/v1/lenses/release", {
    body: JSON.stringify({ includeTags: ["release"], name: "Release work" }),
    method: "PUT",
  });
  await openWorkspace(page, tenant, "/history");
  await expect(page.getByTestId("active-view-title")).toHaveText("History");
  await expect(page.getByText("No snapshots yet")).toBeVisible();

  await page.getByLabel("Snapshot label").fill("Before cleanup");
  await page.getByRole("button", { name: "Snapshot now" }).click();
  const row = page.getByTestId("snapshot-row").filter({
    hasText: "Before cleanup",
  });
  await expect(row).toContainText("Manual");
  await expect(row).toContainText("2 memories");
  await expect(page.getByTestId("snapshot-caps")).toContainText(
    /1\/\d+ manual/,
  );

  // Forget a memory from its detail view.
  await page.goto(`/memories/${kept.id}`, { waitUntil: "networkidle" });
  await page
    .getByTestId("memory-inspector")
    .getByRole("button", { name: "Forget", exact: true })
    .click();
  await expect.poll(() => memoryStatus(tenant, kept.id)).not.toBe("active");

  await apiJson(tenant, "/v1/lenses/release", { method: "DELETE" });

  // Restore the snapshot; the tenant id must be typed to confirm.
  await page
    .getByRole("navigation", { name: "Main navigation" })
    .getByRole("link", { name: "History", exact: true })
    .click();
  await page.getByRole("button", { name: "Restore Before cleanup" }).click();
  const dialog = page.getByRole("dialog");
  const restorePreview = dialog.getByRole("list", { name: "Restore preview" });
  await expect(restorePreview).toContainText("Memories2");
  await expect(dialog.getByTestId("lenses-restored")).toHaveText(
    "Lenses brought back: Release work",
  );
  const restoreButton = dialog.getByRole("button", {
    name: "Restore",
    exact: true,
  });
  await expect(restoreButton).toBeDisabled();
  await dialog.getByLabel(/to confirm/).fill(tenant);
  await restoreButton.click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => memoryStatus(tenant, kept.id)).toBe("active");
  const { lenses } = await apiJson<{ lenses: Array<{ id: string }> }>(
    tenant,
    "/v1/lenses",
  );
  expect(lenses.map((lens) => lens.id)).toEqual(["release"]);

  // The restore's own safety snapshot powers "Undo".
  const toast = page
    .locator("[data-sonner-toast]")
    .filter({ hasText: "Snapshot restored" });
  await expect(toast).toBeVisible();
  await toast.getByRole("button", { name: "Undo" }).click();
  const undoDialog = page.getByRole("dialog");
  await expect(undoDialog).toContainText("Before restore");
  await undoDialog.getByLabel(/to confirm/).fill(tenant);
  await undoDialog
    .getByRole("button", { name: "Restore", exact: true })
    .click();
  await expect(undoDialog).toHaveCount(0);
  await expect.poll(() => memoryStatus(tenant, kept.id)).not.toBe("active");

  expect(errors).toEqual([]);
});
