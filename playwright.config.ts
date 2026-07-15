import { defineConfig, devices } from '@playwright/test';

function assertSafeCp4BaseUrl(): void {
    if (process.env.E2E_ENABLE_CP4_HOSTILE !== '1') return;

    const rawBaseUrl = process.env.E2E_BASE_URL || 'http://localhost:5173';
    let url: URL;
    try {
        url = new URL(rawBaseUrl);
    } catch {
        throw new Error(
            'CP4-F requires a valid loopback E2E_BASE_URL (localhost, 127.0.0.1, or ::1); no arbitrary host is permitted.',
        );
    }

    const isLoopback = ['localhost', '127.0.0.1', '::1'].includes(url.hostname.toLowerCase());
    const hasCredentials = Boolean(url.username || url.password);
    if (!isLoopback || hasCredentials || !['http:', 'https:'].includes(url.protocol)) {
        throw new Error(
            'CP4-F refuses non-loopback E2E_BASE_URL values. Use a disposable local frontend at localhost, 127.0.0.1, or ::1.',
        );
    }
}

assertSafeCp4BaseUrl();

export default defineConfig({
    testDir: './tests/e2e',
    timeout: 30_000,
    expect: { timeout: 5_000 },
    fullyParallel: false,
    forbidOnly: Boolean(process.env.CI),
    retries: process.env.CI ? 2 : 0,
    workers: process.env.CI ? 2 : 1,
    reporter: [
        ['html', { outputFolder: 'playwright-report', open: 'never' }],
        ['list'],
    ],
    use: {
        baseURL: process.env.E2E_BASE_URL || 'http://localhost:5173',
        trace: 'on-first-retry',
        screenshot: 'only-on-failure',
        video: 'retain-on-failure',
    },
    projects: [
        {
            name: 'chromium',
            use: { ...devices['Desktop Chrome'] },
        },
    ],
});
