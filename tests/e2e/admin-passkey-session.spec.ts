import { expect, test } from '@playwright/test';
import {
    attestGuardedAuditRuntime,
    requireGuardedAuditEnvironment,
} from './guardedAuditRuntime';
import { installGuardedReleaseTurnstile } from './fixtures';

const platformAdminEmail = process.env.E2E_PLATFORM_ADMIN_EMAIL ?? '';
const platformAdminPassword = process.env.E2E_PLATFORM_ADMIN_PASSWORD ?? '';

async function bounded<T>(label: string, action: Promise<T>, timeoutMs = 15_000): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        return await Promise.race([
            action,
            new Promise<never>((_resolve, reject) => {
                timer = setTimeout(() => reject(new Error(`admin passkey step timed out: ${label}`)), timeoutMs);
            }),
        ]);
    } finally {
        if (timer) clearTimeout(timer);
    }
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
    test.setTimeout(90_000);

    test.beforeAll(() => {
        if (process.env.E2E_ENABLE_ADMIN_PASSKEY !== '1') {
            throw new Error('Admin passkey browser evidence requires the guarded release runner.');
        }
        requireGuardedAuditEnvironment();
        if (!platformAdminEmail || !platformAdminPassword) {
            throw new Error('Admin passkey browser evidence requires disposable platform-admin credentials.');
        }
    });

    test('enrolls a virtual passkey then keeps the protected route after atomic verification and me bootstrap', async ({ page, context }) => {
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
            await page.addInitScript(() => {
                const credentials = navigator.credentials;
                const create = credentials.create.bind(credentials);
                Object.defineProperty(credentials, 'create', {
                    configurable: true,
                    value: async (options: CredentialCreationOptions) => {
                        try {
                            return await create(options);
                        } catch (error) {
                            const safeError = error instanceof Error
                                ? { name: error.name, message: error.message }
                                : { name: 'UnknownError', message: 'Unknown WebAuthn failure' };
                            Object.defineProperty(window, '__nerythWebAuthnDiagnostic', {
                                configurable: true,
                                value: safeError,
                            });
                            throw error;
                        }
                    },
                });
            });
            await bounded('open admin login', page.goto('/admin/login'));
            const recoveryMeResponse = page.waitForResponse((response) => response.url().includes('/api/admin/me') && response.request().method() === 'GET');
            const passkeysResponse = page.waitForResponse((response) => response.url().includes('/api/auth/admin/passkeys') && response.request().method() === 'GET');
            const sessionsResponse = page.waitForResponse((response) => response.url().includes('/api/auth/admin/sessions') && response.request().method() === 'GET');
            const bootstrap = await bounded('bootstrap password login', submitCredentials(page));
            expect(bootstrap.data?.recoveryRestricted).toBe(true);
            await bounded('open recovery security page', expect(page).toHaveURL(/\/admin\/security$/));

            // Validate the parent layout bootstrap before waiting for child
            // queries. If `/admin/me` fails, AdminSecurity never mounts and a
            // later inventory timeout hides the real authentication failure.
            const meBootstrap = await bounded('receive recovery me bootstrap', recoveryMeResponse, 15_000);
            const meBootstrapBody = await meBootstrap.json() as { error?: { code?: string; message?: string } };
            expect(
                meBootstrap.status(),
                `recovery bootstrap failed for ${meBootstrap.url()}: ${JSON.stringify(meBootstrapBody.error ?? meBootstrapBody)}`,
            ).toBe(200);

            const childBootstrapResponses = await Promise.all([
                bounded('receive recovery passkey inventory', passkeysResponse, 15_000),
                bounded('receive recovery session inventory', sessionsResponse, 15_000),
            ]);
            for (const response of childBootstrapResponses) {
                const body = await response.json() as { error?: { code?: string; message?: string } };
                expect(response.status(), `recovery bootstrap failed for ${response.url()}: ${JSON.stringify(body.error ?? body)}`).toBe(200);
            }

            await bounded('render admin security', expect(page.getByRole('heading', { name: /admin security/i })).toBeVisible());
            const enrollButton = page.getByRole('button', { name: /register(?: a)? passkey|enroll/i });
            await bounded('render passkey enrollment action', expect(enrollButton).toBeVisible());
            await bounded('enable passkey enrollment action', expect(enrollButton).toBeEnabled());
            await bounded('open passkey enrollment', enrollButton.click());
            await bounded('name passkey', page.getByLabel(/^name$/i).fill('Disposable Chromium passkey'));
            const enrollmentOptionsResponse = page.waitForResponse((response) => (
                response.url().includes('/api/auth/admin/passkeys/options')
                && response.request().method() === 'POST'
            ));
            const enrollResponse = page.waitForResponse((response) => (
                response.url().includes('/api/auth/admin/passkeys/verify')
                && response.request().method() === 'POST'
            ));
            await bounded('submit passkey enrollment', page.getByRole('button', { name: /start registration|confirm enroll/i }).click());
            const enrollmentOptions = await bounded('receive passkey enrollment options', enrollmentOptionsResponse);
            const enrollmentOptionsBody = await enrollmentOptions.json() as { error?: { code?: string; message?: string } };
            expect(
                enrollmentOptions.status(),
                `passkey enrollment options failed: ${JSON.stringify(enrollmentOptionsBody.error ?? enrollmentOptionsBody)}`,
            ).toBe(200);
            const enrollmentOutcome = await bounded('complete passkey credential creation', Promise.race([
                enrollResponse.then((response) => ({ response })),
                page.getByRole('alert').waitFor({ state: 'visible' }).then(async () => ({
                    diagnostic: await page.evaluate(() => (
                        (window as typeof window & { __nerythWebAuthnDiagnostic?: { name: string; message: string } })
                            .__nerythWebAuthnDiagnostic
                    )),
                })),
            ]));
            if ('diagnostic' in enrollmentOutcome) {
                throw new Error(`passkey credential creation failed: ${JSON.stringify(enrollmentOutcome.diagnostic ?? { name: 'UnknownError' })}`);
            }
            expect(enrollmentOutcome.response.status()).toBe(200);
            await bounded('render enrolled passkey', expect(page.getByText('Disposable Chromium passkey')).toBeVisible());

            const recoveryCodesResponse = page.waitForResponse((response) => (
                response.url().includes('/api/auth/admin/recovery-codes/regenerate')
                && response.request().method() === 'POST'
            ));
            await bounded('generate recovery codes', page.getByRole('button', { name: /regenerate codes/i }).click());
            const recoveryCodes = await bounded('receive recovery code generation', recoveryCodesResponse);
            const recoveryCodesBody = await recoveryCodes.json() as { error?: { code?: string; message?: string } };
            expect(
                recoveryCodes.status(),
                `recovery code setup failed: ${JSON.stringify(recoveryCodesBody.error ?? { status: recoveryCodes.status() })}`,
            ).toBe(200);
            await bounded('render one-time recovery state', expect(page.getByText(/save these codes now/i)).toBeVisible());

            await bounded('logout recovery session', page.getByRole('button', { name: /log out/i }).first().click());
            await bounded('return to admin login', expect(page).toHaveURL(/\/admin\/login$/));

            const challenge = await bounded('second password login', submitCredentials(page));
            expect(challenge.data?.requiresPasskey).toBe(true);
            await expect(page.getByRole('heading', { level: 2, name: /confirm your passkey/i })).toBeVisible();
            const meResponse = page.waitForResponse((response) => (
                response.url().includes('/api/admin/me')
                && response.request().method() === 'GET'
            ));
            await bounded('submit passkey assertion', page.getByRole('button', { name: /verify passkey/i }).click());
            const me = await bounded('receive atomic admin bootstrap', meResponse);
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
