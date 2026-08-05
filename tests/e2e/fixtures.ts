// Shared test fixtures: login helper, tenant seed
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { test as base, Page, expect, type APIResponse, type BrowserContext } from '@playwright/test';
import {
    attestAuthenticatedAuditSession,
    attestGuardedAuditRuntime,
    requireGuardedAuditEnvironment,
    type AuthenticatedPrincipal,
} from './guardedAuditRuntime';

export type TestUser = {
    email: string;
    password: string;
    role: 'ADMIN' | 'MANAGER' | 'TECHNICIAN' | 'VIEWER' | 'REQUESTER';
};

export const TEST_USERS: Record<string, TestUser> = {
    admin: {
        email: process.env.E2E_ADMIN_EMAIL ?? '',
        password: process.env.E2E_ADMIN_PASSWORD ?? '',
        role: 'ADMIN',
    },
    technician: {
        email: process.env.E2E_TECH_EMAIL ?? '',
        password: process.env.E2E_TECH_PASSWORD ?? '',
        role: 'TECHNICIAN',
    },
};

const TEST_ORGANIZATION = process.env.E2E_ORGANIZATION ?? '';

type CachedSession = {
    cookies: Awaited<ReturnType<BrowserContext['cookies']>>;
    persistedAuth: string;
    principal: AuthenticatedPrincipal;
    accessToken: string;
};

type AuthenticatedSession = {
    principal: AuthenticatedPrincipal;
    accessToken: string;
};

// The hostile CP4 suite runs serially but creates a fresh browser context for
// every flow.  Re-authenticating each flow would exercise the login endpoint
// more times than its intentional brute-force limiter allows, obscuring the
// actual authorization/accessibility assertions.  Cache only the real
// httpOnly session cookies and the sanitized persisted principal snapshot from
// the first login for each fixture user; never synthesize tokens or intercept
// API responses.  A fresh test process always performs one real login per
// user, so invalid credentials and expired sessions still fail at the boundary.
const cachedSessions = new Map<string, CachedSession>();
export const CACHED_AUTH_SEED_MARKER = 'neryth-e2e-cached-auth-seeded-v1';
const guardedPageAccessTokens = new WeakMap<Page, string>();

type GuardedReleaseTurnstile = {
    siteKey: string;
    token: string;
};

function readGuardedReleaseTurnstile(): GuardedReleaseTurnstile | null {
    const token = process.env.E2E_GUARDED_TURNSTILE_TOKEN ?? '';
    const siteKey = process.env.E2E_GUARDED_TURNSTILE_SITE_KEY ?? '';
    if (!token && !siteKey) return null;

    const expectedSha = process.env.NERYTH_RELEASE_EXPECTED_SHA ?? '';
    const manifestPath = process.env.AUDIT_LAUNCH_MANIFEST ?? '';
    if (
        process.env.NODE_ENV !== 'development'
        || process.env.ALLOW_AUDIT_FIXTURE !== 'NERYTH_DISPOSABLE_AUDIT'
        || process.env.ALLOW_RELEASE_REHEARSAL_FIXTURE !== 'NERYTH_DISPOSABLE_RELEASE'
        || !/^[0-9a-f]{40}$/.test(expectedSha)
        || !/^[0-9a-f]{64}$/.test(token)
        || !/^local-[0-9a-f]{32}$/.test(siteKey)
        || !path.isAbsolute(manifestPath)
        || path.basename(manifestPath) !== 'audit-launch.json'
    ) {
        throw new Error('Guarded release Turnstile refused an unattested runtime.');
    }

    const parentPath = path.dirname(manifestPath);
    let descriptor: number | undefined;
    try {
        const parentStat = fs.lstatSync(parentPath);
        const manifestStat = fs.lstatSync(manifestPath);
        const parentMode = parentStat.mode & 0o777;
        const mode = manifestStat.mode & 0o777;
        const currentUid = typeof process.getuid === 'function' ? process.getuid() : null;
        if (
            !parentStat.isDirectory()
            || parentStat.isSymbolicLink()
            || parentMode !== 0o700
            || !manifestStat.isFile()
            || manifestStat.isSymbolicLink()
            || mode !== 0o600
            || (currentUid !== null && (parentStat.uid !== currentUid || manifestStat.uid !== currentUid))
        ) {
            throw new Error('Guarded release Turnstile refused an unattested runtime.');
        }

        descriptor = fs.openSync(manifestPath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
        const openedStat = fs.fstatSync(descriptor);
        if (openedStat.dev !== manifestStat.dev || openedStat.ino !== manifestStat.ino) {
            throw new Error('Guarded release Turnstile refused an unattested runtime.');
        }
        const manifest = JSON.parse(fs.readFileSync(descriptor, 'utf8')) as {
            version?: number;
            expectedSha?: string;
            backendHost?: string;
            backendPort?: number;
            frontendHost?: string;
            frontendPort?: number;
            backendPid?: number;
            companyId?: string;
            emailSuffix?: string;
            runNonce?: string;
            databaseFingerprint?: string;
            providerFlags?: Record<string, string>;
            createdAt?: number;
        };
        const finalStat = fs.lstatSync(manifestPath);
        const currentHead = execFileSync('git', ['-C', process.cwd(), 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
        const providers = manifest.providerFlags ?? {};
        const now = Date.now();
        if (
            finalStat.dev !== openedStat.dev
            || finalStat.ino !== openedStat.ino
            || manifest.version !== 1
            || manifest.expectedSha !== expectedSha
            || currentHead !== expectedSha
            || manifest.backendHost !== '127.0.0.1'
            || manifest.frontendHost !== '127.0.0.1'
            || !Number.isInteger(manifest.backendPort)
            || (manifest.backendPort ?? 0) < 1024
            || (manifest.backendPort ?? 0) > 65535
            || manifest.backendPort !== manifest.frontendPort
            || !Number.isInteger(manifest.backendPid)
            || (manifest.backendPid ?? 0) <= 1
            || manifest.companyId !== process.env.AUDIT_COMPANY_ID
            || manifest.emailSuffix !== process.env.AUDIT_EMAIL_SUFFIX
            || manifest.runNonce !== process.env.AUDIT_RUN_NONCE
            || manifest.databaseFingerprint !== process.env.AUDIT_DB_FINGERPRINT
            || providers.SENDGRID_INVITATION_SMTP_ENABLED !== 'false'
            || providers.SENDGRID_EVENT_WEBHOOK_ENABLED !== 'false'
            || providers.EMAIL_DELIVERY_WEBHOOK_ENABLED !== 'false'
            || !Number.isInteger(manifest.createdAt)
            || (manifest.createdAt ?? 0) > now
            || now - (manifest.createdAt ?? 0) > 2 * 60 * 60 * 1000
        ) {
            throw new Error('Guarded release Turnstile refused an unattested runtime.');
        }
    } catch {
        throw new Error('Guarded release Turnstile refused an unattested runtime.');
    } finally {
        if (descriptor !== undefined) fs.closeSync(descriptor);
    }

    return { siteKey, token };
}

async function installGuardedReleaseTurnstile(page: Page): Promise<void> {
    const guarded = readGuardedReleaseTurnstile();
    if (!guarded) return;
    await page.addInitScript(({ expectedSiteKey, responseToken }) => {
        (window as any).turnstile = {
            render: (_container: string | HTMLElement, options: any) => {
                if (options.sitekey !== expectedSiteKey || options.action !== 'user-login') {
                    options['error-callback']?.();
                    return 'guarded-release-rejected';
                }
                options.callback(responseToken);
                return 'guarded-release-turnstile';
            },
            reset: () => undefined,
            getResponse: () => responseToken,
        };
    }, { expectedSiteKey: guarded.siteKey, responseToken: guarded.token });
}

function isBoundedJwt(token: unknown): token is string {
    return typeof token === 'string'
        && token.length >= 32
        && token.length <= 4096
        && /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token);
}

/**
 * Reads tenant-access state only after this exact Page has completed the
 * guarded runtime, login-response and authenticated-session attestations.
 * The bearer credential remains process-local and is attached to this single
 * loopback request; it is never installed on the browser context.
 */
export async function guardedTenantAccessList(page: Page): Promise<APIResponse> {
    const environment = requireGuardedAuditEnvironment();
    const accessToken = guardedPageAccessTokens.get(page);
    if (!isBoundedJwt(accessToken)) {
        throw new Error('Guarded tenant-access read requires this page\'s attested login-response token.');
    }

    return page.request.get(`${environment.backendApiUrl}/tenant-access`, {
        headers: {
            Authorization: `Bearer ${accessToken}`,
            'cache-control': 'no-cache',
        },
    });
}

export async function guardedFacilitiesList(page: Page): Promise<APIResponse> {
    const environment = requireGuardedAuditEnvironment();
    const accessToken = guardedPageAccessTokens.get(page);
    if (!isBoundedJwt(accessToken)) {
        throw new Error('Guarded facilities read requires this page\'s attested login-response token.');
    }

    return page.request.get(`${environment.backendApiUrl}/facilities`, {
        headers: {
            Authorization: `Bearer ${accessToken}`,
            'cache-control': 'no-cache',
        },
    });
}

async function readPersistedAuthenticatedPrincipal(
    page: Page,
    principal: AuthenticatedPrincipal,
): Promise<string> {
    const persistedAuth = await page.evaluate(() => window.localStorage.getItem('auth-storage'));
    if (!persistedAuth || persistedAuth.length > 64 * 1024) {
        throw new Error('E2E login did not persist a bounded authenticated principal snapshot.');
    }

    try {
        const parsed = JSON.parse(persistedAuth) as {
            state?: {
                isAuthenticated?: unknown;
                isAuthorizationReady?: unknown;
                user?: {
                    id?: unknown;
                    companyId?: unknown;
                    authzEpoch?: unknown;
                    capabilities?: unknown;
                } | null;
                token?: unknown;
                refreshToken?: unknown;
            };
        };
        const state = parsed.state;
        if (
            state?.isAuthenticated !== true
            || state.user?.id !== principal.id
            || state.user?.companyId !== principal.companyId
            || Object.prototype.hasOwnProperty.call(state, 'token')
            || Object.prototype.hasOwnProperty.call(state, 'refreshToken')
            || Object.prototype.hasOwnProperty.call(state, 'isAuthorizationReady')
            || Object.prototype.hasOwnProperty.call(state.user, 'authzEpoch')
            || Object.prototype.hasOwnProperty.call(state.user, 'capabilities')
        ) {
            throw new Error('invalid persisted auth');
        }
    } catch {
        throw new Error('E2E login did not persist the expected authenticated principal snapshot.');
    }

    return persistedAuth;
}

export async function prepareLoginPage(page: Page): Promise<void> {
    await installGuardedReleaseTurnstile(page);
    await page.goto('/login');
}

export async function dismissOnboardingTour(page: Page): Promise<void> {
    // The tour mounts asynchronously after the authenticated shell paint.
    // Scope every action to Joyride's portal so a normal page button can never
    // be mistaken for the dismiss action.
    const portal = page.locator('#react-joyride-portal');
    const tour = portal.locator('[role="dialog"], [role="alertdialog"]').first();
    let tourVisible = false;
    try {
        await tour.waitFor({ state: 'visible', timeout: 4_000 });
        tourVisible = true;
    } catch {
        tourVisible = false;
    }

    if (tourVisible) {
        const dismiss = tour
            .getByRole('button', { name: /skip tour|turu atla|turu geç|close|kapat/i })
            .first();
        const portalButtons = portal.locator('button');
        if (await dismiss.count() > 0 && await dismiss.isVisible().catch(() => false)) {
            await dismiss.click();
        } else if (await portalButtons.count() > 0) {
            // Some translated welcome steps expose an unnamed Joyride close
            // icon as the first portal button.
            await portalButtons.first().click();
        } else {
            await page.keyboard.press('Escape');
        }
        await expect(tour).toBeHidden({ timeout: 3_000 });
    }

    // Dashboard mounts PersonalAssistant only after its loading shell resolves.
    // Waiting for this sibling content proves the assistant component has
    // committed before the bounded visibility probe starts.
    const dashboardContent = page.locator('main [data-tour="dashboard-header"]');
    await dashboardContent.waitFor({ state: 'visible', timeout: 10_000 });

    const assistant = page.locator('[role="dialog"][aria-labelledby="personal-assistant-title"]');
    let assistantVisible = false;
    try {
        await assistant.waitFor({ state: 'visible', timeout: 3_000 });
        assistantVisible = true;
    } catch {
        assistantVisible = false;
    }

    if (assistantVisible) {
        await assistant.getByRole('button', { name: /go to dashboard|panele git/i }).click();
        await expect(assistant).toBeHidden({ timeout: 3_000 });
        // Keep the DOM-role locator bound after AnimatePresence hides the dialog;
        // its exit backdrop otherwise remains an interaction/a11y obstruction.
        await assistant.waitFor({ state: 'detached', timeout: 3_000 });
    }

    // Always settle fonts and two paints, including sessions where the greeting
    // was already acknowledged. This keeps responsive/a11y measurements from
    // racing either font substitution or a late passive-effect render.
    await page.waitForFunction(
        async () => {
            await document.fonts.ready;
            return document.fonts.status === 'loaded';
        },
        undefined,
        { timeout: 3_000 },
    );
    await page.evaluate(async () => {
        await new Promise<void>((resolve) => {
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
        });
    });
    await expect(assistant).toHaveCount(0, { timeout: 3_000 });
}

export async function login(page: Page, user: TestUser): Promise<AuthenticatedSession> {
    if (!user.email || !user.password) {
        throw new Error(
            'E2E credentials are not configured. Set the required E2E_*_EMAIL and E2E_*_PASSWORD variables; no fallback account is permitted.',
        );
    }
    const cached = cachedSessions.get(user.email);
    if (cached) {
        await page.context().addCookies(cached.cookies);
        await page.addInitScript(({ key, marker, value }) => {
            if (window.sessionStorage.getItem(marker) === '1') return;
            // Mark before writing. If storage is unavailable or corrupt, the
            // fixture fails closed instead of resurrecting auth on every hard
            // navigation after the application has terminated the session.
            window.sessionStorage.setItem(marker, '1');
            window.localStorage.setItem(key, value);
        }, {
            key: 'auth-storage',
            marker: CACHED_AUTH_SEED_MARKER,
            value: cached.persistedAuth,
        });
        await page.goto('/dashboard');
        await expect(page).not.toHaveURL(/\/login(?:\?|$)/);
        await expect(page.locator('button[aria-haspopup="listbox"]').first()).toBeVisible();
        return { principal: cached.principal, accessToken: cached.accessToken };
    }

    await prepareLoginPage(page);
    const organization = page.locator('#login-organization');
    const identifier = page.getByLabel(/email/i);
    const password = page.getByLabel(/password|şifre/i);
    const submit = page.getByRole('button', { name: /sign in|login|giriş/i });
    // Login's form reset effect runs on mount. Wait for the actual hydrated
    // controls before filling so a fast browser run cannot have that reset
    // overwrite the credentials between fill and submit.
    await expect(identifier).toBeVisible();
    await expect(password).toBeVisible();
    await expect(submit).toBeEnabled();
    if (await organization.count()) {
        if (!TEST_ORGANIZATION) {
            throw new Error(
                'E2E organization is required on the shared application host. Set E2E_ORGANIZATION to the disposable tenant subdomain.',
            );
        }
        await expect(organization).toBeVisible();
        await organization.fill(TEST_ORGANIZATION);
    }
    await identifier.fill(user.email);
    await password.fill(user.password);
    const loginResponse = page.waitForResponse((response) => (
        response.url().includes('/api/auth/login')
        && response.request().method() === 'POST'
    ));
    await submit.click();
    const response = await loginResponse;
    const responseBody = await response.json() as {
        data?: { user?: Partial<AuthenticatedPrincipal>; accessToken?: string };
    };
    expect(response.ok()).toBe(true);
    const principal = responseBody.data?.user;
    expect(principal).toEqual(expect.objectContaining({
        email: user.email,
        role: user.role,
    }));
    const accessToken = responseBody.data?.accessToken;
    expect(isBoundedJwt(accessToken)).toBe(true);
    await expect(page).toHaveURL(/\/(dashboard|facilities|facility-setup)?$/, { timeout: 10_000 });
    const persistedAuth = await readPersistedAuthenticatedPrincipal(
        page,
        principal as AuthenticatedPrincipal,
    );
    cachedSessions.set(user.email, {
        cookies: await page.context().cookies(),
        persistedAuth,
        principal: principal as AuthenticatedPrincipal,
        accessToken: accessToken as string,
    });
    return { principal: principal as AuthenticatedPrincipal, accessToken: accessToken as string };
}

export function invalidateCachedSession(user: TestUser): void {
    cachedSessions.delete(user.email);
}

export async function selectAuditFacility(page: Page, sector: string): Promise<string> {
    const trigger = page.locator('button[aria-haspopup="listbox"]').first();
    await expect(trigger).toBeVisible();
    // Login and /auth/me now expose the same authorization snapshot. A single
    // click must survive reconciliation; retrying here would hide a shell
    // remount regression.
    await trigger.click();
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    const listbox = page.getByRole('listbox');
    await expect(listbox).toBeVisible();

    const fixtureName = `Audit ${sector.replace(/_/g, ' ')}`;
    const option = listbox.locator('[data-facility-id]').filter({ hasText: fixtureName }).first();
    await expect(option).toBeVisible();
    const facilityId = await option.getAttribute('data-facility-id');
    expect(facilityId).toBeTruthy();
    await option.click();
    await expect(trigger).toContainText(fixtureName);
    return facilityId!;
}

export const test = base.extend<{ loggedInAdmin: Page; guardedLoggedInAdmin: Page }>({
    loggedInAdmin: async ({ page }, use) => {
        await login(page, TEST_USERS.admin);
        await use(page);
    },
    guardedLoggedInAdmin: async ({ page }, use) => {
        // This request is deliberately the first browser-runtime operation:
        // the contacted backend must prove DB ownership and provider disablement
        // before login can navigate or mutate anything.
        await attestGuardedAuditRuntime(page);
        const { principal, accessToken } = await login(page, TEST_USERS.admin);
        await attestAuthenticatedAuditSession(page, principal, accessToken);
        guardedPageAccessTokens.set(page, accessToken);
        try {
            await use(page);
        } finally {
            guardedPageAccessTokens.delete(page);
        }
    },
});

export { expect };
