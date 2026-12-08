import { defineConfig, devices } from '@playwright/test';

const baseURL = process.env.E2E_BASE_URL || 'http://127.0.0.1:3000';
const isCI = process.env.CI === 'true';

/**
 * Browser E2E configuration for the FAHAMNI critical workflows.
 *
 * The suite runs against a real Chromium build of the app served by the
 * Express server, with Firebase and Gemini replaced by deterministic mocks.
 * Screenshots, traces and videos are captured **only when a test fails**, so a
 * green run leaves no artifacts behind.
 */
export default defineConfig({
  testDir: './tests/browser',
  testMatch: /.*\.spec\.ts$/,
  timeout: 90_000,
  expect: {
    timeout: 15_000,
  },
  // The QA server is shared: parallel workers would fight over the same
  // database rows, so the suite runs serially.
  fullyParallel: false,
  workers: 1,
  forbidOnly: isCI,
  retries: isCI ? 1 : 0,
  reporter: isCI
    ? [['list'], ['html', { outputFolder: 'playwright-report', open: 'never' }]]
    : [['list']],
  outputDir: 'test-results',
  use: {
    baseURL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
    actionTimeout: 20_000,
    navigationTimeout: 30_000,
  },
  projects: [
    {
      name: 'desktop-chromium',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 } },
    },
    {
      name: 'mobile-chromium',
      use: { ...devices['Pixel 5'] },
    },
  ],
});
