import { expect, type Locator, type Page, test } from "@playwright/test";
import { trackPageErrors } from "./page-errors";

const API_URL = "http://127.0.0.1:54150";
const WEB_URL = "http://127.0.0.1:54152";
/** The API's memory page maximum, which the Brain always asks for. */
const PAGE_SIZE = 200;
/** Generous: this catches a frozen page, not a slow frame. */
const INTERACTION_BUDGET_MS = 45_000;
/** Building 6,000 WebGL meshes in software takes 20s on a busy machine. */
const FIRST_3D_BUDGET_MS = 90_000;
const SLOW = { timeout: 90_000 };

// Thousands of nodes on software WebGL, often on a busy machine.
test.describe.configure({ timeout: 420_000 });

// Every other memory is an episode (green) and the rest are preferences
// (amber), so filtering by type must remove one hue from the canvas.
const typeOf = (index: number) => (index % 2 === 0 ? "episode" : "preference");
const memoryId = (index: number) => `scale-${String(index).padStart(5, "0")}`;

test("1,200 linked memories imported into the real Worker all reach the Brain and paint in 2D and 3D", async ({
  page,
}) => {
  const count = 1_200;
  const tenant = `graph-scale-${crypto.randomUUID()}`;
  const edges = await importLinkedMemories(tenant, count);
  expect(edges).toBe(2_397);

  const errors = trackErrors(page);
  const pages: Array<{ cursor: string | null; ids: string[] }> = [];
  page.on("response", async (response) => {
    const url = new URL(response.url());
    if (!isBrainMemoryPage(url, response.request().method())) {
      return;
    }
    const body = (await response.json().catch(() => null)) as {
      items: Array<{ id: string }>;
    } | null;
    if (body) {
      pages.push({
        cursor: url.searchParams.get("cursor"),
        ids: body.items.map((item) => item.id),
      });
    }
  });

  await useLocalTenant(page, tenant);
  await page.goto("/brain");

  // Loaded, total, edge and node counts all match what was imported.
  const status = page.getByTestId("graph-load-status");
  await expect(status).toContainText("Loaded 1,200 of ~1,200 memories", SLOW);
  await expect(status).toContainText("2,397 edges", SLOW);
  await expect(status).not.toContainText("of ~2,397");
  const nodeCount = page.getByTestId("graph-node-count");
  await expect(nodeCount).toHaveText("1,200 nodes · 2 relationships", SLOW);
  const summary = page.getByLabel("Graph relationship summary");
  await expect(summary).toContainText("2397 links · 2 types");

  // Six real 200-row pages, and every seeded row exactly once. Each block of
  // 300 rows shares one timestamp, so page boundaries fall inside ties.
  await expect.poll(() => pages.length).toBe(count / PAGE_SIZE);
  expect(pages.map((entry) => entry.ids.length)).toEqual(
    Array.from({ length: count / PAGE_SIZE }, () => PAGE_SIZE),
  );
  expect(new Set(pages.map((entry) => entry.cursor)).size).toBe(pages.length);
  expect(pages.flatMap((entry) => entry.ids).sort()).toEqual(
    Array.from({ length: count }, (_, index) => memoryId(index)),
  );

  const typeFilter = page.getByLabel("Filter graph by memory type");
  const showOnlyPreferences = async () => {
    await typeFilter.selectOption("preference");
    await expect(nodeCount).toHaveText("600 nodes · 1 relationships", SLOW);
    await expect(summary).toContainText("599 links · 1 types");
  };
  const showEverything = async () => {
    await typeFilter.selectOption("all");
    await expect(nodeCount).toHaveText("1,200 nodes · 2 relationships", SLOW);
  };

  const canvas2D = page.locator(".force-graph-frame canvas");
  await expectBothTypesPainted(canvas2D);
  await showOnlyPreferences();
  await expectOnlyPreferencesPainted(canvas2D);
  await showEverything();

  await rendererButton(page, "3D Brain").click();
  const canvas3D = page.locator(".brain-frame-3d canvas");
  await expect(canvas3D).toHaveCount(1, SLOW);
  await expect(page.locator(".brain-webgl-fallback")).toHaveCount(0);
  // Both layouts; only the atlas also draws a brain shell, in grey.
  await expectBothTypesPainted(canvas3D);
  await layoutButton(page, "Force").click();
  await expectBothTypesPainted(canvas3D);
  await showOnlyPreferences();
  await expectOnlyPreferencesPainted(canvas3D);
  await layoutButton(page, "Brain Atlas").click();
  await expectOnlyPreferencesPainted(canvas3D);

  errors.expectNone();
});

test("a graph past the 5,000-node default cap stays usable", async ({
  page,
}) => {
  const total = 6_000;
  const errors = trackErrors(page);
  const requests = await routeSyntheticGraph(page, total);
  await useLocalTenant(page, `graph-usable-${crypto.randomUUID()}`);
  await page.goto("/brain");

  const status = page.getByTestId("graph-load-status");
  const nodeCount = page.getByTestId("graph-node-count");
  const summary = page.getByLabel("Graph relationship summary");

  // The default cap stops the stream at 5,000 and says what is left.
  await expect(status).toContainText("Loaded 5,000 of ~6,000 memories", SLOW);
  await expect(status).toContainText("11,997 edges", SLOW);
  await expect(nodeCount).toHaveText("5,000 nodes · 2 relationships", SLOW);
  expect(requests.memoryPages).toBe(5_000 / PAGE_SIZE);
  expect(requests.edgePages).toBe(3);

  await page.getByRole("button", { name: "Load all" }).click();
  await expect(status).toContainText("Loaded 6,000 of ~6,000 memories", SLOW);
  await expect(nodeCount).toHaveText("6,000 nodes · 2 relationships", SLOW);
  await expect(page).toHaveURL(/graphLimit=all/);
  await expect(page.getByRole("button", { name: "Load all" })).toHaveCount(0);
  await expect(summary).toContainText("11997 links · 2 types");
  // "Load all" fetched only the missing pages.
  expect(requests.memoryPages).toBe(total / PAGE_SIZE);
  expect(requests.edgePages).toBe(3);

  // Search finds a memory only the last page holds, and clears again.
  const search = page.getByLabel("Filter graph memories");
  const cards = page.locator(".graph-node-card");
  await withinBudget("search", async () => {
    await search.fill("Scale memory 05999");
    await expect(nodeCount).toHaveText("1 nodes · 0 relationships", SLOW);
  });
  await expect(cards).toHaveCount(1);
  await expect(cards).toContainText("Scale memory 05999");
  await search.fill("no such memory");
  await expect(page.getByText("No memories match this filter.")).toBeVisible(
    SLOW,
  );
  await withinBudget("clearing the search", async () => {
    await search.fill("");
    await expect(nodeCount).toHaveText("6,000 nodes · 2 relationships", SLOW);
  });

  // Selecting a card lists that node's own relationships.
  const relationships = page.getByLabel("Selected memory relationships");
  await expect(relationships).toContainText("Select a memory to inspect links");
  await withinBudget("selecting a node card", async () => {
    await cards.filter({ hasText: "Scale memory 00010" }).click();
    await expect(relationships.getByRole("listitem")).toHaveCount(4, SLOW);
  });
  await expect(page).toHaveURL(/\/brain\/scale-00010\?/);
  for (const neighbor of ["00008", "00009", "00011", "00012"]) {
    await expect(relationships).toContainText(`Scale memory ${neighbor}`);
  }
  await expect(page.getByLabel("Selected memory graph detail")).toContainText(
    "Scale memory 00010",
  );

  // Renderer and layout switches keep the whole graph on screen.
  await withinBudget(
    "switching to 3D",
    async () => {
      await rendererButton(page, "3D Brain").click();
      await expect(page.locator(".brain-frame-3d canvas")).toHaveCount(1, SLOW);
    },
    FIRST_3D_BUDGET_MS,
  );
  await expect(page.locator(".brain-webgl-fallback")).toHaveCount(0);
  const regions = page.getByRole("group", { name: "Brain atlas regions" });
  await expect(regions).toBeVisible();
  await withinBudget("switching layout", async () => {
    await layoutButton(page, "Force").click();
    await expect(regions).toHaveCount(0, SLOW);
  });
  await withinBudget("switching to 2D", async () => {
    await rendererButton(page, "2D Canvas").click();
    await expect(page.locator(".brain-frame-3d")).toHaveCount(0, SLOW);
  });
  await expect(page.locator(".force-graph-frame canvas")).toHaveCount(1);
  await expect(nodeCount).toHaveText("6,000 nodes · 2 relationships");

  // Nothing above refetched the graph.
  expect(requests.memoryPages).toBe(total / PAGE_SIZE);
  expect(requests.edgePages).toBe(3);

  // Leave and come back by the nav link, which restores the default cap. All
  // 6,000 are still cached, so the header must admit what the cap now hides.
  const nav = page.getByRole("navigation", { name: "Main navigation" });
  await withinBudget("leaving the Brain", async () => {
    await nav.getByRole("link", { name: "Lab", exact: true }).click();
    await expect(page.locator(".force-graph-frame")).toHaveCount(0, SLOW);
  });
  await nav.getByRole("link", { name: "Brain", exact: true }).click();
  await expect(status).toContainText("Loaded 6,000 of ~6,000 memories", SLOW);
  await expect(nodeCount).toContainText("cap hides 1,000 of 6,000", SLOW);
  await expect(nodeCount).toContainText("5,000 nodes");
  await expectBothTypesPainted(page.locator(".force-graph-frame canvas"));

  errors.expectNone();
});

for (const renderer of ["2D Canvas", "3D Brain"] as const) {
  test(`recolouring, resizing and selecting never move a settled graph in ${renderer}`, async ({
    page,
  }) => {
    const total = 1_200;
    const errors = trackErrors(page);
    await recordNodePositions(page);
    await routeSyntheticGraph(page, total);
    await useLocalTenant(page, `graph-still-${crypto.randomUUID()}`);
    await page.goto("/brain");

    const status = page.getByTestId("graph-load-status");
    await expect(status).toContainText("Loaded 1,200 of ~1,200 memories", SLOW);
    await expect(status).toContainText("2,397 edges", SLOW);
    await expect(page.getByTestId("graph-node-count")).toHaveText(
      "1,200 nodes · 2 relationships",
      SLOW,
    );
    const is3D = renderer === "3D Brain";
    if (is3D) {
      await rendererButton(page, renderer).click();
      await expect(page.locator(".brain-frame-3d canvas")).toHaveCount(1, SLOW);
    }
    await page.getByRole("button", { name: "Display", exact: true }).click();
    const canvas = page.locator(".force-graph-frame canvas");

    // Every frame painted from here on must keep the settled positions.
    // 3D skips the few nodes that sit outside the camera's view.
    const settled = await settleLayout(page);
    expect(settled).toBeGreaterThan(is3D ? 1_000 : total - 1);
    await expectBothTypesPainted(canvas);

    await page
      .getByRole("group", { name: "Color brain nodes by" })
      .getByRole("button", { name: "Brain Region" })
      .click();
    await expectRegionsPainted(canvas);
    await expectNoNodeMoved(page, "recolouring");

    const { sizes } = await readFrame(page);
    await page.getByLabel("Node sizing").selectOption("recency");
    if (!is3D) {
      // The 3D atlas sizes nodes by activation, so there is nothing to see.
      await expect
        .poll(async () => (await readFrame(page)).sizes, SLOW)
        .not.toEqual(sizes);
    }
    await expectNoNodeMoved(page, "resizing");

    // The neighbours arrive after the selection; neither may restart it.
    await page
      .locator(".graph-node-card")
      .filter({ hasText: "Scale memory 00010" })
      .click();
    await expect(page.getByLabel("Graph neighbor relationships")).toContainText(
      "Scale memory 00012",
      SLOW,
    );
    await expectNoNodeMoved(page, "selecting");

    errors.expectNone();
  });
}

type FrameLog = {
  /** Largest number of settled positions missing from any later frame. */
  displaced: number;
  positions: string[];
  settled: string[] | null;
  sizes: number[];
};

/**
 * Records where each painted frame puts the nodes, from the draw calls: 2D
 * nodes are arcs in graph coordinates, and each 3D node uploads its own
 * model-view matrix. The app needs no test hook for this.
 */
async function recordNodePositions(page: Page) {
  await page.addInitScript(() => {
    const log: FrameLog = {
      displaced: 0,
      positions: [],
      settled: null,
      sizes: [],
    };
    (window as unknown as { frameLog: FrameLog }).frameLog = log;
    let positions: Set<string> | null = null;
    let sizes = new Set<number>();
    const draw = (position: string, size: number) => {
      if (!positions) {
        positions = new Set();
        sizes = new Set();
        // One animation callback draws a whole frame; this runs right after.
        queueMicrotask(finishFrame);
      }
      positions.add(position);
      sizes.add(size);
    };
    const finishFrame = () => {
      const frame = positions ?? new Set<string>();
      positions = null;
      const missing = (from: string[]) =>
        from.filter((position) => !frame.has(position)).length;
      log.positions = [...frame];
      log.sizes = [...sizes].sort((left, right) => left - right);
      if (log.settled) {
        log.displaced = Math.max(log.displaced, missing(log.settled));
      }
    };

    const { arc } = CanvasRenderingContext2D.prototype;
    CanvasRenderingContext2D.prototype.arc = function (...args) {
      // The library's hidden hit-test canvas is never attached.
      if (this.canvas.isConnected) {
        draw(`${args[0].toFixed(2)},${args[1].toFixed(2)}`, args[2]);
      }
      return arc.apply(this, args);
    };

    const modelView = new WeakSet<WebGLUniformLocation>();
    const gl = WebGL2RenderingContext.prototype;
    const { getUniformLocation, uniformMatrix4fv } = gl;
    gl.getUniformLocation = function (program, name) {
      const location = getUniformLocation.call(this, program, name);
      if (location && name === "modelViewMatrix") {
        modelView.add(location);
      }
      return location;
    };
    gl.uniformMatrix4fv = function (
      this: WebGL2RenderingContext,
      ...args: Parameters<typeof uniformMatrix4fv>
    ) {
      const [location, , matrix] = args;
      if (location && modelView.has(location)) {
        draw(
          Array.from(matrix)
            .slice(12, 15)
            .map((value) => value.toFixed(2))
            .join(","),
          0,
        );
      }
      return uniformMatrix4fv.apply(this, args);
    } as typeof uniformMatrix4fv;
  });
}

function readFrame(page: Page) {
  return page.evaluate(
    () => (window as unknown as { frameLog: FrameLog }).frameLog,
  );
}

async function nextAnimationFrames(page: Page, count: number) {
  await page.evaluate(async (frames) => {
    for (let frame = 0; frame < frames; frame += 1) {
      await new Promise(requestAnimationFrame);
    }
  }, count);
}

/**
 * Waits until the layout stops, then holds later frames to these positions.
 * Returns how many there are. The 2D canvas stops painting once it is idle,
 * so "stopped" is no new position over 60 animation frames.
 */
async function settleLayout(page: Page) {
  await expect(async () => {
    const before = await readFrame(page);
    await nextAnimationFrames(page, 60);
    const after = await readFrame(page);
    expect(after.positions.length).toBeGreaterThan(1_000);
    expect(after.positions).toEqual(before.positions);
  }).toPass({ timeout: 150_000 });
  return page.evaluate(() => {
    const log = (window as unknown as { frameLog: FrameLog }).frameLog;
    log.settled = log.positions;
    log.displaced = 0;
    return log.positions.length;
  });
}

async function expectNoNodeMoved(page: Page, action: string) {
  // A restarted layout moves nodes on its first ticks, one per frame.
  await nextAnimationFrames(page, 30);
  const { displaced } = await readFrame(page);
  expect(displaced, `nodes moved by ${action}`).toBe(0);
}

/**
 * Pixels by hue in what the user sees of the canvas. A screenshot works for
 * WebGL too, whose buffer cannot be read back after compositing.
 */
async function measurePaint(canvas: Locator) {
  const image = await canvas.screenshot({
    // The atlas region pills are HTML on top of the canvas.
    style:
      '[aria-label="Brain atlas regions"] { visibility: hidden !important; }',
    timeout: 90_000,
  });
  return canvas.page().evaluate(async (base64) => {
    const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
    const bitmap = await createImageBitmap(
      new Blob([bytes], { type: "image/png" }),
    );
    const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext(
      "2d",
    );
    if (!context) {
      throw new Error("No 2D context to decode the screenshot");
    }
    context.drawImage(bitmap, 0, 0);
    const { data } = context.getImageData(0, 0, bitmap.width, bitmap.height);
    let amber = 0;
    let blue = 0;
    let green = 0;
    for (let offset = 0; offset < data.length; offset += 4) {
      const [r = 0, g = 0, b = 0] = data.subarray(offset, offset + 3);
      const chroma = Math.max(r, g, b) - Math.min(r, g, b);
      if (chroma < 30) {
        continue;
      }
      if (r > g && g > b) {
        amber += 1;
      } else if (g > b && b > r) {
        green += 1;
      } else if (b > r && b > g) {
        blue += 1;
      }
    }
    return { amber, blue, green };
  }, image.toString("base64"));
}

/** A blank canvas scores 0; 600 zoomed-out nodes of a colour score 200+. */
const PAINTED_PIXELS = 50;

async function expectBothTypesPainted(canvas: Locator) {
  await expect(async () => {
    const paint = await measurePaint(canvas);
    expect(paint.amber, JSON.stringify(paint)).toBeGreaterThan(PAINTED_PIXELS);
    expect(paint.green, JSON.stringify(paint)).toBeGreaterThan(PAINTED_PIXELS);
  }).toPass(SLOW);
}

async function expectOnlyPreferencesPainted(canvas: Locator) {
  await expect(async () => {
    const paint = await measurePaint(canvas);
    expect(paint.amber, JSON.stringify(paint)).toBeGreaterThan(PAINTED_PIXELS);
    expect(paint.green, JSON.stringify(paint)).toBeLessThan(10);
  }).toPass(SLOW);
}

/**
 * By region, episodes turn from green to cyan; preferences stay amber. Where
 * translucent 3D nodes overlap, amber over cyan still leaves a little green.
 */
async function expectRegionsPainted(canvas: Locator) {
  await expect(async () => {
    const paint = await measurePaint(canvas);
    expect(paint.blue, JSON.stringify(paint)).toBeGreaterThan(PAINTED_PIXELS);
    expect(paint.green, JSON.stringify(paint)).toBeLessThan(paint.blue / 10);
  }).toPass(SLOW);
}

async function withinBudget(
  label: string,
  action: () => Promise<void>,
  budget = INTERACTION_BUDGET_MS,
) {
  const startedAt = Date.now();
  await action();
  expect(Date.now() - startedAt, `${label} took too long`).toBeLessThan(budget);
}

function rendererButton(page: Page, name: string) {
  return page
    .getByRole("group", { name: "Brain renderer mode" })
    .getByRole("button", { name, exact: true });
}

function layoutButton(page: Page, name: string) {
  return page
    .getByRole("group", { name: "Brain layout mode" })
    .getByRole("button", { name, exact: true });
}

function trackErrors(page: Page) {
  const pageErrors = trackPageErrors(page);
  const consoleErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") {
      consoleErrors.push(`${message.text()} (${message.location().url})`);
    }
  });
  return {
    expectNone() {
      expect(pageErrors).toEqual([]);
      expect(consoleErrors).toEqual([]);
    },
  };
}

function isBrainMemoryPage(url: URL, method: string) {
  return (
    method === "GET" &&
    url.origin === API_URL &&
    url.pathname === "/v1/memories" &&
    url.searchParams.get("sort") === "updated" &&
    url.searchParams.get("limit") === String(PAGE_SIZE)
  );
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

/** Rows `index` positions back in time; blocks of 300 share a timestamp. */
function syntheticMemory(index: number) {
  const at = new Date(
    Date.UTC(2026, 0, 1) - Math.floor(index / 300) * 60_000,
  ).toISOString();
  return {
    confidence: 1,
    content: `Scale memory ${String(index).padStart(5, "0")}`,
    createdAt: at,
    entityIds: [],
    id: memoryId(index),
    importance: 0.5,
    isLatest: true,
    metadata: {},
    source: "e2e",
    status: "active",
    tags: [],
    type: typeOf(index),
    updatedAt: at,
  };
}

/** A chain to the next memory, and one to the next of the same type. */
function syntheticEdges(count: number) {
  const at = "2026-01-01T00:00:00.000Z";
  const link = (source: number, target: number, relationship: string) => ({
    createdAt: at,
    metadata: {},
    relationship,
    sourceId: memoryId(source),
    targetId: memoryId(target),
    updatedAt: at,
    weight: 0.8,
  });
  return Array.from({ length: count }, (_, index) => [
    ...(index + 1 < count ? [link(index, index + 1, "supports")] : []),
    ...(index + 2 < count ? [link(index, index + 2, "relates_to")] : []),
  ]).flat();
}

/** Seeds one tenant with a single bulk import; returns the edge count. */
async function importLinkedMemories(tenant: string, count: number) {
  const edges = syntheticEdges(count);
  const response = await fetch(`${API_URL}/v1/imports`, {
    body: JSON.stringify({
      confirmTenantId: tenant,
      conflictPolicy: "skip",
      export: {
        edges,
        exportedAt: "2026-01-01T00:00:00.000Z",
        memories: Array.from({ length: count }, (_, index) =>
          syntheticMemory(index),
        ),
        version: 1,
      },
      mode: "merge",
    }),
    headers: {
      "content-type": "application/json",
      "x-openmemory-user-id": tenant,
    },
    method: "POST",
  });
  expect(response.status, await response.text()).toBe(201);
  return edges.length;
}

/** Serves a synthetic graph with the API's page shapes and page maximums. */
async function routeSyntheticGraph(page: Page, total: number) {
  const requests = { edgePages: 0, memoryPages: 0 };
  const headers = {
    "access-control-allow-credentials": "true",
    "access-control-allow-origin": WEB_URL,
  };
  const edges = syntheticEdges(total);
  const edgePageSize = 5_000;
  await page.route(`${API_URL}/v1/**`, async (route) => {
    const url = new URL(route.request().url());
    const method = route.request().method();
    const cursor = Number(url.searchParams.get("cursor") ?? 0);
    if (isBrainMemoryPage(url, method)) {
      requests.memoryPages += 1;
      const end = Math.min(total, cursor + PAGE_SIZE);
      return route.fulfill({
        headers,
        json: {
          items: Array.from({ length: end - cursor }, (_, offset) =>
            syntheticMemory(cursor + offset),
          ),
          nextCursor: end < total ? String(end) : null,
          totalEstimate: total,
        },
      });
    }
    if (method === "GET" && url.pathname === "/v1/graph/edges") {
      requests.edgePages += 1;
      const end = cursor + edgePageSize;
      return route.fulfill({
        headers,
        json: {
          items: edges.slice(cursor, end),
          nextCursor: end < edges.length ? String(end) : null,
          totalEstimate: Math.min(10_000, edges.length),
          totalIsLowerBound: edges.length > 10_000,
        },
      });
    }
    const single = /^\/v1\/(?:memories|graph)\/(scale-(\d{5}))(\/neighbors)?$/;
    const [, id, index, neighbors] = single.exec(url.pathname) ?? [];
    if (method === "GET" && id) {
      return route.fulfill({
        headers,
        json: neighbors
          ? edges.filter((edge) => edge.sourceId === id || edge.targetId === id)
          : syntheticMemory(Number(index)),
      });
    }
    return route.fallback();
  });
  return requests;
}
