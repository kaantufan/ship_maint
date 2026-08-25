import { createHmac } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import {
    attestGuardedAuditRuntime,
    requireGuardedAuditEnvironment,
} from './guardedAuditRuntime';
import { installGuardedReleaseTurnstile } from './fixtures';

const platformAdminEmail = process.env.E2E_PLATFORM_ADMIN_EMAIL ?? '';
const platformAdminPassword = process.env.E2E_PLATFORM_ADMIN_PASSWORD ?? '';

interface PasswordLoginBody {
    success?: boolean;
    data?: {
        accessToken?: string;
        authLevel?: string;
        mfaRequired?: boolean;
        mfaSetupRequired?: boolean;
        challengeToken?: string;
        trustedDevice?: boolean;
    };
    error?: { code?: string; message?: string };
}

function decodeBase32(value: string): Buffer {
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
    const normalized = value.toUpperCase().replace(/=+$/g, '').replace(/\s+/g, '');
    let bits = '';
    for (const character of normalized) {
        const index = alphabet.indexOf(character);
        if (index < 0) throw new Error('Authenticator setup returned an invalid Base32 secret.');
        bits += index.toString(2).padStart(5, '0');
    }
    const bytes: number[] = [];
    for (let offset = 0; offset + 8 <= bits.length; offset += 8) {
        bytes.push(Number.parseInt(bits.slice(offset, offset + 8), 2));
    }
    return Buffer.from(bytes);
}

function totpCode(secret: string, periodSeconds: number, digits: number, epochMs = Date.now()): string {
    const counter = Math.floor(epochMs / 1000 / periodSeconds);
    const counterBuffer = Buffer.alloc(8);
    counterBuffer.writeBigUInt64BE(BigInt(counter));
    const digest = createHmac('sha1', decodeBase32(secret)).update(counterBuffer).digest();
    const offset = digest[digest.length - 1] & 0x0f;
    const binary = (digest.readUInt32BE(offset) & 0x7fffffff) % (10 ** digits);
    return binary.toString().padStart(digits, '0');
}

async function waitForStableTotpWindow(periodSeconds: number, minimumRemainingSeconds = 5): Promise<void> {
    const elapsed = Math.floor(Date.now() / 1000) % periodSeconds;
    const remaining = periodSeconds - elapsed;
    if (remaining < minimumRemainingSeconds) {
        await new Promise((resolve) => setTimeout(resolve, (remaining + 1) * 1000));
    }
}

async function waitForNextTotpWindow(periodSeconds: number): Promise<void> {
    const elapsed = Math.floor(Date.now() / 1000) % periodSeconds;
    await new Promise((resolve) => setTimeout(resolve, (periodSeconds - elapsed + 1) * 1000));
}

async function bounded<T>(label: string, action: Promise<T>, timeoutMs = 20_000): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        return await Promise.race([
            action,
            new Promise<never>((_resolve, reject) => {
                timer = setTimeout(() => reject(new Error(`admin authenticator step timed out: ${label}`)), timeoutMs);
            }),
        ]);
    } finally {
        if (timer) clearTimeout(timer);
    }
}

async function submitCredentials(page: Page): Promise<PasswordLoginBody> {
    await page.getByLabel(/^email$/i).fill(platformAdminEmail);
    await page.getByLabel(/^password$/i).fill(platformAdminPassword);
    const responsePromise = page.waitForResponse((response) => (
        response.url().includes('/api/auth/admin/login')
        && response.request().method() === 'POST'
    ));
    await page.getByRole('button', { name: /sign in/i }).click();
    const response = await bounded('password login response', responsePromise);
    const body = await response.json() as PasswordLoginBody;
    expect(response.status(), `admin password step failed: ${JSON.stringify(body.error ?? body)}`).toBe(200);
    expect(body.success).toBe(true);
    return body;
}

async function logout(page: Page): Promise<void> {
    const responsePromise = page.waitForResponse((response) => (
        response.url().includes('/api/auth/admin/session/logout')
        && response.request().method() === 'POST'
    ));
    await page.getByRole('button', { name: /log out/i }).first().click();
    const response = await bounded('admin logout response', responsePromise);
    expect(response.status()).toBe(200);
    await bounded('return to admin login', expect(page).toHaveURL(/\/admin\/login$/));
}

test.describe('admin authenticator session bootstrap', () => {
    test.setTimeout(120_000);

    test.beforeAll(() => {
        if (process.env.E2E_ENABLE_ADMIN_TOTP !== '1') {
            throw new Error('Admin authenticator browser evidence requires the guarded release runner.');
        }
        requireGuardedAuditEnvironment();
        if (!platformAdminEmail || !platformAdminPassword) {
            throw new Error('Admin authenticator browser evidence requires disposable platform-admin credentials.');
        }
    });

    test('enrolls TOTP, issues 16 recovery codes, and proves the trusted-browser login', async ({ page }) => {
        await attestGuardedAuditRuntime(page);
        await installGuardedReleaseTurnstile(page, 'admin-login');
        await page.goto('/admin/login');

        const meResponsePromise = page.waitForResponse((response) => (
            response.url().includes('/api/auth/admin/me')
            && response.request().method() === 'GET'
        ));
        const securityResponsePromise = page.waitForResponse((response) => (
            response.url().includes('/api/auth/admin/security')
            && response.request().method() === 'GET'
        ));
        const sessionsResponsePromise = page.waitForResponse((response) => (
            response.url().includes('/api/auth/admin/sessions')
            && response.request().method() === 'GET'
        ));
        const initialLogin = await submitCredentials(page);
        expect(initialLogin.data?.mfaSetupRequired).toBe(true);
        await bounded('open admin security', expect(page).toHaveURL(/\/admin\/security$/));
        for (const [label, responsePromise] of [
            ['admin identity bootstrap', meResponsePromise],
            ['admin security inventory', securityResponsePromise],
            ['admin session inventory', sessionsResponsePromise],
        ] as const) {
            const response = await bounded(label, responsePromise);
            const body = await response.json() as { error?: { code?: string; message?: string } };
            expect(response.status(), `${label} failed: ${JSON.stringify(body.error ?? body)}`).toBe(200);
        }
        await bounded('render authenticator setup', expect(page.getByRole('button', { name: /set up authenticator/i })).toBeVisible());

        const setupResponsePromise = page.waitForResponse((response) => (
            response.url().includes('/api/auth/admin/totp/setup')
            && response.request().method() === 'POST'
        ));
        await page.getByRole('button', { name: /set up authenticator/i }).click();
        const setupResponse = await bounded('authenticator setup response', setupResponsePromise);
        const setupBody = await setupResponse.json() as {
            data?: { secret?: string; periodSeconds?: number; digits?: number };
            error?: { code?: string; message?: string };
        };
        expect(setupResponse.status(), JSON.stringify(setupBody.error ?? setupBody)).toBe(200);
        const secret = setupBody.data?.secret ?? '';
        const periodSeconds = setupBody.data?.periodSeconds ?? 0;
        const digits = setupBody.data?.digits ?? 0;
        expect(secret).toMatch(/^[A-Z2-7]+$/);
        expect(periodSeconds).toBe(30);
        expect(digits).toBe(6);

        await waitForStableTotpWindow(periodSeconds);
        await page.getByLabel(/6-digit code/i).fill(totpCode(secret, periodSeconds, digits));
        const enableResponsePromise = page.waitForResponse((response) => (
            response.url().includes('/api/auth/admin/totp/enable')
            && response.request().method() === 'POST'
        ));
        await page.getByRole('button', { name: /enable authenticator/i }).click();
        const enableResponse = await bounded('enable authenticator response', enableResponsePromise);
        const enableBody = await enableResponse.json() as {
            data?: { authLevel?: string; recoveryCodes?: string[] };
            error?: { code?: string; message?: string };
        };
        expect(enableResponse.status(), JSON.stringify(enableBody.error ?? enableBody)).toBe(200);
        expect(enableBody.data?.authLevel).toBe('PASSWORD_TOTP');
        const recoveryCodes = enableBody.data?.recoveryCodes ?? [];
        expect(recoveryCodes).toHaveLength(16);
        for (const recoveryCode of recoveryCodes) {
            await expect(page.getByText(recoveryCode, { exact: true })).toBeVisible();
        }

        await logout(page);
        await waitForNextTotpWindow(periodSeconds);

        const challengedLogin = await submitCredentials(page);
        expect(challengedLogin.data?.mfaRequired).toBe(true);
        expect(challengedLogin.data?.challengeToken).toMatch(/^.{40,}$/);
        await page.getByLabel(/6-digit code/i).fill(totpCode(secret, periodSeconds, digits));
        const rememberDevice = true;
        const rememberDeviceCheckbox = page.getByRole('checkbox', { name: /trust this device for 7 days/i });
        await rememberDeviceCheckbox.check();
        expect(await rememberDeviceCheckbox.isChecked()).toBe(rememberDevice);
        const totpResponsePromise = page.waitForResponse((response) => (
            response.url().includes('/api/auth/admin/login/totp')
            && response.request().method() === 'POST'
        ));
        await page.getByRole('button', { name: /verify and sign in/i }).click();
        const totpResponse = await bounded('TOTP login response', totpResponsePromise);
        const totpBody = await totpResponse.json() as {
            data?: { authLevel?: string; trustedDevice?: boolean };
            error?: { code?: string; message?: string };
        };
        expect(totpResponse.status(), JSON.stringify(totpBody.error ?? totpBody)).toBe(200);
        expect(totpBody.data?.authLevel).toBe('PASSWORD_TOTP');
        expect(totpBody.data?.trustedDevice).toBe(true);
        await bounded('open admin dashboard after TOTP', expect(page).toHaveURL(/\/admin(?:\/)?$/));
        await bounded('render admin navigation', expect(page.getByRole('navigation', { name: /admin/i })).toBeVisible());

        await logout(page);
        const trustedLogin = await submitCredentials(page);
        expect(trustedLogin.data?.mfaRequired).not.toBe(true);
        expect(trustedLogin.data?.trustedDevice).toBe(true);
        expect(trustedLogin.data?.authLevel).toBe('PASSWORD_TOTP');
        await bounded('trusted browser bypasses TOTP prompt', expect(page).toHaveURL(/\/admin(?:\/)?$/));
        await expect(page.getByLabel(/6-digit code/i)).toHaveCount(0);
    });
});
