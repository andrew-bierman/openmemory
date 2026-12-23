import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "apps/web/e2e",
  globalTeardown: "./scripts/playwright-local-teardown.ts",
  fullyParallel: false,
  workers: 1,
  timeout: 90_000,
  expect: {
    timeout: 10_000,
  },
  use: {
    baseURL: "http://127.0.0.1:54152",
    trace: "retain-on-failure",
  },
  webServer: [
    {
      command: "bash scripts/playwright-local-api-server.sh",
      url: "http://127.0.0.1:54150",
      reuseExistingServer: false,
      // Cold caches spend part of this downloading the pinned Wrangler.
      timeout: 120_000,
    },
    {
      command: "bun run dev:web",
      url: "http://127.0.0.1:54152",
      reuseExistingServer: false,
      timeout: 60_000,
    },
  ],
  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        // Software WebGL so the 3D Brain path really runs headless instead of
        // silently taking the 2D fallback.
        launchOptions: {
          args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
        },
      },
    },
  ],
});
