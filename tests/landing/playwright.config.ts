import { defineConfig, devices } from '@playwright/test';

const baseURL = 'http://127.0.0.1:4176';
const viewports = [
  ['mobile-360', 360, 800],
  ['mobile-390', 390, 844],
  ['mobile-430', 430, 932],
  ['tablet-768', 768, 1024],
  ['desktop-1440', 1440, 900],
  ['desktop-1920', 1920, 1080],
] as const;

export default defineConfig({
  testDir: '.',
  timeout: 30_000,
  expect: { timeout: 5_000 },
  fullyParallel: false,
  workers: 1,
  reporter: 'line',
  outputDir: 'output/playwright/landing-v7',
  preserveOutput: 'failures-only',
  use: {
    baseURL,
    ...devices['Desktop Chrome'],
    colorScheme: 'light',
    locale: 'tr-TR',
    serviceWorkers: 'block',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'off',
  },
  projects: viewports.map(([name, width, height]) => ({
    name,
    use: { viewport: { width, height } },
  })),
  webServer: {
    command: 'node server.mjs',
    url: `${baseURL}/landing.html`,
    reuseExistingServer: false,
    timeout: 120_000,
    stdout: 'pipe',
    stderr: 'pipe',
  },
});
