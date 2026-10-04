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
const guardedPageAccessTokens = new WeakMap<Page, string>();
const pageSessions = new WeakMap<Page, { user: TestUser; session: AuthenticatedSession }>();
const pagePrincipalEmails = new WeakMap<Page, string>();
const authenticationActivity = new WeakMap<Page, {
    pending: Set<import('@playwright/test').Request>;
    lastActivity: number;
    abortedRefreshes: number;
}>();

function trackAuthenticationActivity(page: Page): void {
    if (authenticationActivity.has(page)) return;
    const activity = {
        pending: new Set<import('@playwright/test').Request>(),
        lastActivity: Date.now(),
        abortedRefreshes: 0,
    };
    authenticationActivity.set(page, activity);
    const isHydrationRequest = (request: import('@playwright/test').Request) => (
        (request.url().includes('/api/auth/refresh') && request.method() === 'POST')
        || (request.url().includes('/api/auth/me') && request.method() === 'GET')
    );
    page.on('request', (request) => {
        if (!isHydrationRequest(request)) return;
        activity.pending.add(request);
        activity.lastActivity = Date.now();
    });
    const finished = (request: import('@playwright/test').Request) => {
        if (activity.pending.delete(request)) activity.lastActivity = Date.now();
    };
    page.on('requestfinished', finished);
    page.on('requestfailed', (request) => {
        if (request.url().includes('/api/auth/refresh') && request.method() === 'POST') {
            activity.abortedRefreshes += 1;
        }
        finished(request);
    });
}

async function waitForAuthenticationQuiescence(page: Page): Promise<void> {
    const activity = authenticationActivity.get(page);
    if (!activity) return;
    // A route can render before a background refresh's Set-Cookie is received.
    // Closing that context or snapshotting its old cookie would make the next
    // context replay a consumed token. Wait only for auth traffic, not sockets
    // or unrelated page requests, before retaining the real session snapshot.
    await expect.poll(() => (
        activity.pending.size === 0 && Date.now() - activity.lastActivity >= 250
    ), { timeout: 10_000, intervals: [100], message: 'Session hydration must settle before caching its cookies.' }).toBe(true);
}

type GuardedReleaseTurnstile = {
    siteKey: string;
    token: string;
    adminToken: string;
};

function readGuardedReleaseTurnstile(): GuardedReleaseTurnstile | null {
    const token = process.env.E2E_GUARDED_TURNSTILE_TOKEN ?? '';
    const adminToken = process.env.E2E_GUARDED_ADMIN_TURNSTILE_TOKEN ?? '';
    const siteKey = process.env.E2E_GUARDED_TURNSTILE_SITE_KEY ?? '';
    if (!token && !adminToken && !siteKey) return null;

    const expectedSha = process.env.NERYTH_RELEASE_EXPECTED_SHA ?? '';
    const manifestPath = process.env.AUDIT_LAUNCH_MANIFEST ?? '';
    if (
        process.env.NODE_ENV !== 'development'
        || process.env.ALLOW_AUDIT_FIXTURE !== 'NERYTH_DISPOSABLE_AUDIT'
        || process.env.ALLOW_RELEASE_REHEARSAL_FIXTURE !== 'NERYTH_DISPOSABLE_RELEASE'
        || !/^[0-9a-f]{40}$/.test(expectedSha)
        || !/^[0-9a-f]{64}$/.test(token)
        || !/^[0-9a-f]{64}$/.test(adminToken)
        || token === adminToken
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

    return { siteKey, token, adminToken };
}

export async function installGuardedReleaseTurnstile(
    page: Page,
    action: 'user-login' | 'admin-login' = 'user-login',
): Promise<void> {
    const guarded = readGuardedReleaseTurnstile();
    if (!guarded) return;
    const responseToken = action === 'admin-login' ? guarded.adminToken : guarded.token;
    await page.addInitScript(({ expectedSiteKey, responseToken, expectedAction }) => {
        (window as any).turnstile = {
            render: (_container: string | HTMLElement, options: any) => {
                if (options.sitekey !== expectedSiteKey || options.action !== expectedAction) {
                    options['error-callback']?.();
                    return 'guarded-release-rejected';
                }
                options.callback(responseToken);
                return 'guarded-release-turnstile';
            },
            reset: () => undefined,
            getResponse: () => responseToken,
        };
    }, { expectedSiteKey: guarded.siteKey, responseToken, expectedAction: action });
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
                user?: { id?: unknown; companyId?: unknown; role?: unknown } | null;
                token?: unknown;
                refreshToken?: unknown;
            };
        };
        const state = parsed.state;
        if (
            state?.isAuthenticated !== true
            || state.user?.id !== principal.id
            || state.user?.companyId !== principal.companyId
            || state.user?.role !== principal.role
            || Object.prototype.hasOwnProperty.call(state, 'token')
            || Object.prototype.hasOwnProperty.call(state, 'refreshToken')
        ) {
            throw new Error('invalid persisted auth');
        }
    } catch {
        throw new Error('E2E login did not persist the expected authenticated principal snapshot.');
    }

    return persistedAuth;
}

async function refreshCachedSessionSnapshot(
    page: Page,
    user: TestUser,
    session: AuthenticatedSession,
): Promise<void> {
    try {
        // DOMContentLoaded can precede the SPA's first hydration request. An
        // idle request set alone therefore cannot attest a newly loaded page.
        await readPersistedAuthenticatedPrincipal(page, session.principal);
        await expect(page.getByTestId('facility-switcher-trigger')).toBeVisible({ timeout: 10_000 });
        await waitForAuthenticationQuiescence(page);
        const abortedRefreshes = authenticationActivity.get(page)?.abortedRefreshes ?? 0;
        if (abortedRefreshes > 0) {
            // The server may have committed a rotation whose Set-Cookie was
            // lost during navigation. That cookie is no longer safe to carry
            // into a fresh context; its next use must be a real login.
            cachedSessions.delete(user.email);
            console.error(`RELEASE_AUTH_CACHE_DISCARDED ${JSON.stringify({ reason: 'aborted-refresh', abortedRefreshes })}`);
            return;
        }
        const persistedAuth = await readPersistedAuthenticatedPrincipal(page, session.principal);
        cachedSessions.set(user.email, {
            cookies: await page.context().cookies(),
            persistedAuth,
            principal: session.principal,
        });
    } catch {
        // A test may intentionally terminate or invalidate the session. Never
        // carry its pre-test cookie snapshot into the next browser context.
        cachedSessions.delete(user.email);
    }
}

export async function prepareLoginPage(page: Page): Promise<void> {
    await installGuardedReleaseTurnstile(page);
    await page.goto('/login');
    const organization = page.locator('#login-organization');
    if (await organization.count()) {
        if (!TEST_ORGANIZATION) {
            throw new Error(
                'E2E organization is required on the shared application host. Set E2E_ORGANIZATION to the disposable tenant subdomain.',
            );
        }
        await expect(organization).toBeVisible();
        await organization.fill(TEST_ORGANIZATION);
    }
}

function postLoginGreetingStorageKey(principal: AuthenticatedPrincipal): string {
    return [
        'neryth:principal:v1',
        encodeURIComponent('assistant-greeting:shown'),
        encodeURIComponent(principal.companyId),
        encodeURIComponent(principal.id),
    ].join(':');
}

async function suppressPostLoginGreeting(
    page: Page,
    principal: AuthenticatedPrincipal,
): Promise<void> {
    const storageKey = postLoginGreetingStorageKey(principal);
    await page.evaluate((key) => {
        window.sessionStorage.setItem(key, JSON.stringify(true));
    }, storageKey);

    const greeting = page.locator('[role="dialog"][aria-labelledby="personal-assistant-title"]');
    if (await greeting.isVisible()) {
        await greeting.locator('[data-testid="personal-assistant-continue"]').click();
        await expect(greeting).toBeHidden();
    }
}

export async function login(page: Page, user: TestUser): Promise<AuthenticatedSession> {
    if (!user.email || !user.password) {
        throw new Error(
            'E2E credentials are not configured. Set the required E2E_*_EMAIL and E2E_*_PASSWORD variables; no fallback account is permitted.',
        );
    }
    trackAuthenticationActivity(page);
    const priorEmail = pagePrincipalEmails.get(page);
    if (priorEmail && priorEmail !== user.email) {
        cachedSessions.delete(priorEmail);
        pageSessions.delete(page);
        guardedPageAccessTokens.delete(page);
        throw new Error('E2E principal replacement requires a fresh owned browser page and context.');
    }
    pagePrincipalEmails.set(page, user.email);
    const cached = cachedSessions.get(user.email);
    if (cached) {
        await page.context().addCookies(cached.cookies);
        await page.addInitScript(({ authKey, authValue, greetingKey }) => {
            // Bootstrap this fresh context once. Reloads must retain the SPA's
            // current snapshot rather than replaying the original cache entry.
            const bootstrapKey = 'neryth:e2e:session-bootstrap:v1';
            if (window.sessionStorage.getItem(bootstrapKey)) return;
            window.localStorage.setItem(authKey, authValue);
            window.sessionStorage.setItem(greetingKey, JSON.stringify(true));
            window.sessionStorage.setItem(bootstrapKey, 'true');
        }, {
            authKey: 'auth-storage',
            authValue: cached.persistedAuth,
            greetingKey: postLoginGreetingStorageKey(cached.principal),
        });
        // Cached sessions already have an authenticated principal snapshot.
        // The persisted snapshot deliberately excludes the access token, so a
        // full navigation must finish its cookie rotation and /auth/me
        // hydration before a caller starts another navigation. Otherwise the
        // second navigation can abort the winning refresh response after the
        // server rotated the cookie and strand the next route on its loader.
        const refreshStatuses: number[] = [];
        const recordRefresh = (response: import('@playwright/test').Response) => {
            if (response.url().includes('/api/auth/refresh')
                && response.request().method() === 'POST'
                && refreshStatuses.length < 64) {
                refreshStatuses.push(response.status());
            }
        };
        page.on('response', recordRefresh);
        try {
            const hydrationResponse = page.waitForResponse((response) => (
                (response.url().includes('/api/auth/me')
                    && response.request().method() === 'GET')
                || (response.url().includes('/api/auth/refresh')
                    && response.request().method() === 'POST'
                    && response.status() >= 400
                    && response.status() !== 409)
            ));
            const [, hydrated] = await Promise.all([
                page.goto('/dashboard', { waitUntil: 'domcontentloaded', timeout: 10_000 }),
                hydrationResponse,
            ]);
            expect(
                hydrated.ok() && new URL(hydrated.url()).pathname.endsWith('/auth/me'),
                `Cached session hydration failed at ${new URL(hydrated.url()).pathname}: HTTP ${hydrated.status()}`,
            ).toBe(true);
            const body = await hydrated.json() as {
                data?: Partial<AuthenticatedPrincipal> & { company?: { name?: string } };
            };
            const principal = {
                id: body.data?.id,
                companyId: body.data?.companyId,
                email: body.data?.email,
                role: body.data?.role,
                companyName: body.data?.company?.name,
            };
            expect(principal).toEqual(expect.objectContaining({
                id: cached.principal.id,
                companyId: cached.principal.companyId,
                email: user.email,
                role: user.role,
                companyName: cached.principal.companyName,
            }));
            const authorization = hydrated.request().headers().authorization ?? '';
            const accessToken = authorization.startsWith('Bearer ') ? authorization.slice(7) : undefined;
            expect(isBoundedJwt(accessToken)).toBe(true);
            await expect(page).not.toHaveURL(/\/login(?:\?|$)/);
            await expect(page.getByTestId('facility-switcher-trigger')).toBeVisible({ timeout: 10_000 });
            await suppressPostLoginGreeting(page, principal as AuthenticatedPrincipal);
            await waitForAuthenticationQuiescence(page);
            await readPersistedAuthenticatedPrincipal(page, principal as AuthenticatedPrincipal);
            const session = {
                principal: principal as AuthenticatedPrincipal,
                accessToken: accessToken as string,
            };
            pageSessions.set(page, { user, session });
            return session;
        } catch (error) {
            cachedSessions.delete(user.email);
            console.error(`RELEASE_AUTH_HYDRATION ${JSON.stringify({ refreshStatuses })}`);
            throw error;
        } finally {
            page.off('response', recordRefresh);
        }
    }

    await prepareLoginPage(page);
    const identifier = page.getByLabel(/email/i);
    const password = page.getByLabel(/password|şifre/i);
    const submit = page.getByRole('button', { name: /sign in|login|giriş/i });
    // Login's form reset effect runs on mount. Wait for the actual hydrated
    // controls before filling so a fast browser run cannot have that reset
    // overwrite the credentials between fill and submit.
    await expect(identifier).toBeVisible({ timeout: 10_000 });
    await expect(password).toBeVisible({ timeout: 10_000 });
    await expect(submit).toBeEnabled({ timeout: 10_000 });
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
    await suppressPostLoginGreeting(page, principal as AuthenticatedPrincipal);
    await expect(page).toHaveURL(/\/(dashboard|facilities|facility-setup)?$/, { timeout: 10_000 });
    await expect(page.getByTestId('facility-switcher-trigger')).toBeVisible({ timeout: 10_000 });
    await waitForAuthenticationQuiescence(page);
    const persistedAuth = await readPersistedAuthenticatedPrincipal(
        page,
        principal as AuthenticatedPrincipal,
    );
    cachedSessions.set(user.email, {
        cookies: await page.context().cookies(),
        persistedAuth,
        principal: principal as AuthenticatedPrincipal,
    });
    const session = { principal: principal as AuthenticatedPrincipal, accessToken: accessToken as string };
    pageSessions.set(page, { user, session });
    return session;
}

export async function selectAuditFacility(page: Page, sector: string): Promise<string> {
    const fixtureName = `Audit ${sector.replace(/_/g, ' ')}`;
    const trigger = page.getByTestId('facility-switcher-trigger');
    await expect.poll(async () => {
        if (await trigger.count() !== 1 || !(await trigger.isVisible())) return false;
        const [state, busy, expanded, text, enabled] = await Promise.all([
            trigger.getAttribute('data-state'),
            trigger.getAttribute('aria-busy'),
            trigger.getAttribute('aria-expanded'),
            trigger.textContent(),
            trigger.isEnabled(),
        ]);
        return state === 'closed'
            && busy === 'false'
            && expanded === 'false'
            && enabled
            && text?.includes('Audit ');
    }, {
        message: 'Facility selector must commit its authoritative principal-bound list before opening.',
    }).toBe(true);

    await trigger.click();
    const listbox = page.locator('#facility-switcher-listbox');
    await expect(listbox).toBeVisible({ timeout: 10_000 });
    await expect(trigger).toHaveAttribute('data-state', 'open', { timeout: 10_000 });
    await expect(trigger).toHaveAttribute('aria-expanded', 'true', { timeout: 10_000 });

    const option = listbox.locator('[data-facility-id]').filter({ hasText: fixtureName }).first();
    await expect(option).toBeVisible({ timeout: 10_000 });
    const facilityId = await option.getAttribute('data-facility-id');
    expect(facilityId).toBeTruthy();
    await option.click();
    await expect(trigger).toContainText(fixtureName, { timeout: 10_000 });
    return facilityId!;
}

export const test = base.extend<{
    loggedInAdmin: Page;
    guardedLoggedInAdmin: Page;
    sessionCacheFinalizer: void;
}>({
    sessionCacheFinalizer: [async ({ page }, use) => {
        try {
            await use();
        } finally {
            const active = pageSessions.get(page);
            if (active) {
                await refreshCachedSessionSnapshot(page, active.user, active.session);
                pageSessions.delete(page);
            }
        }
    }, { auto: true }],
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
