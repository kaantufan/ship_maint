import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  timeout: 30_000,
  expect: { timeout: 5_000 },
  fullyParallel: false,
  workers: 1,
  reporter: 'line',
  use: {
    baseURL: process.env.LANDING_BASE_URL || 'http://localhost:5173',
    ...devices['Desktop Chrome'],
    trace: 'retain-on-failure',
  },
});
