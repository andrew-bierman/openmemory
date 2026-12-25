import { expect, type Page, test } from "@playwright/test";

const API_URL = "http://127.0.0.1:54150";
const HOSTED_API = "https://openmemory.example";
const VIEWPORTS = [
  { height: 900, name: "desktop", width: 1440 },
  { height: 844, name: "mobile", width: 390 },
] as const;
const LONG_WORD = "Supercalifragilistic".repeat(6);
const LONG_TAG = "unbroken-tag-".repeat(6);
const LONG_NAME = "UnbrokenExperimentName".repeat(3).slice(0, 60);

test.describe.configure({ timeout: 240_000 });

for (const viewport of VIEWPORTS) {
  test.describe(viewport.name, () => {
    test.use({
      hasTouch: viewport.name === "mobile",
      viewport: { height: viewport.height, width: viewport.width },
    });

    test("icons stay clear of text on every workspace route", async ({
      page,
    }) => {
      const tenant = `icons-${crypto.randomUUID()}`;
      const memoryId = await seedTenant(tenant);
      await useTenant(page, tenant);
      for (const path of [
        "/",
        "/?memorySort=signals.desc",
        "/?recallQuery=Supercalifragilistic",
        `/memories/${memoryId}`,
        "/brain",
        `/brain/${memoryId}`,
        "/ingest",
        "/connect",
        "/connect/cursor",
        "/history",
        "/operations",
        "/settings",
        "/lab",
        "/operator",
      ]) {
        await visit(page, path);
        await audit(page, path);
      }
    });

    test("icons stay clear of text in the sidebar, menus and dialogs", async ({
      page,
    }) => {
      const tenant = `icons-menus-${crypto.randomUUID()}`;
      await seedTenant(tenant);
      const sandbox = await api<{ id?: string; sandbox?: { id: string } }>(
        tenant,
        "/v1/sandboxes",
        { name: LONG_NAME },
      );
      const sandboxId = sandbox.id ?? sandbox.sandbox?.id;
      await useTenant(page, tenant);
      await visit(page, `/?sandbox=${sandboxId}`);
      await expect(page.getByTestId("sandbox-banner")).toContainText(LONG_NAME);
      const isMobile = viewport.name === "mobile";
      const trigger = page.locator('[data-slot="sidebar-trigger"]');
      if (isMobile) {
        await trigger.click();
        await expect(page.getByRole("dialog")).toBeVisible();
      }
      await audit(page, "sidebar open");
      for (const testId of ["sandbox-switcher", "nav-user"]) {
        await page.getByTestId(testId).click();
        await expect(page.getByRole("menu")).toBeVisible();
        await audit(page, `${testId} menu`);
        await page.keyboard.press("Escape");
        await expect(page.getByRole("menu")).toHaveCount(0);
      }
      if (isMobile) {
        await page.keyboard.press("Escape");
        await expect(page.getByRole("dialog")).toHaveCount(0);
      } else {
        await trigger.click();
        await expect(
          page.locator('[data-slot="sidebar"][data-state="collapsed"]'),
        ).toBeVisible();
        await audit(page, "sidebar collapsed");
        await page.getByLabel("Quick memory preset switcher").click();
        await audit(page, "preset menu");
        await page.keyboard.press("Escape");
      }

      await page.getByLabel("Filter memories by type").click();
      await expect(page.getByRole("listbox")).toBeVisible();
      await audit(page, "type filter menu");
      await page.keyboard.press("Escape");

      await page
        .getByTestId("sandbox-banner")
        .getByRole("button", { name: "Promote" })
        .click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await audit(page, "promote dialog");
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toHaveCount(0);

      await page.getByRole("button", { exact: true, name: "Remember" }).click();
      await page.locator("#content").fill(LONG_WORD);
      await page.locator("#tags").fill(LONG_TAG);
      await audit(page, "remember dialog");
      await page.locator("#type").click();
      await expect(page.getByRole("listbox")).toBeVisible();
      await audit(page, "remember dialog type menu");
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");

      await visit(page, "/history");
      await page
        .getByTestId("snapshot-row")
        .first()
        .getByRole("button", { name: /^Restore/ })
        .click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await audit(page, "restore dialog");
      await page.keyboard.press("Escape");
      await page
        .getByTestId("snapshot-row")
        .first()
        .getByRole("button", { name: /^Delete/ })
        .click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await audit(page, "delete snapshot dialog");
    });

    test("icons stay clear of text for a signed-in account", async ({
      page,
    }) => {
      const signup = await page.request.post(`${API_URL}/api/__test/session`, {
        data: {
          email: `${"long-address-".repeat(4)}${crypto.randomUUID().slice(0, 8)}@example.com`,
          name: LONG_NAME,
        },
        headers: { origin: API_URL },
      });
      expect(signup.ok(), await signup.text()).toBe(true);
      await page.addInitScript(
        (apiUrl) => localStorage.setItem("openmemory:apiUrl", apiUrl),
        API_URL,
      );
      for (const path of ["/", "/settings", "/connect"]) {
        await visit(page, path);
        await audit(page, `signed in ${path}`);
      }
      if (viewport.name === "mobile") {
        await page.locator('[data-slot="sidebar-trigger"]').click();
      }
      await page.getByTestId("nav-user").click();
      await expect(page.getByRole("menu")).toBeVisible();
      await audit(page, "signed in account menu");
    });

    test("icons stay clear of text for signed-out visitors", async ({
      page,
    }) => {
      await page.route(`${HOSTED_API}/**`, (route) => {
        const isSession = route.request().url().includes("get-session");
        return route.fulfill({
          body: isSession ? "null" : JSON.stringify({ error: "unauthorized" }),
          contentType: "application/json",
          status: isSession ? 200 : 401,
        });
      });
      await page.addInitScript(
        (apiUrl) => localStorage.setItem("openmemory:apiUrl", apiUrl),
        HOSTED_API,
      );
      await visit(page, "/");
      await expect(page.getByTestId("landing-page")).toBeVisible();
      await page.getByRole("button", { name: "Is OpenMemory free?" }).click();
      await audit(page, "landing");
      await visit(page, "/settings");
      await audit(page, "signed out /settings");
    });
  });
}

async function visit(page: Page, path: string) {
  await page.goto(path, { waitUntil: "networkidle" });
  await page.evaluate(() => document.fonts.ready);
}

let shot = 0;

/** Records a screenshot and soft-fails on every layout problem found. */
async function audit(page: Page, label: string) {
  // Let sheet, menu and sidebar width transitions finish before measuring.
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((item) => item.effect?.getComputedTiming().endTime !== Infinity)
        .map((item) => item.finished.catch(() => undefined)),
    ),
  );
  shot += 1;
  const slug = label.replace(/[^a-z0-9]+/gi, "-").slice(0, 50);
  await page.screenshot({
    fullPage: true,
    path: test
      .info()
      .outputPath(`${String(shot).padStart(2, "0")}-${slug}.png`),
  });
  const problems = await page.evaluate(findIconProblems);
  expect.soft(problems, `icon layout: ${label}`).toEqual([]);
}

/**
 * Runs in the page. Reports icons that cover text or an input's content box,
 * squashed or clipped icons, and icons or text that spill out of their
 * bordered control or table cell. Rects are clipped to what is visible, and
 * only compared within one layer (page, sticky header, sheet, menu, dialog).
 */
function findIconProblems(): string[] {
  type Box = { bottom: number; left: number; right: number; top: number };
  const EXCLUDED =
    "canvas, .recharts-wrapper, [role=img], [data-sonner-toaster]";
  const MAX_ICON_PX = 48;
  const problems = new Set<string>();

  const isShown = (el: Element) =>
    el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  const layerOf = (el: Element) => {
    for (let node: Element | null = el; node; node = node.parentElement) {
      const { position } = getComputedStyle(node);
      if (position === "fixed" || position === "sticky") {
        return node;
      }
    }
    return document.body;
  };
  /** The visible part of `rect`, and the ancestor that cuts it sideways. */
  const clip = (el: Element, rect: Box) => {
    const box = {
      bottom: rect.bottom,
      left: rect.left,
      right: rect.right,
      top: rect.top,
    };
    let cutBy: CSSStyleDeclaration | null = null;
    for (let node: Element | null = el; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (node !== document.body && style.overflowX !== "visible") {
        const outer = node.getBoundingClientRect();
        if (box.left < outer.left - 1 || box.right > outer.right + 1) {
          cutBy ??= style;
        }
        box.left = Math.max(box.left, outer.left);
        box.right = Math.min(box.right, outer.right);
        box.top = Math.max(box.top, outer.top);
        box.bottom = Math.min(box.bottom, outer.bottom);
      }
      if (style.position === "fixed") {
        break;
      }
    }
    return { box, cutBy };
  };
  const isVisibleBox = (box: Box) =>
    box.right - box.left > 1.5 && box.bottom - box.top > 1.5;
  const isHardCut = (style: CSSStyleDeclaration | null) =>
    style !== null &&
    /hidden|clip/.test(style.overflowX) &&
    style.textOverflow !== "ellipsis";
  // Line boxes are taller than glyphs, so allow a little vertical contact.
  const overlaps = (a: Box, b: Box) =>
    Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 &&
    Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 2;
  const describe = (el: Element) => {
    const name = el.getAttribute("class")?.split(" ").slice(0, 3).join(".");
    return `<${el.tagName.toLowerCase()} ${name ?? ""}>`;
  };
  const round = (box: Box) =>
    [box.left, box.top, box.right, box.bottom].map(Math.round).join(",");
  /** Reports content wider than the nearest bordered box or table cell. */
  const checkSpill = (el: Element, box: Box, label: string) => {
    for (let node: Element | null = el; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      const isCell = node.matches("td, th");
      const isBox =
        Number.parseFloat(style.borderLeftWidth) > 0 &&
        Number.parseFloat(style.borderRightWidth) > 0;
      if (isCell || isBox) {
        const outer = node.getBoundingClientRect();
        if (box.left < outer.left - 1 || box.right > outer.right + 1) {
          problems.add(
            `${label} spills out of ${describe(node)} (${round(box)} vs ${round(outer)})`,
          );
        }
        return;
      }
      if (style.position === "fixed") {
        return;
      }
    }
  };

  /** The one-line button or select around `el`, where icons sit beside text. */
  const singleLineControl = (el: Element) => {
    const control = el.closest("button, [role=combobox]");
    return control && control.getBoundingClientRect().height <= MAX_ICON_PX
      ? control
      : null;
  };

  const texts: {
    box: Box;
    control: Element | null;
    layer: Element;
    text: string;
  }[] = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode;
    const parent = node.parentElement;
    const text = node.textContent?.trim();
    if (
      !text ||
      !parent ||
      parent.closest(`${EXCLUDED}, svg, script, style, select`) ||
      !isShown(parent)
    ) {
      continue;
    }
    const range = document.createRange();
    range.selectNodeContents(node);
    const layer = layerOf(parent);
    for (const rect of range.getClientRects()) {
      const { box, cutBy } = clip(parent, rect);
      if (!isVisibleBox(box)) {
        continue;
      }
      const label = `text "${text.slice(0, 40)}"`;
      texts.push({
        box,
        control: singleLineControl(parent),
        layer,
        text: label,
      });
      if (isHardCut(cutBy)) {
        problems.add(`${label} is cut off without an ellipsis`);
      }
      checkSpill(parent, box, label);
    }
  }
  // An input's text is not in the DOM tree; its content box stands in for it.
  for (const input of document.querySelectorAll<HTMLElement>(
    "input:not([type=checkbox], [type=radio], [type=range]), textarea, select",
  )) {
    if (!isShown(input) || input.closest(EXCLUDED)) {
      continue;
    }
    const rect = input.getBoundingClientRect();
    const style = getComputedStyle(input);
    texts.push({
      box: {
        bottom: rect.bottom - Number.parseFloat(style.paddingBottom),
        left: rect.left + Number.parseFloat(style.paddingLeft),
        right: rect.right - Number.parseFloat(style.paddingRight),
        top: rect.top + Number.parseFloat(style.paddingTop),
      },
      control: null,
      layer: layerOf(input),
      text: `content of ${input.tagName.toLowerCase()} "${input.getAttribute("aria-label") ?? input.id}"`,
    });
  }

  for (const icon of document.querySelectorAll("svg")) {
    const rect = icon.getBoundingClientRect();
    if (
      icon.closest(EXCLUDED) ||
      !isShown(icon) ||
      rect.width > MAX_ICON_PX ||
      rect.height > MAX_ICON_PX
    ) {
      continue;
    }
    const owner = icon.closest("button, a, [role], label, li, th, td");
    const label = `icon ${describe(icon)} in "${(owner?.getAttribute("aria-label") ?? owner?.textContent ?? "").trim().slice(0, 40)}"`;
    if (
      icon.classList.contains("lucide") &&
      Math.abs(rect.width - rect.height) > 1
    ) {
      problems.add(
        `${label} is squashed to ${rect.width.toFixed(1)}x${rect.height.toFixed(1)}`,
      );
    }
    const { box, cutBy } = clip(icon, rect);
    // Fully hidden is deliberate (the collapsed sidebar); partly cut is not.
    if (!isVisibleBox(box)) {
      continue;
    }
    if (isHardCut(cutBy)) {
      problems.add(`${label} is cut off (${round(rect)} to ${round(box)})`);
    }
    checkSpill(icon, box, label);
    const layer = layerOf(icon);
    const control = singleLineControl(icon);
    for (const text of texts) {
      if (text.layer === layer && overlaps(box, text.box)) {
        problems.add(
          `${label} overlaps ${text.text} (${round(box)} vs ${round(text.box)})`,
        );
      } else if (
        control &&
        control === text.control &&
        Math.min(box.right, text.box.right) -
          Math.max(box.left, text.box.left) >
          1
      ) {
        problems.add(`${label} is stacked on ${text.text} in one control`);
      }
    }
  }
  for (const dialog of document.querySelectorAll("[role=dialog]")) {
    const extra = dialog.scrollWidth - dialog.clientWidth;
    if (isShown(dialog) && extra > 0) {
      problems.add(`dialog scrolls sideways by ${extra}px`);
    }
  }
  const overflow =
    document.documentElement.scrollWidth - document.documentElement.clientWidth;
  if (overflow > 0) {
    problems.add(`page scrolls sideways by ${overflow}px`);
  }
  return [...problems];
}

async function useTenant(page: Page, tenant: string) {
  await page.addInitScript(
    ({ apiUrl, tenantId }) => {
      window.localStorage.setItem("openmemory:apiUrl", apiUrl);
      window.localStorage.setItem("openmemory:tenantId", tenantId);
    },
    { apiUrl: API_URL, tenantId: tenant },
  );
}

/** Memories of every type with long unbroken text, plus a long snapshot. */
async function seedTenant(tenant: string) {
  let longId = "";
  for (const type of [
    "fact",
    "preference",
    "decision",
    "episode",
    "insight",
    "profile",
    "procedure",
  ]) {
    const memory = await api<{ id: string }>(tenant, "/v1/memories", {
      content: `${LONG_WORD} ${type} memory about Project Atlas`,
      tags: [LONG_TAG, "atlas", type],
      type,
    });
    longId = memory.id;
  }
  await api(tenant, "/v1/snapshots", { label: LONG_NAME });
  return longId;
}

async function api<T>(tenant: string, path: string, body: unknown): Promise<T> {
  // Local wrangler can restart mid-request under load; retry server errors.
  for (let attempt = 1; ; attempt += 1) {
    const response = await fetch(`${API_URL}${path}`, {
      body: JSON.stringify(body),
      headers: {
        "content-type": "application/json",
        "x-openmemory-user-id": tenant,
      },
      method: "POST",
    });
    if (response.ok) {
      return response.json() as Promise<T>;
    }
    if (response.status < 500 || attempt >= 3) {
      throw new Error(`POST ${path} failed: ${await response.text()}`);
    }
  }
}
