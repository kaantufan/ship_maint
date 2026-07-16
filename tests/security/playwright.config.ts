import path from 'node:path';

import { defineConfig } from '@playwright/test';

import rootConfig from '../../playwright.config';
import { securityStagingPreflightFromEnvironment, securityTargetFromEnvironment } from './securityLab';

const securityTestDirectory = __dirname;
const ignoredOutputDirectory = path.resolve(__dirname, '../../output/security/playwright');
const securityEnvironment = process.env;
const stagingPreflight = securityStagingPreflightFromEnvironment(securityEnvironment);

export default defineConfig(rootConfig, {
    testDir: securityTestDirectory,
    testMatch: '**/*.spec.ts',
    outputDir: ignoredOutputDirectory,
    preserveOutput: 'never',
    reporter: 'line',
    use: {
        baseURL: securityTargetFromEnvironment(securityEnvironment, stagingPreflight),
        screenshot: 'off',
        trace: 'off',
        video: 'off',
    },
});
