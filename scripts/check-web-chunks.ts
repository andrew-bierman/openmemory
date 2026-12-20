/**
 * Loads every built client JS chunk in a real (headless) Chromium and fails
 * if any module throws while it evaluates.
 *
 * `vite dev` never produces production chunks, so a bad `manualChunks` split
 * (circular chunk imports that run a module before its dependency exists)
 * only shows up in the production build. That is how the 3D Brain shipped
 * broken behind a silent fallback: `TypeError: j is not a function` while
 * evaluating the graph vendor chunk. This check runs on the real build output.
 */
import { readdir } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import { chromium } from "@playwright/test";

const root = resolve(import.meta.dirname, "..");
const clientDir = resolve(root, "apps/web/dist/client");
const assetsDir = join(clientDir, "assets");

const CONTENT_TYPES: Record<string, string> = {
  ".css": "text/css",
  ".html": "text/html",
  ".js": "text/javascript",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".wasm": "application/wasm",
};

const chunks = (await readdir(assetsDir))
  .filter((name) => name.endsWith(".js"))
  .sort();
if (chunks.length === 0) {
  console.error(`No JS chunks in ${assetsDir}; run the web build first.`);
  process.exit(1);
}

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    const { pathname } = new URL(request.url);
    if (pathname === "/") {
      return new Response("<!doctype html><title>chunks</title>", {
        headers: { "content-type": "text/html" },
      });
    }
    const file = Bun.file(join(clientDir, pathname));
    if (!pathname.startsWith("/assets/") || !(await file.exists())) {
      return new Response("not found", { status: 404 });
    }
    return new Response(file, {
      headers: {
        "content-type":
          CONTENT_TYPES[extname(pathname)] ?? "application/octet-stream",
      },
    });
  },
});

const browser = await chromium.launch({
  args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const failures: string[] = [];
try {
  for (const chunk of chunks) {
    // A fresh page per chunk so one chunk's state can't mask another's
    // evaluation order problem.
    const page = await browser.newPage();
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await page.goto(`http://127.0.0.1:${server.port}/`);
    const result = await page.evaluate(async (url) => {
      try {
        await import(url);
        return null;
      } catch (error) {
        return error instanceof Error
          ? `${error.name}: ${error.message}\n${error.stack ?? ""}`
          : String(error);
      }
    }, `/assets/${chunk}`);
    if (result) {
      failures.push(
        `${chunk}\n  ${result.split("\n").slice(0, 4).join("\n  ")}`,
      );
    }
    for (const message of pageErrors) {
      failures.push(`${chunk} (page error)\n  ${message}`);
    }
    await page.close();
  }
} finally {
  await browser.close();
  server.stop(true);
}

if (failures.length > 0) {
  console.error(
    `Web chunk evaluation failed for ${failures.length} chunk(s):\n\n${failures.join("\n\n")}`,
  );
  process.exit(1);
}
console.log(`All ${chunks.length} web chunks evaluate cleanly.`);
