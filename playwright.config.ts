import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  ...(process.env.MTG_MEMBER_CONNECTOR_UI === "1" || process.env.MTG_PAIRED_REVIEW_FIXTURE && process.env.CI ? {webServer:{
    command:"node node_modules/next/dist/bin/next dev -H 127.0.0.1 -p 13665",
    url:process.env.MTG_MEMBER_CONNECTOR_UI === "1" ? "http://127.0.0.1:13665/.well-known/oauth-protected-resource" : "http://127.0.0.1:13665/login",timeout:150000,reuseExistingServer:false,
  }} : {}),
  testDir: "./tests/ui",
  timeout: 30_000,
  expect: {
    timeout: 10_000,
  },
  fullyParallel: false,
  // Local tests share a snapshot and user settings; avoid cross-test mutations
  // and overloading the laptop's single web container.
  workers: 1,
  reporter: [["list"], ["html", { open: "never" }]],
  use: {
    baseURL: process.env.PLAYWRIGHT_BASE_URL || "http://127.0.0.1:13001",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "retain-on-failure",
  },
  outputDir: "test-results/playwright",
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
});
