import os from 'node:os';
import { defineConfig } from '@playwright/test';

// End-to-end tests: the real milli binary (bin/milli, serving web/dist) in throwaway
// home folders, driven through the installed Chrome. Run with `make e2e`; `make e2e-quick`
// runs the ones tagged @quick.
export default defineConfig({
  testDir: './e2e',
  globalSetup: './e2e/setup.ts',
  // A Milli per worker (setup.ts): only one page may hold the editor at a time. Not more
  // than three: tests that time things fail on a busy machine.
  workers: Math.max(1, Math.min(3, Math.floor(os.availableParallelism() / 2))),
  fullyParallel: true,
  // Measuring isn't testing: speed.spec.ts runs only when it's asked for.
  grepInvert: process.env.MILLI_SPEED ? undefined : /@speed/,
  timeout: 60_000,
  expect: { timeout: 8_000 },
  reporter: process.env.CI ? 'line' : [['list'], ['html', { open: 'never', outputFolder: 'e2e/.report' }]],
  outputDir: 'e2e/.results',
  use: {
    channel: process.env.MILLI_E2E_BROWSER ? undefined : 'chrome',
    launchOptions: process.env.MILLI_E2E_BROWSER ? { executablePath: process.env.MILLI_E2E_BROWSER } : {},
    viewport: { width: 1280, height: 800 },
    // Nothing moves, so nothing is measured on its way (motion.spec.ts has it on; MILLI_E2E_MOTION=1 for all).
    contextOptions: { reducedMotion: process.env.MILLI_E2E_MOTION ? 'no-preference' : 'reduce' },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
});
