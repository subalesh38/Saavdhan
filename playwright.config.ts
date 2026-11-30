import { defineConfig, devices } from "@playwright/test";

/**
 * E2E: headless Chromium against the real API (dev mode, FakeSttProvider, E2E database) and the Vite web app.
 * The fake media flags give MediaRecorder a synthetic microphone, so the push-to-talk button can be tested.
 */
export default defineConfig({
  testDir: "e2e",
  timeout: 150_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: [["list"], ["html", { open: "never", outputFolder: "e2e-report" }]],
  use: {
    ...devices["Desktop Chrome"],
    baseURL: "http://localhost:5174",
    viewport: { width: 1720, height: 1050 },
    permissions: ["microphone"],
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    launchOptions: { args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"] },
  },
  projects: [{ name: "chromium" }],
  webServer: [
    {
      command: "node --import tsx e2e/api-supervisor.ts",
      url: "http://localhost:3100/health",
      reuseExistingServer: !process.env.CI,
      timeout: 180_000,
      stdout: "pipe",
    },
    {
      command: "pnpm --filter @saavdhan/web exec vite",
      env: { API_TARGET: "http://localhost:3100", WEB_PORT: "5174" },
      url: "http://localhost:5174",
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
    },
  ],
});
