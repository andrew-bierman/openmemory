import { defineConfig, devices } from "@playwright/test";

const persistTo = ".tmp/playwright-state-local";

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
      command: `rm -rf apps/api/${persistTo} && bun run --cwd apps/api wrangler d1 migrations apply openmemory-auth --local --persist-to ${persistTo} && bun run --cwd apps/api wrangler dev test/fixtures/session-worker.js --local --persist-to ${persistTo} --port 54150`,
      url: "http://127.0.0.1:54150",
      reuseExistingServer: false,
      timeout: 60_000,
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
