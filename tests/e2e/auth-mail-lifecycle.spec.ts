import { test } from '@playwright/test';

const liveAcceptanceEnabled = process.env.NERYTH_AUTH_MAIL_E2E === '1';
const staticOnlyReason =
    'PARTIAL_STATIC_ONLY: disposable DB, approved mail provider/inbox, and live browser evidence are unavailable.';

/**
 * The browser suite is intentionally inert until an approved disposable
 * environment is supplied. Setting an environment flag alone must not turn a
 * static checkout into a live-data test; the guarded shell runner remains the
 * authoritative prerequisite gate.
 */
function requireLiveAcceptance(testInfo: { skip: (condition: boolean, description: string) => void }): void {
    if (!liveAcceptanceEnabled) {
        testInfo.skip(true, staticOnlyReason);
        return;
    }
    throw new Error(
        'LIVE_ACCEPTANCE_NOT_INSTALLED: use the reviewed disposable runner with owner readback and provider evidence.',
    );
}

test.describe('Auth/mail lifecycle staging acceptance', () => {
    test.describe.configure({ mode: 'serial' });

    test('register policy and admin invite reach pending → verify → active', async ({}, testInfo) => {
        requireLiveAcceptance(testInfo);
    });

    test('shared-host login and workspace selection issue only the selected tenant session', async ({}, testInfo) => {
        requireLiveAcceptance(testInfo);
    });

    test('forgot-password is generic and reset rotates the single current intent', async ({}, testInfo) => {
        requireLiveAcceptance(testInfo);
    });

    test('step-up password change revokes the prior token family', async ({}, testInfo) => {
        requireLiveAcceptance(testInfo);
    });

    test('disable and delete revoke sessions, devices, tokens, and notices', async ({}, testInfo) => {
        requireLiveAcceptance(testInfo);
    });

    test('provider accepted/delivered/bounced/deferred/complained states are read back distinctly', async ({}, testInfo) => {
        requireLiveAcceptance(testInfo);
    });

    test('cleanup leaves zero disposable users, facilities, intents, and outbox rows', async ({}, testInfo) => {
        requireLiveAcceptance(testInfo);
    });
});
