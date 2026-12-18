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

// experience-live.spec.ts draws the 3D world with live WebGL. Software GL on a CI runner cannot do that at every width in time,
// so it runs once in its own phone-size project and the width projects leave it out.
const LIVE_WEBGL = /experience-live\.spec\.ts$/;

export default defineConfig({
  testDir: '.',
  timeout: 30_000,
  expect: { timeout: 5_000 },
  fullyParallel: false,
  workers: 1,
  reporter: 'line',
  outputDir: 'output/playwright/landing-v6',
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
  projects: [
    ...viewports.map(([name, width, height]) => ({
      name,
      testIgnore: LIVE_WEBGL,
      use: { viewport: { width, height } },
    })),
    { name: 'live-webgl-360', testMatch: LIVE_WEBGL, use: { viewport: { width: 360, height: 800 } } },
  ],
  webServer: {
    command: 'node server.mjs',
    url: `${baseURL}/tr/`,
    reuseExistingServer: false,
    timeout: 120_000,
    stdout: 'pipe',
    stderr: 'pipe',
  },
});
