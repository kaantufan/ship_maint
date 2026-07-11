// Compatibility entry point for callers that still run Playwright from this
// directory. The root config is canonical and keeps bare root commands from
// accidentally collecting Vitest suites.
import { defineConfig } from '@playwright/test';
import rootConfig from '../../playwright.config';

export default defineConfig({
    ...rootConfig,
    testDir: '.',
});
