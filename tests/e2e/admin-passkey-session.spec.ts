import { expect, test } from '@playwright/test';
import {
    attestGuardedAuditRuntime,
    requireGuardedAuditEnvironment,
} from './guardedAuditRuntime';
import { installGuardedReleaseTurnstile } from './fixtures';

const platformAdminEmail = process.env.E2E_PLATFORM_ADMIN_EMAIL ?? '';
const platformAdminPassword = process.env.E2E_PLATFORM_ADMIN_PASSWORD ?? '';

function requireGuardedAdminBaseUrl(): string {
    const rawAdminBaseUrl = process.env.E2E_ADMIN_BASE_URL ?? '';
    const rawAuditBaseUrl = process.env.E2E_BASE_URL ?? '';
    let adminBaseUrl: URL;
    let auditBaseUrl: URL;
    try {
        adminBaseUrl = new URL(rawAdminBaseUrl);
        auditBaseUrl = new URL(rawAuditBaseUrl);
    } catch {
        throw new Error('The guarded passkey journey requires valid audit and admin loopback origins.');
    }
    if (
        adminBaseUrl.protocol !== 'http:'
        || adminBaseUrl.hostname !== 'admin.localhost'
        || adminBaseUrl.port !== auditBaseUrl.port
        || adminBaseUrl.username
        || adminBaseUrl.password
        || adminBaseUrl.pathname !== '/'
        || adminBaseUrl.search
        || adminBaseUrl.hash
        || auditBaseUrl.protocol !== 'http:'
        || auditBaseUrl.hostname !== '127.0.0.1'
    ) {
        throw new Error('The guarded passkey journey refused an unowned admin origin.');
    }
    return adminBaseUrl.origin;
}

async function submitCredentials(page: Parameters<typeof attestGuardedAuditRuntime>[0]) {
    await page.getByLabel(/email/i).fill(platformAdminEmail);
    await page.getByLabel(/password/i).fill(platformAdminPassword);
    const loginResponse = page.waitForResponse((response) => (
        response.url().includes('/api/auth/admin/login')
        && response.request().method() === 'POST'
    ));
    await page.getByRole('button', { name: /sign in/i }).click();
    const response = await loginResponse;
    const body = await response.json() as {
        success?: boolean;
        data?: { recoveryRestricted?: boolean; requiresPasskey?: boolean };
        error?: { code?: string; message?: string };
    };
    expect(response.status(), `admin password step failed: ${JSON.stringify(body.error ?? body)}`).toBe(200);
    expect(body.success).toBe(true);
    return body;
}

test.describe('admin passkey session bootstrap', () => {
    test.skip(process.env.E2E_ENABLE_ADMIN_PASSKEY !== '1', 'requires disposable admin/WebAuthn test fixture');

    test('enrolls a virtual passkey then keeps the protected route after atomic verification and me bootstrap', async ({ page, context }) => {
        requireGuardedAuditEnvironment();
        const adminBaseUrl = requireGuardedAdminBaseUrl();
        if (!platformAdminEmail || !platformAdminPassword) {
            throw new Error('Disposable platform-admin credentials are required.');
        }
        await attestGuardedAuditRuntime(page);
        await installGuardedReleaseTurnstile(page, 'admin-login');

        const cdp = await context.newCDPSession(page);
        await cdp.send('WebAuthn.enable');
        const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
            options: {
                protocol: 'ctap2',
                transport: 'internal',
                hasResidentKey: true,
                hasUserVerification: true,
                isUserVerified: true,
                automaticPresenceSimulation: true,
            },
        });

        try {
            await page.goto(`${adminBaseUrl}/admin/login`);
            const bootstrap = await submitCredentials(page);
            expect(bootstrap.data?.recoveryRestricted).toBe(true);
            await expect(page).toHaveURL(/\/admin\/security$/);

            await page.getByRole('button', { name: /register a passkey|enroll/i }).click();
            await page.getByLabel(/^name$/i).fill('Disposable Chromium passkey');
            const enrollResponse = page.waitForResponse((response) => (
                response.url().includes('/api/auth/admin/passkeys/verify')
                && response.request().method() === 'POST'
            ));
            await page.getByRole('button', { name: /start registration|confirm enroll/i }).click();
            expect((await enrollResponse).status()).toBe(200);
            await expect(page.getByText('Disposable Chromium passkey')).toBeVisible();

            await page.getByRole('button', { name: /log out/i }).first().click();
            await expect(page).toHaveURL(/\/admin\/login$/);

            const challenge = await submitCredentials(page);
            expect(challenge.data?.requiresPasskey).toBe(true);
            await expect(page.getByRole('heading', { name: /confirm your passkey|passkey/i })).toBeVisible();
            const meResponse = page.waitForResponse((response) => (
                response.url().includes('/api/admin/me')
                && response.request().method() === 'GET'
            ));
            await page.getByRole('button', { name: /passkey/i }).click();
            const me = await meResponse;
            expect(me.status()).toBe(200);
            const meBody = await me.json() as { data?: { authLevel?: string; sessionId?: string } };
            expect(meBody.data?.authLevel).toBe('PASSWORD_WEBAUTHN');
            expect(meBody.data?.sessionId).toMatch(/^[0-9a-f-]{36}$/i);

            await expect(page).toHaveURL(/\/admin(?:\/|$)/);
            await expect(page.getByRole('navigation', { name: /admin/i })).toBeVisible();
            expect(await page.evaluate(() => window.location.pathname)).not.toBe('/admin/login');

            const cookies = await context.cookies();
            for (const name of ['admin_refresh_token', 'admin_session_id']) {
                const cookie = cookies.find((candidate) => candidate.name === name);
                expect(cookie, `${name} must survive the redirect/bootstrap boundary`).toBeDefined();
                expect(cookie).toEqual(expect.objectContaining({
                    httpOnly: true,
                    sameSite: 'Strict',
                    path: '/api',
                }));
            }
        } finally {
            await cdp.send('WebAuthn.removeVirtualAuthenticator', { authenticatorId });
            await cdp.send('WebAuthn.disable');
        }
    });
});
