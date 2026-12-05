import { defineConfig } from '@playwright/test';

// End-to-end tests: the real milli binary (bin/milli, serving web/dist) in a throwaway
// home folder, driven through the installed Chrome. Run with `make e2e`.
export default defineConfig({
  testDir: './e2e',
  globalSetup: './e2e/setup.ts',
  // One server, and only one page may hold the editor at a time: run tests in order.
  workers: 1,
  fullyParallel: false,
  timeout: 60_000,
  expect: { timeout: 8_000 },
  reporter: process.env.CI ? 'line' : [['list'], ['html', { open: 'never', outputFolder: 'e2e/.report' }]],
  outputDir: 'e2e/.results',
  use: {
    channel: process.env.MILLI_E2E_BROWSER ? undefined : 'chrome',
    launchOptions: process.env.MILLI_E2E_BROWSER ? { executablePath: process.env.MILLI_E2E_BROWSER } : {},
    viewport: { width: 1280, height: 800 },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
});
