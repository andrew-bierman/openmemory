import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "apps/api/e2e",
  fullyParallel: false,
  timeout: 60_000,
  use: {
    baseURL:
      process.env.OPENMEMORY_LIVE_BASE_URL ??
      "https://openmemory.biermancollective.com",
    trace: "retain-on-failure",
  },
  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        // Software WebGL so live smoke checks the real 3D Brain renderer.
        launchOptions: {
          args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
        },
      },
    },
  ],
});
