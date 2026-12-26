import { expect, type Page } from "@playwright/test";
import { isAbortedClientEntryImport } from "./page-errors";

export const API_URL = "http://127.0.0.1:54150";

export type StoredMemory = {
  content: string;
  createdAt: string;
  id: string;
  isLatest: boolean;
  metadata?: { extraction?: { strategy?: string } };
  status: string;
  tags: string[];
  updatedAt: string;
};

export async function apiJson<T>(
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

export function createMemory(
  tenant: string,
  content: string,
  tags: string[],
  type = "fact",
) {
  return apiJson<StoredMemory>(tenant, "/v1/memories", {
    body: JSON.stringify({ content, tags, type }),
    method: "POST",
  });
}

export function listMemories(tenant: string) {
  return apiJson<StoredMemory[]>(tenant, "/v1/memories?limit=50");
}

/**
 * Waits for the background tagger, which adds to new memories a moment after
 * they are saved, so that a later difference cannot be its work.
 */
export async function settledMemories(tenant: string) {
  let memories: StoredMemory[] = [];
  await expect
    .poll(
      async () => {
        memories = await listMemories(tenant);
        return memories.filter(
          ({ metadata }) =>
            metadata?.extraction?.strategy !== "deterministic-worker-v1",
        ).length;
      },
      { timeout: 30_000 },
    )
    .toBe(0);
  return memories;
}

export function saveLens(
  tenant: string,
  id: string,
  rules: Record<string, unknown>,
) {
  return apiJson(tenant, `/v1/lenses/${id}`, {
    body: JSON.stringify(rules),
    method: "PUT",
  });
}

export function deleteLens(tenant: string, id: string) {
  return apiJson(tenant, `/v1/lenses/${id}`, { method: "DELETE" });
}

export async function openWorkspace(page: Page, tenant: string, path = "/") {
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

/** Page crashes and server errors; a test ends by expecting none. */
export function trackErrors(page: Page) {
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

/** Requests that could change or remove a stored memory. */
export function trackMemoryWrites(page: Page) {
  const writes: string[] = [];
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (
      ["PATCH", "DELETE"].includes(request.method()) &&
      pathname.startsWith("/v1/memories")
    ) {
      writes.push(`${request.method()} ${pathname}`);
    }
  });
  return writes;
}

export async function chooseLens(page: Page, name: string) {
  await page.getByTestId("lens-menu").click();
  await page.getByRole("menuitemradio", { name, exact: true }).click();
}

export async function expectRows(page: Page, contents: readonly string[]) {
  const rows = page.locator("tbody tr[data-index]");
  await expect(rows).toHaveCount(contents.length);
  for (const content of contents) {
    await expect(rows.filter({ hasText: content })).toHaveCount(1);
  }
}
